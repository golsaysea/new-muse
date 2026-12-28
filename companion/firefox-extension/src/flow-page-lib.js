/* Shared Flow page helpers, injected into a Flow tab before flow-submit.js.
 * Content-script sandbox (Firefox): objects handed to Flow's own code are
 * created in the page compartment (window.wrappedJSObject). */
(() => {
  'use strict';
  const LIB_VERSION = 31;
  if (window.__bamFlowLib && (window.__bamFlowLib.version || 0) >= LIB_VERSION) return;
  const W = window.wrappedJSObject || window;
  // Waiting times follow the connection: the background measures how long pages take to load and sends a factor
  // (0.8 fast … 2 slow), so a slow line waits longer and a fast one goes quicker.
  const SP = () => { const v = Number(window.__bamSubmitOpts && window.__bamSubmitOpts.speed) || 1; return Math.max(0.7, Math.min(2, v)); };
  const sleep = ms => new Promise(r => setTimeout(r, ms * SP()));
  const q = (s, root = document) => { try { return root.querySelector(s); } catch (_) { return null; } };
  const qa = (s, root = document) => { try { return [...root.querySelectorAll(s)]; } catch (_) { return []; } };
  const visible = el => { if (!el || !el.isConnected) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const label = el => clean(`${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`);

  // Anti-misclick hard blacklist (aligned with page-self-heal.js): never click billing/upgrade/sign-out/delete-account/price controls.
  const FORBIDDEN_EN_RE = /\b(?:upgrade|subscribe|subscription|buy\s+now|checkout|billing|pricing|recharge|top[\s-]?up|sign\s*out|log\s*out|delete\s+(?:my\s+|your\s+)?account)\b/i;
  const FORBIDDEN_ZH_RE = /(?:开通会员|開通會員|升级|升級|充值|支付|退出登录|退出登入|永久删除|永久刪除|注销账号|註銷帳號|删除账号|刪除帳號)/;
  const FORBIDDEN_PRICE_RE = /(?:[$¥€£]\s*\d+|\d+(?:[.,]\d+)?\s*\/\s*(?:(?:mo|month|yr|year)\b|月|年))/i;
  function isForbiddenClickText(text) {
    if (text && typeof text === 'object' && ('textContent' in text || typeof text.getAttribute === 'function')) {
      const s = clean(`${text.getAttribute?.('aria-label') || ''} ${text.textContent || ''} ${text.getAttribute?.('title') || ''}`);
      return !!s && (FORBIDDEN_EN_RE.test(s) || FORBIDDEN_ZH_RE.test(s) || FORBIDDEN_PRICE_RE.test(s));
    }
    const s = clean(text);
    return !!s && (FORBIDDEN_EN_RE.test(s) || FORBIDDEN_ZH_RE.test(s) || FORBIDDEN_PRICE_RE.test(s));
  }
  const escapeKey = () => {
    const mk = type => {
      const init = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
      return (typeof cloneInto === 'function' && W.KeyboardEvent)
        ? new W.KeyboardEvent(type, cloneInto(init, W))
        : new KeyboardEvent(type, init);
    };
    const targets = [document.activeElement, overlays().at(-1), document.body, document].filter(Boolean);
    const seen = new Set();
    for (const t of targets) {
      if (seen.has(t) || typeof t.dispatchEvent !== 'function') continue;
      seen.add(t);
      try { t.dispatchEvent(mk('keydown')); t.dispatchEvent(mk('keyup')); } catch (_) {}
    }
  };
  // Flow's narrow (mobile) layout puts menus in a zero-size pane whose fixed-position child is what shows.
  const overlays = () => qa('.cdk-overlay-pane').filter(p => p.childElementCount && (visible(p) || [...p.children].some(visible)));
  const MENU = 'flow-add-menu-popover-content, flow-mobile-add-menu';
  const menuPane = () => { const m = qa(MENU).find(e => visible(e) || [...e.children].some(visible)); return m ? (m.closest('.cdk-overlay-pane') || m) : null; };
  async function closeOverlays() {
    for (let i = 0; i < 5 && overlays().length; i++) {
      // 1. Close inner dropdown/select menus first (model menu / aspect ratio menu) before closing parent settings popover
      const subMenus = overlays().filter(p => !q('flow-prompt-box-settings, ' + MENU, p) && q('.mat-mdc-menu-panel, [role="menu"], [role="listbox"]', p));
      if (subMenus.length) {
        const bd = qa('.cdk-overlay-backdrop').filter(visible).at(-1);
        if (bd) bd.click(); else escapeKey();
        await sleep(320);
        continue;
      }
      // 2. Close desktop / mobile asset picker via explicit header close button or backdrop
      const close = qa('flow-add-menu-popover-content button.header-close-btn, flow-mobile-add-menu-header button, .mobile-header-row button, .cdk-overlay-pane .header-bar button.header-close-btn')
        .find(b => visible(b) && (/^(close|arrow_back|chevron_left)$/.test(clean(q('mat-icon', b)?.textContent)) || /关闭|關閉|close|返回|back/i.test(b.getAttribute('aria-label') || '')));
      if (close) { close.click(); await sleep(380); continue; }
      const backdrop = qa('.cdk-overlay-backdrop').filter(visible).at(-1);
      if (backdrop) { backdrop.click(); await sleep(380); continue; }
      // 3. Flow 2026-12-15 renders flow-prompt-box-settings inside <div popover="manual" class="cdk-overlay-popover"> with 0 backdrops:
      //    toggle settingsTrigger() so Angular's internal open signal stays in sync.
      const sp = settingsPanel();
      if (sp && visible(sp)) {
        const trig = settingsTrigger();
        if (trig && visible(trig)) { trig.click(); await sleep(380); if (!visible(settingsPanel())) continue; }
        escapeKey();
        const outside = editor() || q('flow-project-page') || document.body;
        if (outside) {
          try {
            outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            outside.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            outside.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          } catch (_) {}
        }
        await sleep(350);
        if (settingsPanel() && visible(settingsPanel())) {
          const pop = settingsPanel()?.closest?.('[popover]');
          try { pop?.hidePopover?.(); } catch (_) {}
          await sleep(200);
        }
        continue;
      }
      escapeKey();
      await sleep(380);
    }
    return overlays().length === 0;
  }
  async function waitFor(fn, ms, step = 300) {
    const end = Date.now() + ms * SP();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(step); }
  }
  async function waitWall(fn, wallMs, step = 300) {
    const end = Date.now() + wallMs;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await new Promise(r => setTimeout(r, step));
    }
  }

  const editor = () => q('flow-rich-text-editor div.ProseMirror') || q('div.ProseMirror[contenteditable="true"]');
  const generateButton = () => qa('button.generate-icon-button, flow-generate-icon-button button').find(visible) ||
    qa('mat-icon').filter(i => clean(i.textContent) === 'arrow_forward').map(i => i.closest('button')).filter(visible).at(-1) || null;
  const buttonReady = b => !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.classList.contains('mat-mdc-button-disabled');
  const settingsTrigger = () => q('button[aria-label="设置触发器"]') || q('button.settings-trigger-button') || q('div.submit-controls button:not(.generate-icon-button)');
  const settingsPanel = () => q('flow-prompt-box-settings.settings-content-overlay') || q('.cdk-overlay-pane flow-prompt-box-settings, flow-prompt-box-settings');
  const UNUSUAL_RE = /异常活动|異常活動|不尋常的活動|unusual\s*activity|本次生成不计费|本次生成不計費|修改页面的浏览器扩展程序|修改頁面的瀏覽器擴充功能|滥用|濫用|abuse|abusive/i;
  let baselineUnusualTiles = typeof WeakSet === 'function' ? new WeakSet() : null;
  function captureUnusualBaseline() {
    if (typeof WeakSet !== 'function') return;
    baselineUnusualTiles = new WeakSet();
    for (const el of qa(TILE_CARD_SEL)) {
      if (!el.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL) && UNUSUAL_RE.test(clean(el.innerText || el.textContent))) {
        baselineUnusualTiles.add(el);
      }
    }
  }
  const unusualActivity = () => {
    const bodyTxt = document.body?.innerText || '';
    if (!UNUSUAL_RE.test(bodyTxt)) return false;
    const toasts = qa(TOAST_ALERT_SEL).filter(el => isNoticeVisible(el) && !el.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL));
    if (toasts.some(el => UNUSUAL_RE.test(clean(el.innerText || el.textContent)))) return true;
    const tiles = qa(TILE_CARD_SEL).filter(el => !el.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL));
    let sawBaselineTile = false;
    for (const tile of tiles) {
      if (UNUSUAL_RE.test(clean(tile.innerText || tile.textContent))) {
        if (!baselineUnusualTiles || !baselineUnusualTiles.has(tile)) return true;
        sawBaselineTile = true;
      }
    }
    if (typeof document.body?.cloneNode !== 'function') return !sawBaselineTile;
    const clone = document.body.cloneNode(true);
    qa(PROMPT_OR_SETTINGS_EXCLUDE_SEL, clone).forEach(n => n.remove());
    if (sawBaselineTile && baselineUnusualTiles) {
      const baseTexts = tiles.filter(el => baselineUnusualTiles.has(el)).map(el => clean(el.innerText || el.textContent));
      for (const ct of qa(TILE_CARD_SEL, clone)) {
        const idx = baseTexts.indexOf(clean(ct.innerText || ct.textContent));
        if (idx !== -1) {
          baseTexts.splice(idx, 1);
          ct.remove();
        }
      }
    }
    return UNUSUAL_RE.test(clone.innerText || clone.textContent || '');
  };

  const stripIcons = el => {
    if (!el) return '';
    if (!el.cloneNode) return clean(el.textContent);
    const c = el.cloneNode(true);
    qa('mat-icon, .google-symbols, [class*="symbol"], flow-aspect-ratio-icon', c).forEach(i => i.remove());
    return clean(c.textContent);
  };
  const norm = x => clean(x).replace(/arrow_drop_down|keyboard_arrow_down|expand_more|check_circle|check/gi, '').replace(/[^\p{L}\p{N}.]+/gu, '').toLowerCase();
  const modelBtnOf = () => {
    const p = settingsPanel();
    if (!p) return null;
    const byAria = q('button[aria-label="选择模型系列"]', p);
    if (byAria) return byAria;
    const direct = q('span.model-select-trigger-content, .model-select-trigger-content', p)?.closest('button');
    if (direct) return direct;
    const isAspectBtn = b => /(aspect-r|宽高比|纵横比|aspect|ratio)/i.test((b.className || '') + ' ' + (b.getAttribute('aria-label') || ''));
    const dropBtns = qa('button', p).filter(b => !isAspectBtn(b) && qa('mat-icon', b).some(m => clean(m.textContent) === 'arrow_drop_down'));
    return dropBtns.find(b => /(选择模型|model|omni|veo|banana|imagen)/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || ''))) || dropBtns[0] || null;
  };
  const currentModelText = () => {
    const btn = modelBtnOf();
    const inner = btn && q('span.model-select-trigger-content, .model-select-trigger-content', btn);
    return (stripIcons(inner || btn) || clean((inner || btn)?.textContent)).replace(/arrow_drop_down|keyboard_arrow_down|expand_more/gi, '').trim();
  };
  function isLowerPriorityModelText(txt) {
    const raw = clean(txt || '');
    if (!raw) return false;
    const low = raw.toLowerCase();
    const compact = norm(raw);
    const hasVeoLite = (/veo\s*3\.1\s*[-–—]?\s*lite\b/i.test(low) || compact.includes('veo3.1lite'))
      && !/\b(fast|quality|omni)\b/i.test(low);
    const hasLowerPriority = /lower\s*priority/i.test(low)
      || compact.includes('lowerpriority')
      || /低\s*优\s*先\s*级|低\s*優\s*先\s*級/.test(raw);
    return !!(hasVeoLite && hasLowerPriority);
  }
  function modelMatchesStrict(actualText, wantModel) {
    if (isLowerPriorityModelText(wantModel)) return isLowerPriorityModelText(actualText);
    if (isLowerPriorityModelText(actualText)) return false;
    const a = norm(actualText), w = norm(wantModel);
    if (!a || !w || !a.includes(w)) return false;
    if (w.includes('1.1') && a.includes('1.2')) return false;
    if (w.includes('1.2') && a.includes('1.1')) return false;
    if (w.includes('banana3') && !a.includes('banana3')) return false;
    if (!w.includes('banana3') && a.includes('banana3')) return false;
    if (w.includes('2.1') && !a.includes('2.1')) return false;
    if (!w.includes('2.1') && a.includes('2.1')) return false;
    if (w.includes('pro') && !a.includes('pro')) return false;
    if (!w.includes('pro') && a.includes('pro')) return false;
    if (w.includes('lite') && !a.includes('lite')) return false;
    if (!w.includes('lite') && a.includes('lite')) return false;
    if (w.includes('veo') && a.includes('omni')) return false;
    if (w.includes('omni') && a.includes('veo')) return false;
    if (w.includes('lite') && (a.includes('fast') || a.includes('quality'))) return false;
    if (w.includes('fast') && (a.includes('lite') || a.includes('quality'))) return false;
    if (w.includes('quality') && (a.includes('lite') || a.includes('fast'))) return false;
    return true;
  }
  const readPanelCostZeroAware = () => {
    const p = settingsPanel();
    if (!p) return { found: false, cost: null, rawText: '' };
    const costEl = q('flow-credit-cost-label, .settings-credit-cost, .credit-cost-label', p);
    const costTxt = clean(costEl?.textContent);
    const parseFrom = txt => {
      if (!txt) return null;
      const m = txt.match(/(?:生成将消耗|生成將消耗|消耗|需|花费|花費|cost:?|uses?)\s*(\d+)\s*个?\s*(?:Google\s*Flow\s*)?(?:AI\s*)?(?:点数|點數|积分|積分|credits?)/i)
        || txt.match(/\b(\d+)\s*个?\s*(?:Google\s*Flow\s*)?(?:AI\s*)?(?:点数|點數|积分|積分|credits?|クレジット)\b/i)
        || txt.match(/(\d+)\s*个?\s*(?:Google\s*Flow\s*)?(?:AI\s*)?(?:点数|點數|积分|積分|credits?|クレジット)/i);
      if (!m) return null;
      const cv = Number(m[1]);
      return Number.isFinite(cv) && cv >= 0 && cv <= 500 ? cv : null;
    };
    if (costTxt) {
      const cv = parseFrom(costTxt);
      if (cv != null) return { found: true, cost: cv, rawText: costTxt };
    }
    const fullTxt = stripIcons(p) || clean(p.textContent);
    const cv = parseFrom(fullTxt);
    if (cv != null) return { found: true, cost: cv, rawText: fullTxt.slice(-120) };
    return { found: false, cost: null, rawText: fullTxt.slice(-120) };
  };
  const readPanelCost = () => {
    const p = settingsPanel();
    const costEl = p && q('flow-credit-cost-label, .settings-credit-cost, .credit-cost-label', p);
    const costTxt = clean(costEl?.textContent);
    if (costTxt) {
      const cm = costTxt.match(/(\d+)\s*个?\s*(?:Google\s*Flow\s*)?(?:AI\s*)?(?:点数|點數|积分|積分|credits?|クレジット)/i);
      if (cm) {
        const cv = Number(cm[1]);
        if (cv >= 0 && cv <= 120) return cv > 0 ? cv : null;
      }
    }
    const txt = stripIcons(p) || clean(p?.textContent);
    const m = txt.match(/(?:消耗|需|花费|花費|cost:?|use|uses)\s*(\d+)\s*个?\s*(?:Google\s*Flow\s*)?(?:AI\s*)?(?:点数|點數|积分|積分|credits?)/i)
      || txt.match(/(\d+)\s*个?\s*(?:Google\s*Flow\s*)?(?:AI\s*)?(?:点数|點數|credits?)\s*(?:\/\s*(?:视频|影片|条|次|video|generation)\b|(?:每|per)\s*(?:条|次|个?视频|个?影片|video|generation)\b)/i)
      || txt.match(/(\d+)\s*(?:Google\s*Flow\s*)?クレジット/);
    const val = m ? Number(m[1]) : null;
    return (val != null && val > 0 && val <= 120) ? val : null;
  };
  async function closeSettingsPanel() {
    const panelOpen = () => { const p = settingsPanel(); return !!p && visible(p); };
    await closeOverlays();
    for (let i = 0; i < 3 && panelOpen(); i++) {
      if (i % 2 === 0) settingsTrigger()?.click(); else await closeOverlays();
      await sleep(350);
    }
    return !panelOpen();
  }
  async function verifyModelAndCost(wantModel) {
    if (!wantModel) return { ok: true, actualModel: '', cost: null };
    if (!(await openSettings())) return { ok: false, actualModel: '', cost: null, error: '无法打开设置面板复核模型' };
    const actualModel = currentModelText();
    const cost = readPanelCost();
    const closed = await closeSettingsPanel();
    return { ok: modelMatchesStrict(actualModel, wantModel) && closed, actualModel, cost, closed };
  }
  async function selectModelStrict(targetModel, { requireZeroCost = false } = {}) {
    const wantLP = !!requireZeroCost || isLowerPriorityModelText(targetModel);
    if (!(await openSettings())) {
      return { ok: false, code: 'settings_unavailable', error: '无法打开 Flow 设置面板' };
    }
    const panel = settingsPanel();
    // Ensure Video mode is selected when picking a Veo model
    const optText = t => (stripIcons(t) || clean(t?.textContent)).replace(/\s+/g, '');
    const toggleBtnOf = t => q('button.mat-button-toggle-button', t) || q('button', t) || t;
    const isChecked = t => t.classList.contains('mat-button-toggle-checked') || toggleBtnOf(t)?.getAttribute('aria-checked') === 'true' || toggleBtnOf(t)?.getAttribute('aria-pressed') === 'true';
    const vidOpt = qa('mat-button-toggle', panel).find(t => optionMatches(t, '视频', optText));
    if (vidOpt && !isChecked(vidOpt)) {
      const vb = toggleBtnOf(vidOpt);
      if (vb && !vb.disabled && vb.getAttribute('aria-disabled') !== 'true') {
        vb.click();
        await sleep(300);
      }
    }
    const btn = q('button[aria-label="选择模型系列"]', settingsPanel() || document) || modelBtnOf();
    if (!btn) {
      await closeSettingsPanel();
      return { ok: false, code: 'no_model_select', error: '设置面板未找到模型选择下拉框' };
    }
    const curBefore = currentModelText();
    if (wantLP ? isLowerPriorityModelText(curBefore) : modelMatchesStrict(curBefore, targetModel)) {
      let cInfo = readPanelCostZeroAware();
      if (!cInfo.found) { await sleep(300); cInfo = readPanelCostZeroAware(); }
      if (!requireZeroCost || (cInfo.found && cInfo.cost === 0)) {
        return { ok: true, actualModel: curBefore, cost: cInfo.cost, alreadySelected: true };
      }
    }
    const readMenuItems = () => {
      const strictItems = qa('.mat-mdc-menu-content flow-menu-item button[role="menuitem"], .cdk-overlay-container flow-menu-item button[role="menuitem"]')
        .filter(visible)
        .filter(i => !settingsPanel()?.contains(i));
      if (strictItems.length) return strictItems;
      return qa('.mat-mdc-menu-content flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="option"], .cdk-overlay-container flow-menu-item')
        .filter(visible)
        .filter(i => !settingsPanel()?.contains(i));
    };
    const itemLabel = el => {
      const lbl = q('span.label, .item-text .label', el);
      if (lbl && clean(lbl.textContent)) return clean(lbl.textContent);
      return (stripIcons(el) || clean(el.textContent)).replace(/arrow_drop_down|check_circle|check/gi, '').trim();
    };
    btn.click();
    let items = await waitFor(() => {
      const l = readMenuItems();
      return l.length ? l : null;
    }, 2500, 150) || [];
    if (!items.length) {
      dispatchConfirmClick(btn);
      items = await waitFor(() => {
        const l = readMenuItems();
        return l.length ? l : null;
      }, 2500, 150) || [];
    }
    const options = [...new Set(items.map(itemLabel).filter(Boolean))].slice(0, 20);
    const hit = items.find(i => {
      const lbl = itemLabel(i);
      return wantLP ? isLowerPriorityModelText(lbl) : modelMatchesStrict(lbl, targetModel);
    }) || items.find(i => {
      const txt = stripIcons(i) || clean(i.textContent);
      return wantLP ? isLowerPriorityModelText(txt) : modelMatchesStrict(txt, targetModel);
    });
    if (!hit) {
      escapeKey();
      await sleep(200);
      await closeSettingsPanel();
      if (!options.length) {
        return {
          ok: false,
          code: 'model_menu_empty',
          error: `模型下拉菜单未展开或为空（当前显示：${curBefore || '空'}）`,
          options
        };
      }
      if (wantLP) {
        return {
          ok: false,
          code: 'no_lower_priority',
          error: '该账号模型列表没有 Veo 3.1 - Lite [Lower Priority] 0 点通道',
          options
        };
      }
      return { ok: false, code: 'model_not_found', error: `模型列表没有 ${targetModel}`, options };
    }
    const clickTarget = hit.matches?.('button[role="menuitem"], button') ? hit : (q('button[role="menuitem"], button', hit) || hit);
    if (isForbiddenClickText(clickTarget)) {
      await closeSettingsPanel();
      return { ok: false, code: 'forbidden_click_blocked', error: '防误触拦截：模型选项包含付费/危险关键词', options };
    }
    clickTarget.click();
    const switched = !!(await waitFor(() => {
      const cur = currentModelText();
      return wantLP ? isLowerPriorityModelText(cur) : modelMatchesStrict(cur, targetModel);
    }, 3500, 150));
    await sleep(320);
    const actualModel = currentModelText();
    let costInfo = readPanelCostZeroAware();
    if (!costInfo.found) {
      await sleep(350);
      costInfo = readPanelCostZeroAware();
    }
    if (!switched || (wantLP ? !isLowerPriorityModelText(actualModel) : !modelMatchesStrict(actualModel, targetModel))) {
      await closeSettingsPanel();
      return {
        ok: false,
        code: 'zero_cost_guard_abort',
        cost: costInfo.cost,
        actualModel,
        options,
        error: `0 点护栏拦截：选择后当前模型为「${actualModel || '未知'}」，非 ${targetModel}`
      };
    }
    if (requireZeroCost && (!costInfo.found || costInfo.cost !== 0)) {
      await closeSettingsPanel();
      return {
        ok: false,
        code: 'zero_cost_guard_abort',
        cost: costInfo.cost,
        actualModel,
        options,
        error: `0 点护栏拦截：当前消耗为 ${costInfo.cost != null ? costInfo.cost + ' 点' : '无法读取'}（必须为 0 点）`
      };
    }
    return { ok: true, actualModel, cost: costInfo.cost, options };
  }
  async function verifyModelAndZeroCost() {
    if (!(await openSettings())) {
      return {
        ok: false,
        code: 'zero_cost_guard_abort',
        cost: null,
        actualModel: '',
        error: '0 点护栏拦截：无法打开设置面板核验模型与点数'
      };
    }
    await sleep(220);
    const actualModel = currentModelText();
    let costInfo = readPanelCostZeroAware();
    if (!costInfo.found) {
      await sleep(350);
      costInfo = readPanelCostZeroAware();
    }
    const closed = await closeSettingsPanel();
    const modelOk = isLowerPriorityModelText(actualModel);
    const costOk = costInfo.found && costInfo.cost === 0;
    if (!modelOk || !costOk) {
      return {
        ok: false,
        code: 'zero_cost_guard_abort',
        cost: costInfo.cost,
        actualModel,
        closed,
        error: !modelOk
          ? `0 点护栏拦截：当前模型为「${actualModel || '未知'}」，非 Veo 3.1 - Lite [Lower Priority]`
          : `0 点护栏拦截：当前点数消耗为 ${costInfo.cost != null ? costInfo.cost : '无法读取'}（必须为 0 点）`
      };
    }
    if (!closed) {
      return {
        ok: false,
        code: 'zero_cost_guard_abort',
        cost: 0,
        actualModel,
        closed: false,
        error: '0 点护栏拦截：复核后设置面板未能正常关闭'
      };
    }
    return { ok: true, cost: 0, actualModel, closed: true };
  }
  async function applyPaidSettings(target) {
    const out = { steps: [], cost: null, ok: false };
    const sel = await selectModelStrict(target.model || 'Veo 3.1 - Lite [Lower Priority]', { requireZeroCost: true });
    if (!sel.ok) {
      out.code = sel.code;
      out.cost = sel.cost ?? null;
      out.actualModel = sel.actualModel || '';
      out.options = sel.options || [];
      out.error = sel.error;
      out.failed = sel.error;
      return out;
    }
    out.steps.push({ want: '模型 ' + (target.model || 'Veo 3.1 - Lite [Lower Priority]'), result: '已选中' });
    const optText = t => (stripIcons(t) || clean(t?.textContent)).replace(/\s+/g, '');
    const toggleBtnOf = t => q('button.mat-button-toggle-button', t) || (t.matches?.('button') ? t : q('button', t)) || t;
    const isChecked = t => t.classList.contains('mat-button-toggle-checked')
      || t.classList.contains('selected')
      || t.classList.contains('active')
      || toggleBtnOf(t)?.getAttribute('aria-checked') === 'true'
      || toggleBtnOf(t)?.getAttribute('aria-pressed') === 'true'
      || toggleBtnOf(t)?.getAttribute('aria-selected') === 'true';
    const findInGroup = (groupAria, want) => {
      const p = settingsPanel();
      if (!p) return null;
      const grp = groupAria ? q(`flow-toggles[aria-label="${groupAria}"]`, p) : null;
      const scope = grp || p;
      const list = qa('mat-button-toggle', scope);
      const hit = list.find(t => optionMatches(t, want, optText));
      if (hit) return hit;
      const btns = qa('button[role="radio"], button[role="tab"], button', scope).filter(visible);
      return btns.find(b => optionMatches(b, want, optText)) || null;
    };
    let ok = true;
    const pickToggle = async (groupAria, want, optionalWhenDisabled = false) => {
      if (!want) return;
      if (!(await openSettings())) { out.steps.push({ want, result: '设置面板关闭了' }); ok = false; return; }
      let opt = await waitFor(() => findInGroup(groupAria, want), 2000, 150);
      if (!opt) {
        if (optionalWhenDisabled) { out.steps.push({ want, result: '当前模式已锁定跳过' }); return; }
        out.steps.push({ want, result: '没有这个选项' });
        ok = false;
        return;
      }
      const b = toggleBtnOf(opt);
      if (b && (b.disabled || b.getAttribute('aria-disabled') === 'true')) {
        if (optionalWhenDisabled) { out.steps.push({ want, result: '当前模式已锁定跳过' }); return; }
        out.steps.push({ want, result: '选项不可用' });
        ok = false;
        return;
      }
      if (!isChecked(opt)) {
        b.click();
        await waitFor(() => { opt = findInGroup(groupAria, want); return opt && isChecked(opt); }, 3000, 150);
      }
      const done = !!(opt && isChecked(opt));
      if (!done) ok = false;
      out.steps.push({ want, result: done ? '已选中' : '点击后未选中' });
    };
    await pickToggle('视频类型', target.footage || '帧');
    await pickToggle('宽高比', target.aspect || '9:16');
    const isIngredients = target.footage === '素材';
    if (target.duration) await pickToggle('视频时长', target.duration, isIngredients);
    await pickToggle('输出数量', target.count || 'x1');
    // Immediately verify model stayed Lower Priority AND cost === 0 after toggling UI options!
    const actualModel = currentModelText();
    let costInfo = readPanelCostZeroAware();
    if (!costInfo.found) { await sleep(300); costInfo = readPanelCostZeroAware(); }
    const closed = await closeSettingsPanel();
    out.closed = closed;
    out.actualModel = actualModel;
    out.cost = costInfo.cost;
    if (!isLowerPriorityModelText(actualModel) || !costInfo.found || costInfo.cost !== 0) {
      out.code = 'zero_cost_guard_abort';
      out.error = !isLowerPriorityModelText(actualModel)
        ? `0 点护栏拦截：设置参数后模型变为「${actualModel || '未知'}」`
        : `0 点护栏拦截：设置参数后消耗变为 ${costInfo.cost != null ? costInfo.cost : '无法读取'} 点`;
      out.failed = out.error;
      out.ok = false;
      return out;
    }
    if (ok && closed && (target.footage || '帧') === '帧') {
      const hasSlots = !!(await waitFor(() => frameSlots().length > 0, 2500, 150));
      if (!hasSlots) {
        ok = false;
        out.error = '已选「帧」模式，但页面未出现首尾帧槽位';
      }
    }
    out.summary = clean(settingsTrigger()?.textContent);
    out.ok = ok && closed;
    if (!out.ok) {
      out.failed = out.error || out.steps.filter(x => !/已选中|锁定跳过/.test(x.result)).map(x => `${x.want}：${x.result}`).join('；') || (closed ? '' : '面板没有关上');
    }
    return out;
  }
  async function probePaidModel() {
    dismissCookieConsent();
    if (onboardingDialog()) await dismissOnboarding().catch(() => {});
    if (changeLogDialog()) await closeChangeLog().catch(() => {});
    const kind = pageKind();
    if (kind === 'signedOut') {
      return { ok: true, signedIn: false, hasLowerPriority: false, zeroCostConfirmed: false, credits: null, email: '', kind };
    }
    if (kind === 'noAccess') {
      return { ok: false, signedIn: true, noAccess: true, hasLowerPriority: false, zeroCostConfirmed: false, credits: null, email: pageEmail(), kind, error: '该账号没有 Flow 使用权限' };
    }
    const email = pageEmail();
    let credits = null;
    try {
      const rc = await creditsRpc();
      if (rc && rc.credits != null) credits = rc.credits;
    } catch (_) {}
    const onProject = /\/project\//.test(location.pathname);
    if (!onProject) {
      const firstProjLink = qa('a[href*="/project/"]').find(a => /\/project\/[0-9a-f-]{8,}/i.test(a.getAttribute('href') || ''));
      const firstProjectUrl = firstProjLink ? firstProjLink.href : '';
      return { ok: true, signedIn: true, needsProject: true, firstProjectUrl, hasLowerPriority: null, zeroCostConfirmed: false, credits, email, kind };
    }
    try {
      const ag = await disableAgent();
      if (!ag.ok && !settingsTrigger()) {
        return { ok: false, signedIn: true, hasLowerPriority: false, zeroCostConfirmed: false, credits, email, projectTitle: readProjectTitle(), kind, error: '项目页未能退出 Agent 模式以打开设置面板' };
      }
      const sel = await selectModelStrict('Veo 3.1 - Lite [Lower Priority]', { requireZeroCost: false });
      if (!sel.ok) {
        if (sel.code === 'no_lower_priority') {
          return {
            ok: true,
            signedIn: true,
            hasLowerPriority: false,
            zeroCostConfirmed: false,
            credits,
            email,
            projectTitle: readProjectTitle(),
            options: sel.options || [],
            kind
          };
        }
        return {
          ok: false,
          signedIn: true,
          hasLowerPriority: false,
          zeroCostConfirmed: false,
          credits,
          email,
          projectTitle: readProjectTitle(),
          code: sel.code || '',
          error: sel.error || '探测付费模型失败',
          kind
        };
      }
      let cInfo = readPanelCostZeroAware();
      if (!cInfo.found) {
        await sleep(350);
        cInfo = readPanelCostZeroAware();
      }
      const zeroCostConfirmed = !!(cInfo.found && cInfo.cost === 0 && isLowerPriorityModelText(currentModelText()));
      return {
        ok: true,
        signedIn: true,
        hasLowerPriority: true,
        zeroCostConfirmed,
        cost: cInfo.cost,
        actualModel: currentModelText(),
        credits,
        email,
        projectTitle: readProjectTitle(),
        options: sel.options || [],
        kind
      };
    } finally {
      await closeSettingsPanel().catch(() => {});
    }
  }
  function readProjectTitle() {
    const inp = q('flow-navigation-header input.editable-text-input[aria-label="可编辑文本"]')
      || q('flow-navigation-header input.editable-text-input')
      || qa('flow-navigation-header input[type="text"], flow-navigation-header input:not([type])').find(visible)
      || null;
    if (inp) {
      const v = clean(inp.value || inp.getAttribute('value') || '');
      if (v) return v;
    }
    const el = q('flow-navigation-header .project-title, flow-navigation-header [data-testid="project-title"], flow-navigation-header .editable-text, flow-navigation-header h1, flow-navigation-header [aria-label="可编辑文本"]');
    if (el) {
      const t = clean(stripIcons(el) || el.textContent || '');
      if (t) return t;
    }
    return '';
  }
  async function renameProject(title) {
    const cleanTitle = clean(title || '').slice(0, 80);
    if (!cleanTitle) return { ok: false, title: '', actualTitle: readProjectTitle(), via: 'none', error: '项目名称为空' };
    const mkEvt = type => (typeof cloneInto === 'function' && W.Event)
      ? new W.Event(type, cloneInto({ bubbles: true, cancelable: true }, W))
      : new Event(type, { bubbles: true, cancelable: true });
    const mkInputEvt = data => {
      const init = { bubbles: true, cancelable: true, inputType: 'insertText', data };
      if (typeof cloneInto === 'function' && W.InputEvent) return new W.InputEvent('input', cloneInto(init, W));
      if (typeof InputEvent === 'function') return new InputEvent('input', init);
      return mkEvt('input');
    };
    const mkKey = type => {
      const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      return (typeof cloneInto === 'function' && W.KeyboardEvent)
        ? new W.KeyboardEvent(type, cloneInto(init, W))
        : new KeyboardEvent(type, init);
    };
    const commitInput = async inp => {
      if (!inp || !inp.isConnected) return { ok: false, actualTitle: readProjectTitle() };
      try { inp.focus(); } catch (_) {}
      await sleep(120);
      try { inp.select?.(); } catch (_) {}
      // Prefer execCommand('insertText') so Angular DefaultValueAccessor / FormControl marks the control dirty & fires save RPC.
      let usedExec = false;
      try {
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        usedExec = !!document.execCommand('insertText', false, cleanTitle);
      } catch (_) {}
      if (!usedExec || clean(inp.value || '') !== cleanTitle) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(inp, cleanTitle); else inp.value = cleanTitle;
        try { inp.dispatchEvent(mkInputEvt(cleanTitle)); } catch (_) {}
      }
      await sleep(180);
      try { inp.dispatchEvent(mkEvt('change')); } catch (_) {}
      try {
        inp.dispatchEvent(mkKey('keydown'));
        inp.dispatchEvent(mkKey('keypress'));
        inp.dispatchEvent(mkKey('keyup'));
      } catch (_) {}
      await sleep(220);
      const dlg = inp.closest?.('[role="dialog"], mat-dialog-container');
      if (dlg) {
        const confirmBtn = qa('button', dlg).filter(visible).find(b => /(保存|确定|確定|重命名|save|confirm|rename|ok)/i.test(label(b)) && !/(取消|cancel)/i.test(label(b)));
        if (confirmBtn) { confirmBtn.click(); await sleep(450); }
      } else {
        try { inp.dispatchEvent(mkEvt('blur')); inp.blur?.(); } catch (_) {}
        const outside = q('flow-navigation-header') || document.body;
        if (outside && outside !== inp) {
          try { dispatchConfirmClick(outside); } catch (_) {}
        }
      }
      // Wait for Flow backend save RPC to complete before reading back.
      await sleep(1200);
      const actualTitle = readProjectTitle() || clean(inp.isConnected ? (inp.value || '') : '');
      return { ok: clean(actualTitle) === cleanTitle, actualTitle };
    };
    const inlineInput = () => q('flow-navigation-header input.editable-text-input[aria-label="可编辑文本"]')
      || q('flow-navigation-header input.editable-text-input')
      || qa('flow-navigation-header input[type="text"], flow-navigation-header input:not([type])').find(visible)
      || null;
    let lastActualTitle = '';
    let lastVia = '';

    // Path 1 (Preferred): 更多项目选项 -> 重命名 (explicitly triggers Flow's Angular startEditing() state so backend RPC fires).
    const moreBtn = await waitFor(() => q('button[aria-label="更多项目选项"]')
      || qa('flow-navigation-header button').filter(visible).find(b => qa('mat-icon', b).some(m => clean(m.textContent) === 'more_vert')), 4000, 200);
    if (moreBtn) {
      moreBtn.click();
      const renameItem = await waitFor(() => qa('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item, .cdk-overlay-container button')
        .filter(visible)
        .find(i => /重命名|重新命名|rename/i.test(label(i))), 3000, 150);
      if (renameItem) {
        (q('button', renameItem) || renameItem).click();
        await sleep(350);
        const targetInp = await waitFor(() =>
          q('[role="dialog"] input, mat-dialog-container input')
          || inlineInput(), 3500, 150);
        if (targetInp) {
          const res = await commitInput(targetInp);
          await closeOverlays();
          const actualTitle = readProjectTitle() || res.actualTitle;
          const ok = clean(actualTitle) === cleanTitle;
          lastActualTitle = actualTitle;
          lastVia = 'menu';
          if (ok) return { ok: true, title: cleanTitle, actualTitle, via: 'menu' };
        }
      }
      await closeOverlays();
    }

    // Path 2 (Fallback): inline title input via dblclick + click + execCommand('insertText')
    const inp = await waitFor(inlineInput, 4000, 200);
    if (inp && visible(inp)) {
      try {
        dispatchConfirmClick(inp);
        inp.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      } catch (_) {}
      await sleep(250);
      const res = await commitInput(inp);
      lastActualTitle = res.actualTitle;
      lastVia = 'inline';
      if (res.ok) return { ok: true, title: cleanTitle, actualTitle: res.actualTitle, via: 'inline' };
    }
    const finalActual = readProjectTitle() || lastActualTitle;
    return {
      ok: clean(finalActual) === cleanTitle,
      title: cleanTitle,
      actualTitle: finalActual,
      via: lastVia || 'none',
      error: lastVia ? `项目重命名未生效（当前：${finalActual || '空'}）` : '未找到项目重命名控件'
    };
  }
  // Flow is shown in Chinese or English depending on the account. Options are matched by
  // their icon (same in every language), by number (8秒 / 8s), or by text aliases.
  const OPTION_ICONS = { '视频': ['videocam'], '图片': ['image'], '帧': ['crop_free'], '素材': ['chrome_extension'],
    '9:16': ['crop_9_16'], '16:9': ['crop_16_9'], '1:1': ['crop_square'], '4:3': ['crop_landscape'], '3:4': ['crop_portrait'] };
  const OPTION_TEXT = { '视频': ['视频', 'video', '影片', '動画', '動畫', '视讯', 'ビデオ'], '图片': ['图片', 'image', '圖片', '画像', '圖像', '图像'], '帧': ['帧', 'frames', 'frame', '影格', 'フレーム', '幀'], '素材': ['素材', 'ingredients', '原料', '材料'] };
  function optionMatches(t, want, optText) {
    const icon = clean(q('mat-icon', t)?.textContent);
    if (OPTION_ICONS[want]?.includes(icon)) return true;
    const text = optText(t).toLowerCase();
    const sec = want.match(/^(\d+)\s*秒$/);
    if (sec) { const m = text.match(/^(\d+)\s*[^\d\s]{0,10}$/); return !!m && m[1] === sec[1]; } // "8秒" / "8s" / "8 giây"…
    const res = want.match(/^(360|720|1080)p$/i);
    if (res) { return text === want.toLowerCase() || new RegExp('^' + res[1] + 'p(?:$|[^0-9])', 'i').test(text); }
    return (OPTION_TEXT[want] || [want]).some(a => text === a.replace(/\s+/g, '').toLowerCase());
  }
  async function openSettings() {
    if (settingsPanel()) return true;
    // A new project's editor can take a while to appear on a slow connection: wait for the settings button instead of failing at once.
    const t = settingsTrigger() || await waitFor(settingsTrigger, 25000, 400); if (!t) return false;
    t.click();
    if (await waitFor(settingsPanel, 4000, 150)) return true;
    t.click(); // the first click may have landed while the page was still starting
    return !!(await waitFor(settingsPanel, 5000, 150));
  }
  // 时长滑块（Omni 1.2 Flash）：滑块的值可能是档位序号或秒数；逐档设置，读面板上显示的秒数，对上为止。
  async function setDurationSlider(sec) {
    const s = q('input[type="range"]', settingsPanel()); if (!s) return { ok: false, error: '没有时长滑块' };
    const panelSec = () => {
      const txt = stripIcons(settingsPanel()) || clean(settingsPanel()?.textContent);
      const m = txt.match(/(?:时长|時長|duration|長さ|thời lượng|durée|duración|dauer)\D{0,16}(\d+)\s*(?:秒|s\b|sec|giây)/i);
      if (m) return Number(m[1]);
      const vt = clean(s.getAttribute('aria-valuetext') || '');
      const vm = vt.match(/^(\d+)\s*(?:秒|s\b|sec|giây)?$/i);
      return vm ? Number(vm[1]) : null;
    };
    const fire = type => {
      const ev = typeof cloneInto === 'function' && W.Event ? new W.Event(type, cloneInto({ bubbles: true }, W)) : new Event(type, { bubbles: true });
      s.dispatchEvent(ev);
    };
    const set = v => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(s, String(v)); else s.value = String(v);
      fire('input'); fire('change');
    };
    if (panelSec() === sec) return { ok: true };
    const minV = Number(s.min) || 0, maxV = Number(s.max) || 0, stepV = Math.max(1, Number(s.step) || 1);
    const seen = [];
    for (let v = minV, guard = 0; v <= maxV && guard < 32; v += stepV, guard++) {
      set(v); await sleep(250);
      const got = panelSec(); seen.push(got);
      if (got === sec) return { ok: true };
    }
    return { ok: false, error: `这个账号没有 ${sec} 秒（可选 ${seen.filter(x => x != null).join('/')} 秒；免费账号最长 10 秒）` };
  }
  async function applyOnce(target, out) {
    if (!(await openSettings())) { out.error = '设置面板没有打开（找到设置按钮：' + (settingsTrigger() ? '是' : '否') + '）'; return false; }
    const optText = t => (stripIcons(t) || clean(t?.textContent)).replace(/\s+/g, '');
    const toggleBtnOf = t => q('button.mat-button-toggle-button', t) || q('button', t) || t;
    const checked = t => t.classList.contains('mat-button-toggle-checked') || toggleBtnOf(t)?.getAttribute('aria-checked') === 'true' || toggleBtnOf(t)?.getAttribute('aria-pressed') === 'true';
    const find = want => qa('mat-button-toggle', settingsPanel() || document).find(t => optionMatches(t, want, optText));
    const ASPECT_VALS = new Set(['16:9', '4:3', '1:1', '3:4', '9:16']);
    async function setAspectControl(want) {
      const panel = settingsPanel();
      if (!panel) return { ok: false, error: '设置面板关闭了' };
      const mBtn = modelBtnOf();
      const nonToggle = el => el && visible(el) && el !== mBtn && !el.closest('mat-button-toggle') && !(mBtn && mBtn.contains(el));
      const directBtns = qa('button, [role="button"], [role="radio"], [role="tab"]', panel).filter(nonToggle);
      const directHit = directBtns.find(b => !b.classList.contains('aspect-ratio-menu-trigger') && b.getAttribute('aria-haspopup') !== 'menu' && optionMatches(b, want, optText));
      if (directHit) {
        const isSel = directHit.getAttribute('aria-checked') === 'true' || directHit.getAttribute('aria-pressed') === 'true' || directHit.getAttribute('aria-selected') === 'true' || directHit.classList.contains('selected') || directHit.classList.contains('active');
        if (!isSel) { directHit.click(); await sleep(350); }
        return { ok: true };
      }
      const explicitMenuTrig = q('flow-aspect-ratio-menu button.aspect-ratio-menu-trigger, flow-aspect-ratio-menu button', panel);
      const triggers = qa('button, [role="button"], [role="combobox"], mat-select', panel).filter(nonToggle);
      const hasCropIcon = el => !!q('flow-aspect-ratio-icon', el) || qa('mat-icon, .google-symbols, [class*="symbol"]', el).some(i => /^crop_/i.test(clean(i.textContent)));
      const hasAspectText = el => /\b(16:9|9:16|4:3|3:4|1:1|2:3|3:2|4:5|5:4|21:9|8:1|4:1|1:8|1:4)\b|(宽高比|纵横比|長寬比|aspect|ratio|比例)/i.test(clean(el.textContent || '') + ' ' + (el.getAttribute('aria-label') || ''));
      const trig = (explicitMenuTrig && visible(explicitMenuTrig) ? explicitMenuTrig : null) || triggers.find(hasCropIcon) || triggers.find(hasAspectText) || null;
      if (!trig) {
        const dump = triggers.map(el => `${el.localName}:${clean(el.textContent).slice(0, 24)}`).slice(0, 8);
        return { ok: false, error: `未找到比例控件（面板控件：${dump.join(' / ') || '无'}）` };
      }
      const wantIcons = OPTION_ICONS[want] || [];
      const ratioTokenRe = new RegExp('(?:^|[^0-9:])' + want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^0-9:])');
      const matchesWant = el => {
        if (!el) return false;
        if (qa('mat-icon, .google-symbols, [class*="symbol"]', el).some(i => wantIcons.includes(clean(i.textContent)))) return true;
        const lblNode = q('.aspect-ratio-menu-trigger-label, .item-text .label, span.label', el);
        if (lblNode && clean(lblNode.textContent) === want) return true;
        const combined = `${stripIcons(el) || clean(el.textContent)} ${el.getAttribute?.('aria-label') || ''}`;
        return ratioTokenRe.test(combined);
      };
      if (matchesWant(trig)) return { ok: true };
      trig.click();
      const items = await waitFor(() => {
        const l = qa('.cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="option"], .cdk-overlay-container flow-menu-item, .cdk-overlay-container mat-option')
          .filter(visible).filter(i => !panel.contains(i));
        return l.length ? l : null;
      }, 3000, 150) || [];
      const hit = items.find(matchesWant);
      if (!hit) {
        const avail = items.map(i => (stripIcons(i) || clean(i.textContent)).slice(0, 24)).filter(Boolean).slice(0, 14);
        escapeKey(); await sleep(250);
        return { ok: false, error: `比例菜单里没有 ${want}（可选：${avail.join('/') || '菜单未打开'}）` };
      }
      (q('button', hit) || hit).click();
      const done = !!(await waitFor(() => matchesWant(trig) || !visible(hit), 3000, 150));
      await sleep(250);
      return done ? { ok: true } : { ok: false, error: `点击比例 ${want} 后未生效` };
    }
    let ok = true;
    async function pick(want) {
      if (!(await openSettings())) { out.steps.push({ want, result: '设置面板关闭了' }); ok = false; return; }
      let opt = await waitFor(() => find(want), 2000, 150);
      const secs = String(want).match(/^(\d+)\s*秒$/);
      if (!opt && secs && q('input[type="range"]', settingsPanel())) { // Omni 1.2：时长是滑块不是按钮
        const r = await setDurationSlider(Number(secs[1]));
        out.steps.push({ want, result: r.ok ? '已选中' : r.error }); if (!r.ok) ok = false; return;
      }
      if (!opt && ASPECT_VALS.has(want)) { // 生图模式新版 UI：比例改为下拉框/独立按钮而非 mat-button-toggle
        const r = await setAspectControl(want);
        out.steps.push({ want, result: r.ok ? '已选中' : r.error }); if (!r.ok) ok = false; return;
      }
      if (!opt) { out.steps.push({ want, result: '没有这个选项', available: qa('mat-button-toggle', settingsPanel()).map(optText) }); ok = false; return; }
      if (!checked(opt)) {
        const b = toggleBtnOf(opt);
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') { out.steps.push({ want, result: '选项不可用' }); ok = false; return; }
        b.click();
        await waitFor(() => { opt = find(want); return opt && checked(opt); }, 3000, 150);
      }
      const done = !!(opt && checked(opt)); if (!done) ok = false;
      out.steps.push({ want, result: done ? '已选中' : '点击后未选中' });
    }
    if (target.mode) await pick(target.mode);
    // IMPORTANT: Switch model BEFORE footage / duration / resolution!
    // Switching to Omni 1.2 in Flow resets the input toggle back to "素材" (ingredients) and resets duration.
    if (target.model) {
      let wantModel = target.model;
      let done = modelMatchesStrict(currentModelText(), wantModel), tries = 0;
      while (!done && tries++ < 3) {
        if (!(await openSettings())) break;
        const btn = modelBtnOf(); if (!btn) { out.modelError = '没有模型下拉框'; break; }
        btn.click();
        const items = await waitFor(() => { const l = qa('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="option"], .cdk-overlay-container flow-menu-item').filter(visible).filter(i => !settingsPanel()?.contains(i)); return l.length ? l : null; }, 3000, 150) || [];
        const itemTitleLines = el => {
          const clone = el.cloneNode ? el.cloneNode(true) : null;
          if (clone) qa('mat-icon, .google-symbols, [class*="symbol"], flow-aspect-ratio-icon', clone).forEach(ic => ic.remove());
          const explicit = clone ? qa('.item-text .label, span.label, .mdc-list-item__primary-text, [class*="title"], [class*="model-name"]', clone).map(n => clean(n.textContent)).filter(Boolean) : [];
          const lines = String((clone && (clone.innerText || clone.textContent)) || el.innerText || el.textContent || '')
            .split(/\r?\n/)
            .map(s => clean(s).replace(/arrow_drop_down|keyboard_arrow_down|expand_more|check_circle|check/gi, '').trim())
            .filter(Boolean);
          const modelLines = lines.filter(l => /(omni|veo|banana)/i.test(l));
          return [...explicit, ...(modelLines.length ? [modelLines[0]] : []), ...(lines.length ? [lines[0]] : [])];
        };
        out.modelOptions = [...new Set(items.map(i => itemTitleLines(i)[0] || (stripIcons(i) || clean(i.textContent)).replace(/arrow_drop_down|check_circle|check/gi, '').trim()).filter(Boolean))].slice(0, 15);
        let item = items.find(i => itemTitleLines(i).some(line => modelMatchesStrict(line, wantModel)))
          || items.find(i => modelMatchesStrict(stripIcons(i) || i.textContent, wantModel));
        // Auto-migrate retired Omni 1.1 Flash -> Omni 1.2 Flash when Flow's live menu no longer lists Omni 1.1
        if (!item && /omni\s*1\.1/i.test(wantModel) && items.some(i => itemTitleLines(i).some(line => modelMatchesStrict(line, 'Omni 1.2 Flash')))) {
          wantModel = 'Omni 1.2 Flash';
          target.model = 'Omni 1.2 Flash';
          out.migratedModel = 'Omni 1.2 Flash';
          if (modelMatchesStrict(currentModelText(), wantModel)) {
            escapeKey(); await sleep(250);
            done = true; break;
          }
          item = items.find(i => itemTitleLines(i).some(line => modelMatchesStrict(line, wantModel)));
        }
        if (!item) { escapeKey(); await sleep(400); continue; }
        (q('button', item) || item).click();
        done = !!(await waitFor(() => modelMatchesStrict(currentModelText(), wantModel), 3000, 150));
        await sleep(250);
      }
      if (!done) ok = false;
      out.steps.push({ want: '模型 ' + target.model, result: done ? '已选中' : `未能选中（当前「${currentModelText()}」，菜单里有：${(out.modelOptions || []).join(' / ') || '没打开'}）` });
    }
    const isVeo = /^veo/i.test(clean(target.model || ''));
    // 2026-12-15: Veo 3.1 - Lite exposes 4 秒 / 6 秒 / 8 秒 toggles in 帧/文生 mode, while 素材 (Reference-to-Video) locks to 8 秒;
    // switch footage & aspect FIRST, then apply target.duration on Veo only if the toggle exists and is enabled.
    for (const want of [target.footage, target.aspect, isVeo ? '' : target.resolution]) if (want) await pick(want);
    const veoDurOpt = isVeo && target.duration ? find(target.duration) : null;
    const veoDurBtn = veoDurOpt ? toggleBtnOf(veoDurOpt) : null;
    const veoHasDurationToggle = !!(veoDurOpt && veoDurBtn && !veoDurBtn.disabled && veoDurBtn.getAttribute('aria-disabled') !== 'true');
    if (target.duration && (!isVeo || veoHasDurationToggle)) await pick(target.duration);
    else if (isVeo && target.duration) out.veoDurationLocked = true;
    if (target.count) await pick(target.count);
    if (target.imageResolution) {
      const imgResOpt = find(target.imageResolution);
      const imgResBtn = imgResOpt ? toggleBtnOf(imgResOpt) : null;
      if (imgResOpt && imgResBtn && !imgResBtn.disabled && imgResBtn.getAttribute('aria-disabled') !== 'true') {
        await pick(target.imageResolution);
        const verify2k = String(target.imageResolution).toUpperCase() === '2K' ? find('2K') : null;
        if (verify2k && checked(verify2k)) out.native2k = true;
      }
    }
    if (target.model && ok && !modelMatchesStrict(currentModelText(), target.model)) {
      ok = false;
      out.steps.push({ want: '模型复核 ' + target.model, result: `设置其他参数后模型变为「${currentModelText()}」` });
    }
    const c = readPanelCost();
    if (c != null) out.cost = c;
    return ok;
  }
  // Agent mode ("Agent" chip in the prompt box) swaps in a different settings panel without
  // video / frames / duration. Turn it off before setting parameters (as Flow-Automation does).
  async function disableAgent() {
    try { localStorage.setItem('flow-agent-centric-layout-opted-out', 'true'); } catch (_) {}
    const chip = () => q('flow-agent-mode-switch, flow-agent-mode-toggle-chip')
      || qa('button').filter(visible).find(b => /^(\s*(smart_toy|bot|auto_awesome)\s*)?(agent|智能体|エージェント)\s*$/i.test(clean(b.textContent))
        || /(flow\s*)?(agent|智能体|エージェント)/i.test(b.getAttribute('aria-label') || ''));
    const panel = () => q('flow-agent-panel');
    const panelVisible = () => { const p = panel(); return !!(p && visible(p)); };
    const agentPrompt = () => q('flow-creative-agent-prompt-box');
    const agentPromptVisible = () => { const ap = agentPrompt(); return !!(ap && visible(ap)); };
    const trigVisible = () => { const t = settingsTrigger(); return !!(t && visible(t)); };
    const chipOn = () => {
      const c = chip();
      if (!c) return false;
      const b = q('button', c) || c;
      const icon = clean(q('mat-icon', b)?.textContent);
      if (icon === 'spark_off') return false;
      return c.classList.contains('checked') || b.classList.contains('checked') || b.classList.contains('agent-mode-chip-checked')
        || b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true'
        || b.getAttribute('aria-selected') === 'true' || b.getAttribute('data-state') === 'on' || icon === 'spark';
    };
    const on = () => chipOn() || agentPromptVisible();
    const isCleanlyOff = () => !on() && !panelVisible() && trigVisible();
    const sendShiftA = () => {
      try { if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur(); } catch (_) {}
      try {
        const init = { key: 'A', code: 'KeyA', shiftKey: true, bubbles: true, cancelable: true };
        const ev = typeof cloneInto === 'function' && W.KeyboardEvent ? new W.KeyboardEvent('keydown', cloneInto(init, W)) : (typeof KeyboardEvent === 'function' ? new KeyboardEvent('keydown', init) : null);
        const target = (document.body && typeof document.body.dispatchEvent === 'function') ? document.body : (typeof document.dispatchEvent === 'function' ? document : null);
        if (ev && target) target.dispatchEvent(ev);
      } catch (_) {}
    };
    // A new project opens with "智能体" (Agent) ON and the page still loading: wait until the prompt box and either the
    // Agent chip/panel or the real settings trigger is really there before deciding.
    await waitFor(() => editor() && (chip() || panel() || agentPrompt() || q('button.settings-trigger-button')) && !/正\s*在\s*加\s*载/.test(document.body.innerText || ''), 40000, 400);
    if (!chip() && !agentPrompt()) await waitFor(() => chip() || agentPrompt(), 2500, 200);
    const out = { present: !!(chip() || agentPrompt() || panel()), wasOn: on() || panelVisible() };
    const turnOffPass = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (panelVisible()) {
          const p = panel();
          const close = qa('button', p).filter(visible).find(b =>
            qa('mat-icon', b).some(m => /^(close|arrow_back|left_panel_close|right_panel_close)$/.test(clean(m.textContent)))
            || /(close|关闭|關閉|收起|manual|手动)/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('mattooltip') || '')));
          if (close) { close.click(); await sleep(500); out.closedPanel = true; }
        }
        if (!chip() && (panel() || agentPrompt())) await waitFor(chip, 1500, 150);
        if (chip() || agentPrompt()) out.present = true;
        if (chipOn()) {
          out.wasOn = true;
          const c = chip();
          (q('button', c) || c).click();
          out.off = !!(await waitFor(() => !on(), 3500, 150));
          await closeOverlays();
        } else if (agentPromptVisible()) {
          out.wasOn = true;
          const c = chip();
          if (c) { (q('button', c) || c).click(); await waitFor(() => !agentPromptVisible(), 2500, 150); }
        }
        if ((on() || panelVisible()) && attempt >= 1) {
          out.usedShiftA = true;
          sendShiftA();
          await waitFor(() => !on() && !panelVisible(), 2500, 150);
        }
        await sleep(300);
        if (!on() && !panelVisible()) break;
      }
    };
    await turnOffPass();
    if (out.wasOn) await waitFor(trigVisible, 10000, 300); // the normal settings button comes back once Agent is off
    // Anti-Angular async hydration bounce-back check after 800ms.
    await new Promise(r => setTimeout(r, 800));
    if (on() || panelVisible() || !isCleanlyOff()) {
      if (on() || panelVisible()) {
        out.rebounded = true;
        out.wasOn = true;
        await turnOffPass();
        await waitFor(isCleanlyOff, 5000, 200);
      }
    }
    out.off = !on();
    out.panelHidden = !panelVisible();
    out.settingsVisible = trigVisible();
    out.ok = isCleanlyOff();
    return out;
  }
  async function applySettings(target) {
    const out = { steps: [], cost: null, ok: false };
    let ok = await applyOnce(target, out);
    if (!ok) { // one clean retry: close everything and set again
      out.firstTry = out.steps.filter(x => !/已选中|已经是/.test(x.result)); out.steps = [];
      await closeOverlays(); await sleep(600);
      ok = await applyOnce(target, out);
    }
    // What matters is that the settings panel is gone; other small overlays (tooltips, notices)
    // may stay. If it is still open, toggle it with its own button, then press Escape.
    const panelOpen = () => { const p = settingsPanel(); return !!p && visible(p); };
    await closeOverlays();
    for (let i = 0; i < 3 && panelOpen(); i++) {
      if (i % 2 === 0) settingsTrigger()?.click(); else await closeOverlays();
      await sleep(500);
    }
    out.closed = !panelOpen();
    if (ok && out.closed && target.footage === '帧') {
      let hasSlots = !!(await waitFor(() => frameSlots().length > 0, 2500, 150));
      if (!hasSlots) {
        await applyOnce({ footage: '帧' }, out);
        await closeOverlays();
        hasSlots = !!(await waitFor(() => frameSlots().length > 0, 2500, 150));
      }
      if (!hasSlots) {
        ok = false;
        out.error = '已选「帧」模式，但页面未出现首尾帧槽位（可能被切换模型重置回素材模式）';
      }
    }
    out.summary = clean(settingsTrigger()?.textContent);
    out.ok = ok && out.closed;
    if (!out.ok) out.failed = out.error || out.steps.filter(x => !/已选中|已经是/.test(x.result)).map(x => `${x.want}：${x.result}${x.available ? '（可选：' + x.available.join('/') + '）' : ''}`).join('；') || (out.closed ? '' : '面板没有关上');
    return out;
  }

  // ---- First & End frame / Multi-reference (图1..图4): upload through Flow's own picker, then select that asset. ----
  const frameSlots = () => {
    const direct = qa('flow-ingredient-bar .frame-trigger, flow-prompt-box .frame-trigger, [class*="frame-trigger"]');
    if (direct.length) return direct;
    return qa('flow-ingredient-bar button, flow-prompt-box button').filter(visible).filter(b => /(起始帧|首帧|开始帧|结束帧|尾帧|開始|終了|first\s*frame|start\s*frame|last\s*frame|end\s*frame)/i.test(label(b)));
  };
  const startSlot = () => frameSlots().find(t => !/(结束|結束|終了|\bend\b)/i.test(label(t))) || frameSlots()[0] || null;
  const endSlot = () => frameSlots().find(t => /(结束|結束|終了|\bend\b)/i.test(label(t))) || frameSlots()[1] || null;
  // "素材" (ingredients) mode has no start/end slots: pictures go into the prompt box through its "＋" button and show as chips.
  // IMPORTANT:
  //  1) Once 图1 is attached, <flow-ingredient-chip class="reference-ingredient-chip"> renders a <button class="chip-container" aria-label="素材">
  //     BEFORE the "＋" add button in DOM order! Never match an already-attached reference-ingredient-chip or any button containing media.
  //  2) Flow 2026-12-15 ALSO wraps "帧" (frames) mode slot thumbnails inside `.frame-trigger > flow-image-ingredient-chip > button.chip-container > img`:
  //     ALWAYS exclude `.frame-trigger` descendants so frame-mode slots are never mistaken for ingredients-mode chips!
  const ingredientImages = () => qa('flow-prompt-box flow-ingredient-chip img, flow-prompt-box [class*="reference-ingredient-chip"] img, flow-prompt-box .chip-container img, flow-prompt-box [class*="ingredient-chip"] img')
    .filter(img => !img.closest('.frame-trigger'));
  const ingredientImage = () => ingredientImages()[0] || null;
  const isAttachedChipBtn = b => {
    if (!b) return false;
    if (b.classList.contains('chip-container') || b.closest('.chip-container, flow-ingredient-chip, flow-video-ingredient-chip, flow-image-ingredient-chip, [class*="ingredient-chip"]')) return true;
    if (q('img, video, canvas', b)) return true;
    const l = clean(label(b));
    if (/^(素材|图片素材|视频素材|原料|ingredient|reference)$/i.test(l)) return true;
    return false;
  };
  const isNonAddPromptBtn = b => {
    if (!b || !visible(b) || isAttachedChipBtn(b) || isForbiddenClickText(b)) return true;
    if (b.closest('flow-agent-mode-switch, flow-agent-mode-toggle-chip, flow-generate-icon-button, .submit-controls, .frame-trigger')) return true;
    if (b.classList.contains('settings-trigger-button') || b.classList.contains('generate-icon-button')) return true;
    const icons = qa('mat-icon, .google-symbols, [class*="symbol"]', b).map(i => clean(i.textContent));
    if (icons.some(ic => /^(arrow_forward|arrow_upward|send|close|clear|cancel|delete|smart_toy|bot|auto_awesome|spark|spark_off|swap_horiz|tune|settings|more_vert|expand_content|open_in_full)$/.test(ic))) return true;
    const meta = `${label(b)} ${b.getAttribute('mattooltip') || ''} ${b.getAttribute('title') || ''}`;
    if (/(清除提示|清空提示|清除输入|清除內容|清除内容|clear\s*prompt|reset\s*prompt|开始生成|生成|generate)/i.test(meta)) return true;
    return false;
  };
  function addButtons() {
    const root = q('flow-prompt-box');
    if (!root) return [];
    const all = qa('button, [role="button"]', root).filter(b => !isNonAddPromptBtn(b));
    const metaOf = b => `${label(b)} ${b.getAttribute('mattooltip') || ''} ${b.getAttribute('title') || ''}`;
    const hasAddIcon = b => qa('mat-icon, .google-symbols, [class*="symbol"]', b).some(i => /^(add|add_2|add_circle|add_photo_alternate|add_box|library_add)$/.test(clean(i.textContent)));
    const tiers = [
      all.filter(b => /(添加素材|新增素材|加入素材|add\s*ingredient|add\s*reference|add\s*media)/i.test(metaOf(b))),
      all.filter(b => hasAddIcon(b)),
      all.filter(b => b.closest('flow-add-menu') || b.classList.contains('empty-chip') || b.classList.contains('add-menu-trigger') || b.classList.contains('add-ingredient-button')),
      all.filter(b => /(添加|新增|加入|\badd\b)/i.test(metaOf(b)) && !isAttachedChipBtn(b))
    ];
    const seen = new Set(), out = [];
    for (const list of tiers) for (const b of list) if (!seen.has(b)) { seen.add(b); out.push(b); }
    return out;
  }
  const addButton = () => addButtons()[0] || null;
  const ingredientMode = () => !frameSlots().length && (!!addButton() || ingredientImages().length > 0);
  const slotImage = () => { if (ingredientMode() || (!frameSlots().length && ingredientImage())) return ingredientImage(); const s = startSlot(); return s ? q('img', s) : null; };
  const endSlotImage = () => { if (ingredientMode() || (!frameSlots().length && ingredientImages().length)) return ingredientImages()[1] || null; const s = endSlot(); return s ? q('img', s) : null; };
  const slotImagesCount = () => {
    if (ingredientMode() || (!frameSlots().length && ingredientImages().length)) return ingredientImages().length;
    return [slotImage(), endSlotImage()].filter(Boolean).length;
  };
  const VISUAL_SIG_SIDE = 16;
  const VISUAL_MAX_MAE = 22;

  function extractCanvasRgbSig(source, sw, sh) {
    if (!source || !(sw > 0 && sh > 0) || typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const drawCrop = (sx, sy, cw, ch) => {
      const c = document.createElement('canvas');
      c.width = VISUAL_SIG_SIDE;
      c.height = VISUAL_SIG_SIDE;
      const ctx = c.getContext && c.getContext('2d', { willReadFrequently: true });
      if (!ctx || typeof ctx.drawImage !== 'function' || typeof ctx.getImageData !== 'function') return null;
      ctx.drawImage(source, sx, sy, cw, ch, 0, 0, VISUAL_SIG_SIDE, VISUAL_SIG_SIDE);
      const raw = ctx.getImageData(0, 0, VISUAL_SIG_SIDE, VISUAL_SIG_SIDE)?.data;
      if (!raw || raw.length < VISUAL_SIG_SIDE * VISUAL_SIG_SIDE * 4) return null;
      const rgb = new Uint8Array(VISUAL_SIG_SIDE * VISUAL_SIG_SIDE * 3);
      for (let i = 0, j = 0; i < raw.length; i += 4, j += 3) {
        const a = raw[i + 3] / 255;
        rgb[j] = Math.round(raw[i] * a + 255 * (1 - a));
        rgb[j + 1] = Math.round(raw[i + 1] * a + 255 * (1 - a));
        rgb[j + 2] = Math.round(raw[i + 2] * a + 255 * (1 - a));
      }
      return rgb;
    };
    try {
      const full = drawCrop(0, 0, sw, sh);
      if (!full) return null;
      const m = Math.min(sw, sh);
      const sq = drawCrop(Math.floor((sw - m) / 2), Math.floor((sh - m) / 2), m, m) || full;
      const im = Math.max(1, Math.floor(m * 0.72));
      const inner = drawCrop(Math.floor((sw - im) / 2), Math.floor((sh - im) / 2), im, im) || sq;
      return { full, sq, inner, w: sw, h: sh };
    } catch (_) {
      return null;
    }
  }

  async function decodeBlobVisualSig(blob) {
    if (!blob) return null;
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(blob);
        const sig = extractCanvasRgbSig(bmp, bmp.width, bmp.height);
        try { bmp.close?.(); } catch (_) {}
        if (sig) return sig;
      } catch (_) {}
    }
    if (typeof Image === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const u = URL.createObjectURL(blob);
      try {
        const im = await new Promise((res, rej) => {
          const el = new Image();
          el.onload = () => res(el);
          el.onerror = rej;
          el.src = u;
        });
        return extractCanvasRgbSig(im, im.naturalWidth || im.width, im.naturalHeight || im.height);
      } catch (_) {
        return null;
      } finally {
        try { URL.revokeObjectURL(u); } catch (_) {}
      }
    }
    return null;
  }

  async function computeBytesVisualSig(bytes, type) {
    try {
      if (!bytes || !bytes.byteLength || typeof Blob !== 'function') return null;
      return await decodeBlobVisualSig(new Blob([bytes], { type: type || 'image/png' }));
    } catch (_) {
      return null;
    }
  }

  async function computeImgVisualSig(imgEl) {
    if (!imgEl) return null;
    await waitWall(() => (imgEl.complete && imgEl.naturalWidth > 0) || !!(imgEl.currentSrc || imgEl.getAttribute?.('src')), 2200, 120);
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      const direct = extractCanvasRgbSig(imgEl, imgEl.naturalWidth, imgEl.naturalHeight);
      if (direct) return direct;
    }
    const rawSrc = String(imgEl.currentSrc || imgEl.src || imgEl.getAttribute?.('src') || '').trim();
    if (!rawSrc) return null;
    for (const fn of [
      () => fetch(rawSrc, { method: 'GET', credentials: 'include' }),
      () => fetch(rawSrc, { method: 'GET', credentials: 'omit' }),
      () => W.fetch(rawSrc, typeof cloneInto === 'function' ? cloneInto({ method: 'GET', credentials: 'include' }, W) : { method: 'GET', credentials: 'include' })
    ]) {
      try {
        const resp = await fn();
        if (resp && resp.ok) {
          const blob = await resp.blob();
          const sig = await decodeBlobVisualSig(blob);
          if (sig) return sig;
        }
      } catch (_) {}
    }
    return null;
  }

  function rgbMae(a, b) {
    if (!a || !b || a.length !== b.length || !a.length) return Infinity;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
  }

  function visualSigDistance(want, got) {
    if (!want || !got) return null;
    return Math.min(
      rgbMae(want.full, got.full),
      rgbMae(want.sq, got.full),
      rgbMae(want.full, got.sq),
      rgbMae(want.sq, got.sq),
      rgbMae(want.inner, got.inner)
    );
  }

  function pageFile(bytes, name, type) { return new W.File(cloneInto([bytes], W), name, cloneInto({ type }, W)); }
  const dispatchConfirmClick = btn => {
    const r = btn.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const mInit = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 };
    const pInit = { ...mInit, pointerType: 'mouse', isPrimary: true };
    const mkInit = obj => (typeof cloneInto === 'function' ? cloneInto(obj, W) : obj);
    const ME = W.MouseEvent || MouseEvent;
    const PE = W.PointerEvent || (typeof PointerEvent === 'function' ? PointerEvent : ME);
    for (const [t, Ctor, init] of [
      ['pointerdown', PE, pInit],
      ['mousedown', ME, mInit],
      ['pointerup', PE, pInit],
      ['mouseup', ME, mInit]
    ]) {
      try { btn.dispatchEvent(new Ctor(t, mkInit(init))); } catch (_) {}
    }
    try { btn.click(); } catch (_) {}
  };
  const PROMO_RE = /Try Nano Banana|试试\s*Nano\s*Banana|試試\s*Nano\s*Banana|新功能|What['’]s new|Introducing\s+/i;
  const PROMO_CLOSE_BTN_RE = /(关闭横幅|關閉橫幅|关闭通知|關閉通知|close\s*banner|dismiss\s*banner|close\s*notification|dismiss\s*notification)/i;
  function dismissPromoDialogs() {
    let closed = false;
    const containers = qa('[role="dialog"], [role="alertdialog"], [aria-modal="true"], mat-dialog-container, .mat-mdc-dialog-container, .cdk-overlay-pane, flow-promo-banner, [class*="promo"], [class*="banner"]')
      .filter(visible);
    for (const box of containers) {
      if (box.matches(MENU) || q(MENU, box) || q('flow-prompt-box-settings, flow-add-menu-asset-list', box)) continue;
      const txt = clean(box.innerText || '');
      if (!PROMO_RE.test(txt)) continue;
      const closeBtn = qa('button, [role="button"]', box).filter(visible).find(b => {
        if (isForbiddenClickText(b)) return false;
        const lbl = label(b);
        const icon = clean(q('mat-icon', b)?.textContent);
        return icon === 'close' || /^(close|关闭|關閉|dismiss|跳过|跳過|got it|我知道了|×)$/i.test(lbl) || /\bclose\b|关闭|關閉/i.test(lbl);
      });
      if (closeBtn && !isForbiddenClickText(closeBtn)) {
        try { closeBtn.click(); closed = true; } catch (_) {}
      }
    }
    for (const b of qa('button, [role="button"]').filter(visible)) {
      if (b.closest('flow-prompt-box, flow-add-menu-popover-content, flow-mobile-add-menu, flow-prompt-box-settings')) continue;
      if (isForbiddenClickText(b)) continue;
      const lbl = label(b);
      const aria = clean(b.getAttribute('aria-label') || '');
      if (PROMO_CLOSE_BTN_RE.test(lbl) || PROMO_CLOSE_BTN_RE.test(aria)) {
        try { b.click(); closed = true; } catch (_) {}
      }
    }
    if (!closed && PROMO_RE.test(document.body?.innerText || '')) {
      for (const b of qa('button').filter(visible)) {
        if (b.closest('flow-prompt-box, flow-add-menu-popover-content, flow-mobile-add-menu, flow-prompt-box-settings')) continue;
        if (isForbiddenClickText(b)) continue;
        const icon = clean(q('mat-icon', b)?.textContent);
        const lbl = label(b);
        if (icon !== 'close' && !/^(close|关闭|關閉|×)$/i.test(lbl)) continue;
        const host = b.closest('div, section, aside, [role="region"], [role="alert"], [role="status"]') || b.parentElement;
        if (host && PROMO_RE.test(clean(host.innerText || ''))) {
          try { b.click(); closed = true; } catch (_) {}
        }
      }
    }
    return closed;
  }
  const dismissCookieConsent = () => {
    dismissPromoDialogs();
    const btns = qa('button').filter(visible).filter(b => !isForbiddenClickText(b) && /^(OK,\s*got\s*it|Got\s*it|我知道了|同意|Accept(?:\s*all)?|I\s*agree|Agree|OK)$/i.test(clean(b.textContent || '')));
    for (const b of btns) {
      if (isForbiddenClickText(b)) continue;
      if (b.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"], .cookie-notice, mat-dialog-container, div[class*="cookie"]') || /flow\.google\.com uses cookies/i.test(document.body?.innerText || '')) {
        try { b.click(); } catch (_) {}
      }
    }
  };
  async function openSlotPicker(ing, targetSlotFn) {
    dismissCookieConsent();
    if (menuPane()) return { picker: menuPane(), trigger: null };
    const cands = ing ? addButtons() : [q('button.empty-chip', targetSlotFn()) || q('button', targetSlotFn())].filter(Boolean);
    let lastBtn = cands[0] || null;
    for (const btn of cands) {
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
      lastBtn = btn;
      btn.click();
      let p = await waitFor(menuPane, 2800, 150);
      if (p) return { picker: p, trigger: btn };
      // Retry click once in case Escape detached CDK overlay while trigger's internal open state remained true
      await sleep(220);
      btn.click();
      p = await waitFor(menuPane, 3200, 150);
      if (p) return { picker: p, trigger: btn };
      // Final fallback: pointerdown/mousedown sequence for triggers bound to pointer events or covered by mat-mdc-button-touch-target
      dispatchConfirmClick(q('.mat-mdc-button-touch-target', btn) || btn);
      p = await waitFor(menuPane, 2400, 150);
      if (p) return { picker: p, trigger: btn };
    }
    return { picker: null, trigger: lastBtn };
  }
  async function attachFrame(bytes, name, type, slotOrEnd = 0, wantFootage = '') {
    dismissCookieConsent();
    const slotIdx = typeof slotOrEnd === 'number' ? slotOrEnd : (slotOrEnd ? 1 : 0);
    const frameLabel = `图${slotIdx + 1}`;
    if (wantFootage === '帧' && !frameSlots().length) {
      await waitFor(() => frameSlots().length > 0, 2000, 150);
    }
    // Never silently degrade "帧" mode into "素材" (ingredients) mode!
    const ing = wantFootage === '帧' ? false : (wantFootage === '素材' ? true : ingredientMode());
    const ingBeforeCount = ing ? ingredientImages().length : 0;
    const targetSlot = () => (slotIdx === 0 ? startSlot() : slotIdx === 1 ? endSlot() : null);
    const targetImage = () => {
      if (ing) {
        const list = ingredientImages();
        return list.length > ingBeforeCount ? (list[slotIdx] || list[list.length - 1]) : null;
      }
      return slotIdx === 0 ? slotImage() : slotIdx === 1 ? endSlotImage() : null;
    };
    const out = { name, slotIdx, steps: [] };
    const stem = name.replace(/\.[^.]+$/, '');
    if (!ing && slotIdx >= 2) { out.error = `3～4 张图片需使用「素材」模式（当前页面处于帧模式，无法放入${frameLabel}）`; return out; }
    if (!ing && !targetSlot()) { out.error = `没有${frameLabel}槽位（请确认是 视频·帧 模式，或改用 素材 模式）`; return out; }
    if (ing ? ingBeforeCount > slotIdx : !!targetImage()) {
      out.error = ing ? `提示框里已有残留素材图片（已有 ${ingBeforeCount} 张），为避免用错图已停止` : `${frameLabel}槽位已有图片，为避免用错图已停止`;
      return out;
    }
    out.mode = ing ? 'ingredients' : 'frames';
    const cands = ing ? addButtons() : [q('button.empty-chip', targetSlot()) || q('button', targetSlot())].filter(Boolean);
    const chip0 = cands[0] || null;
    if (!chip0) { out.error = ing && slotIdx >= 1 ? `Flow 已达当前模型参考图上限或未找到添加按钮（已放 ${ingBeforeCount} 张，找不到${frameLabel}添加按钮）` : `找不到${frameLabel}上传按钮`; return out; }
    if (cands.every(b => b.disabled || b.getAttribute('aria-disabled') === 'true')) {
      out.error = `Flow 当前模型参考图已达上限（已放 ${ingBeforeCount} 张，无法添加${frameLabel}）`;
      return out;
    }
    const customTags = () => new Set(qa('*').filter(e => e.localName.includes('-') && visible(e)).map(e => e.localName));
    const tagsBefore = customTags();
    const opened = await openSlotPicker(ing, targetSlot);
    const picker = opened.picker, chip = opened.trigger || chip0;
    if (!picker) {
      // What opened instead (Flow changes its page): new elements, where the upload button lives, and all prompt-box buttons.
      const chain = el => { const c = []; for (let e = el, k = 0; e && k < 9; e = e.parentElement, k++) c.push(e.localName + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')); return c.join('<'); };
      const diag = { mode: out.mode, newTags: [...customTags()].filter(t => !tagsBefore.has(t)).slice(0, 20),
        upload: qa('mat-icon').filter(i => /upload/.test(clean(i.textContent)) && visible(i)).map(chain).slice(0, 2),
        chip: (chip.getAttribute('aria-label') || '') + ' ' + chip.outerHTML.slice(0, 140),
        promptBtns: qa('flow-prompt-box button').filter(visible).map(b => `${b.parentElement?.localName || ''}:${clean(b.textContent || '')}|${b.getAttribute('aria-label') || ''}${q('img', b) ? '[img]' : ''}`).slice(0, 10),
        overlays: overlays().length };
      out.error = `${frameLabel}选择框没有打开｜` + JSON.stringify(diag);
      await closeOverlays();
      return out;
    }
    out.steps.push(`已打开${frameLabel}选择框`);
    const wantSig = await computeBytesVisualSig(bytes, type);
    // What the asset list shows before our upload: the new tile is the one not in this set.
    // Prefer role="option" / button.asset-item so each asset is counted once (2026-12-04 Flow wraps button.asset-item inside div.asset-item-container).
    const assetItems = (root = document) => {
      const opts = qa('flow-add-menu-asset-list [role="option"], flow-add-menu-asset-list button.asset-item', root);
      return opts.length ? opts : qa('flow-add-menu-asset-list .cdk-virtual-scroll-content-wrapper > div', root);
    };
    const itemKey = el => {
      const textKey = stripIcons(el) || clean(el.textContent || label(el) || '');
      const imgs = qa('img', el).map(i => i.getAttribute('src') || '').filter(Boolean).join('|');
      const attrs = ['data-asset-id', 'data-media-id', 'data-tile-id', 'data-id', 'id', 'aria-label']
        .map(k => el.getAttribute?.(k) || '')
        .filter(Boolean)
        .join('|');
      const bg = (() => {
        try {
          return qa('[style*="url("]', el).map(n => n.getAttribute('style') || '').join('|');
        } catch (_) { return ''; }
      })();
      return `${textKey}||${imgs}||${attrs}||${bg}`;
    };
    // 2026-12 Flow switched the asset picker list to text/icon rows (no inline <img>; preview <img> only appears in the right detail pane).
    const isReadyItem = el => {
      if (!el || !visible(el)) return false;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-busy') === 'true') return false;
      if (q('mat-spinner, mat-progress-spinner, [role="progressbar"], [class*="spinner"], [class*="uploading"], [class*="loading"]', el)) return false;
      if (qa('mat-icon, .google-symbols', el).some(ic => /^(hourglass|hourglass_empty|hourglass_top|sync|autorenew|cloud_upload|pending)$/i.test(clean(ic.textContent)))) return false;
      const img = q('img', el);
      if (img) return img.complete && img.naturalWidth > 0;
      const txt = clean(stripIcons(el) || el.textContent || label(el) || '');
      return txt.length > 0 && !/(正在上传|上传中|正在加载|加载中|处理中|uploading|loading|processing|\d+\s*%)/i.test(txt);
    };
    const pickerLoading = (root = picker) => {
      if (!root) return false;
      if (q('mat-spinner, mat-progress-spinner, [role="progressbar"], [aria-busy="true"], [class*="spinner"], [class*="skeleton"], [class*="loading"]', root)) return true;
      return /(正在加载|加载中|載入中|loading)/i.test(clean(root.textContent || ''));
    };
    const pickerExplicitEmpty = (root = picker) => {
      if (!root) return false;
      return /(没有媒体|暂无|无内容|没有任何|没有找到|还没有|尚無|沒有媒體|空空如也|no\s*(media|assets|items|results|uploads|content)|nothing\s*here|\bempty\b)/i.test(clean(root.textContent || ''));
    };
    // Wait until the existing project/library asset list has truly finished loading!
    // CRITICAL: Never break early on cur === '' === prev after 600ms while Flow's initial asset-list RPC is still in flight;
    // otherwise before is recorded empty and pre-existing project images that finish rendering 300ms later get mistaken for our upload!
    const snap = () => {
      const pNow = menuPane() || picker;
      return assetItems(pNow).map(el => `${isReadyItem(el) ? '1' : '0'}:${itemKey(el)}`).join('\n');
    };
    let prev = null;
    let emptySettledTicks = 0;
    let nonEmptyStableTicks = 0;
    for (let i = 0; i < 12; i++) {
      await sleep(300);
      const pNow = menuPane() || picker;
      const loadingNow = pickerLoading(pNow);
      const allNow = assetItems(pNow);
      const cur = snap();
      if (loadingNow) {
        prev = null;
        emptySettledTicks = 0;
        nonEmptyStableTicks = 0;
        continue;
      }
      if (allNow.length === 0) {
        if (pickerExplicitEmpty(pNow)) break;
        emptySettledTicks++;
        // Require >= 1.8s (6 ticks) of quiet empty state with zero spinners before concluding the project truly has 0 existing assets.
        if (emptySettledTicks >= 6) break;
        continue;
      }
      if (cur === prev && allNow.every(isReadyItem)) {
        nonEmptyStableTicks++;
        if (nonEmptyStableTicks >= 1) break;
      } else {
        nonEmptyStableTicks = 0;
      }
      prev = cur;
    }
    const itemTitleOnly = el => clean(q('.asset-title', el)?.textContent || stripIcons(el) || '').toLowerCase();
    const pBefore = menuPane() || picker;
    const beforeNodes = assetItems(pBefore);
    const beforeEls = new WeakSet(beforeNodes);
    // Record keys AND pure titles of ALL pre-existing rows (even ones whose virtual-scroll thumbnail <img> has not lazy-loaded yet!)
    // so an old asset whose <div class="asset-thumbnail"> later inserts an <img> never flips into "fresh" mid-upload.
    const before = new Set(beforeNodes.map(itemKey));
    const beforeReady = new Set(beforeNodes.filter(isReadyItem).map(itemKey));
    const beforeTitles = new Set(beforeNodes.map(itemTitleOnly).filter(Boolean));
    const countBefore = beforeNodes.length;
    out.assetsBefore = before.size;
    // Intercept <input type=file> inside the isolated Xray sandbox via capture-phase click + MutationObserver fallback
    // so Main-World HTMLInputElement.prototype remains 100% native.
    let caught = null;
    const isFileInput = el => !!el && (el.localName === 'input' || el.tagName === 'INPUT') && el.type === 'file';
    const existingFileInputs = new WeakSet(qa('input[type="file"]'));
    const findNewFileInput = () => qa('input[type="file"]').find(el => !existingFileInputs.has(el)) || null;
    const onCapClick = e => {
      try {
        const path0 = typeof e?.composedPath === 'function' ? e.composedPath()[0] : null;
        const hit = isFileInput(path0) ? path0 : (isFileInput(e?.target) ? e.target : null);
        if (hit) {
          caught = hit;
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      } catch (_) {}
    };
    const clickTarget = typeof window.addEventListener === 'function' ? window : document;
    clickTarget.addEventListener?.('click', onCapClick, true);
    let fileInputObs = null;
    if (typeof MutationObserver === 'function' && (document.documentElement || document.body)) {
      fileInputObs = new MutationObserver(muts => {
        if (caught) return;
        for (const m of muts) {
          for (const n of (m.addedNodes || [])) {
            if (!n || n.nodeType !== 1) continue;
            if (isFileInput(n)) { caught = n; return; }
            const sub = n.querySelector?.('input[type="file"]');
            if (sub) { caught = sub; return; }
          }
        }
      });
      try { fileInputObs.observe(document.documentElement || document.body, { childList: true, subtree: true }); } catch (_) {}
    }
    try {
      // Click the real <button> (innermost), never a wrapping list item or sidebar filter tab (role="tab").
      const isUpload = el => /upload|上传|上傳|アップロード/i.test(label(el));
      const scope = q('.cdk-overlay-container') || picker; // the upload button may sit outside the picker pane
      const candidates = [
        q('button.sidebar-upload-btn', scope),
        q('flow-mobile-add-menu button.upload-button', scope),
        ...qa('mat-icon', scope).filter(i => /^(upload|file_upload)$/.test(clean(i.textContent))).map(i => i.closest('button, [role="button"]')),
        ...qa('button', scope).filter(isUpload),
        ...qa('[role="button"], [role="menuitem"]', scope).filter(isUpload)
      ].filter((el, i, a) => el && visible(el) && el.getAttribute('role') !== 'tab' && !el.closest('[role="tab"]') && a.indexOf(el) === i && !qa('button', el).some(isUpload));
      out.uploadCandidates = candidates.map(el => `<${el.localName}> ${label(el).slice(0, 40)}`);
      if (!candidates.length) { out.error = '选择框里没有“上传媒体内容”按钮'; out.pickerButtons = qa('button', scope).filter(visible).map(label).slice(0, 15); return out; }
      for (const el of candidates) {
        el.click();
        if (await waitFor(() => caught || (caught = findNewFileInput()), 1800, 100)) { out.steps.push('点击了 ' + label(el).slice(0, 30)); break; }
        dispatchConfirmClick(q('.mat-mdc-button-touch-target', el) || el);
        if (await waitFor(() => caught || (caught = findNewFileInput()), 3500, 100)) { out.steps.push('指针点击了 ' + label(el).slice(0, 30)); break; }
      }
      if (!caught) caught = findNewFileInput() || qa('input[type="file"]', scope).at(-1) || null;
    } finally {
      try { clickTarget.removeEventListener?.('click', onCapClick, true); } catch (_) {}
      try { fileInputObs?.disconnect(); } catch (_) {}
    }
    if (!caught) { await closeOverlays(); out.error = '没有接住 Flow 的文件框'; return out; }
    const dt = new W.DataTransfer(); dt.items.add(pageFile(bytes, name, type));
    caught.files = dt.files;
    caught.dispatchEvent(new W.Event('change', cloneInto({ bubbles: true }, W)));
    out.steps.push(`已把${frameLabel}图片交给 Flow 上传`);
    const pane = menuPane;
    const uploadStartedAt = Date.now();
    const normStem = s => clean(s).replace(/\.[^.\s]+$/, '').toLowerCase();
    const wantStem = normStem(stem), wantFull = clean(name).toLowerCase();
    const rejectedEls = new WeakSet();
    const rejectedKeys = new Set();
    let sawUploadActivity = false;
    const isRejected = el => !el || rejectedEls.has(el) || rejectedKeys.has(itemKey(el));
    const markRejected = el => {
      if (!el) return;
      rejectedEls.add(el);
      const k = itemKey(el);
      if (k) rejectedKeys.add(k);
    };
    const exactNameMatch = el => {
      if (!el || isRejected(el)) return false;
      const texts = [
        stripIcons(el),
        label(el),
        el.getAttribute?.('title') || '',
        el.getAttribute?.('data-name') || '',
        ...qa('img', el).flatMap(i => [i.alt || '', i.title || ''])
      ].map(s => clean(s).toLowerCase()).filter(Boolean);
      return texts.some(t => t === wantFull || normStem(t) === wantStem || (wantStem.length >= 6 && (t.includes(wantFull) || t.includes(wantStem))));
    };
    const isTrulyFresh = el => {
      if (isRejected(el) || beforeEls.has(el) || before.has(itemKey(el)) || beforeReady.has(itemKey(el))) return false;
      const t = itemTitleOnly(el);
      if (t && beforeTitles.has(t) && !exactNameMatch(el)) return false;
      return true;
    };
    const detailAddBtn = () => {
      const p = pane(); if (!p) return null;
      return qa('button.detail-add-to-prompt-btn', p).find(b => visible(b) && buttonReady(b))
        || qa('button', p).find(b => visible(b) && buttonReady(b) && /(添加到提示|加入提示|add\s*to\s*prompt|プロンプトに追加)/i.test(label(b)));
    };
    const detailPreviewImg = () => {
      const p = pane(); if (!p) return null;
      const detail = q('.detail-pane, flow-add-menu-detail, [class*="detail-pane"], [class*="asset-detail"], [class*="detail"]', p);
      if (!detail) return null;
      return qa('img', detail).find(i => visible(i) && !!(i.currentSrc || i.src || i.getAttribute('src'))) || null;
    };
    const isSelectedItem = el => {
      if (!el) return false;
      const btn = el.matches('button, [role="option"], [role="button"]') ? el : el.closest('button, [role="option"], [role="button"]');
      const check = el2 => el2 && (
        el2.getAttribute('aria-selected') === 'true' ||
        el2.getAttribute('aria-pressed') === 'true' ||
        el2.classList.contains('selected') ||
        el2.classList.contains('is-selected') ||
        el2.classList.contains('active')
      );
      return !!(check(el) || check(btn));
    };
    const detailPaneLoading = () => {
      const p = pane(); if (!p) return false;
      if (q('mat-spinner, mat-progress-spinner, [role="progressbar"]', p)) return true;
      const detail = q('.detail-pane, flow-add-menu-detail, [class*="detail"]', p);
      return !!(detail && /正\s*在\s*加\s*载|loading/i.test(clean(detail.textContent || '')));
    };
    const hasInFlightUploadRow = p => {
      if (!p) return false;
      const all = assetItems(p);
      if (all.some(el => !beforeEls.has(el) && !isReadyItem(el))) return true;
      return /(正在上传|上传中|上傳中|uploading|\d+\s*%)/i.test(clean(p.textContent || ''));
    };
    const matchItem = () => {
      if (targetImage()) return 'attached';
      const p = pane(); if (!p) return null;
      if (hasInFlightUploadRow(p)) sawUploadActivity = true;
      const allNow = assetItems(p);
      const items = allNow.filter(el => isReadyItem(el) && !isRejected(el));
      // 1. Exact unique filename match ALWAYS wins immediately (zero ambiguity with any old asset).
      const byExactName = items.find(exactNameMatch);
      if (byExactName) return byExactName;
      // 2. While a new upload row/spinner is actively uploading in the picker, NEVER fall back to an un-named row!
      if (hasInFlightUploadRow(p)) return null;
      // 3. Nameless fresh-row fallback (only when Flow omits filenames from asset rows):
      //    If the project already had old assets (countBefore > 0), never grab a nameless row in the first 2.5s
      //    unless we explicitly observed the upload indicator start and finish, and require total row count to grow
      //    with the candidate at the top of the list (Flow always prepends new uploads at index 0).
      const elapsed = Date.now() - uploadStartedAt;
      const fresh = items.filter(isTrulyFresh);
      if (fresh.length >= 1) {
        const allowNamelessNow = countBefore === 0 || sawUploadActivity || elapsed >= 2500;
        const grewOrEmptyBefore = countBefore === 0 || allNow.length > countBefore;
        if (allowNamelessNow && grewOrEmptyBefore) {
          const topFresh = items[0] && isTrulyFresh(items[0]) ? items[0] : fresh[0];
          return topFresh;
        }
      }
      // 4. Fallback for deduplicated identical images by exact unique filename after >= 3.5s.
      if (elapsed >= 3500) {
        const attachedSrcs = ing ? new Set(ingredientImages().map(i => i.getAttribute('src') || '').filter(Boolean)) : null;
        const notAttached = el => exactNameMatch(el) || !attachedSrcs || !qa('img', el).some(i => attachedSrcs.has(i.getAttribute('src') || ''));
        const existingExact = items.filter(notAttached).find(exactNameMatch);
        if (existingExact) return existingExact;
      }
      return null;
    };
    const waitUpload = async ms => {
      const end = Date.now() + ms * SP();
      let reopenAt = Date.now() + 800;
      for (;;) {
        if (rightsDialog()) {
          if ((window.__bamSubmitOpts || {}).autoOnb !== false) {
            await acceptRights();
            out.acceptedRights = true;
            out.steps.push('已自动同意图片使用权弹窗');
          } else {
            return null;
          }
        }
        const hit = matchItem();
        if (hit) return hit;
        const pNow = pane();
        if (pNow && !hasInFlightUploadRow(pNow) && detailAddBtn()) {
          const items = assetItems(pNow).filter(el => isReadyItem(el) && !isRejected(el));
          const preSelected = items.find(el => isSelectedItem(el) && (exactNameMatch(el) || (isTrulyFresh(el) && (countBefore === 0 || sawUploadActivity || Date.now() - uploadStartedAt >= 2500))));
          if (preSelected) return preSelected;
        }
        if (!pNow && !targetImage() && !rightsDialog() && Date.now() > reopenAt) {
          const trigger = ing ? addButton() : (q('button.empty-chip', targetSlot()) || q('button', targetSlot()));
          if (trigger) { trigger.click(); reopenAt = Date.now() + 2500; await sleep(500); continue; }
        }
        if (Date.now() > end) return null;
        await sleep(300);
      }
    };
    const getSearchInput = () => q('flow-add-menu-popover-content input.search-input') || qa('flow-mobile-add-menu input[type="text"], flow-mobile-add-menu input.search-input, flow-mobile-add-menu input:not([type])').find(visible);
    const applyPickerSearch = async queryText => {
      const sInput = getSearchInput();
      if (!sInput) return false;
      sInput.value = queryText;
      sInput.dispatchEvent(new W.Event('input', cloneInto({ bubbles: true }, W)));
      await sleep(500);
      return true;
    };
    const tryRemoveChipViaOverlay = async chipRoot => {
      const chipBtn = q('button.chip-container', chipRoot) || chipRoot;
      if (!chipBtn) return false;
      chipBtn.click();
      const menuRm = await waitFor(() => qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item')
        .filter(visible)
        .find(b => /(移除|删除|刪除|清除|remove|delete|clear)/i.test(label(b)) || qa('mat-icon, .google-symbols', b).some(m => /^(delete|delete_forever|close|cancel|clear|remove_circle)$/.test(clean(m.textContent)))), 1200, 120);
      if (menuRm) {
        (q('button', menuRm) || menuRm).click();
        await sleep(250);
        return true;
      }
      await closeOverlays();
      return false;
    };
    const removeTargetSlotImage = async () => {
      await closeOverlays();
      await sleep(200);
      if (ing) {
        const chips = qa('flow-prompt-box flow-ingredient-chip, flow-prompt-box [class*="reference-ingredient-chip"]').filter(c => !c.closest('.frame-trigger'));
        const chipEl = chips[slotIdx] || chips[chips.length - 1] || null;
        if (!chipEl) return false;
        for (const t of ['pointerenter', 'mouseenter', 'mouseover']) {
          try { chipEl.dispatchEvent(new MouseEvent(t, { bubbles: true })); } catch (_) {}
        }
        await sleep(100);
        const x = q('.hover-icon-overlay', chipEl)
          || qa('button, [role="button"]', chipEl).find(b => !b.classList.contains('chip-container') && (/(移除|删除|刪除|remove|clear|close)/i.test(label(b)) || qa('mat-icon, .google-symbols', b).some(m => /^(close|cancel|clear|delete)$/.test(clean(m.textContent)))))
          || q('button:not(.chip-container)', chipEl);
        if (x) {
          x.click();
          if (await waitFor(() => ingredientImages().length <= ingBeforeCount, 2500, 150)) return true;
        }
        if (await tryRemoveChipViaOverlay(chipEl)) {
          if (await waitFor(() => ingredientImages().length <= ingBeforeCount, 2500, 150)) return true;
        }
        if (slotIdx === 0 && chips.length === 1 && !clean(editor()?.textContent)) {
          const cb = clearButton();
          if (cb) { cb.click(); return !!(await waitFor(() => ingredientImages().length === 0, 2500, 150)); }
        }
        return false;
      }
      const slotEl = targetSlot();
      if (!slotEl || !q('img', slotEl)) return true;
      for (const t of ['pointerenter', 'mouseenter', 'mouseover']) {
        try { slotEl.dispatchEvent(new MouseEvent(t, { bubbles: true })); } catch (_) {}
      }
      await sleep(100);
      const rm = qa('button, [role="button"]', slotEl).find(b => !b.classList.contains('chip-container') && (/(移除|删除|刪除|remove|clear|close)/i.test(label(b)) || qa('mat-icon, .google-symbols', b).some(m => /^(close|cancel|clear|delete)$/.test(clean(m.textContent)))));
      if (rm) {
        rm.click();
        if (await waitFor(() => !targetImage(), 2500, 150)) return true;
      }
      if (await tryRemoveChipViaOverlay(slotEl)) {
        if (await waitFor(() => !targetImage(), 2500, 150)) return true;
      }
      if (slotIdx === 0 && !endSlotImage() && !clean(editor()?.textContent)) {
        const cb = clearButton();
        if (cb) { cb.click(); return !!(await waitFor(() => !targetImage(), 2500, 150)); }
      }
      return false;
    };
    const verifyDetailPreviewIfPresent = async candEl => {
      if (!wantSig) return true;
      const dImg = detailPreviewImg();
      if (!dImg) return true;
      const dSig = await computeImgVisualSig(dImg);
      if (!dSig) return true;
      const dist = visualSigDistance(wantSig, dSig);
      if (dist != null && dist > VISUAL_MAX_MAE) {
        markRejected(candEl);
        out.steps.push(`详情预览像素校验拦截旧图（偏差 ${dist.toFixed(1)} > ${VISUAL_MAX_MAE}），继续等待目标新图`);
        return false;
      }
      return true;
    };

    let found = await waitUpload(60000);
    if (!found && !rightsDialog() && getSearchInput()) {
      await applyPickerSearch(stem);
      out.steps.push('在素材搜索框输入文件名');
      found = await waitUpload(30000);
      if (!found) {
        const p = pane(), items = p ? assetItems(p).filter(el => isReadyItem(el) && !isRejected(el)) : [];
        out.searchResults = items.length;
        if (items.length === 1) { found = items[0]; out.steps.push('按文件名搜索只剩 1 个结果，选用它'); }
      }
    }
    if (!found) { if (!rightsDialog()) await closeOverlays(); out.error = `上传后 90 秒内没有在素材列表找到这张${frameLabel}图`; return out; }
    // Selecting the uploaded tile: try several click targets and re-click if the slot stays empty.
    // "Filled" means an <img>, or the slot's empty-chip is gone / it shows other media.
    const slotFilled = () => {
      if (targetImage()) return true;
      if (ingredientMode()) return false;
      const s = targetSlot(); if (!s) return false;
      if (q('canvas, video', s)) return true;
      return qa('*', s).some(e => /url\(/.test(getComputedStyle(e).backgroundImage || ''));
    };
    const selectFoundIntoSlot = async initialFound => {
      if (initialFound === 'attached') return;
      const targets = el => [el.closest('button, [role="option"], [role="button"]'), q('button', el), el, q('img', el)].filter((x, i, a) => x && a.indexOf(x) === i);
      let nextCandidate = initialFound;
      for (let round = 0; round < 10 && !slotFilled(); round++) {
        let cur = round === 0 ? nextCandidate : (matchItem() || nextCandidate);
        if (!cur || isRejected(cur)) {
          cur = await waitUpload(12000);
          nextCandidate = cur;
        }
        if (!cur || cur === 'attached') break;
        const preAdd = detailAddBtn();
        if (preAdd && isSelectedItem(cur) && (exactNameMatch(cur) || isTrulyFresh(cur))) {
          if (!(await verifyDetailPreviewIfPresent(cur))) {
            nextCandidate = null;
            continue;
          }
          dispatchConfirmClick(preAdd);
          out.steps.push(`目标已自动选中，直点「${clean(preAdd.textContent).slice(0, 20) || '添加到提示'}」确认放入${frameLabel}`);
          if (await waitFor(slotFilled, 5000, 200)) break;
          continue;
        }
        const list = targets(cur), t = list[Math.min(round, list.length - 1)];
        t.click(); out.steps.push(`已在素材列表点选该${frameLabel}图（第 ${round + 1} 次，<${t.localName}>）`);
        const stepRes = await waitFor(() => {
          if (slotFilled()) return 'filled';
          if (detailPaneLoading()) return null;
          return detailAddBtn() ? 'detail' : null;
        }, 3500, 150);
        if (stepRes === 'filled') break;
        if (stepRes === 'detail') {
          await sleep(180);
          if (!(await verifyDetailPreviewIfPresent(cur))) {
            nextCandidate = null;
            continue;
          }
          const addConfirm = detailAddBtn();
          if (addConfirm) {
            dispatchConfirmClick(addConfirm);
            out.steps.push(`已点击「${clean(addConfirm.textContent).slice(0, 20) || '添加到提示'}」确认放入${frameLabel}`);
            if (await waitFor(slotFilled, 5000, 200)) break;
          }
        } else if (await waitFor(slotFilled, 2500, 200)) {
          break;
        }
      }
    };

    await selectFoundIntoSlot(found);
    let img = await waitFor(slotFilled, 3000, 200) ? (targetImage() || { alt: '', src: '' }) : null;
    if (!img) {
      const s = targetSlot(); out.slotHtml = s ? s.outerHTML.slice(0, 400) : (q('flow-ingredient-bar')?.outerHTML || '').slice(0, 400);
      await closeOverlays(); out.error = `点选后${frameLabel}槽位仍为空`; return out;
    }
    await closeOverlays();
    await sleep(300);
    if (!slotFilled()) { out.error = `点选后${frameLabel}槽位仍为空（关闭选择框后图片消失）`; return out; }

    // Layer 4 Final Gate: verify the attached slot thumbnail's 16x16 RGB visual signature against the input bytes!
    // If an old asset from a reused project slipped in, self-heal once by removing it and re-selecting the real upload;
    // never let a wrong image proceed to Generate!
    if (wantSig && targetImage()) {
      let slotSig = await computeImgVisualSig(targetImage());
      let vDist = visualSigDistance(wantSig, slotSig);
      out.visualDist = vDist != null ? Number(vDist.toFixed(2)) : null;
      if (vDist != null && vDist > VISUAL_MAX_MAE) {
        out.steps.push(`槽位像素复核发现错挂旧图（偏差 ${vDist.toFixed(1)} > ${VISUAL_MAX_MAE}），自动移除并重新定位上传新图`);
        if (found && typeof found === 'object') markRejected(found);
        const cleared = await removeTargetSlotImage();
        if (!cleared) {
          out.error = `${frameLabel}槽位检测到非目标旧图片（像素偏差 ${vDist.toFixed(1)}），且自动移除失败，已拦截提交`;
          return out;
        }
        const reopened = await openSlotPicker(ing, targetSlot);
        if (reopened.picker) {
          if (getSearchInput()) await applyPickerSearch(stem);
          let retryFound = await waitUpload(25000);
          if (!retryFound && getSearchInput()) {
            await applyPickerSearch('');
            retryFound = await waitUpload(10000);
          }
          if (retryFound) {
            await selectFoundIntoSlot(retryFound);
            await closeOverlays();
            await sleep(300);
          } else {
            await closeOverlays();
          }
        }
        if (!slotFilled() || !targetImage()) {
          out.error = `${frameLabel}槽位纠偏重选后为空，已拦截提交防止错图生片`;
          return out;
        }
        slotSig = await computeImgVisualSig(targetImage());
        vDist = visualSigDistance(wantSig, slotSig);
        out.visualDist = vDist != null ? Number(vDist.toFixed(2)) : null;
        if (vDist != null && vDist > VISUAL_MAX_MAE) {
          await removeTargetSlotImage().catch(() => {});
          out.error = `${frameLabel}槽位图片与上传原图像素不匹配（偏差 ${vDist.toFixed(1)} > ${VISUAL_MAX_MAE}），已拦截提交防止错挂旧素材`;
          return out;
        }
        out.steps.push(`槽位像素复核纠偏成功（偏差 ${vDist != null ? vDist.toFixed(1) : 'ok'}）`);
      }
      img = targetImage() || img;
    }

    out.slotImage = { alt: img.alt || '', srcHost: (() => { try { return new URL(img.src).host; } catch (_) { return ''; } })() };
    out.ok = true;
    return out;
  }
  async function attachFirstFrame(bytes, name, type) { return attachFrame(bytes, name, type, 0, '帧'); }
  async function attachEndFrame(bytes, name, type) { return attachFrame(bytes, name, type, 1, '帧'); }
  async function attachSlotImage(bytes, name, type, slotIdx = 0, wantFootage = '') { return attachFrame(bytes, name, type, slotIdx, wantFootage); }

  // ---- Prompt: replace editor content, read it back. ----
  async function writePrompt(text) {
    const ed = editor(); if (!ed) return { ok: false, error: '没有输入框' };
    ed.focus();
    const sel = window.getSelection(), range = document.createRange();
    range.selectNodeContents(ed); sel.removeAllRanges(); sel.addRange(range);
    document.execCommand('delete'); await sleep(200);
    document.execCommand('insertText', false, text); await sleep(600);
    // Each line of the prompt becomes its own <p>; textContent then joins lines with no space between them, so compare without any whitespace.
    const bare = s => String(s || '').replace(/\s+/g, '');
    const got = clean(ed.textContent);
    return { ok: bare(got) === bare(text), got: got.slice(0, 200), want: clean(text).slice(0, 200) };
  }

  // Failure texts are collected per tile and transient snackbar/alert toasts so old failures can be told apart from new ones.
  const FLOW_AUDIO_REFUSAL_RE = /(?:音频生成失败|音訊產生失敗|音訊生成失敗|语音生成失败|語音產生失敗|audio\s+generation\s+failed|failed\s+to\s+generate\s+audio|couldn['’]t\s+generate\s+audio|AUDIO_GENERATION_FAILED|PUBLIC_ERROR_AUDIO[A-Z0-9_]*)/i;
  const FLOW_MINOR_SAFETY_RE = /(?:include\s+a\s+minor|unsafe\s+context|this\s+result\s+was\s+blocked|result\s+was\s+blocked|violates?\s+our\s+polic(?:y|ies)|违反了?我们的(?:政策|准则|条款)|違反了?我們的(?:政策|準則|條款)|不安全的语境|不安全的語境|未成年|儿童安全|兒童安全|此结果已被(?:拦截|屏蔽|封锁)|此結果已被(?:攔截|封鎖)|PUBLIC_ERROR_MINOR[A-Z0-9_]*|PUBLIC_ERROR_PROMINENT_PEOPLE[A-Z0-9_]*|POLICY_VIOLATION[A-Z0-9_]*|RAI_(?:FILTER|BLOCKED)[A-Z0-9_]*|SAFETY_REASON[A-Z0-9_]*|UNSAFE_GENERATION[A-Z0-9_]*)/i;
  const FAIL = /(?:生成失败|生成失敗|音频生成失败|音訊產生失敗|语音生成失败|語音產生失敗|无法生成|無法生成|未能生成|不予生成|已取消生成|本次生成不计费|本次生成不計費|修改页面的浏览器扩展程序|修改頁面的瀏覽器擴充功能|点数已退还|點數已退還|退还.{0,12}(?:点数|點數|积分|積分)|违反|違反|政策限制|内容政策|內容政策|安全政策|安全策略|安全准则|不安全的语境|不安全的語境|未成年|此结果已被(?:拦截|屏蔽|封锁)|此結果已被(?:攔截|封鎖)|include\s+a\s+minor|unsafe\s+context|this\s+result\s+was\s+blocked|result\s+was\s+blocked|violates?\s+our\s+polic(?:y|ies)|audio\s+generation\s+failed|failed\s+to\s+generate\s+audio|couldn['’]t\s+generate\s+audio|failed|couldn['’]t\s*generate|unable\s+to\s+generate|credits?\s+(?:have\s+been\s+|were\s+)?refunded|violat|生成できませんでした|ポリシーに違反)/i;
  const UPSCALE_ONLY_FAIL = /(高清重塑失败|重塑失败|放大失败|upscale\s*failed|couldn['’]t\s*upscale|failed\s*to\s*upscale)/i;
  const PROMPT_OR_SETTINGS_EXCLUDE_SEL = 'flow-prompt-box, flow-base-prompt-box, flow-creative-agent-prompt-box, flow-prompt-box-settings, flow-add-menu-popover-content, flow-mobile-add-menu';
  const TOAST_ALERT_SEL = '.mat-mdc-snack-bar-container, .mat-mdc-snack-bar-label, .mdc-snackbar__label, snack-bar-container, mat-snack-bar-container, [role="alert"], [role="alertdialog"], .cdk-overlay-pane [role="status"], [role="status"], [aria-live="assertive"], [aria-live="polite"], .cdk-overlay-pane [class*="snack" i], .cdk-overlay-pane [class*="toast" i], [class*="snack-bar" i], [class*="snackbar" i], [class*="toast" i], [class*="error-banner" i], [class*="alert-banner" i]';
  const TILE_CARD_SEL = 'flow-grid-tile-container, flow-pending-tile, [data-tile-id], flow-error-tile, flow-failed-tile, flow-blocked-tile, [class*="error-tile" i], [class*="failed-tile" i], [class*="blocked-tile" i], [class*="error-card" i]';

  function cleanRefusalReason(rawText) {
    return clean(rawText)
      .replace(/^(?:error_outline|error|warning|warning_amber|report|block|info)\s+/i, '')
      .replace(/\s+(?:close|dismiss|refresh|undo|delete_forever)$/i, '')
      .trim()
      .slice(0, 220);
  }

  function classifyFlowRefusal(rawText) {
    const cleaned = cleanRefusalReason(rawText);
    if (!cleaned || UPSCALE_ONLY_FAIL.test(cleaned)) return { matched: false };
    if (FLOW_AUDIO_REFUSAL_RE.test(cleaned)) {
      const codeMatch = cleaned.match(/PUBLIC_ERROR_[A-Z0-9_]+|AUDIO_GENERATION_FAILED/i);
      return {
        matched: true,
        kind: 'audio',
        policy: true,
        explicitPolicy: true,
        retryable: false,
        accountPenalty: false,
        refunded: true,
        errorClass: 'policy',
        policyCode: (codeMatch ? codeMatch[0] : 'AUDIO_GENERATION_FAILED').toUpperCase(),
        rawReason: cleaned,
        message: 'Flow 音频生成失败（点数已退还，请调整提示词或改用无声视频）'
      };
    }
    if (FLOW_MINOR_SAFETY_RE.test(cleaned)) {
      const codeMatch = cleaned.match(/PUBLIC_ERROR_[A-Z0-9_]+|POLICY_VIOLATION[A-Z0-9_]*|RAI_(?:FILTER|BLOCKED)[A-Z0-9_]*|SAFETY_REASON[A-Z0-9_]*|UNSAFE_GENERATION[A-Z0-9_]*/i);
      const policyCode = (codeMatch ? codeMatch[0] : (/minor|未成年|儿童|兒童/i.test(cleaned) ? 'PUBLIC_ERROR_MINOR' : 'POLICY_VIOLATION')).toUpperCase();
      const prefix = '内容被 Flow 安全策略拦截（可能涉及未成年人或敏感画面，点数已退还，请勿换号重试，建议改用 Muse）';
      const onlyCode = /^[A-Z0-9_]+$/.test(cleaned);
      const message = cleaned.startsWith('内容被 Flow 安全策略拦截')
        ? cleaned
        : (onlyCode ? `${prefix} [${cleaned}]` : `${prefix}：${cleaned}`);
      return {
        matched: true,
        kind: 'minor_or_safety',
        policy: true,
        explicitPolicy: true,
        retryable: false,
        accountPenalty: false,
        refunded: true,
        errorClass: 'policy',
        policyCode,
        rawReason: cleaned,
        message
      };
    }
    return { matched: false };
  }

  function applyFlowFailureToOut(out, rawText) {
    const cleaned = cleanRefusalReason(rawText);
    const ref = classifyFlowRefusal(cleaned);
    if (ref.matched) {
      out.failed = ref.message;
      out.error = ref.message;
      out.policy = true;
      out.explicitPolicy = true;
      out.retryable = false;
      out.accountPenalty = false;
      out.refunded = true;
      out.errorClass = 'policy';
      out.policyCode = ref.policyCode;
      out.rawReason = ref.rawReason;
      return out;
    }
    out.failed = cleaned.slice(0, 160);
    out.error = '生成失败：' + out.failed;
    return out;
  }

  let toastSeq = Number(window.__bamFlowToastSeq) || 0;
  const observedRefusals = Array.isArray(window.__bamFlowObservedRefusals) ? window.__bamFlowObservedRefusals : (window.__bamFlowObservedRefusals = []);
  function recordObservedRefusal(rawText) {
    const t = cleanRefusalReason(rawText);
    if (!t || t.length > 320 || !FAIL.test(t) || UPSCALE_ONLY_FAIL.test(t)) return;
    const nowTs = Date.now();
    const prev = observedRefusals[observedRefusals.length - 1];
    if (prev && prev.text === t && nowTs - prev.at < 2500) return;
    toastSeq += 1;
    window.__bamFlowToastSeq = toastSeq;
    observedRefusals.push({ seq: toastSeq, text: t, at: nowTs });
    if (observedRefusals.length > 24) observedRefusals.splice(0, observedRefusals.length - 24);
  }

  function extractSafeNoticeText(el) {
    if (!el || el.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL)) return '';
    const txt = cleanRefusalReason(stripIcons(el) || clean(el.innerText || el.textContent));
    if (!txt || txt.length > 320 || !FAIL.test(txt) || UPSCALE_ONLY_FAIL.test(txt)) return '';
    return txt;
  }

  try {
    if (window.__bamFlowToastObserver && typeof window.__bamFlowToastObserver.disconnect === 'function') {
      window.__bamFlowToastObserver.disconnect();
    }
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
      const obsRoot = document.documentElement || document.body;
      if (obsRoot) {
        const inspectNode = node => {
          if (!node || node.nodeType !== 1) return;
          if (node.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL)) return;
          const hits = [];
          if (node.matches?.(TOAST_ALERT_SEL) || node.matches?.(TILE_CARD_SEL)) hits.push(node);
          if (typeof node.querySelectorAll === 'function') {
            try { hits.push(...node.querySelectorAll(`${TOAST_ALERT_SEL}, ${TILE_CARD_SEL}`)); } catch (_) {}
          }
          for (const h of hits) {
            const txt = extractSafeNoticeText(h);
            if (txt) recordObservedRefusal(txt);
          }
        };
        const obs = new MutationObserver(muts => {
          const added = [];
          for (const m of muts) {
            if (!m.addedNodes) continue;
            for (const n of m.addedNodes) {
              if (n && n.nodeType === 1) {
                inspectNode(n);
                added.push(n);
              }
            }
          }
          if (added.length) {
            setTimeout(() => { for (const n of added) inspectNode(n); }, 120);
          }
        });
        obs.observe(obsRoot, { childList: true, subtree: true });
        window.__bamFlowToastObserver = obs;
      }
    }
  } catch (_) {}

  const isNoticeVisible = el => {
    if (!el || !el.isConnected) return false;
    if (visible(el)) return true;
    return !!(el.children && [...el.children].some(visible));
  };

  function collectToastFailures() {
    const cands = qa(TOAST_ALERT_SEL)
      .filter(el => isNoticeVisible(el) && !el.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL));
    const matching = cands.filter(el => !!extractSafeNoticeText(el));
    const innermost = matching.filter(el => !matching.some(other => other !== el && el.contains?.(other)));
    const out = [];
    for (const el of innermost) {
      const t = extractSafeNoticeText(el);
      if (t) {
        recordObservedRefusal(t);
        if (!out.includes(t)) out.push(t);
      }
    }
    return out;
  }

  function collectTileCardFailures() {
    const cands = qa(TILE_CARD_SEL)
      .filter(el => !el.closest?.(PROMPT_OR_SETTINGS_EXCLUDE_SEL));
    const matching = cands.filter(el => !!extractSafeNoticeText(el));
    const innermost = matching.filter(el => !matching.some(other => other !== el && el.contains?.(other)));
    return innermost.map(extractSafeNoticeText).filter(Boolean);
  }

  function mediaState() {
    const videos = qa('video').map(v => v.currentSrc || v.src || q('source', v)?.src || '').filter(Boolean);
    const images = qa('flow-grid-tile-container img, flow-image-tile img').map(i => i.currentSrc || i.src || '').filter(u => u && !/^data:/i.test(u));
    const pending = qa('flow-pending-tile');
    const gridTiles = qa('flow-grid-tile-container, [data-tile-id]').filter(t => t.localName !== 'flow-pending-tile' && !q('flow-pending-tile', t)).length;
    const tileFailures = collectTileCardFailures();
    const toastFailures = collectToastFailures();
    const failures = [...tileFailures, ...toastFailures.filter(t => !tileFailures.includes(t))];
    const nowTs = Date.now();
    const recentToasts = observedRefusals.filter(x => nowTs - x.at < 120000).slice(-10);
    return {
      videos,
      images,
      gridTiles,
      onEditPage: /\/edit\//.test(location.pathname),
      pendingTiles: pending.length,
      percents: pending.map(p => (clean(p.textContent).match(/\d+%/) || [''])[0]).filter(Boolean),
      failures,
      toastSeq,
      recentToasts
    };
  }

  // ---- Clear what the previous task left in the prompt box (image + text). ----
  function clearButton() {
    const root = editor()?.closest('flow-prompt-box, form') || q('flow-prompt-box');
    if (!root) return null;
    const direct = q('button.clear-button', root);
    if (direct && visible(direct)) return direct;
    const meta = b => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.getAttribute('mattooltip') || ''}`;
    const buttons = qa('button', root).filter(visible);
    return buttons.find(b => /(清除提示|清空提示|清除输入|清除內容|清除内容|clear\s*prompt|reset\s*prompt|^\s*clear\s*$)/i.test(meta(b))) ||
      buttons.filter(b => !b.closest('.frame-trigger, flow-generate-icon-button') && !b.classList.contains('empty-chip') && !b.classList.contains('chip-container') &&
        qa('mat-icon', b).some(i => /^(close|clear)$/.test(clean(i.textContent)))).sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0] || null;
  }
  async function clearPromptBox() {
    const out = { steps: [] };
    await closeOverlays();
    const hasResidue = () => !!(slotImage() || endSlotImage() || ingredientImages().length || clean(editor()?.textContent));
    const clickClearOnce = async () => {
      const btn = clearButton();
      if (!btn || !hasResidue()) return false;
      btn.click();
      out.steps.push('点击清除');
      await sleep(450);
      if (hasResidue() && visible(btn)) {
        dispatchConfirmClick(q('.mat-mdc-button-touch-target', btn) || btn);
        await sleep(400);
      }
      const confirm = qa('.cdk-overlay-container button, [role="dialog"] button').filter(visible)
        .find(b => /(清除|清空|确认|確認|确定|clear|confirm)/i.test(label(b)) && !/(取消|cancel)/i.test(label(b)));
      if (confirm) { confirm.click(); out.steps.push('确认清除'); await sleep(400); }
      return !hasResidue();
    };
    await clickClearOnce();
    const removeChipViaMenu = async rootEl => {
      const chipBtn = q('button.chip-container', rootEl) || rootEl;
      if (!chipBtn) return false;
      chipBtn.click();
      const menuRm = await waitFor(() => qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item')
        .filter(visible)
        .find(b => /(移除|删除|刪除|清除|remove|delete|clear)/i.test(label(b)) || qa('mat-icon, .google-symbols', b).some(m => /^(delete|delete_forever|close|cancel|clear|remove_circle)$/.test(clean(m.textContent)))), 1200, 120);
      if (menuRm) {
        (q('button', menuRm) || menuRm).click();
        await sleep(400);
        return true;
      }
      await closeOverlays();
      return false;
    };
    // Remove leftover images (up to 4+ reference chips or frame slots) through their own remove buttons or chip menu.
    for (let i = 0; i < 8 && (slotImage() || endSlotImage() || ingredientImages().length); i++) {
      if (await clickClearOnce()) break;
      if (ingredientImages().length > 0) {
        const chipEl = qa('flow-prompt-box flow-ingredient-chip, flow-prompt-box [class*="reference-ingredient-chip"]').find(c => !c.closest('.frame-trigger'))
          || ingredientImages()[0]?.closest('flow-ingredient-chip, .chip-container');
        if (chipEl) {
          for (const t of ['pointerenter', 'mouseenter', 'mouseover']) {
            try { chipEl.dispatchEvent(new MouseEvent(t, { bubbles: true })); } catch (_) {}
          }
          await sleep(80);
        }
        const x = (chipEl && (q('.hover-icon-overlay', chipEl) ||
          qa('button, [role="button"]', chipEl).find(b => !b.classList.contains('chip-container') && (/(移除|删除|刪除|remove|clear|close)/i.test(label(b)) || qa('mat-icon, .google-symbols', b).some(m => /^(close|cancel|clear|delete)$/.test(clean(m.textContent))))) ||
          q('button:not(.chip-container)', chipEl))) || null;
        if (x) {
          x.click(); out.steps.push('移除素材图片'); await sleep(500); continue;
        }
        if (chipEl && await removeChipViaMenu(chipEl)) {
          out.steps.push('菜单移除素材图片'); continue;
        }
        break;
      }
      let removed = false;
      for (const [slotEl, sName] of [[startSlot(), '图1'], [endSlot(), '图2']]) {
        if (!slotEl || !q('img', slotEl)) continue;
        for (const t of ['pointerenter', 'mouseenter', 'mouseover']) {
          try { slotEl.dispatchEvent(new MouseEvent(t, { bubbles: true })); } catch (_) {}
        }
        await sleep(80);
        const rm = qa('button', slotEl).find(b => !b.classList.contains('chip-container') && (/(移除|删除|刪除|remove|clear|close)/i.test(label(b)) || qa('mat-icon', b).some(m => /^(close|cancel|delete)$/.test(clean(m.textContent)))));
        if (rm) { rm.click(); out.steps.push(`移除${sName}`); await sleep(500); removed = true; continue; }
        if (await removeChipViaMenu(slotEl)) { out.steps.push(`菜单移除${sName}`); removed = true; }
      }
      if (!removed) break;
    }
    if (clean(editor()?.textContent)) await writePrompt('');
    await closeOverlays();
    out.slotEmpty = !slotImage() && !endSlotImage() && ingredientImages().length === 0; out.editorEmpty = !clean(editor()?.textContent);
    out.ok = out.slotEmpty && out.editorEmpty;
    return out;
  }

  // ---- Account: credits (opens the account panel, reads, closes) and page kind. ----
  // Flow's own data call (batchexecute) from the page, with the page's login. Returns the raw text.
  async function flowRpc(rpcId, args) {
    const G = W.WIZ_global_data;
    if (!G || !G.SNlM0e) throw Error('页面没有登录信息');
    const url = `/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${rpcId}&source-path=${encodeURIComponent(location.pathname)}&bl=${encodeURIComponent(G.cfb2h || '')}&f.sid=${encodeURIComponent(G.FdrFJe || '')}&hl=${encodeURIComponent(document.documentElement.lang || 'zh-CN')}&_reqid=${100000 + Math.floor(Math.random() * 800000)}&rt=c`;
    const body = 'f.req=' + encodeURIComponent(JSON.stringify([[[rpcId, args, null, 'generic']]])) + '&at=' + encodeURIComponent(G.SNlM0e) + '&';
    const init = { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8', 'x-same-domain': '1' }, body };
    const resp = await W.fetch(url, typeof cloneInto === 'function' ? cloneInto(init, W) : init);
    return String(await resp.text());
  }
  // Credits straight from Flow's data (nzlxg → [credits, …, [nextRefreshEpochSeconds, nanos]]):
  // works in every UI language and needs no panel.
  async function creditsRpc() {
    const text = await flowRpc('nzlxg', '[]');
    const m = text.match(/"nzlxg","\[(\d+),(?:\\.|[^"\\])*?\[(\d{9,11}),\d+\]\]"/) || text.match(/"nzlxg","\[(\d+),/);
    if (!m) return null;
    return { credits: Number(m[1]), nextRefreshAt: m[2] ? Number(m[2]) * 1000 : null };
  }
  // The signed-in email without opening any panel: Google pages keep it in WIZ_global_data (oPEP7c),
  // otherwise it is in the avatar's label. Empty when not found.
  function pageEmail() {
    const re = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    try {
      const G = W.WIZ_global_data;
      if (G) {
        if (typeof G.oPEP7c === 'string' && re.test(G.oPEP7c)) return G.oPEP7c.match(re)[0];
        for (const k of Object.keys(G)) { const v = G[k]; if (typeof v === 'string' && v.length < 120 && re.test(v) && !/google\.com$/i.test(v.match(re)[0])) return v.match(re)[0]; }
      }
    } catch (_) {}
    for (const e of qa('flow-header-user-icon [aria-label], flow-header-user-icon img, [aria-label*="@"], img[alt*="@"]')) {
      const m = String(e.getAttribute('aria-label') || e.getAttribute('alt') || '').match(re);
      if (m) return m[0];
    }
    return '';
  }
  async function readCredits() {
    try {
      const r = await creditsRpc();
      if (r) {
        const out = { ok: true, credits: r.credits, nextRefreshAt: r.nextRefreshAt, via: 'rpc' };
        const em = pageEmail(); if (em) out.email = em;
        if (r.nextRefreshAt) { const d = new Date(r.nextRefreshAt); out.refreshAt = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
        return out;
      }
    } catch (_) {}
    return readCreditsPanel();
  }
  async function readCreditsPanel() {
    const num = s => { const t = String(s || '').replace(/,/g, ''); const m = t.match(/(\d+)\s*个?\s*(Google\s*Flow\s*)?(AI\s*)?(点数|點數|积分|積分)/i) || t.match(/(\d+)\s*(Google\s*Flow\s*)?(AI\s*)?(credits?|crédits?|créditos?|tín\s*dụng|guthaben)/i) || t.match(/(\d+)\s*(Google\s*Flow\s*)?クレジット/); return m ? Number(m[1]) : null; };
    const avatar = q('flow-header-user-icon [role="button"], flow-header-user-icon button, flow-header-user-icon img, div.header-user-button, header img[src*="googleusercontent.com"], [aria-label*="Google Account"], [aria-label*="Google 账号"], [aria-label*="Google 帳戶"]');
    if (!avatar) return { ok: false, error: '没有找到头像按钮' };
    avatar.click();
    const panel = await waitFor(() => { const p = q('flow-account-panel'); return p && num(p.textContent) != null ? p : null; }, 5000);
    const text = clean(panel?.textContent);
    const out = { ok: !!panel, credits: num(text) };
    const refresh = text.match(/每天\s*(\d{1,2}:\d{2})\s*刷新/) || text.match(/毎日\s*(\d{1,2}:\d{2})\s*に更新/) || text.match(/(?:refresh(?:es)?|resets?)[^\d]{0,30}(\d{1,2}:\d{2})\s*(AM|PM)?/i);
    if (refresh) {
      let [h, mm] = refresh[1].split(':').map(Number); const ap = (refresh[2] || '').toUpperCase();
      if (ap === 'PM' && h < 12) h += 12; if (ap === 'AM' && h === 12) h = 0;
      out.refreshAt = `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
    const mail = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (mail) out.email = mail[0];
    const close = q('flow-account-panel button.close-button') || qa('flow-account-panel button').find(b => qa('mat-icon', b).some(m => clean(m.textContent) === 'close'));
    if (close) close.click();
    await sleep(300); await closeOverlays();
    if (!panel) out.error = '账号面板里没有读到点数';
    return out;
  }
  // The "new project" button of the Flow home page (a page that has it or the Projects tab is a usable page).
  // Prefer explicit "New project / 新建项目" text/aria-label first, then fall back to an enabled add/add_2 icon button
  // (strictly excluding prompt-box upload / add-ingredient buttons and banner close/edit/delete/help/more_vert buttons).
  const isBtnEnabled = b => b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.classList.contains('mat-mdc-button-disabled');
  const isUploadOrPromptAddBtn = b =>
    !!b?.closest?.('flow-prompt-box, flow-base-prompt-box, flow-add-menu, flow-creative-agent-prompt-box')
    || /(上传|上傳|upload|添加素材|add media|add ingredient|attach)/i.test(label(b));
  const homeProjectsTabButton = () =>
    qa('button[role="tab"], button').filter(b => visible(b) && isBtnEnabled(b)).find(b =>
      qa('mat-icon, .google-symbols', b).some(m => clean(m.textContent) === 'grid_view')
      || (b.getAttribute('role') === 'tab' && /^(grid_view\s*)?(项目|專案|項目|projects?|プロジェクト)$/i.test(clean(b.textContent)))) || null;
  const newProjectButton = () => {
    const direct = q('button.projects-grid-new-project-button');
    if (direct && visible(direct) && isBtnEnabled(direct)) return direct;
    const btns = qa('button, a[role="button"]').filter(b => visible(b) && isBtnEnabled(b) && !isUploadOrPromptAddBtn(b) && !isForbiddenClickText(b));
    return btns.find(b => /(新建项目|新增專案|新項目|new project|新しいプロジェクト)/i.test(label(b)))
      || btns.find(b => !/^(close|delete|edit|help|more_vert|try it now!?)$/i.test(label(b)) && qa('mat-icon', b).some(m => /^(add_2|add)$/.test(clean(m.textContent))));
  };
  // Flow's "体验并参与塑造 AI 创意工具" / "詳閱《隱私權政策》" onboarding window
  const btnText = b => { const c = b.cloneNode(true); qa('mat-icon', c).forEach(i => i.remove()); return clean(c.textContent); };
  const ONB_BTN_RE = /^(下一步|繼續|继续|我同意|同意|我知道了|知道了|确定|確定|接受|开始|開始|完成|next|continue|agree|i agree|got it|ok|accept|start|done)$/i;
  const onboardingDialog = () => /(体验并参与塑造|體驗及打造|塑造\s*AI\s*创意工具|AI\s*創意工具|詳閱.{0,6}隱私權政策|详阅.{0,6}隐私权政策|你的資料和\s*Google\s*Flow|你的数据和\s*Google\s*Flow|您的数据和\s*Google\s*Flow|您的資料和\s*Google\s*Flow|查看我们的.{0,4}隐私权政策|查看我們的.{0,4}隱私權政策|shape\s+(the\s+)?AI\s+creative\s+tools|Review\s+Privacy\s+Policy|AI クリエイティブ ツール)/i.test(document.body.innerText || '')
    && qa('button').filter(visible).some(b => ONB_BTN_RE.test(btnText(b)) || ONB_BTN_RE.test(clean(b.textContent)));
  // Flow's "此图片的使用权" window (取消 / 我同意) after a picture upload: nothing goes on until it is answered.
  const rightsButtons = () => qa('button').filter(visible).filter(b => !isForbiddenClickText(b) && (/^(我同意|同意|i agree|agree|同意する)$/i.test(btnText(b)) || /^(我同意|同意|i agree|agree|同意する)$/i.test(clean(b.textContent))));
  const rightsDialog = () => /(此图片的使用权|此圖片的使用權|必要权利|必要權利|rights to (this|the) (image|picture)|画像の使用権|必要な権利)/i.test(document.body.innerText || '') && rightsButtons().length > 0;
  async function acceptRights() { for (let i = 0; i < 3 && rightsDialog(); i++) { rightsButtons()[0].click(); await sleep(1000); } return !rightsDialog(); }
  // Automatically answer the onboarding + privacy policy windows ("下一步" -> scroll -> "繼續").
  async function dismissOnboarding() {
    dismissCookieConsent();
    for (let i = 0; i < 8 && onboardingDialog(); i++) {
      for (const box of qa('[role="dialog"], mat-dialog-container, .cdk-overlay-pane, [role="dialog"] *, mat-dialog-container *, .cdk-overlay-pane *')) {
        if (box.scrollHeight > box.clientHeight + 5) {
          box.scrollTop = Math.floor(box.scrollHeight / 2);
          box.dispatchEvent(new Event('scroll', { bubbles: true }));
          box.scrollTop = box.scrollHeight + 1000;
          box.dispatchEvent(new Event('scroll', { bubbles: true }));
          try { box.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 2000, bubbles: true })); } catch (_) {}
          try { box.lastElementChild?.scrollIntoView?.({ block: 'end' }); } catch (_) {}
        }
      }
      await sleep(400);
      for (const c of qa('input[type="checkbox"], [role="checkbox"]').filter(visible)) if (c.checked || c.getAttribute('aria-checked') === 'true') c.click();
      const matchBtn = b => ONB_BTN_RE.test(btnText(b)) || ONB_BTN_RE.test(clean(b.textContent));
      const isNext = b => matchBtn(b) && !isForbiddenClickText(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.classList.contains('mat-mdc-button-disabled');
      const dlgBtns = qa('[role="dialog"] button, mat-dialog-container button, .cdk-overlay-pane button').filter(visible);
      let next = dlgBtns.filter(isNext).at(-1) || qa('button').filter(visible).filter(isNext).at(-1);
      if (!next && i >= 2) {
        await sleep(650);
        continue;
      }
      if (!next) { await sleep(600); continue; }
      next.click(); await sleep(1200);
    }
    return !onboardingDialog();
  }
  // Flow 的更新说明窗口（2026-11-07：“Introducing Omni 1.2!”，按钮“开始使用”）：挡住页面，直接关掉。
  const changeLogDialog = () => q('flow-change-log-modal');
  async function closeChangeLog() {
    dismissPromoDialogs();
    for (let i = 0; i < 3 && changeLogDialog(); i++) {
      const btn = qa('.change-log-modal-actions button', changeLogDialog()).filter(b => visible(b) && !isForbiddenClickText(b)).at(-1);
      if (btn) btn.click(); else escapeKey();
      await waitFor(() => !changeLogDialog(), 3000, 150);
    }
    return !changeLogDialog();
  }
  // ---- Legacy page-world fast mode stub (page hook removed; Flow automates via native DOM slots). ----
  const pageApi = () => { try { return window.wrappedJSObject && window.wrappedJSObject.__bamFlowApi; } catch (_) { return null; } };
  async function fast(op, args, ms = 20000) {
    const apiObj = pageApi(); if (!apiObj) throw Error('快速模式不可用（页面钩子已停用）');
    const id = 'r' + Date.now() + Math.random().toString(36).slice(2, 8);
    apiObj.run(id, op, args === undefined ? '' : JSON.stringify(args));
    const end = Date.now() + ms * SP();
    for (;;) {
      if (rightsDialog()) { if ((window.__bamSubmitOpts || {}).autoOnb !== false) await acceptRights(); else throw Object.assign(Error('RIGHTS'), { rights: true }); }
      const box = window.wrappedJSObject.__bamFlowRes, v = box && box[id];
      if (v) { try { delete box[id]; } catch (_) {} const r = JSON.parse(String(v)); if (!r.ok) throw Error(r.error); return r.v; }
      if (Date.now() > end) throw Error('快速模式超时：' + op);
      await new Promise(r => setTimeout(r, 150));
    }
  }
  async function fastReady() { if (!pageApi()) return false; try { const r = await fast('ready', undefined, 3000); return !!(r && r.page && r.settings); } catch (_) { return false; } }
  // What the page looks like right now (for the run log when something fails).
  const snapshot = () => ({ url: location.href.slice(0, 140), kind: pageKind(),
    dialogs: qa('[role="dialog"], mat-dialog-container, .cdk-overlay-pane').filter(visible).map(d => clean(d.innerText).slice(0, 160)).slice(0, 3),
    buttons: qa('button').filter(visible).map(b => clean(b.textContent || b.getAttribute('aria-label')).slice(0, 14)).filter(Boolean).slice(0, 14),
    editor: !!editor(), text: clean(document.body.innerText).slice(0, 160) });
  function pageKind() {
    if (/^\/about(\/|$)/i.test(location.pathname)) return 'signedOut';
    const text = document.body.innerText || '';
    if (onboardingDialog()) return 'onboarding';
    // "Flow へのアクセス権をお持ちでないようです" / "你似乎没有 Flow 的访问权限" / "You don't have access to Flow"
    // Notice text alone is not enough (a consent dialog can mention the age rule on a usable page):
    // the page must also lack the "new project" button and not be a project.
    const hasHomeUi = () => !!(newProjectButton() || homeProjectsTabButton());
    if (!hasHomeUi() && !/\/project\//.test(location.pathname) && /アクセス権をお持ちでない|无权.{0,4}(访问|存取|使用)|無權.{0,4}(存取|訪問|使用)|没有.{0,6}(Flow|访问|使用)?.{0,4}(访问|存取|使用)权限|無法存取|沒有.{0,6}(存取|使用)權|(don['’]t|do not) (seem to )?have access|アカウントに関する重要な通知|必须年满\s*18|必須年滿\s*18|年满\s*18|滿\s*18|18\s*歳以上|18\s*才以上|(must|need to) be (at least )?18|18 (years|or older)|(?:账号|帐号|帐户|帳戶).{0,6}重要通知|important (notice|information).{0,20}account/i.test(text)) return 'noAccess';
    if (unusualActivity()) return 'unusual';
    if (!q('flow-header-user-icon, div.header-user-button, img[src*="googleusercontent.com"]') && !hasHomeUi() && /(登录|登入|sign in)/i.test(text)) return 'signedOut';
    if (/\/project\//.test(location.pathname)) return 'project';
    return 'home';
  }
  async function createProject() {
    if (/\/project\//.test(location.pathname)) return { ok: true, url: location.href, existing: true };
    dismissCookieConsent();
    if (dismissPromoDialogs()) await sleep(300);
    const findBtn = newProjectButton;
    // The page may still be loading (the age / no-access message, quick-flows tab bar, or promo banner can appear a few seconds later):
    // wait up to 15 s for either the button, the new home "项目" (grid_view) tab, or a noAccess message.
    await waitFor(() => { dismissPromoDialogs(); return findBtn() || homeProjectsTabButton() || pageKind() === 'noAccess'; }, 15000, 500);
    if (pageKind() === 'noAccess') return { ok: false, noAccess: true, error: '这个账号没有 Flow 的使用权限（或 Google 账号有通知）' };
    // Flow 2026-12-15 Agent Homepage defaults to the "快速流程" (quick-flows) tab where flow-projects-grid is unmounted
    // and the hero prompt box has an "add 上传" button. Switch to the "项目" (grid_view) tab to mount flow-projects-grid!
    if (!findBtn()) {
      const pTab = homeProjectsTabButton();
      if (pTab) {
        try { pTab.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
        pTab.click();
        await sleep(350);
        if (pTab.getAttribute('aria-selected') !== 'true' && !q('flow-projects-grid') && !findBtn()) {
          dispatchConfirmClick(q('.mat-mdc-button-touch-target', pTab) || pTab);
        }
        await waitFor(() => { dismissPromoDialogs(); return findBtn(); }, 10000, 300);
      }
    }
    if (/正\s*在\s*加\s*载/.test(document.body?.innerText || '')) {
      await waitFor(() => !/正\s*在\s*加\s*载/.test(document.body?.innerText || '') || findBtn(), 6000, 300);
    }
    if (dismissPromoDialogs()) await sleep(300);
    const btn = findBtn();
    if (!btn) return { ok: false, error: '首页上没有“新建项目”按钮（页面按钮：' + qa('button, a[role="button"]').filter(visible).map(label).filter(Boolean).slice(0, 14).join(' / ') + '）' };
    const btnDesc = `${btn.tagName.toLowerCase()}[${label(btn) || clean(btn.textContent) || 'no-label'}]`;
    try { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
    btn.click();
    let ok = await waitFor(() => /\/project\//.test(location.pathname), 6000, 300);
    if (!ok) {
      if (dismissPromoDialogs()) await sleep(300);
      const btn2 = findBtn() || btn;
      dispatchConfirmClick(btn2);
      ok = await waitFor(() => /\/project\//.test(location.pathname), 18000, 500);
    }
    if (ok) return { ok: true, url: location.href };
    const allBtns = qa('button, a[role="button"]').filter(visible).map(b => label(b) || clean(b.textContent)).filter(Boolean).slice(0, 16).join(' | ');
    return { ok: false, error: `点击新建项目后没有进入项目页（点击=${btnDesc}；可见按钮=${allBtns}）` };
  }

  // ---- Download through Flow's own tile menu (hover → ⋮ → 下载 → quality). ----
  // strict: only the tile that carries one of the task's own video IDs (its thumbnail /
  // video URL contains the ID); never fall back to "the newest video".
  async function tileDownload(ids, strict, wantRes) {
    const out = { steps: [] };
    const resNum = String(wantRes || '').match(/^(360|720)/)?.[1] || '';
    const tiles = qa('flow-grid-tile-container, [data-tile-id], flow-pending-tile');
    // Every link / source / data attribute in a tile, so the task's ID is found however Flow labels it.
    const refs = t => [t, ...qa('*', t)].flatMap(e => [...e.attributes].filter(x => /^(href|src|data-|id$|aria-label)/.test(x.name)).map(x => x.value)).join(' ').toLowerCase();
    const want = ids.map(x => String(x).toLowerCase());
    let tile = tiles.find(t => { const r = refs(t); return want.some(id => r.includes(id)); });
    out.matched = !!tile; out.tiles = tiles.length;
    if (!tile && strict) {
      out.notFound = true; out.error = '项目里还没有这条任务的视频';
      // Show how Flow labels tiles, for troubleshooting (first 3 tiles).
      out.sample = tiles.slice(0, 3).map(t => [t.localName, ...[t, ...qa('a,img,video,[data-tile-id]', t)].flatMap(e => [...e.attributes].filter(x => /^(href|src|data-tile-id|data-)/.test(x.name)).map(x => `${x.name}=${x.value.replace(/^https?:\/\//, '').slice(0, 70)}`))].slice(0, 8).join(' ')).join(' || ');
      return out;
    }
    if (tile && (q('flow-pending-tile', tile) || tile.localName === 'flow-pending-tile' || /\d+\s*%/.test(clean(tile.textContent)))) { out.pending = true; out.error = '仍在生成中'; return out; }
    const tileText = stripIcons(tile) || clean(tile?.innerText || tile?.textContent);
    if (tile && FAIL.test(tileText) && !UPSCALE_ONLY_FAIL.test(tileText)) { return applyFlowFailureToOut(out, tileText); }
    tile = tile || tiles.find(t => q('video, img', t) && !q('flow-pending-tile', t));
    if (!tile) { out.error = '页面上没有找到视频图块'; return out; }
    out.tileId = tile.getAttribute('data-tile-id') || '';
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) tile.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    await sleep(500);
    const more = await waitFor(() => qa('button', tile).find(b => qa('mat-icon', b).some(m => clean(m.textContent) === 'more_vert')), 4000, 200);
    if (!more) { out.error = '图块上没有“更多”按钮'; return out; }
    more.click(); out.steps.push('打开更多菜单');
    const dl = await waitFor(() => qa('flow-menu-item, [role="menuitem"]').filter(visible).find(i => qa('mat-icon', i).some(m => clean(m.textContent) === 'download') || /下载|下載|download/i.test(label(i))), 4000, 200);
    if (!dl) { out.menu = qa('flow-menu-item, [role="menuitem"]').filter(visible).map(label); await closeOverlays(); out.error = '菜单里没有“下载”'; return out; }
    (q('button', dl) || dl).click(); out.steps.push('点击下载');
    await sleep(800);
    const options = qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible);
    out.options = options.map(label).slice(0, 12);
    const notUpscale = o => !/gif|1080|2k|4k|放大|upscal/i.test(label(o));
    const pick = (resNum && options.find(o => new RegExp(resNum + 'p', 'i').test(label(o)) && notUpscale(o))) ||
      options.find(o => /原始|original|720p|360p/i.test(label(o)) && notUpscale(o)) ||
      options.find(o => /\d{3,4}p|下载|download/i.test(label(o)) && notUpscale(o));
    if (pick) { pick.click(); out.steps.push('选择 ' + label(pick).slice(0, 30)); }
    out.ok = true;
    return out;
  }

  // ---- Download one video by its media ID, from its own page /project/<pid>/edit/<mediaId>. ----
  // Video tiles carry no media ID (only the prompt text), so the tile grid cannot identify a
  // task's video; the edit page can. Flow's download: as29s → signed URL → fetch → blob →
  // <a download>.click() → revokeObjectURL right away. We catch that click (Flow's own file is
  // never saved), keep the blob alive, and hand its bytes to the background as base64.
  // ---- Fast path: ask Flow (its own as29s call, same as its download menu) for the signed
  // download URL of each candidate ID. Only the video's own ID answers with a URL; workflow /
  // project IDs answer empty. No menus, no page changes. ~1 s per ID. ----
  const AS29S_POLICY_SPECIFIC_RE = /(?:POLICY_VIOLATION[A-Z0-9_]*|RAI_(?:FILTER|BLOCKED)[A-Z0-9_]*|SAFETY_REASON[A-Z0-9_]*|UNSAFE_GENERATION[A-Z0-9_]*|PUBLIC_ERROR_MINOR[A-Z0-9_]*|PUBLIC_ERROR_PROMINENT_PEOPLE[A-Z0-9_]*)/i;
  const AS29S_UNUSUAL_RE = /(?:PUBLIC_ERROR_)?(?:UNUSUAL_ACTIVITY|ABUSE)[A-Z0-9_]*/i;
  const AS29S_QUOTA_RE = /(?:RESOURCE_EXHAUSTED|INSUFFICIENT_CREDITS)[A-Z0-9_]*/i;
  const AS29S_INVALID_RE = /INVALID_ARGUMENT[A-Z0-9_]*/i;
  const AS29S_PUBLIC_ERROR_RE = /PUBLIC_ERROR_[A-Z0-9_]*/i;
  const AS29S_STATUS_FAIL_RE = /MEDIA_GENERATION_STATUS_(?:FAILED|CANCELLED|CANCELED|REJECTED|BLOCKED)/i;
  const AS29S_POLICY_RE = /(?:PUBLIC_ERROR_[A-Z0-9_]+|POLICY_VIOLATION[A-Z0-9_]*|RAI_(?:FILTER|BLOCKED)[A-Z0-9_]*|SAFETY_REASON[A-Z0-9_]*|UNSAFE_GENERATION[A-Z0-9_]*)/i;
  const AS29S_FAIL_RE = /MEDIA_GENERATION_STATUS_(?:FAILED|CANCELLED|CANCELED|REJECTED|BLOCKED)|PUBLIC_ERROR|POLICY_VIOLATION|RAI_(?:FILTER|BLOCKED)|SAFETY_REASON|UNSAFE_GENERATION|UNUSUAL_ACTIVITY|ABUSE|RESOURCE_EXHAUSTED|INSUFFICIENT_CREDITS|INVALID_ARGUMENT/i;
  const AS29S_PENDING_RE = /MEDIA_GENERATION_STATUS_(?:PENDING|ACTIVE|RUNNING|IN_PROGRESS|QUEUED|PROCESSING|GENERATING|STARTING|RENDERING)/i;
  function classifyAs29sError(text) {
    if (!text) return { errorClass: '', policyCode: '', code: '', refusalMessage: '', rawReason: '' };
    const ref = classifyFlowRefusal(text);
    if (ref.matched) {
      return { errorClass: 'policy', policyCode: ref.policyCode, code: ref.policyCode, refusalMessage: ref.message, rawReason: ref.rawReason };
    }
    const specificPolicy = text.match(AS29S_POLICY_SPECIFIC_RE);
    if (specificPolicy) return { errorClass: 'policy', policyCode: specificPolicy[0], code: specificPolicy[0], refusalMessage: '', rawReason: '' };
    const unusual = text.match(AS29S_UNUSUAL_RE);
    if (unusual) return { errorClass: 'unusual', policyCode: '', code: unusual[0], refusalMessage: '', rawReason: '' };
    const quota = text.match(AS29S_QUOTA_RE);
    if (quota) return { errorClass: 'quota', policyCode: '', code: quota[0], refusalMessage: '', rawReason: '' };
    const invalid = text.match(AS29S_INVALID_RE);
    if (invalid) return { errorClass: 'invalid', policyCode: '', code: invalid[0], refusalMessage: '', rawReason: '' };
    const pubErr = text.match(AS29S_PUBLIC_ERROR_RE);
    if (pubErr) return { errorClass: 'policy', policyCode: pubErr[0], code: pubErr[0], refusalMessage: '', rawReason: '' };
    const statusFail = text.match(AS29S_STATUS_FAIL_RE);
    if (statusFail) return { errorClass: 'failed', policyCode: '', code: statusFail[0], refusalMessage: '', rawReason: '' };
    return { errorClass: '', policyCode: '', code: '', refusalMessage: '', rawReason: '' };
  }
  async function signedUrls(ids) {
    const G = W.WIZ_global_data;
    if (!G || !G.SNlM0e) return { ok: false, error: '页面没有登录信息（WIZ_global_data）' };
    const out = { ok: true, items: [] };
    await Promise.all(ids.slice(0, 12).map(async id => {
      const url = `/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=as29s&source-path=${encodeURIComponent(location.pathname)}&bl=${encodeURIComponent(G.cfb2h || '')}&f.sid=${encodeURIComponent(G.FdrFJe || '')}&hl=${encodeURIComponent(document.documentElement.lang || 'zh-CN')}&_reqid=${100000 + Math.floor(Math.random() * 800000)}&rt=c`;
      const body = 'f.req=' + encodeURIComponent(JSON.stringify([[['as29s', JSON.stringify([id]), null, 'generic']]])) + '&at=' + encodeURIComponent(G.SNlM0e) + '&';
      try {
        const init = { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8', 'x-same-domain': '1' }, body };
        const resp = await W.fetch(url, typeof cloneInto === 'function' ? cloneInto(init, W) : init);
        if (!resp.ok) {
          out.items.push({ id, status: resp.status, url: null, videoId: null, failed: false, explicitPolicy: false, errorClass: '', pending: false, statusCode: '', policyCode: '', snippet: '', error: `HTTP ${resp.status}` });
          return;
        }
        const text = String(await resp.text()).replace(/\\+u0026/g, '&').replace(/\\+u003d/g, '=').replace(/\\+\//g, '/');
        const m = text.match(/https:\/\/flow-content\.google\/video\/([A-Za-z0-9_-]+)\?[^"'\s<>\\]*Signature=[^"'\s<>\\]*/);
        const cls = m ? { errorClass: '', policyCode: '', code: '' } : classifyAs29sError(text);
        const statusMatch = text.match(/MEDIA_GENERATION_STATUS_[A-Z0-9_]+/i);
        const fail = Boolean(cls.errorClass) && !m;
        const pending = AS29S_PENDING_RE.test(text);
        const cleanSnippet = text
          .replace(/^\)\]\}'\s*/, '')
          .replace(/Signature=[^"'\s<>\\&]+/g, 'Signature=***')
          .replace(/\s+/g, ' ')
          .slice(0, 220);
        out.items.push({
          id,
          status: resp.status,
          url: m ? m[0] : null,
          videoId: m ? m[1] : null,
          failed: fail,
          explicitPolicy: cls.errorClass === 'policy',
          errorClass: cls.errorClass,
          pending: pending && !m && !fail,
          statusCode: statusMatch ? statusMatch[0] : (cls.errorClass && cls.errorClass !== 'policy' ? cls.code : ''),
          policyCode: cls.policyCode,
          refusalMessage: cls.refusalMessage || '',
          rawReason: cls.rawReason || '',
          snippet: m ? '' : cleanSnippet
        });
      } catch (e) { out.items.push({ id, url: null, videoId: null, failed: false, explicitPolicy: false, errorClass: '', pending: false, statusCode: '', policyCode: '', snippet: '', error: String(e && e.message || e) }); }
    }));
    return out;
  }

  function normalizeFifeDownloadUrl(rawUrl) {
    if (!rawUrl) return null;
    let u = String(rawUrl).trim();
    if (u.startsWith('/asb/')) u = location.origin + u;
    if (/\/asb\/[A-Za-z0-9_-]+/.test(u)) {
      u = u.replace(/=[A-Za-z0-9_-]+$/, '') + '=d';
    }
    return u;
  }

  async function imageUrls(ids, fetchBytes = false) {
    const G = W.WIZ_global_data;
    if (!G || !G.SNlM0e) return { ok: false, error: '页面没有登录信息（WIZ_global_data）' };
    const out = { ok: true, items: [] };
    await Promise.all((ids || []).slice(0, 12).map(async id => {
      const url = `/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=as29s&source-path=${encodeURIComponent(location.pathname)}&bl=${encodeURIComponent(G.cfb2h || '')}&f.sid=${encodeURIComponent(G.FdrFJe || '')}&hl=${encodeURIComponent(document.documentElement.lang || 'zh-CN')}&_reqid=${100000 + Math.floor(Math.random() * 800000)}&rt=c`;
      const body = 'f.req=' + encodeURIComponent(JSON.stringify([[['as29s', JSON.stringify([id, null, [1]]), null, 'generic']]])) + '&at=' + encodeURIComponent(G.SNlM0e) + '&';
      try {
        const init = { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8', 'x-same-domain': '1' }, body };
        const resp = await W.fetch(url, typeof cloneInto === 'function' ? cloneInto(init, W) : init);
        if (!resp.ok) {
          out.items.push({ id, status: resp.status, url: null, failed: false, explicitPolicy: false, pending: false, error: `HTTP ${resp.status}` });
          return;
        }
        const text = String(await resp.text()).replace(/\\+u0026/g, '&').replace(/\\+u003d/g, '=').replace(/\\+\//g, '/').replace(/\\+"/g, '"');
        const fife = text.match(/https:\/\/(?:lh3\.googleusercontent\.com|flow\.google\.com)\/asb\/[A-Za-z0-9_-]+(?:=[A-Za-z0-9_-]+)?/)
          || text.match(/(?<![A-Za-z0-9_])\/asb\/[A-Za-z0-9_-]+(?:=[A-Za-z0-9_-]+)?/)
          || text.match(/https:\/\/flow-content\.google\/(?:image|media)\/[A-Za-z0-9_-]+\?[^"'\s<>\\]*/);
        const dlUrl = fife ? normalizeFifeDownloadUrl(fife[0]) : null;
        const cls = dlUrl ? { errorClass: '', policyCode: '', code: '', refusalMessage: '', rawReason: '' } : classifyAs29sError(text);
        const fail = Boolean(cls.errorClass || AS29S_FAIL_RE.test(text)) && !dlUrl;
        const pending = AS29S_PENDING_RE.test(text);
        const unusual = !dlUrl && cls.errorClass === 'unusual';
        const explicitPolicy = !dlUrl && cls.errorClass === 'policy';
        const item = {
          id,
          status: resp.status,
          url: dlUrl,
          failed: fail,
          unusual,
          explicitPolicy,
          errorClass: cls.errorClass,
          policyCode: cls.policyCode || '',
          statusCode: cls.errorClass && cls.errorClass !== 'policy' ? (cls.code || '') : '',
          refusalMessage: cls.refusalMessage || '',
          pending: pending && !dlUrl && !fail
        };
        if (dlUrl && fetchBytes) {
          try {
            // Use WebExtension content-script native fetch (not W.fetch) so cross-origin lh3.googleusercontent.com/asb/... bypasses page CORS while carrying the tab's container Google cookies.
            const imgResp = await fetch(dlUrl, { method: 'GET', credentials: 'include' });
            const ct = String(imgResp.headers?.get?.('content-type') || '').toLowerCase();
            if (imgResp.ok && !/^(text\/html|application\/xhtml)/i.test(ct) && !/accounts\.google\.com/i.test(imgResp.url || '')) {
              const blob = await imgResp.blob();
              if (blob && blob.size > 1024) {
                const dataUrl = await new Promise((ok, failFr) => {
                  const fr = new FileReader();
                  fr.addEventListener('load', () => ok(String(fr.result)));
                  fr.addEventListener('error', () => failFr(new Error('FileReader 失败')));
                  fr.readAsDataURL(blob);
                });
                item.b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
                item.mimeType = blob.type || ct.split(';')[0] || 'image/png';
                item.bytes = blob.size;
              }
            } else {
              item.fetchStatus = imgResp.status;
              item.fetchCt = ct;
            }
          } catch (fe) {
            item.fetchError = String(fe && fe.message || fe);
          }
        }
        out.items.push(item);
      } catch (e) { out.items.push({ id, error: String(e && e.message || e) }); }
    }));
    return out;
  }

  // Flow's "下载项目吗？…ZIP" confirmation: always cancel it (we never download whole projects).
  async function cancelZipDialog() {
    const dlg = qa('mat-dialog-container, [role="dialog"], [role="alertdialog"]').filter(visible).find(d => /zip/i.test(d.textContent || ''));
    if (!dlg) return false;
    const cancel = qa('button', dlg).find(b => !isForbiddenClickText(b) && /取消|cancel/i.test(label(b)));
    if (cancel) cancel.click(); else escapeKey();
    await sleep(500); return true;
  }
  async function mediaDownload(mediaId, wantRes) {
    const out = { steps: [] };
    const resLabel = String(wantRes || '720p').trim().toLowerCase() === '360p' ? '360p' : '720p';
    const resNum = resLabel.slice(0, 3);
    if (!location.pathname.includes('/edit/' + mediaId)) { out.notFound = true; out.error = '视频页没有打开（' + location.pathname + '）'; return out; }
    // Only the ⋮ of the video viewer itself (flow-editor-header). The project header has its own ⋮
    // whose “下载” downloads the WHOLE project as a ZIP: never touch that one.
    // Wide window: the viewer header shows a ⬇ button directly; narrow window: it is inside ⋮.
    const headerBtn = icon => qa('flow-editor-dispatcher flow-editor-header button').filter(visible)
      .find(b => qa('mat-icon', b).some(m => clean(m.textContent) === icon));
    const scanViewerRefusal = () => {
      const tf = collectToastFailures()[0] || collectTileCardFailures()[0] || '';
      if (tf) return tf;
      const disp = q('flow-editor-dispatcher');
      if (disp) {
        const clone = disp.cloneNode ? disp.cloneNode(true) : null;
        if (clone) {
          qa(`${PROMPT_OR_SETTINGS_EXCLUDE_SEL}, mat-icon, .google-symbols, [class*="symbol"]`, clone).forEach(n => n.remove());
          const dt = clean(clone.textContent);
          if (dt && (FLOW_AUDIO_REFUSAL_RE.test(dt) || FLOW_MINOR_SAFETY_RE.test(dt))) {
            const m = dt.match(new RegExp('.{0,20}(?:' + FLOW_AUDIO_REFUSAL_RE.source + '|' + FLOW_MINOR_SAFETY_RE.source + ').{0,120}', 'i'));
            return cleanRefusalReason(m ? m[0] : dt);
          }
        }
      }
      return '';
    };
    await waitFor(() => headerBtn('download') || headerBtn('more_vert') || scanViewerRefusal(), 12000, 300);
    const more = headerBtn('download') || headerBtn('more_vert');
    const viewerFail = scanViewerRefusal();
    const text = clean(document.body.innerText || document.body.textContent);
    if (viewerFail) return applyFlowFailureToOut(out, viewerFail);
    if (FAIL.test(text) && !UPSCALE_ONLY_FAIL.test(text)) {
      const hit = (text.match(new RegExp('.{0,40}' + FAIL.source + '.{0,80}', 'i')) || [text])[0];
      return applyFlowFailureToOut(out, hit);
    }
    // Video page did not open but the project still has a video generating: probably ours, wait.
    const generating = qa('flow-pending-tile').length || qa('flow-grid-tile-container').some(t => /\d+\s*%/.test(clean(t.textContent)));
    if (!more) { if (/\d+\s*%/.test(text) || (!q('flow-editor-dispatcher') && generating)) { out.pending = true; out.error = '仍在生成中'; } else { out.emptyViewer = !q('flow-editor-dispatcher video, video'); out.error = q('flow-editor-dispatcher') ? '视频页上没有“更多”按钮' : '视频页没有打开'; } return out; }
    await cancelZipDialog();
    await closeOverlays();
    let dl = headerBtn('download');
    if (!dl) {
      more.click(); out.steps.push('打开更多菜单');
      dl = await waitFor(() => qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible)
        .find(i => qa('mat-icon', i).some(m => clean(m.textContent) === 'download') && (/媒体|媒體|media/i.test(label(i)) || i.getAttribute('aria-haspopup') === 'menu')), 5000, 200);
    }
    if (!dl) { out.menu = qa('.cdk-overlay-container button').filter(visible).map(label); await closeOverlays(); out.pending = true; out.error = '菜单里还没有“下载”（可能仍在生成）'; return out; }
    // Catch Flow's <a download> click in the isolated Xray sandbox and keep its blob alive until we have read it.
    const origRevoke = W.URL.revokeObjectURL;
    const cap = {};
    const onAnchorClick = ev => {
      try {
        const path0 = typeof ev?.composedPath === 'function' ? ev.composedPath()[0] : null;
        const a = (path0 && path0.closest ? path0.closest('a') : null) || ev?.target?.closest?.('a');
        if (!a) return;
        const h = String(a.getAttribute('href') || a.href || '').trim();
        if (!h) return;
        if (a.hasAttribute('download') || /^blob:/i.test(h)) {
          if (!cap.href) {
            cap.href = String(a.href || h);
            cap.name = String(a.download || '');
          }
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      } catch (_) {}
    };
    const clickTarget = typeof window.addEventListener === 'function' ? window : document;
    clickTarget.addEventListener?.('click', onAnchorClick, true);
    W.URL.revokeObjectURL = exportFunction(function (u) { if (u === cap.href) return undefined; return origRevoke.call(W.URL, u); }, W);
    try {
      // The quality list is a sub-menu: a click during the menu's opening animation is ignored,
      // so wait a moment and click again if it does not open.
      const notUpscale = o => !/gif|1080|2k|4k|放大|upscal/i.test(label(o));
      const findPick = () => {
        const items = qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible);
        return items.find(o => new RegExp(resNum + 'p', 'i').test(label(o)) && notUpscale(o)) ||
          items.find(o => /原始|original|720p|360p/i.test(label(o)) && notUpscale(o));
      };
      let pick = null;
      for (let i = 0; i < 4 && !pick && !cap.href; i++) {
        await sleep(400);
        if (cap.href || (i && !dl.isConnected)) break;
        dl.click(); if (!i) out.steps.push('点击下载');
        pick = await waitFor(() => cap.href ? 'direct' : findPick(), 2500, 150);
      }
      const hasVideoEl = () => !!q('flow-editor-dispatcher video, video');
      // Direct download may still be fetching the file when the menu closes (only when a real video element is mounted).
      if (!pick && !cap.href && hasVideoEl()) await waitFor(() => cap.href, 20000, 300);
      if (cap.href) { if (pick !== 'direct') pick = 'direct'; out.steps.push('“下载”直接给出了视频文件'); }
      out.options = qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible).map(label).slice(0, 16);
      if (!pick) {
        if (!hasVideoEl() && !generating && out.options.length === 0) out.emptyViewer = true;
        out.error = `下载菜单里没有“${resLabel} 原始尺寸”`;
        return out;
      }
      if (pick !== 'direct') {
        if (pick.disabled || pick.getAttribute('aria-disabled') === 'true') { out.pending = true; out.error = `${resLabel} 还不能下载（可能仍在生成）`; return out; }
        pick.click(); out.steps.push('选择 ' + label(pick).slice(0, 30));
      }
      await waitFor(() => cap.href, 120000, 300);
      if (!cap.href) { out.error = `点了 ${resLabel} 但 2 分钟内 Flow 没有给出视频文件`; return out; }
      out.flowName = cap.name;
      const resp = await W.fetch(cap.href);
      const blob = await resp.blob();
      out.size = blob.size; out.type = blob.type;
      const dataUrl = await new Promise((ok, fail) => { const fr = new FileReader();
        fr.addEventListener('load', () => ok(String(fr.result))); fr.addEventListener('error', () => fail(new Error('FileReader 失败'))); fr.readAsDataURL(blob); });
      out.b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      out.ok = true;
      return out;
    } catch (e) { out.error = '读取视频文件失败：' + (e && e.message || e); return out; }
    finally {
      try { clickTarget.removeEventListener?.('click', onAnchorClick, true); } catch (_) {}
      W.URL.revokeObjectURL = origRevoke;
      if (cap.href) try { origRevoke.call(W.URL, cap.href); } catch (_) {}
      await cancelZipDialog();
      await closeOverlays();
    }
  }

  async function imageMediaDownload(mediaId, wantRes) {
    const out = { steps: [], urlPath: location.pathname };
    const want2k = String(wantRes || '720').trim().toLowerCase() === '2k';
    if (!location.pathname.includes('/edit/' + mediaId)) { out.notFound = true; out.error = '图片详情页没有打开（' + location.pathname + '）'; return out; }
    const headerBtn = icon => {
      const scoped = qa('flow-editor-dispatcher flow-editor-header button, flow-editor-header button').filter(visible)
        .find(b => qa('mat-icon', b).some(m => clean(m.textContent) === icon));
      if (scoped) return scoped;
      return qa('button').filter(visible).find(b =>
        qa('mat-icon', b).some(m => clean(m.textContent) === icon)
        && !/项目|project|zip/i.test(label(b))
        && (icon === 'download' || b.closest('flow-editor-dispatcher, flow-editor-header, flow-image-editor'))
      );
    };
    const more = await waitFor(() => headerBtn('download') || headerBtn('more_vert'), 15000, 300);
    out.headerBtns = qa('flow-editor-dispatcher button, flow-editor-header button').filter(visible).map(b => label(b).slice(0, 30)).filter(Boolean).slice(0, 12);
    const text = clean(document.body.innerText);
    if (FAIL.test(text)) { out.failed = (text.match(new RegExp('.{0,40}' + FAIL.source + '.{0,40}', 'i')) || [text])[0].slice(0, 120); out.error = '生成失败：' + out.failed; return out; }
    const generating = qa('flow-pending-tile').length || qa('flow-grid-tile-container').some(t => /\d+\s*%/.test(clean(t.textContent)));
    if (!more) {
      if (/\d+\s*%/.test(text) || (!q('flow-editor-dispatcher') && generating)) { out.pending = true; out.error = '仍在生成中'; }
      else out.error = q('flow-editor-dispatcher') ? '图片页上没有下载按钮' : '图片页没有打开';
      return out;
    }
    await cancelZipDialog();
    await closeOverlays();
    let dl = headerBtn('download');
    if (!dl) {
      more.click(); out.steps.push('打开更多菜单');
      dl = await waitFor(() => qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible)
        .find(i => qa('mat-icon', i).some(m => clean(m.textContent) === 'download') || /下载|下載|download/i.test(label(i))), 5000, 200);
    }
    if (!dl) { out.menu = qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible).map(label); await closeOverlays(); out.error = '菜单里还没有“下载”'; return out; }
    const detectingObjectsToast = () => qa('.mat-mdc-snack-bar-container, .mat-mdc-snack-bar-label, [role="status"], [role="alert"], snack-bar-container')
      .filter(visible)
      .some(e => /正在检测对象|正在偵測物件|detecting\s*objects/i.test(clean(e.textContent)));
    if (detectingObjectsToast()) {
      out.steps.push('等待对象检测完成');
      await waitFor(() => !detectingObjectsToast(), 5000, 250);
    }
    const origRevoke = W.URL.revokeObjectURL, origCreate = W.URL.createObjectURL;
    const cap = {};
    const onDocClick = ev => {
      try {
        const path0 = typeof ev?.composedPath === 'function' ? ev.composedPath()[0] : null;
        const a = (path0 && path0.closest ? path0.closest('a') : null) || ev?.target?.closest?.('a');
        if (!a) return;
        const h = String(a.getAttribute('href') || a.href || '').trim();
        if (!h) return;
        if (a.hasAttribute('download') || /^blob:/i.test(h) || /\/asb\//i.test(h) || /flow-content\.google/i.test(h)) {
          if (!cap.href) {
            cap.href = String(a.href || h);
            cap.name = String(a.download || '');
          }
          ev.preventDefault();
          ev.stopImmediatePropagation?.();
        }
      } catch (_) {}
    };
    window.addEventListener?.('click', onDocClick, true);
    document.addEventListener('click', onDocClick, true);
    W.URL.createObjectURL = exportFunction(function (obj) {
      const u = origCreate.call(W.URL, obj);
      if (!cap.blobUrl && obj && obj.size > 10000 && /^image\//i.test(obj.type || '')) cap.blobUrl = String(u);
      return u;
    }, W);
    W.URL.revokeObjectURL = exportFunction(function (u) { if (u === cap.href || u === cap.blobUrl) return undefined; return origRevoke.call(W.URL, u); }, W);
    const upgradeDialogVisible = () => qa('mat-dialog-container, [role="dialog"]').filter(visible)
      .some(d => /(升级方案|升級方案|upgrade|Google\s*One|AI\s*Pro|AI\s*Ultra|订阅|訂閱|点数不足|點數不足|not enough credits)/i.test(clean(d.textContent)));
    const UPSCALE_FAIL_RE = /(高清重塑失败|重塑失败|放大失败|upscale\s*failed|couldn['’]t\s*upscale|failed\s*to\s*upscale)/i;
    const upscaleFailToast = () => {
      const hit = qa('.cdk-overlay-pane, .mat-mdc-snack-bar-container, .mat-mdc-snack-bar-label, [class*="toast" i], [class*="snack" i], [role="status"], [role="alert"], snack-bar-container')
        .filter(visible)
        .find(e => UPSCALE_FAIL_RE.test(clean(e.textContent)));
      if (hit) return hit;
      if (!UPSCALE_FAIL_RE.test(document.body?.innerText || '')) return null;
      const boxes = qa('div, section, aside').filter(el => visible(el) && UPSCALE_FAIL_RE.test(clean(el.textContent)));
      return boxes.find(el => !boxes.some(other => other !== el && el.contains(other))) || null;
    };
    const closeUpscaleFailToast = toastEl => {
      const rootBox = toastEl?.closest?.('.mat-mdc-snack-bar-container, snack-bar-container, [role="status"], [role="alert"], .cdk-overlay-pane') || toastEl;
      const scopeList = [rootBox, rootBox?.parentElement].filter(Boolean);
      for (const scope of scopeList) {
        const closeBtn = qa('button, [role="button"]', scope).filter(visible).find(b => {
          const lbl = label(b);
          const icon = clean(q('mat-icon', b)?.textContent);
          return icon === 'close' || /^(close|关闭|關閉|dismiss)$/i.test(lbl) || /关闭|關閉|\bclose\b/i.test(lbl);
        });
        if (closeBtn) { try { closeBtn.click(); } catch (_) {} return; }
      }
    };
    try {
      const findPick = () => {
        const items = qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item').filter(visible);
        if (want2k) return items.find(o => /2k|2048/i.test(label(o)));
        return items.find(o => /1k|原始尺寸|original/i.test(label(o)) && !/(2k|4k)/i.test(label(o)));
      };
      const maxAttempts = want2k ? 2 : 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        cap.href = ''; cap.name = ''; cap.blobUrl = '';
        window.__bam2kCapturedByBg = false;
        if (attempt > 0) {
          await closeOverlays();
          dl = headerBtn('download');
          if (!dl) {
            const moreBtn = headerBtn('more_vert');
            if (moreBtn) {
              moreBtn.click();
              dl = await waitFor(() => qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"]').filter(visible)
                .find(i => qa('mat-icon', i).some(m => clean(m.textContent) === 'download') || /下载|下載|download/i.test(label(i))), 5000, 200);
            }
          }
          if (!dl) { out.error = '重试 2K 下载时未找到下载按钮'; return out; }
        }
        let pick = null;
        for (let i = 0; i < 4 && !pick && !cap.href; i++) {
          await sleep(400);
          if (cap.href || (i && !dl.isConnected)) break;
          (q('button', dl) || dl).click(); if (!i && attempt === 0) out.steps.push('点击下载');
          pick = await waitFor(() => (!want2k && cap.href) ? 'direct' : findPick(), 2500, 150);
        }
        out.options = qa('.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item').filter(visible).map(o => label(o).slice(0, 40)).slice(0, 16);
        if (!pick) {
          if (!want2k && cap.href) pick = 'direct';
          else { out.error = want2k ? '下载菜单里没有“2K 高清重塑”选项' : '下载菜单里没有“1K 原始尺寸”选项'; return out; }
        }
        if (pick !== 'direct') {
          const btnEl = q('button', pick) || pick;
          if (btnEl.disabled || btnEl.getAttribute('aria-disabled') === 'true' || pick.getAttribute('aria-disabled') === 'true') {
            if (want2k) {
              out.upgradeRequired = true;
              out.error = '该账号不支持 2K 高清重塑（选项已禁用），请改用 720 分辨率';
              return out;
            }
            out.pending = true; out.error = '1K 原始尺寸暂不可下载'; return out;
          }
          btnEl.click(); out.steps.push('选择 ' + label(pick).slice(0, 30));
        }
        const waitLimit = want2k ? 75000 : 45000;
        const got = await waitWall(() => {
          if (cap.href || cap.blobUrl) return 'href';
          if (want2k && window.__bam2kCapturedByBg) return 'bg_captured';
          if (want2k && upgradeDialogVisible()) return 'upgrade';
          if (want2k && upscaleFailToast()) return 'upscale_fail';
          return null;
        }, waitLimit, 300);
        if (got === 'bg_captured') {
          out.ok = true;
          out.bgCaptured = true;
          return out;
        }
        if (got === 'upgrade') {
          out.upgradeRequired = true;
          out.error = '该账号不支持 2K 高清重塑（触发升级方案弹窗），请改用 720 分辨率';
          return out;
        }
        if (got === 'upscale_fail') {
          const failEl = upscaleFailToast();
          closeUpscaleFailToast(failEl);
          out.steps.push(`2K 第 ${attempt + 1} 次触发「高清重塑失败」`);
          if (attempt + 1 < maxAttempts) {
            await sleep(2500);
            continue;
          }
          out.error = 'Google Flow 服务端返回「高清重塑失败！」（已自动重试 2 次）';
          return out;
        }
        break;
      }
      const finalHref = cap.href || cap.blobUrl || '';
      if (!finalHref) {
        out.toast = qa('.mat-mdc-snack-bar-label, [role="status"], [role="alert"], mat-dialog-container').filter(visible).map(e => clean(e.textContent).slice(0, 100)).filter(Boolean).slice(0, 4);
        out.error = want2k ? '点击 2K 高清重塑后超过 75 秒未返回图片' : '点击下载后未返回图片文件';
        return out;
      }
      out.flowName = cap.name || '';
      if (/^https:\/\//i.test(finalHref)) {
        out.url = finalHref;
        out.ok = true;
        return out;
      }
      const readImageBytes = async () => {
        const getInit = { method: 'GET', credentials: 'include' };
        const resp = /^blob:/i.test(finalHref)
          ? await W.fetch(finalHref)
          : await fetch(finalHref, getInit);
        const blob = await resp.blob();
        out.size = blob.size; out.type = blob.type;
        const dataUrl = await new Promise((ok, fail) => {
          const fr = new FileReader();
          fr.addEventListener('load', () => ok(String(fr.result)));
          fr.addEventListener('error', () => fail(new Error('FileReader 失败')));
          fr.readAsDataURL(blob);
        });
        return dataUrl.slice(dataUrl.indexOf(',') + 1);
      };
      let readTimer;
      try {
        out.b64 = await Promise.race([
          readImageBytes(),
          new Promise((_, rej) => { readTimer = setTimeout(() => rej(Error('读取图片字节超时（25 秒）')), 25000); })
        ]);
      } finally {
        clearTimeout(readTimer);
      }
      out.ok = true;
      return out;
    } catch (e) {
      out.error = '读取图片文件失败：' + (e && e.message || e);
      return out;
    } finally {
      try { window.removeEventListener?.('click', onDocClick, true); } catch (_) {}
      try { document.removeEventListener('click', onDocClick, true); } catch (_) {}
      W.URL.revokeObjectURL = origRevoke; W.URL.createObjectURL = origCreate;
      if (cap.href && /^blob:/i.test(cap.href)) try { origRevoke.call(W.URL, cap.href); } catch (_) {}
      if (cap.blobUrl && cap.blobUrl !== cap.href) try { origRevoke.call(W.URL, cap.blobUrl); } catch (_) {}
      await cancelZipDialog();
      await closeOverlays();
    }
  }

  const frameSlotsCount = () => frameSlots().length;
  window.__bamFlowLib = { version: LIB_VERSION, isForbiddenClickText, classifyFlowRefusal, signedUrls, imageUrls, mediaDownload, imageMediaDownload, W, sleep, q, qa, clean, visible, waitFor, waitWall, closeOverlays, editor, generateButton, buttonReady, settingsTrigger,
    applySettings, applyPaidSettings, verifyModelAndCost, verifyModelAndZeroCost, selectModelStrict, isLowerPriorityModelText, readPanelCostZeroAware, probePaidModel, readProjectTitle, renameProject, modelMatchesStrict, changeLogDialog, closeChangeLog, attachFirstFrame, attachEndFrame, attachSlotImage, slotImage, endSlotImage, slotImagesCount, frameSlotsCount, onboardingDialog, dismissOnboarding, dismissCookieConsent, dismissPromoDialogs, isAttachedChipBtn, addButtons, rightsDialog, acceptRights, snapshot, fast, fastReady, openSettings, settingsPanel, writePrompt, mediaState, unusualActivity, captureUnusualBaseline, clearPromptBox, readCredits, pageKind, createProject, tileDownload, disableAgent };
})();
