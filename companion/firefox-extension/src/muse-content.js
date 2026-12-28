/* 火狐多账户管理 · Muse 标签页安全协作脚本（按需注入、零侵入、不劫持 fetch/WS、MutationObserver + Port 0ms 事件流） */
(() => {
  'use strict';
  if (window.__bamMuseContentLoaded) return;
  window.__bamMuseContentLoaded = true;

  const HUD_HOST_ID = 'bam-muse-hud-host';
  const LIVE_PORT_NAME = 'bam-muse-live';
  const LIVE_THROTTLE_MS = 60;
  const ZH_T2S = {
    開: '开', 傳: '传', 發: '发', 審: '审', 準: '准', 許: '许', 儲: '储', 連: '连', 結: '结', 檔: '档',
    刪: '删', 頻: '频', 額: '额', 達: '达', 週: '周', 復: '复', 複: '复', 後: '后', 會: '会', 請: '请',
    訊: '讯', 語: '语', 圖: '图', 視: '视', 給: '给', 們: '们', 這: '这', 個: '个', 與: '与', 點: '点',
    擊: '击', 載: '载', 無: '无', 誤: '误', 絕: '绝', 違: '违', 規: '规', 級: '级', 創: '创', 數: '数',
    備: '备', 製: '制', 轉: '转', 續: '续', 錄: '录', 過: '过', 時: '时', 間: '间', 號: '号', 兩: '两',
    項: '项', 終: '终', 總: '总', 調: '调', 毀: '毁', 註: '注', 銷: '销', 記: '记', 內: '内', 確: '确',
    認: '认', 執: '执', 權: '权', 設: '设', 選: '选', 單: '单', 頁: '页', 標: '标', 籤: '签', 鈕: '钮',
    顯: '显', 隱: '隐', 閉: '闭', 關: '关', 動: '动', 斷: '断', 錯: '错', 險: '险', 護: '护', 鎖: '锁',
    碼: '码', 帳: '帐', 戶: '户', 組: '组', 長: '长', 員: '员', 協: '协', 處: '处', 檢: '检', 測: '测',
    試: '试', 報: '报', 計: '计', 統: '统', 資: '资', 庫: '库', 讀: '读', 寫: '写', 編: '编', 輯: '辑',
    變: '变', 還: '还', 進: '进', 來: '来', 說: '说', 話: '话', 問: '问', 體: '体', 驗: '验', 實: '实',
    現: '现', 應: '应', 當: '当', 幫: '帮', 讓: '让', 運: '运', 網: '网', 絡: '络', 鏈: '链', 遠: '远',
    區: '区', 類: '类', 別: '别', 種: '种', 樣: '样', 態: '态', 狀: '状', 環: '环', 夾: '夹', 稱: '称',
    層: '层', 順: '顺', 欄: '栏', 對: '对', 頭: '头', 裡: '里', 邊: '边', 側: '侧', 徑: '径', 線: '线',
    併: '并', 壓: '压', 縮: '缩', 裝: '装', 帶: '带', 導: '导', 壞: '坏', 為: '为', 嗎: '吗', 麼: '么',
    於: '于', 將: '将', 從: '从', 僅: '仅', 機: '机', 條: '条', 覽: '览', 蓋: '盖'
  };
  function normZh(str) {
    if (typeof window !== 'undefined' && typeof window.BAMMuseNativeOverlay?.normZh === 'function') {
      return window.BAMMuseNativeOverlay.normZh(str);
    }
    return String(str == null ? '' : str).replace(/[^\x00-\x7f]/g, ch => ZH_T2S[ch] || ch);
  }
  const NOISE_RE = /^(searched memories|heartbeat|预定任务|排定任務|查看所有|傳達心情|回覆|更多選項|在資料庫中顯示|附加檔案|通話|關閉面板|複製|Copy|Like|Dislike|Share|Regenerate|重试|Retry)$/i;
  const DATE_HEADER_RE = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(\s*,?\s*\d{4})?$/i;
  const APPROVE_RE = /^(?:allow|allow\s+once|allow\s+always|always\s+allow|allow\s+for\s+this\s+chat|approve|允许|允许一次|始终允许|总是允许|批准|通过|同意)$/i;
  const APPROVAL_TAB_BTN_RE = /^(?:批准|审核|去审核|查看审核|查看批准|Approvals?|Review)$/i;
  const REVIEW_BANNER_CTX_RE = /(?:(?:[一二三四五六七八九十两\d]+\s*(?:项|个)|多项)?任务需要(?:审核|批准)|Muse\s*·\s*需要(?:审核|批准)|需要(?:审核|批准)|待(?:审核|批准)|\b(?:Approval\s+needed|Review\s+needed)\b|\b(?:\d+|one|two|three|four|five|several|multiple)\s+tasks?\s+need(?:s)?\s+(?:review|approval)\b)/i;
  const APPROVAL_HISTORY_RE = /(?:批准记录|审核记录|approval\s+history|review\s+history)/i;
  const HIGH_RISK_RE = /(删除|清空|移除|销毁|覆盖|格式化|注销|(?:^|[^a-zA-Z])(delete|remove|drop|clear|destroy|reset|overwrite|wipe|revoke|format)(?:$|[^a-zA-Z])|rm\s+-rf)/i;
  const HIGH_RISK_CAMEL_RE = /([a-z](?:Delete|Remove|Drop|Clear|Destroy|Reset|Overwrite|Wipe|Revoke|Format)|(?:^|[^a-zA-Z])(?:delete|remove|drop|clear|destroy|reset|overwrite|wipe|revoke|format)[A-Z])/;
  const TOOL_CONFIRM_CTX_RE = /(?:工具调用|调用工具|请求调用|请求使用|想要调用|授权调用|MCP\s*工具|tool\s*call|wants\s+to\s+(?:use|run|call|upload)|permission\s+to\s+(?:run|use|upload)|call\s+tool|Muse\s*存储|Muse\s*storage|(?:批准|审核)请求|(?:approval|review)\s+request|需要(?:你)?(?:审核|批准)|允许\s*Muse\s*上传|上传(?:这个|此)?文件|创建公开(?:下载)?(?:链接|连结)|上传到远程存储|远程存储|muse\.ai\/files\/|remote[\s-]*storage|upload[\s-]*file|upload\s+this\s+file|create\s+(?:a\s+)?public\s+link)/i;
  const EXEMPT_PATH_RE = /\/(?:settings|connectors|mcp|account|profile)(?:\/|$|\?|#)/i;
  const STORAGE_APPROVAL_GROUP_RE = /(?:Muse\s*存储|Muse\s*storage|(?:批准|审核)请求|(?:approval|review)\s+request|Approval\s+needed|Review\s+needed|允许\s*Muse\s*上传|任务需要(?:审核|批准)|upload\s+this\s+file|create\s+(?:a\s+)?public\s+link|remote[\s-]*storage)/i;
  const STOP_BTN_RE = /^(?:停止|Stop|停止生成|Stop generating|中斷|中断|cancel|abort)$/i;
  const CONNECT_RE = /^(连接|Connect)$/i;
  const CONNECTED_RE = /(已连接|Connected)/i;
  const ERROR_PAGE_RE = /(出错了|出錯了|Something went wrong)/i;

  let managed = false;
  let observer = null;
  let autoApprove = true;
  let lastConnector = null;
  let lastLiveSig = '';
  let lastLivePushAt = 0;
  let liveThrottleTimer = null;
  let approvePending = false;
  let approveRafId = null;
  let approveTimerId = null;
  let livePort = null;
  let portReconnectTimer = null;
  let portReconnectDelay = 300;
  let lastHighRiskAlert = null;
  const clickedApprovals = new WeakSet();
  const blockedApprovals = new WeakMap();
  let lastApprovalTabClickAt = 0;

  function pageWin() {
    try { return (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window; }
    catch (_) { return window; }
  }

  function toPage(obj, wrap = false) {
    try {
      const w = pageWin();
      return (typeof cloneInto === 'function' && w !== window)
        ? cloneInto(obj, w, wrap ? { wrapReflectors: true } : undefined)
        : obj;
    } catch (_) { return obj; }
  }

  function matchDangerKeyword(text) {
    const s = normZh(text || '');
    if (!s) return '';
    const m1 = HIGH_RISK_RE.exec(s);
    if (m1) return String(m1[2] || m1[1] || m1[0]).trim();
    const m2 = HIGH_RISK_CAMEL_RE.exec(s);
    if (m2) return String(m2[1] || m2[0]).trim();
    return '';
  }

  function isVisible(el) {
    try {
      if (!el || !el.isConnected) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.id === HUD_HOST_ID) return false;
        if (cur.hasAttribute?.('hidden') || cur.hasAttribute?.('inert') || cur.getAttribute?.('aria-hidden') === 'true') return false;
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
        cur = cur.parentElement;
      }
      if (document.hidden) return true;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch (_) {
      return false;
    }
  }

  function isExcluded(el) {
    try {
      if (!el || el.closest(`aside, nav, [role="complementary"], #${HUD_HOST_ID}, [data-hatch-composer-chrome]`)) return true;
      if (document.hidden) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.left < 16 || r.left > window.innerWidth * 0.82);
    } catch (_) {
      return true;
    }
  }

  function isErrorPage() {
    try {
      const txt = (document.body?.innerText || '').trim();
      if (!txt || txt.length > 600) return false;
      return ERROR_PAGE_RE.test(txt) && !findComposer();
    } catch (_) {
      return false;
    }
  }

  function findComposer() {
    let best = null, bestScore = -1;
    try {
      for (const el of document.querySelectorAll('textarea, [contenteditable="true"]')) {
        if (!isVisible(el) || el.disabled || el.closest('aside, nav')) continue;
        const ph = ((el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
        let score = (el.tagName === 'TEXTAREA' ? 20 : 10);
        if (!document.hidden) {
          const r = el.getBoundingClientRect();
          score += (r.bottom / Math.max(1, window.innerHeight)) * 50 + (r.width > 180 ? 20 : 0);
        }
        if (/message|ask|chat|reply|send|muse|输入|輸入|发消息|發送|回复|对话/.test(ph)) score += 40;
        if (score > bestScore) { bestScore = score; best = el; }
      }
    } catch (_) {}
    return best;
  }

  function isNeedLogin() {
    try {
      if (/\/(login|signin|auth)\b/i.test(location.pathname)) return true;
      return !findComposer() && !![...document.querySelectorAll('button, a')].find(
        el => isVisible(el) && /^(登录|登入|Sign in|Log in|Continue with Google)$/i.test((el.textContent || '').trim())
      );
    } catch (_) {
      return false;
    }
  }

  function findSendButton(composer) {
    try {
      const root = composer.closest('form') || composer.closest('[data-hatch-composer]') || composer.parentElement?.parentElement || document;
      const slot = root.querySelector('[data-hatch-composer-action-slot]');
      const candidates = [
        ...(slot ? slot.querySelectorAll('button, [role="button"]') : []),
        ...root.querySelectorAll('button[type="submit"], button[aria-label*="傳送"], button[aria-label*="發送"], button[aria-label*="发送"], button[aria-label*="Send"], button')
      ];
      const cr = document.hidden ? null : composer.getBoundingClientRect();
      for (const b of candidates) {
        if (!isVisible(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
        const al = (b.getAttribute('aria-label') || '').toLowerCase();
        const txt = (b.textContent || '').trim();
        if (/附加檔案|附加|通話|關閉|移除|remove|delete|stop|停止|中斷|mic|voice/.test(al + ' ' + txt)) continue;
        if (slot && slot.contains(b)) return b;
        if (/send|发送|發送|傳送|submit|↑/i.test(al + ' ' + txt) || b.type === 'submit') return b;
        if (cr) {
          const br = b.getBoundingClientRect();
          if (Math.abs(br.bottom - cr.bottom) < 90 && br.left >= cr.left - 20 && b.querySelector('svg') && !txt) return b;
        }
      }
    } catch (_) {}
    return null;
  }

  function countInChatOutsideInput(needle, composer) {
    try {
      const key = String(needle || '').trim().slice(0, 48);
      if (!key || !document.body) return 0;
      let count = 0, node;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while ((node = walker.nextNode())) {
        const p = node.parentElement;
        if (!p || (composer && (p === composer || composer.contains(p))) || isExcluded(p)) continue;
        if ((node.nodeValue || '').includes(key)) count++;
      }
      return count;
    } catch (_) {
      return 0;
    }
  }

  function dataUrlToFile(item, idx) {
    const parts = String(item?.dataUrl || item || '').split(',');
    const mime = (parts[0].match(/:(.*?);/) || [])[1] || 'image/png';
    const bin = atob(parts[1] || '');
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], (item && item.name) || `image_${idx}.png`, { type: mime });
  }

  function attachImagesSafe(composer, images) {
    try {
      const dt = new DataTransfer();
      images.forEach((img, i) => dt.items.add(dataUrlToFile(img, i)));
      const fileInput = document.querySelector('input[type="file"]');
      if (fileInput) {
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (composer) {
        composer.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
      }
    } catch (_) {}
  }

  function fillComposerSafe(composer, text) {
    try {
      const w = pageWin();
      const raw = composer.wrappedJSObject || composer;
      composer.focus();
      if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
        const proto = composer.tagName === 'TEXTAREA'
          ? (w.HTMLTextAreaElement?.prototype || window.HTMLTextAreaElement?.prototype)
          : (w.HTMLInputElement?.prototype || window.HTMLInputElement?.prototype);
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
        if (setter) setter.call(raw, text);
        else raw.value = text;
        raw.dispatchEvent(new (w.InputEvent || InputEvent)('input', toPage({ bubbles: true, cancelable: true, inputType: 'insertText', data: text })));
        raw.dispatchEvent(new (w.Event || Event)('change', toPage({ bubbles: true })));
      } else {
        try {
          const dtText = new (w.DataTransfer || DataTransfer)();
          dtText.setData('text/plain', text);
          raw.dispatchEvent(new (w.ClipboardEvent || ClipboardEvent)('paste', toPage({ bubbles: true, cancelable: true, clipboardData: dtText }, true)));
        } catch (_) {
          raw.dispatchEvent(new (w.InputEvent || InputEvent)('beforeinput', toPage({ bubbles: true, cancelable: true, inputType: 'insertText', data: text })));
        }
      }
    } catch (_) {}
  }

  function dispatchEnter(el) {
    try {
      const w = pageWin();
      const raw = el.wrappedJSObject || el;
      const KEvt = w.KeyboardEvent || KeyboardEvent;
      for (const type of ['keydown', 'keypress', 'keyup']) {
        raw.dispatchEvent(new KEvt(type, toPage({ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })));
      }
    } catch (_) {}
  }

  function emit(payload) {
    try {
      if (typeof browser !== 'undefined' && browser?.runtime?.sendMessage) {
        browser.runtime.sendMessage(Object.assign({ type: 'bam.museTab.event' }, payload)).catch(() => {});
      }
    } catch (_) {}
  }

  function isHudMutationOnly(mutations) {
    if (!Array.isArray(mutations) || !mutations.length) return false;
    for (const m of mutations) {
      const t = m?.target;
      if (!t) return false;
      if (t.id === HUD_HOST_ID || t.closest?.(`#${HUD_HOST_ID}`)) continue;
      return false;
    }
    return true;
  }

  function isButtonVisible(btn) {
    if (!btn || btn.disabled || btn.getAttribute?.('aria-disabled') === 'true') return false;
    if (!isVisible(btn)) return false;
    try {
      if (!document.hidden && typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect();
        if ((r.width > 0 || r.height > 0) && (r.width < 10 || r.height < 10)) return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function getBtnText(btn) {
    return String(btn?.innerText || btn?.textContent || btn?.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
  }

  function collectCardContextText(btn) {
    const parts = [];
    const seen = new Set();
    const readNodeText = el => String(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
    const addText = el => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      const t = readNodeText(el);
      if (!t || APPROVAL_HISTORY_RE.test(normZh(t))) return;
      parts.push(t);
    };
    const semanticCard = btn.closest?.('[role="dialog"], [role="alertdialog"], [role="group"], article, [data-hatch-tool-card]');
    if (semanticCard && semanticCard !== document.body && semanticCard !== document.documentElement) {
      const ariaLabel = String(semanticCard.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
      const cardTxt = readNodeText(semanticCard);
      if ((ariaLabel || cardTxt) && !APPROVAL_HISTORY_RE.test(normZh(cardTxt))) {
        const combined = [ariaLabel, cardTxt].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        if (combined) return combined.slice(0, 600);
      }
    }
    let cur = btn.parentElement;
    for (let depth = 0; depth < 5 && cur && cur.nodeType === 1; depth++) {
      if (cur === document.body || cur === document.documentElement) break;
      addText(cur);
      cur = cur.parentElement;
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  }

  function isApprovalAsideContainer(b) {
    const asideEl = b?.closest?.('aside');
    if (!asideEl) return true;
    if (b.closest?.('[role="group"], [data-hatch-tool-card], [role="dialog"], [role="alertdialog"]')) {
      return true;
    }
    const asideHint = normZh([
      asideEl.getAttribute?.('aria-label'),
      asideEl.innerText || asideEl.textContent
    ].filter(Boolean).join(' ').slice(0, 2400));
    return /(?:需要审核|需要批准|批准请求|审核请求|Muse\s*存储|Muse\s*storage|公开(?:链接|连结)|public\s+link|remote[\s-]*storage|Approvals?|Approval\s*(?:needed|required|request)|Review)/i.test(asideHint);
  }

  function hasStandaloneApprovalNeeded(composer) {
    try {
      const nodes = document.querySelectorAll('[role="status"], [data-hatch-tool-card], [data-hatch-composer-chrome] div, span, div, p, button');
      for (const el of nodes) {
        if (el.id === HUD_HOST_ID || el.closest?.(`#${HUD_HOST_ID}, nav, header, pre, code, textarea, [contenteditable="true"]`)) continue;
        const t = normZh(String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim());
        if (!t || t.length > 84) continue;
        if (composer && composer.contains?.(el) && !REVIEW_BANNER_CTX_RE.test(t)) continue;
        if (REVIEW_BANNER_CTX_RE.test(t)) {
          return true;
        }
      }
      const bodyTxt = normZh(String(document.body?.innerText || document.body?.textContent || ''));
      if (/Muse\s*·\s*需要(?:批准|审核)|(?:项|个)?任务需要(?:审核|批准)/i.test(bodyTxt)) return true;
      if (/^\s*(?:需要批准|需要审核|Approval\s+needed|Review\s+needed)\s*$/im.test(bodyTxt)) return true;
      if (/\b(?:\d+|one|two|three|four|five|several|multiple)\s+tasks?\s+need(?:s)?\s+(?:review|approval)\b/i.test(bodyTxt)) return true;
    } catch (_) {}
    return false;
  }

  function ensureUserInputBackoffTracker() {
    try {
      const w = pageWin();
      if (w.__bamUserInputTrackerInstalled) return;
      w.__bamUserInputTrackerInstalled = true;
      const mark = ev => {
        if (ev && ev.isTrusted) w.__bamLastUserInputAt = Date.now();
      };
      document.addEventListener('pointerdown', mark, true);
      document.addEventListener('keydown', mark, true);
    } catch (_) {}
  }

  function isAutoApproveExempt() {
    try {
      const href = String(location?.pathname || location?.href || '');
      if (EXEMPT_PATH_RE.test(href)) return true;
      if (document.querySelector('[role="dialog"] input, [role="dialog"] textarea, [role="alertdialog"] input, [role="alertdialog"] textarea')) {
        return true;
      }
      const w = pageWin();
      const lastInput = Number(w?.__bamLastUserInputAt || 0);
      if (lastInput > 0 && (Date.now() - lastInput) < 5000) return true;
    } catch (_) {}
    return false;
  }

  function dispatchRealPointerClick(btn) {
    if (!btn) return [];
    const overlay = window.BAMMuseNativeOverlay;
    if (overlay && typeof overlay.dispatchRealPointerClick === 'function') {
      return overlay.dispatchRealPointerClick(btn, window);
    }
    const w = pageWin();
    const rawBtn = btn.wrappedJSObject || btn;
    const rect = typeof btn.getBoundingClientRect === 'function'
      ? btn.getBoundingClientRect()
      : { left: 20, top: 20, width: 40, height: 24 };
    const cx = Math.round((rect.left || 0) + Math.max(4, (rect.width || 24) / 2));
    const cy = Math.round((rect.top || 0) + Math.max(4, (rect.height || 16) / 2));
    const downBase = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, screenX: cx, screenY: cy, button: 0, buttons: 1 };
    const upBase = { ...downBase, buttons: 0 };
    const fired = [];
    const fire = (type, isPointer, initObj) => {
      try {
        const Ctor = isPointer ? (w.PointerEvent || PointerEvent || w.MouseEvent || MouseEvent) : (w.MouseEvent || MouseEvent);
        if (typeof Ctor === 'function') {
          const payload = isPointer ? { ...initObj, pointerId: 1, pointerType: 'mouse', isPrimary: true } : initObj;
          rawBtn.dispatchEvent(new Ctor(type, toPage(payload)));
          fired.push(type);
        }
      } catch (_) {}
    };
    fire('pointerdown', true, downBase);
    fire('mousedown', false, downBase);
    fire('pointerup', true, upBase);
    fire('mouseup', false, upBase);
    fire('click', false, upBase);
    try { if (typeof rawBtn.click === 'function') rawBtn.click(); } catch (_) {}
    return fired;
  }

  function runAutoApproveOnce() {
    if (!managed || !autoApprove) return { clicked: false, blocked: false };
    const overlay = window.BAMMuseNativeOverlay;
    let res = null;
    if (overlay && typeof overlay.evaluateAutoApproveOnDocument === 'function') {
      res = overlay.evaluateAutoApproveOnDocument({ autoApprove: true, observe: false, emitRuntimeEvent: false, fromObserver: true }, document, window);
    } else {
      ensureUserInputBackoffTracker();
      if (isAutoApproveExempt()) return { clicked: false, blocked: false, skipped: 'exempt_or_user_active' };
      const composerChrome = document.querySelector('[data-hatch-composer-chrome]');
      const buttons = [...document.querySelectorAll('button, [role="button"]')];
      for (const b of buttons) {
        if (clickedApprovals.has(b)) continue;
        if (composerChrome && composerChrome.contains(b)) continue;
        if (b.closest('nav, header')) continue;
        if (!isApprovalAsideContainer(b)) continue;
        if (!isButtonVisible(b)) continue;
        const txt = getBtnText(b);
        const txtNorm = normZh(txt);
        if (!txtNorm || txtNorm.length > 36) continue;
        if (APPROVAL_TAB_BTN_RE.test(txtNorm) && (b.getAttribute?.('role') === 'tab' || b.hasAttribute?.('aria-selected') || b.hasAttribute?.('aria-pressed'))) {
          continue;
        }
        const ctxTxt = collectCardContextText(b);
        const ctxNorm = normZh(ctxTxt);
        const dangerInTxt = matchDangerKeyword(txtNorm);
        const dangerInCtx = matchDangerKeyword(ctxNorm);
        if (!APPROVE_RE.test(txtNorm) && !(dangerInTxt && TOOL_CONFIRM_CTX_RE.test(ctxNorm))) continue;
        if (!TOOL_CONFIRM_CTX_RE.test(ctxNorm)) continue;
        if (dangerInTxt || dangerInCtx) {
          if (blockedApprovals.get(b) === ctxTxt) continue;
          blockedApprovals.set(b, ctxTxt);
          const hitKw = dangerInCtx || dangerInTxt || txt;
          res = { clicked: false, blocked: true, label: txt, reason: `命中高危词「${hitKw}」`, snippet: ctxTxt.slice(0, 120) };
          break;
        }
        if (APPROVE_RE.test(txtNorm)) {
          clickedApprovals.add(b);
          const events = dispatchRealPointerClick(b);
          res = { clicked: true, blocked: false, label: txt, events, snippet: ctxTxt.slice(0, 100) };
          break;
        }
      }
      if (!res && hasStandaloneApprovalNeeded(composerChrome) && (Date.now() - lastApprovalTabClickAt >= 8000)) {
        for (const b of buttons) {
          if (composerChrome && composerChrome.contains(b)) continue;
          if (b.closest('nav, header')) continue;
          if (!isButtonVisible(b)) continue;
          const txt = getBtnText(b);
          if (!txt || !APPROVAL_TAB_BTN_RE.test(normZh(txt))) continue;
          const isPressed = b.getAttribute?.('aria-selected') === 'true'
            || b.getAttribute?.('aria-pressed') === 'true'
            || b.getAttribute?.('data-state') === 'active';
          if (isPressed) continue;
          lastApprovalTabClickAt = Date.now();
          const events = dispatchRealPointerClick(b);
          res = { clicked: true, blocked: false, kind: 'open_approvals_tab', label: txt, events };
          break;
        }
      }
      if (!res) res = { clicked: false, blocked: false };
    }

    if (res?.blocked) {
      lastHighRiskAlert = {
        label: res.label || '',
        reason: res.reason || '命中高危词',
        context: res.snippet || '',
        ts: Date.now()
      };
      emit({ kind: 'high_risk_blocked', label: lastHighRiskAlert.label, reason: lastHighRiskAlert.reason, context: lastHighRiskAlert.context });
      scheduleLivePush(true);
    } else if (res?.clicked) {
      scheduleLivePush(true);
    }
    return res;
  }

  function schedulePortReconnect() {
    if (!managed || portReconnectTimer) return;
    const delay = portReconnectDelay;
    portReconnectDelay = Math.min(4000, Math.round(portReconnectDelay * 1.8));
    portReconnectTimer = setTimeout(() => {
      portReconnectTimer = null;
      if (managed && !livePort) {
        const p = ensureLivePort();
        if (p) {
          lastLiveSig = '';
          scheduleLivePush(true);
        }
      }
    }, delay);
    if (portReconnectTimer && typeof portReconnectTimer.unref === 'function') portReconnectTimer.unref();
  }

  function ensureLivePort() {
    if (!managed) return null;
    if (livePort) return livePort;
    try {
      if (typeof browser === 'undefined' || !browser?.runtime?.connect) return null;
      const port = browser.runtime.connect({ name: LIVE_PORT_NAME });
      if (!port) return null;
      livePort = port;
      portReconnectDelay = 300;
      if (portReconnectTimer) { clearTimeout(portReconnectTimer); portReconnectTimer = null; }
      port.onDisconnect?.addListener?.(() => {
        if (livePort === port) livePort = null;
        schedulePortReconnect();
      });
      port.onMessage?.addListener?.(msg => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'bam.museLive.setAutoApprove' || msg.type === 'bam.museTab.setAutoApprove') {
          autoApprove = !!msg.enabled;
          if (autoApprove) scheduleAutoApprove();
        } else if (msg.type === 'bam.museLive.ping' || msg.type === 'bam.museLive.sync') {
          lastLiveSig = '';
          scheduleLivePush(true);
        }
      });
      return livePort;
    } catch (_) {
      livePort = null;
      schedulePortReconnect();
      return null;
    }
  }

  function postLiveState(payload) {
    let port = ensureLivePort();
    if (!port) return false;
    try {
      port.postMessage(payload);
      return true;
    } catch (_) {
      if (livePort === port) livePort = null;
      port = ensureLivePort();
      if (!port) return false;
      try {
        port.postMessage(payload);
        return true;
      } catch (_2) {
        if (livePort === port) livePort = null;
        schedulePortReconnect();
        return false;
      }
    }
  }

  const PERMISSION_CARD_RE = /显示批准详情|已允许\s*·|这项任务的网络访问权限|在\s*Google\s*云端硬盘中管理分享权限|已允许这项任务/;
  function extractBubbles(composer) {
    const bubbles = [], seen = new Set();
    const nodes = document.querySelectorAll('[data-message-author-role], [class*="message"], [class*="bubble"], article, .prose, p');
    for (const el of nodes) {
      if (!isVisible(el) || isExcluded(el) || (composer && composer.contains(el))) continue;
      if (el.querySelector('[data-message-author-role], [class*="message"], [class*="bubble"], article')) continue;
      const txt = (el.innerText || el.textContent || '').trim();
      if (!txt || txt.length < 2 || NOISE_RE.test(txt) || DATE_HEADER_RE.test(txt) || PERMISSION_CARD_RE.test(txt) || seen.has(txt)) continue;
      seen.add(txt);
      const roleAttr = (el.getAttribute('data-message-author-role') || el.closest('[data-message-author-role]')?.getAttribute('data-message-author-role') || '').toLowerCase();
      const cls = String(el.className || '').toLowerCase();
      const role = (roleAttr === 'user' || /\buser\b|outgoing|self/.test(cls)) ? 'user' : 'ai';
      bubbles.push({ role, text: txt });
    }
    return bubbles.slice(-20);
  }

  function inspectToolCardsState(composer) {
    const cards = [...document.querySelectorAll('[data-hatch-tool-card]')].filter(c => !(composer && composer.contains(c)) && isVisible(c));
    let hasActiveToolCard = false;
    let hasPendingApprovalBtn = false;
    const cardStates = [];
    for (const card of cards) {
      const cardState = (card.getAttribute('data-status') || card.getAttribute('data-state') || '').toLowerCase();
      const spinnerEl = card.querySelector('[aria-busy="true"], [role="progressbar"], .animate-spin, svg.animate-spin, [class*="animate-spin"], [class*="spinner"], [data-status="running"], [data-status="pending"], [data-state="running"], [data-state="pending"]');
      const hasSpinner = card.getAttribute('aria-busy') === 'true'
        || /^(?:running|pending|loading|executing|in_progress|streaming)$/.test(cardState)
        || Boolean(spinnerEl && isVisible(spinnerEl));
      const cardAllowBtn = [...card.querySelectorAll('button, [role="button"]')].some(b => {
        if (!isButtonVisible(b)) return false;
        const bt = normZh(getBtnText(b));
        return Boolean(bt && bt.length <= 36 && APPROVE_RE.test(bt));
      });
      if (cardAllowBtn) hasPendingApprovalBtn = true;
      if (hasSpinner || cardAllowBtn) hasActiveToolCard = true;
      cardStates.push(`${cardState}:${card.getAttribute('aria-busy') || ''}:${hasSpinner ? 1 : 0}:${cardAllowBtn ? 1 : 0}`);
    }
    if (!hasPendingApprovalBtn) {
      const standaloneAllow = [...document.querySelectorAll('button, [role="button"]')].some(b => {
        if (!isButtonVisible(b)) return false;
        if (b.closest?.(`nav, header, #${HUD_HOST_ID}, [data-hatch-composer-chrome]`)) return false;
        if (!isApprovalAsideContainer(b)) return false;
        const bt = normZh(getBtnText(b));
        if (!bt || bt.length > 36 || !APPROVE_RE.test(bt)) return false;
        if (APPROVAL_TAB_BTN_RE.test(bt) && (b.getAttribute?.('role') === 'tab' || b.hasAttribute?.('aria-selected') || b.hasAttribute?.('aria-pressed'))) {
          return false;
        }
        return TOOL_CONFIRM_CTX_RE.test(normZh(collectCardContextText(b)));
      });
      if (standaloneAllow) {
        hasPendingApprovalBtn = true;
        hasActiveToolCard = true;
      }
    }
    return { hasActiveToolCard, hasPendingApprovalBtn, cardSig: cardStates.join('|') };
  }

  function isMediaVisible(el) {
    try {
      if (!el || !el.isConnected) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.id === HUD_HOST_ID) return false;
        if (cur.hidden || cur.inert || cur.hasAttribute?.('hidden') || cur.hasAttribute?.('inert')) return false;
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        cur = cur.parentElement;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function extractVideoAttachments() {
    const out = [];
    const seen = new Set();
    try {
      const composer = findComposer();
      const STATIC_MEDIA_PATH_RE = /\/(?:_next\/static|static\/chunks|static|assets|mascot|onboarding|avatars?|bundles?|chunks|favicon)\//i;
      const MASCOT_FILENAME_RE = /(?:^|\/)(?:mascot|onboarding|avatar|plush|welcome|intro)[-_.\w]*\.mp4(?:[?#]|$)/i;
      const MUSE_FILES_CHECK_RE = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/[^\s"'<>`]+$/i;
      const getVideoSrc = v => String(
        v?.currentSrc
        || v?.src
        || v?.getAttribute?.('src')
        || v?.querySelector?.('source[src]')?.src
        || v?.querySelector?.('source[src]')?.getAttribute?.('src')
        || ''
      ).trim();
      const isMascotOrAmbientVideo = (v, inWrapper) => {
        if (!v) return true;
        if (inWrapper) return false;
        const hasControls = Boolean(v.controls || v.hasAttribute?.('controls'));
        const isLoopMuted = Boolean((v.loop || v.hasAttribute?.('loop')) && (v.muted || v.hasAttribute?.('muted')));
        if (isLoopMuted && !hasControls) return true;
        const vw = Number(v.videoWidth || 0) || 0;
        const vh = Number(v.videoHeight || 0) || 0;
        if (vw === 480 && vh === 480) return true;
        const vSrc = getVideoSrc(v);
        if (vSrc && !MUSE_FILES_CHECK_RE.test(vSrc) && (STATIC_MEDIA_PATH_RE.test(vSrc) || MASCOT_FILENAME_RE.test(vSrc))) {
          return true;
        }
        return false;
      };
      const isEligibleGeneratedVideoEl = v => {
        if (!v) return false;
        if (composer && composer.contains(v)) return false;
        if (v.closest?.(`#${HUD_HOST_ID}, nav, header, [data-hatch-composer-chrome], [data-message-author-role="user"], [data-role="user"], [data-author="user"]`)) return false;
        const wrap = v.closest?.('[data-hatch-video-wrapper="true"]');
        const inWrapper = Boolean(wrap);
        const attachWrap = v.closest?.('[data-testid*="video-attachment"], [data-testid*="hatch-chat-attachment"]');
        const assistMsg = v.closest?.('[data-message-author-role="assistant"], [data-testid*="assistant-message"], [data-testid*="chat-message"]');
        const hasAssistMediaOrDownload = Boolean(
          assistMsg && (
            v.controls || v.hasAttribute?.('controls')
            || assistMsg.querySelector?.('a[download], a[href*="/files/"], button[aria-label*="download" i], button[aria-label*="下载"], button[aria-label*="下載"], [data-testid*="download"], video[controls]')
          )
        );
        if (!inWrapper && !attachWrap && !hasAssistMediaOrDownload) return false;
        if (isMascotOrAmbientVideo(v, inWrapper)) return false;
        return true;
      };
      const wrappers = document.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-video"] [data-hatch-video-wrapper="true"], [data-hatch-video-wrapper="true"]');
      for (const el of wrappers) {
        if (!isMediaVisible(el)) continue;
        if (composer && composer.contains(el)) continue;
        if (el.closest?.(`#${HUD_HOST_ID}, nav, header, [data-hatch-composer-chrome], [data-message-author-role="user"], [data-role="user"], [data-author="user"]`)) continue;
        const v = el.tagName === 'VIDEO' ? el : el.querySelector?.('video');
        const readyAttr = el.getAttribute?.('data-hatch-video-ready');
        const loading = readyAttr === 'false' || Boolean(el.querySelector?.('[data-testid="chat-video-loading"]'));
        const src = String(el.getAttribute?.('data-hatch-video-src') || getVideoSrc(v) || '').trim();
        const ready = readyAttr === 'true' || (!loading && Boolean(src));
        const width = Number(v?.videoWidth || 0) || 0;
        const height = Number(v?.videoHeight || 0) || 0;
        const rawDur = Number(v?.duration);
        const duration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
        if (src) {
          if (seen.has(src)) continue;
          seen.add(src);
        }
        out.push({ ready, loading, src, width, height, duration, inWrapper: true });
      }
      for (const v of document.querySelectorAll('video')) {
        if (!isMediaVisible(v) || !isEligibleGeneratedVideoEl(v)) continue;
        const src = getVideoSrc(v);
        if (src && seen.has(src)) continue;
        const wrap = v.closest?.('[data-hatch-video-wrapper="true"]');
        const loading = Boolean(wrap?.getAttribute?.('data-hatch-video-ready') === 'false' || wrap?.querySelector?.('[data-testid="chat-video-loading"]'));
        const ready = !loading && Boolean(src);
        const width = Number(v.videoWidth || 0) || 0;
        const height = Number(v.videoHeight || 0) || 0;
        const rawDur = Number(v.duration);
        const duration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
        if (src) seen.add(src);
        out.push({ ready, loading, src, width, height, duration, inWrapper: Boolean(wrap) });
      }
    } catch (_) {}
    return out;
  }

  function extractFilesUrls(composer) {
    const urls = [];
    const seen = new Set();
    const MUSE_FILES_RE = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/[A-Za-z0-9][A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]{4,}$/i;
    const CDN_HOST_RE = /^https:\/\/(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\//i;
    const CDN_VIDEO_HINT_RE = /(?:\.(?:mp4|webm|mov|m4v)(?:[?#]|$)|[?&](?:response-content-type=video|mime=video|Signature=|X-Amz-Signature=|Policy=|Expires=|oh=|oe=)|\/(?:video|videos|media|files|renders|outputs?)\/)/i;
    const MP4_URL_RE = /^https:\/\/[^\s"'`<>]+\.(?:mp4|webm|mov|m4v)(?:[?#][^\s"'`<>]*)?$/i;
    const SIGNED_QUERY_RE = /[?&](?:Signature|X-Amz-Signature|X-Goog-Signature|Policy|Expires|token|auth|sig|oh|oe)=/i;
    const GENERATED_MEDIA_PATH_RE = /\/(?:files|renders|outputs?|generated|generations|videos?|media)\//i;
    const STATIC_ASSET_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|woff2?|ttf|eot|map|json|html?|xml)(?:[?#]|$)/i;
    const STATIC_UI_PATH_RE = /\/(?:_next\/static|static\/chunks|static|assets|mascot|onboarding|avatars?|bundles?|chunks|favicon)\//i;
    const MASCOT_FILENAME_RE = /(?:^|\/)(?:mascot|onboarding|avatar|plush|welcome|intro)[-_.\w]*\.mp4(?:[?#]|$)/i;
    const INLINE_MUSE_RE = /https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/gi;
    const INLINE_CDN_RE = /https:\/\/(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\/[^\s"'`<>)\]]+/gi;
    const INLINE_MP4_RE = /https:\/\/[^\s"'`<>)\]]+\.mp4(?:[?#][^\s"'`<>)\]]*)?/gi;
    const EXCLUDE_SELECTOR = `#${HUD_HOST_ID}, nav, header, [data-message-author-role="user"], [data-role="user"], [data-author="user"], [data-hatch-composer-chrome], textarea, [contenteditable="true"]`;
    const pushUrl = (raw, fromVideoOrDownload = false, strictResourceOnly = false) => {
      const u = String(raw || '').trim().replace(/[).,;!?。，；！？`'"\]]+$/, '');
      if (!u || /\.\.\./.test(u) || seen.has(u) || STATIC_ASSET_EXT_RE.test(u)) return;
      let accepted = false;
      if (MUSE_FILES_RE.test(u)) {
        if (!STATIC_UI_PATH_RE.test(u)) accepted = true;
      } else if (STATIC_UI_PATH_RE.test(u) || MASCOT_FILENAME_RE.test(u)) {
        return;
      } else if (CDN_HOST_RE.test(u) && (fromVideoOrDownload || CDN_VIDEO_HINT_RE.test(u))) {
        accepted = true;
      } else if (fromVideoOrDownload && MP4_URL_RE.test(u)) {
        accepted = true;
      } else if (/^https:\/\/[^\s"'`<>]+\.mp4(?:[?#][^\s"'`<>]*)?$/i.test(u)) {
        if (!strictResourceOnly || SIGNED_QUERY_RE.test(u) || GENERATED_MEDIA_PATH_RE.test(u)) {
          accepted = true;
        }
      }
      if (!accepted) return;
      seen.add(u);
      urls.push(u);
    };
    const scanTextForUrls = txt => {
      const s = String(txt || '');
      if (!s || !s.includes('https://')) return;
      let m;
      INLINE_MUSE_RE.lastIndex = 0;
      while ((m = INLINE_MUSE_RE.exec(s))) pushUrl(m[0], false);
      INLINE_CDN_RE.lastIndex = 0;
      while ((m = INLINE_CDN_RE.exec(s))) pushUrl(m[0], false);
      INLINE_MP4_RE.lastIndex = 0;
      while ((m = INLINE_MP4_RE.exec(s))) pushUrl(m[0], false);
    };
    const isApprovalHistoryAncestor = el => {
      let cur = el;
      for (let d = 0; d < 6 && cur && cur.nodeType === 1 && cur !== document.body && cur.tagName !== 'MAIN'; d++) {
        const lbl = String(cur.getAttribute?.('aria-label') || '');
        if (lbl && APPROVAL_HISTORY_RE.test(normZh(lbl))) return true;
        if (cur.tagName === 'ASIDE' || cur.getAttribute?.('role') === 'complementary' || cur.getAttribute?.('role') === 'dialog' || cur.hasAttribute?.('data-hatch-tool-card')) {
          const headTxt = String(cur.innerText || cur.textContent || '').slice(0, 240);
          if (APPROVAL_HISTORY_RE.test(normZh(headTxt))) return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };
    const isSkippedEl = el => {
      if (!el) return true;
      if (composer && composer.contains(el)) return true;
      if (el.closest?.(EXCLUDE_SELECTOR)) return true;
      if (isApprovalHistoryAncestor(el)) return true;
      return false;
    };
    try {
      const scoped = document.querySelectorAll('[role="log"] a[href], main a[href], [data-hatch-tool-card] a[href], [role="dialog"] a[href], aside a[href]');
      const links = scoped.length ? scoped : document.querySelectorAll('a[href]');
      for (const a of links) {
        if (isSkippedEl(a)) continue;
        pushUrl(a.href || a.getAttribute?.('href') || '', a.hasAttribute?.('download'));
      }
      const codeNodes = document.querySelectorAll('[role="log"] code, [role="log"] pre, main code, main pre, [data-hatch-tool-card] code, [data-hatch-tool-card] pre, [role="dialog"] code, [role="dialog"] pre, aside code, aside pre');
      for (const c of codeNodes) {
        if (isSkippedEl(c)) continue;
        scanTextForUrls(c.textContent || '');
      }
      const textRoots = [...document.querySelectorAll('[role="log"], main, [data-hatch-tool-card], [role="dialog"]')].filter(
        r => r && !isSkippedEl(r)
      );
      for (const rootEl of textRoots) {
        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
        let tNode;
        while ((tNode = walker.nextNode())) {
          const val = tNode.nodeValue || '';
          if (!val.includes('https://')) continue;
          const p = tNode.parentElement;
          if (!p || p.tagName === 'SCRIPT' || p.tagName === 'STYLE' || isSkippedEl(p)) continue;
          scanTextForUrls(val);
        }
      }
      const mediaNodes = document.querySelectorAll('[data-hatch-video-wrapper="true"], [data-testid*="video-attachment"], [data-testid*="hatch-chat-attachment"], [data-hatch-video-src]');
      for (const el of mediaNodes) {
        if (isSkippedEl(el)) continue;
        pushUrl(el.getAttribute?.('data-hatch-video-src') || '', true);
        const v = el.tagName === 'VIDEO' ? el : el.querySelector?.('video');
        if (v && !isSkippedEl(v)) {
          pushUrl(v.currentSrc || v.src || v.getAttribute?.('src') || v.querySelector?.('source[src]')?.src || '', true);
        }
      }
      for (const v of document.querySelectorAll('video')) {
        if (isSkippedEl(v)) continue;
        const inWrapper = Boolean(v.closest?.('[data-hatch-video-wrapper="true"]'));
        const attachWrap = v.closest?.('[data-testid*="video-attachment"], [data-testid*="hatch-chat-attachment"]');
        const assistMsg = v.closest?.('[data-message-author-role="assistant"], [data-testid*="assistant-message"], [data-testid*="chat-message"]');
        const hasControls = Boolean(v.controls || v.hasAttribute?.('controls'));
        const hasAssistControls = Boolean(assistMsg && (hasControls || assistMsg.querySelector?.('a[download], a[href*="/files/"], button[aria-label*="download" i], button[aria-label*="下载"], button[aria-label*="下載"], [data-testid*="download"], video[controls]')));
        if (!inWrapper && !attachWrap && !hasAssistControls) continue;
        const isLoopMuted = Boolean((v.loop || v.hasAttribute?.('loop')) && (v.muted || v.hasAttribute?.('muted')) && !hasControls);
        const vw = Number(v.videoWidth || 0) || 0;
        const vh = Number(v.videoHeight || 0) || 0;
        if (!inWrapper && (isLoopMuted || (vw === 480 && vh === 480))) continue;
        pushUrl(v.currentSrc || v.src || v.getAttribute?.('src') || v.querySelector?.('source[src]')?.src || '', true);
      }
      if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
        const entries = performance.getEntriesByType('resource') || [];
        for (const entry of entries) {
          pushUrl(entry?.name || '', false, true);
        }
      }
    } catch (_) {}
    return urls;
  }

  function detectPendingApproval(hasPendingApprovalBtn, composer) {
    if (hasPendingApprovalBtn) return true;
    if (hasStandaloneApprovalNeeded(composer)) return true;
    try {
      for (const grp of document.querySelectorAll('[role="group"]')) {
        if (!isVisible(grp)) continue;
        if (grp.closest?.(`#${HUD_HOST_ID}, nav, header, [data-hatch-composer-chrome]`)) continue;
        const label = String(grp.getAttribute?.('aria-label') || '');
        const txt = String(grp.innerText || grp.textContent || '').slice(0, 300);
        if (STORAGE_APPROVAL_GROUP_RE.test(normZh(`${label} ${txt}`))) return true;
      }
    } catch (_) {}
    return false;
  }

  function scanDom(forcePush = false) {
    if (!managed) return;
    try {
      const composer = findComposer();
      const needLogin = isNeedLogin();
      const pageError = isErrorPage();
      const hasStopBtn = !![...document.querySelectorAll('button, [role="button"]')].find(
        b => isVisible(b) && STOP_BTN_RE.test(((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).trim())
      );
      const { hasActiveToolCard, hasPendingApprovalBtn, cardSig } = inspectToolCardsState(composer);
      const videoAttachments = extractVideoAttachments();
      const filesUrls = extractFilesUrls(composer);
      const hasPendingApproval = detectPendingApproval(hasPendingApprovalBtn, composer);
      const hasLoadingVideo = videoAttachments.some(v => v.loading);
      const streamingNode = !!document.querySelector('[data-streaming="true"], [data-status="streaming"]');
      const generating = Boolean(hasStopBtn || hasActiveToolCard || streamingNode || hasLoadingVideo);
      const bubbles = extractBubbles(composer);

      const options = [...document.querySelectorAll('button')]
        .filter(b => isVisible(b) && !isExcluded(b) && !(composer && composer.parentElement?.contains(b)))
        .filter(b => getComputedStyle(b).borderStyle.includes('dashed') || b.closest('[class*="option"], [class*="suggest"], [class*="quick"]'))
        .map(b => (b.textContent || '').trim())
        .filter(t => t && t.length <= 60 && !CONNECT_RE.test(t) && !APPROVE_RE.test(normZh(t)));

      let connector = null;
      const connBtn = [...document.querySelectorAll('button')].find(b => isVisible(b) && !isExcluded(b) && CONNECT_RE.test((b.textContent || '').trim()));
      if (connBtn) {
        const cardText = (connBtn.closest('div, section, article')?.innerText || '').trim();
        const name = (cardText.split('\n').map(s => s.trim()).find(s => s && !CONNECT_RE.test(s)) || 'Connector').slice(0, 60);
        connector = { name, actionLabel: (connBtn.textContent || '').trim() };
      }
      if (lastConnector && (!connector || CONNECTED_RE.test(document.body?.innerText || ''))) {
        emit({ kind: 'connector_connected', name: lastConnector.name });
      }
      lastConnector = connector;

      const hudHost = document.getElementById(HUD_HOST_ID);
      const hudAlerts = hudHost ? String(hudHost.getAttribute('data-bam-alerts') || '0') : '0';
      const overlayAlert = window.BAMMuseNativeOverlay?.getLastAlert?.() || null;
      const effectiveAlert = lastHighRiskAlert || (hudAlerts !== '0' && overlayAlert ? overlayAlert : null);
      const alertSig = `${hudAlerts}:${effectiveAlert?.ts || 0}`;

      const sig = JSON.stringify({
        url: location.href,
        needLogin,
        pageError,
        generating,
        hasActiveToolCard,
        hasPendingApprovalBtn,
        hasPendingApproval,
        cardSig,
        va: videoAttachments,
        fu: filesUrls,
        b: bubbles,
        o: options,
        c: connector,
        a: alertSig
      });

      if (forcePush || sig !== lastLiveSig) {
        lastLiveSig = sig;
        lastLivePushAt = Date.now();
        const livePayload = {
          type: 'bam.museLive',
          kind: 'dom_mutation',
          url: location.href,
          generating,
          hasActiveToolCard,
          hasPendingApprovalBtn,
          hasPendingApproval,
          hasStopBtn,
          needLogin,
          pageError,
          videoAttachments,
          filesUrls,
          bubbles
        };
        if (effectiveAlert) {
          livePayload.highRiskBlocked = true;
          livePayload.highRiskAlert = effectiveAlert;
        }
        postLiveState(livePayload);
      }
    } catch (_) {}
  }

  function flushAutoApprove() {
    if (!approvePending) return;
    approvePending = false;
    if (approveRafId != null && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(approveRafId); } catch (_) {}
    }
    approveRafId = null;
    if (approveTimerId != null) {
      clearTimeout(approveTimerId);
      approveTimerId = null;
    }
    runAutoApproveOnce();
  }

  function scheduleAutoApprove() {
    if (!managed || !autoApprove || approvePending) return;
    approvePending = true;
    if (typeof requestAnimationFrame === 'function') {
      try { approveRafId = requestAnimationFrame(flushAutoApprove); } catch (_) { approveRafId = null; }
    }
    approveTimerId = setTimeout(flushAutoApprove, typeof requestAnimationFrame === 'function' ? 12 : 0);
  }

  function scheduleLivePush(forceImmediate = false) {
    if (!managed) return;
    const elapsed = Date.now() - lastLivePushAt;
    if (forceImmediate || elapsed >= LIVE_THROTTLE_MS) {
      if (liveThrottleTimer) {
        clearTimeout(liveThrottleTimer);
        liveThrottleTimer = null;
      }
      scanDom(false);
      return;
    }
    if (!liveThrottleTimer) {
      liveThrottleTimer = setTimeout(() => {
        liveThrottleTimer = null;
        scanDom(false);
      }, Math.max(0, LIVE_THROTTLE_MS - elapsed));
    }
  }

  function scheduleScan() {
    scheduleAutoApprove();
    scheduleLivePush(true);
  }

  function activateManaged() {
    if (managed) {
      ensureLivePort();
      return;
    }
    managed = true;
    try {
      ensureUserInputBackoffTracker();
      ensureLivePort();
      const root = document.body || document.documentElement;
      if (root && !observer && typeof MutationObserver === 'function') {
        observer = new MutationObserver(mutations => {
          if (!managed || isHudMutationOnly(mutations)) return;
          scheduleAutoApprove();
          scheduleLivePush(false);
        });
        observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
      }
      scheduleAutoApprove();
      scanDom(true);
    } catch (_) {}
  }

  function deactivateManaged() {
    managed = false;
    approvePending = false;
    if (approveRafId != null && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(approveRafId); } catch (_) {}
      approveRafId = null;
    }
    if (approveTimerId != null) { clearTimeout(approveTimerId); approveTimerId = null; }
    if (liveThrottleTimer) { clearTimeout(liveThrottleTimer); liveThrottleTimer = null; }
    if (portReconnectTimer) { clearTimeout(portReconnectTimer); portReconnectTimer = null; }
    try { observer?.disconnect?.(); } catch (_) {}
    observer = null;
    try { livePort?.disconnect?.(); } catch (_) {}
    livePort = null;
  }

  async function handleSend({ text = '', images = [] } = {}) {
    activateManaged();
    if (isErrorPage()) {
      return { ok: false, pageError: true, error: 'Muse 页面当前显示「出错了」，请点「看原窗」刷新页面后重试' };
    }
    const composer = findComposer();
    if (!composer) {
      const needLogin = isNeedLogin();
      return {
        ok: false,
        needLogin,
        error: needLogin ? 'Muse 账号尚未登录，请点「看原窗」完成登录后重试' : '未找到 Muse 输入框，请点「看原窗」确认页面已加载'
      };
    }
    const beforeCount = text.trim() ? countInChatOutsideInput(text, composer) : 0;
    if (Array.isArray(images) && images.length) {
      attachImagesSafe(composer, images);
      await new Promise(r => setTimeout(r, 250));
    }
    if (text) fillComposerSafe(composer, text);
    await new Promise(r => setTimeout(r, 80));
    const sendBtn = findSendButton(composer);
    if (sendBtn) sendBtn.click(); else dispatchEnter(composer);

    const deadline = Date.now() + 1800;
    let retried = false;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 150));
      const cleared = composer.tagName === 'TEXTAREA' ? !composer.value.trim() : !(composer.textContent || '').trim();
      const appeared = text.trim() ? countInChatOutsideInput(text, composer) > beforeCount : cleared;
      if (appeared || cleared) { scheduleScan(); return { ok: true }; }
      if (!retried && Date.now() > deadline - 800) { retried = true; dispatchEnter(composer); }
    }
    return { ok: false, error: '消息已填入但未能触发发送，请点「看原窗」检查 Muse 页面状态', needLogin: isNeedLogin() };
  }

  async function handleClickOption({ optionText = '', text = '' } = {}) {
    activateManaged();
    const target = String(optionText || text || '').trim();
    if (!target) return { ok: false, error: 'empty optionText' };
    try {
      const match = [...document.querySelectorAll('button')].filter(b => isVisible(b) && !isExcluded(b)).reverse().find(b => (b.textContent || '').trim() === target);
      if (match) { match.click(); scheduleScan(); return { ok: true, clicked: true }; }
    } catch (_) {}
    return handleSend({ text: target });
  }

  function handleHighlightConnector() {
    activateManaged();
    try {
      const btn = [...document.querySelectorAll('button')].find(b => isVisible(b) && !isExcluded(b) && CONNECT_RE.test((b.textContent || '').trim()));
      if (!btn) return { ok: false, error: '未找到连接按钮' };
      btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const prev = btn.style.outline, prevOff = btn.style.outlineOffset;
      btn.style.outline = '3px solid #f97316';
      btn.style.outlineOffset = '3px';
      setTimeout(() => { btn.style.outline = prev; btn.style.outlineOffset = prevOff; }, 3000);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  function handleSaveBlobVideo({ blobUrl = '', filename = '' } = {}) {
    try {
      const url = String(blobUrl || '').trim();
      if (!/^blob:/i.test(url)) {
        return { ok: false, error: '无效的 blob 视频地址' };
      }
      const name = String(filename || '').trim().replace(/[\\/:*?"<>|]/g, '_') || 'muses-video.mp4';
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      const parent = document.body || document.documentElement;
      if (!parent) return { ok: false, error: '文档未就绪' };
      parent.appendChild(a);
      try {
        const rawA = a.wrappedJSObject || a;
        if (typeof rawA.click === 'function') rawA.click();
        else a.click();
      } catch (_) {
        a.click();
      }
      setTimeout(() => { try { a.remove(); } catch (_) {} }, 150);
      return { ok: true, filename: name };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  if (typeof browser !== 'undefined' && browser?.runtime?.onMessage?.addListener) {
    browser.runtime.onMessage.addListener(msg => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'bam.museContent.saveBlobVideo') {
        return Promise.resolve(handleSaveBlobVideo(msg));
      }
      if (msg.type === 'bam.museTab.activate') {
        if (typeof msg.autoApprove === 'boolean') autoApprove = msg.autoApprove;
        activateManaged();
        return Promise.resolve({ ok: true });
      }
      if (msg.type === 'bam.museTab.deactivate') {
        deactivateManaged();
        return Promise.resolve({ ok: true });
      }
      if (msg.type === 'bam.museTab.send') return handleSend(msg);
      if (msg.type === 'bam.museTab.clickOption') return handleClickOption(msg);
      if (msg.type === 'bam.museTab.highlightConnector') return Promise.resolve(handleHighlightConnector());
      if (msg.type === 'bam.museTab.setAutoApprove') {
        activateManaged();
        autoApprove = !!msg.enabled;
        if (!autoApprove && window.BAMMuseNativeOverlay?.evaluateAutoApproveOnDocument) {
          window.BAMMuseNativeOverlay.evaluateAutoApproveOnDocument({ autoApprove: false, observe: false }, document, window);
        }
        scheduleScan();
        return Promise.resolve({ ok: true, autoApprove });
      }
    });
  }
})();
