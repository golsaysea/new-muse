/* Injected script for ChatGPT Image (gpt) submission phases:
 *  probeState:         check Cloudflare/login, onboarding ("一切就绪 -> 继续"), and editor readiness
 *  uploadRefs:         batch DataTransfer 1~10 refs into input[type="file"] (or return + coords to open upload menu)
 *  triggerAtTool:      invoke "🖼️ 创建图像" via @ / / in ProseMirror, or return direct/+ coords for hostTrustedClick
 *  probePlusMenu:      inspect open "+" popover for "创建图像" or "更多" submenu coords
 *  verifyToolPill:     verify active "🖼️ 创建图像" pill inside composer
 *  fillAndPrepareSend: preserve active pill, append prompt at cursor end, snapshot beforeSrcs, return send coords
 *  prepare:            standalone compatibility wrapper running full prepare sequence
 *  click:              DOM fallback click (only used when hostTrustedClick bridge is unavailable)
 *  poll:               detect streaming/stop-button, A/B eval button coords, scan new generated images, assistantText & toast
 *  nudge:              fill force-image follow-up prompt & return send coords
 *  fetchImage:         same-origin content.fetch -> window.fetch -> Canvas PNG fallback -> Base64 */
(async () => {
  'use strict';
  const o = window.__bamGptSubmitOpts || {};
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = el => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
  };

  function hasCloudflare() {
    const text = clean(document.body?.innerText || '');
    return !!(
      document.querySelector('iframe[src*="challenges.cloudflare.com"], .cf-turnstile, #cf-turnstile') ||
      /verify you are human|just a moment|checking your browser|请完成安全验证|确认您是真人/i.test(text)
    );
  }

  function findEditor() {
    return [
      document.querySelector('#prompt-textarea'),
      document.querySelector('div.ProseMirror[contenteditable="true"]'),
      document.querySelector('textarea[name="prompt-textarea"]')
    ].find(vis) || null;
  }

  async function isNotLoggedIn() {
    const dlgText = [...document.querySelectorAll('dialog[open], [role="dialog"]')].filter(vis).map(d => clean(d.innerText || '')).join(' ');
    if (/登录会话已过期|会话已过期|session has expired|log in again|请重新登录/i.test(dlgText)) return true;
    const hasLoginBtn = !!(
      document.querySelector('button[data-login-button], button[data-mobile-auth-entry-action="login"], button[data-testid="login-button"], button[data-testid="mobile-login-button"]') ||
      [...document.querySelectorAll('button, a')].filter(vis).some(el => {
        const tid = el.getAttribute('data-testid') || '';
        const t = clean(el.innerText);
        return tid === 'login-button' || tid === 'mobile-login-button' || /^(log\s*in|sign\s*in|登录|登入)$/i.test(t);
      })
    );
    if (hasLoginBtn) return true;
    try {
      const pFetch = (typeof content !== 'undefined' && content && typeof content.fetch === 'function')
        ? content.fetch.bind(content)
        : window.fetch.bind(window);
      const sr = await pFetch('/api/auth/session', { credentials: 'include' });
      if (sr.ok) {
        const txt = await sr.text().catch(() => '');
        const sj = txt ? JSON.parse(txt) : null;
        if (sj && sj.user && (sj.user.email || sj.user.id)) return false;
        return true;
      }
    } catch (_) {}
    return !document.querySelector('[data-testid="accounts-profile-button"], [data-testid="profile-button"]');
  }

  function findSendButton() {
    return [
      document.querySelector('button[data-testid="send-button"]'),
      ...[...document.querySelectorAll('button')].filter(vis).filter(b => /send|发送|提交/i.test(b.getAttribute('aria-label') || ''))
    ].find(vis) || null;
  }

  function buttonReady(btn) {
    if (!btn || !vis(btn)) return false;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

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

  function dispatchFallbackDomClick(btn, coords) {
    if (!btn) return false;
    const cx = coords ? coords.x : 0;
    const cy = coords ? coords.y : 0;
    try {
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: 'mouse', isPrimary: true }));
      btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 }));
      btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: 'mouse', isPrimary: true }));
      btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 }));
    } catch (_) {}
    if (typeof btn.click === 'function') btn.click();
    return true;
  }

  function findOnboardingContinueBtn() {
    const bodyTxt = clean(document.body?.innerText || '');
    if (/一切就绪|you['’]?re all set|聊天内容可能会被审核/i.test(bodyTxt) && !/你的年龄是多少|how old are you|请输入有效年龄/i.test(bodyTxt)) {
      const btn = [...document.querySelectorAll('button[type="submit"], button')].filter(vis).find(b =>
        !b.disabled && /^(continue|agree|next|finish|start|okay|ok|confirm|yes|let's go|继续|确定|确认|同意|完成|开始|知道了)$/i.test(clean(b.innerText))
      );
      if (btn) return btn;
    }
    const dlgs = [...document.querySelectorAll('dialog[open], [role="dialog"]')].filter(vis);
    for (const dlg of dlgs) {
      if (dlg.querySelector('input[type="email"], input[name="email"], input[type="password"]')) continue;
      const dTxt = clean(dlg.innerText || '');
      if (/(log\s*in|sign\s*in|登录|注册)/i.test(dTxt) && !/(欢迎|好的|知道了|开始使用|got it|okay|dismiss)/i.test(dTxt)) continue;
      if (!/(欢迎|好的|知道了|开始使用|got it|okay|dismiss|close)/i.test(dTxt)) continue;
      const dBtn = [...dlg.querySelectorAll('button, [role="button"]')].filter(vis).find(b =>
        !b.disabled && /^(continue|agree|next|finish|start|okay|ok|got it|dismiss|close|confirm|yes|let's go|继续|确定|确认|同意|好的|知道了|开始使用|关闭)$/i.test(clean(b.innerText || b.getAttribute('aria-label') || ''))
      );
      if (dBtn) return dBtn;
    }
    return null;
  }

  function findActiveCreateImagePill(scope) {
    const form = scope || document.querySelector('main form, form') || document;
    const ed = findEditor();
    if (ed) {
      const inlinePill = [...ed.querySelectorAll('[contenteditable="false"], [data-mention], [data-testid*="pill"], [class*="pill" i], [class*="mention" i], span[data-type]')].find(el => {
        const t = clean(el.innerText || el.getAttribute('aria-label') || '');
        return /(create image|创建图像|创建图片|图像)/i.test(t);
      });
      if (inlinePill) return inlinePill;
    }
    return [...form.querySelectorAll('button, [role="button"], span, [data-testid*="pill"], [class*="pill" i]')].filter(vis).find(el => {
      if (el.closest('nav, aside, header')) return false;
      const aria = clean(el.getAttribute('aria-label') || '');
      const t = clean(el.innerText || aria);
      if (/移除\s*创建图[像片]|remove\s*create image/i.test(aria) || /移除\s*创建图[像片]|remove\s*create image/i.test(t)) return true;
      if (!/^(?:🖼️\s*)?(create image|创建图像|创建图片)$/i.test(t)) return false;
      return (
        el.tagName === 'SPAN' ||
        el.getAttribute('aria-pressed') === 'true' ||
        !!el.closest('[data-testid*="pill"], [class*="pill" i], [data-testid*="tool"]') ||
        !!el.querySelector('svg')
      );
    }) || null;
  }

  function findDirectCreateToolBtn(scope) {
    const form = scope || document.querySelector('main form, form') || document;
    return [...form.querySelectorAll('button, [role="button"]')].filter(vis).find(b => {
      if (b.closest('nav, aside, header')) return false;
      if (b.getAttribute('aria-pressed') === 'true') return false;
      const t = clean(b.innerText || b.getAttribute('aria-label') || '');
      return /^(create image|创建图像|创建图片)$/i.test(t);
    }) || null;
  }

  function findPlusButton(scope) {
    const form = scope || document.querySelector('main form, form') || document;
    return [
      form.querySelector('button[data-testid="composer-plus-btn"]'),
      form.querySelector('button[aria-label*="添加文件"], button[aria-label*="添加"], button[aria-label*="Add files"], button[aria-haspopup="menu"]'),
      document.querySelector('button[data-testid="composer-plus-btn"]')
    ].find(vis) || null;
  }

  function findCreateMenuItem() {
    const candidates = [
      ...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], [data-radix-popper-content-wrapper] button, [data-radix-menu-content] button, [data-testid*="mention"] button, [data-testid*="typeahead"] button, [role="listbox"] button')
    ].filter(vis);
    return candidates.find(el => {
      const t = clean(el.innerText || el.getAttribute('aria-label') || '');
      return /^(?:🖼️\s*)?(create image|创建图像|创建图片)(?:\s|$)/i.test(t) && !/贴纸|sticker/i.test(t);
    }) || candidates.find(el => {
      const t = clean(el.innerText || el.getAttribute('aria-label') || '');
      return /^(?:🖼️\s*)?(图像|image|dall·e|dalle)$/i.test(t);
    }) || null;
  }

  function findMoreMenuItem() {
    const candidates = [
      ...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [data-radix-popper-content-wrapper] button, [data-radix-menu-content] button')
    ].filter(vis);
    return candidates.find(el => /^(more|更多|更多工具)$/i.test(clean(el.innerText || el.getAttribute('aria-label') || ''))) || null;
  }

  function extractEstuaryFileId(url) {
    const s = String(url || '');
    const qm = /[?&]id=([^&#\s]+)/i.exec(s);
    if (qm && qm[1]) {
      try {
        return decodeURIComponent(qm[1]).replace(/^sediment:\/\//i, '');
      } catch (_) {
        return qm[1];
      }
    }
    const pm = /\/((?:file|sediment)[-_][A-Za-z0-9_-]+)(?:[/?&#]|$)/i.exec(s);
    return pm ? pm[1] : '';
  }

  function collectUserImageSignals(anchorUserIdx = null) {
    const srcs = new Set();
    const fileIds = new Set();
    const userTurns = [...document.querySelectorAll('[data-message-author-role="user"]')];
    const idx = (anchorUserIdx != null && Number.isFinite(Number(anchorUserIdx)))
      ? Math.max(0, Number(anchorUserIdx))
      : (userTurns.length ? userTurns.length - 1 : 0);
    const anchorUserEl = userTurns[idx] || userTurns[0] || null;
    const recordImg = img => {
      for (const raw of [img.currentSrc, img.src, img.getAttribute('src')]) {
        const u = String(raw || '').trim();
        if (!u || /^data:/i.test(u)) continue;
        srcs.add(u);
        const fid = extractEstuaryFileId(u);
        if (fid) fileIds.add(fid);
      }
    };
    const userImgs = document.querySelectorAll('[data-message-author-role="user"] img, form img, [data-testid*="attachment"] img');
    for (const img of userImgs) {
      if (img.closest('[data-message-author-role="assistant"], [data-message-author-role="tool"]')) continue;
      recordImg(img);
    }
    // Only scan images inside pure user-turn containers (never assistant/tool turns above a nudge!)
    for (const uEl of userTurns) {
      const uArt = uEl.closest('article, [data-testid^="conversation-turn-"]');
      if (!uArt || uArt.querySelector('[data-message-author-role="assistant"], [data-message-author-role="tool"]')) continue;
      for (const img of uArt.querySelectorAll('img')) {
        if (img.closest('nav, aside, header, [data-message-author-role="assistant"], [data-message-author-role="tool"]')) continue;
        recordImg(img);
      }
    }
    return { srcs, fileIds, anchorUserEl, lastUserEl: anchorUserEl };
  }

  function inspectAssistantImages(minTurnIdx = 0, extraUserIds = [], minUserIdx = 0) {
    const urls = [];
    const seen = new Set();
    let pendingCount = 0;
    const { srcs: userSrcs, fileIds: userFileIds, anchorUserEl } = collectUserImageSignals(minUserIdx);
    for (const xid of (Array.isArray(extraUserIds) ? extraUserIds : [])) {
      if (xid) userFileIds.add(String(xid));
    }
    const allTurns = [...document.querySelectorAll('article, [data-testid^="conversation-turn-"]')];
    const turnIdxMap = new Map(allTurns.map((el, idx) => [el, idx]));
    const minIdx = Math.max(0, Number(minTurnIdx) || 0);

    const candidates = document.querySelectorAll(
      'main img, article img, [data-testid^="conversation-turn-"] img, [data-message-author-role="tool"] img, [data-message-author-role="assistant"] img'
    );
    for (const img of candidates) {
      if (img.closest('[data-message-author-role="user"], form, nav, aside, header')) continue;
      // Strict DOM document-order gate anchored on this task's initial user bubble (never shifted by nudge)
      if (anchorUserEl) {
        const followsAnchor = Boolean(anchorUserEl.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING) && !anchorUserEl.contains(img);
        if (!followsAnchor) continue;
      }
      const art = img.closest('article, [data-testid^="conversation-turn-"]');
      if (art) {
        const tIdx = turnIdxMap.get(art);
        if (typeof tIdx === 'number' && tIdx < minIdx) continue;
        const hasUserRole = !!art.querySelector('[data-message-author-role="user"]');
        const hasRespRole = !!art.querySelector('[data-message-author-role="assistant"], [data-message-author-role="tool"]');
        if (hasUserRole && !hasRespRole) continue;
      }
      const alt = clean(img.getAttribute('alt') || '');
      if (/^(uploaded image|已上传的图[像片]|user avatar|头像|profile)$/i.test(alt)) continue;
      const src = String(img.currentSrc || img.src || '').trim();
      if (!src || /^data:/i.test(src) || seen.has(src)) continue;
      const isKnownGenSrc = /^blob:https:\/\/chatgpt\.com\//i.test(src) ||
        /\/backend-api\/estuary\/content/i.test(src) ||
        /oaiusercontent\.com/i.test(src) ||
        /generated image|已生成的图|生成的图/i.test(alt);
      if (!isKnownGenSrc) continue;
      if (userSrcs.has(src)) continue;
      const fid = extractEstuaryFileId(src);
      if (fid && userFileIds.has(fid)) continue;
      // Force eager download/decode even inside background hidden tabs
      try {
        if (img.loading === 'lazy') img.loading = 'eager';
        img.scrollIntoView?.({ block: 'nearest' });
      } catch (_) {}
      const st = getComputedStyle(img);
      const isBlurred = /blur\(/i.test(st.filter || '') || /\bblur-/i.test(String(img.className || ''));
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      if (!img.complete || nw < 512 || nh < 512 || isBlurred) {
        pendingCount++;
        continue;
      }
      const rect = img.getBoundingClientRect();
      // Reject small rendered thumbnails (<200x200), while allowing 0x0 unlaid-out hidden-tab rects once natural >= 512x512
      if ((rect.width > 0 && rect.width < 200) || (rect.height > 0 && rect.height < 200)) continue;
      seen.add(src);
      urls.push(src);
    }
    return { urls, pendingCount };
  }

  function collectAssistantImageUrls(minTurnIdx = 0, extraUserIds = [], minUserIdx = 0) {
    return inspectAssistantImages(minTurnIdx, extraUserIds, minUserIdx).urls;
  }

  function readToastText() {
    const nodes = [...document.querySelectorAll('[role="alert"], [data-testid*="toast"], .toast, [class*="toast"]')].filter(vis);
    return nodes.map(n => clean(n.innerText)).filter(Boolean).join(' | ').slice(0, 600);
  }

  function readLatestAssistantText(minAssistantIdx = 0, minTurnIdx = 0) {
    const msgs = [...document.querySelectorAll('[data-message-author-role="assistant"], [data-message-author-role="tool"]')].slice(Math.max(0, Number(minAssistantIdx) || 0));
    for (let i = msgs.length - 1; i >= 0; i--) {
      const txt = clean(msgs[i].innerText || '').slice(0, 1500);
      if (txt) return txt;
    }
    const userTurns = [...document.querySelectorAll('[data-message-author-role="user"]')];
    const lastUserEl = userTurns.length ? userTurns[userTurns.length - 1] : null;
    const allTurns = [...document.querySelectorAll('article, [data-testid^="conversation-turn-"]')];
    const candidateTurns = allTurns.slice(Math.max(0, Number(minTurnIdx) || 0)).filter(art => {
      if (art.querySelector('[data-message-author-role="user"]')) return false;
      if (lastUserEl && !(lastUserEl.compareDocumentPosition(art) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
      return true;
    });
    if (!candidateTurns.length) return '';
    const latestArt = candidateTurns[candidateTurns.length - 1];
    const clone = latestArt.cloneNode(true);
    for (const btn of clone.querySelectorAll('button, [role="button"], nav, svg')) {
      const bt = clean(btn.textContent || btn.getAttribute('aria-label') || '');
      if (!bt || bt.length <= 20 || /^(copy|edit|regenerate|read aloud|like|dislike|share|复制|编辑|重新生成|朗读|赞|踩|分享|喜欢|不喜欢)$/i.test(bt)) {
        btn.remove();
      }
    }
    const fallbackTxt = clean(clone.textContent || '').replace(/^(?:ChatGPT\s*(?:说|said)[:：]?\s*)/i, '').trim();
    return fallbackTxt.slice(0, 1500);
  }

  function hasInlinePillNode(ed) {
    if (!ed) return false;
    return !!(
      ed.querySelector('[contenteditable="false"], [data-mention], [data-testid*="pill"], [class*="pill" i], [class*="mention" i], span[data-type], button, [role="button"]') ||
      findActiveCreateImagePill(ed.closest('form') || document)
    );
  }

  function clearPlainTextPreservingPills(ed) {
    const isProtected = node => {
      if (!node || node.nodeType !== 1) return false;
      if (node.matches('[contenteditable="false"], [data-mention], [data-testid*="pill"], [class*="pill" i], [class*="mention" i], span[data-type], button, [role="button"]')) return true;
      return !!node.querySelector('[contenteditable="false"], [data-mention], [data-testid*="pill"], [class*="pill" i], [class*="mention" i], span[data-type], button, [role="button"]');
    };
    const stripNode = parent => {
      for (const ch of [...parent.childNodes]) {
        if (ch.nodeType === 3) {
          ch.nodeValue = '';
        } else if (ch.nodeType === 1) {
          if (ch.matches('[contenteditable="false"], [data-mention], [data-testid*="pill"], [class*="pill" i], [class*="mention" i], span[data-type], button, [role="button"]')) continue;
          if (isProtected(ch)) stripNode(ch);
          else if (ch.tagName !== 'BR') ch.remove();
        }
      }
    };
    stripNode(ed);
  }

  function removeTrailingTriggerChar(ed, ch) {
    if (!ed || !ch) return;
    try {
      const tw = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT, null);
      let lastText = null;
      while (tw.nextNode()) {
        const cur = tw.currentNode;
        if (cur.parentElement?.closest('[contenteditable="false"], [data-mention], [class*="pill" i], [class*="mention" i]')) continue;
        if (cur.nodeValue) lastText = cur;
      }
      if (lastText && lastText.nodeValue.endsWith(ch)) {
        lastText.nodeValue = lastText.nodeValue.slice(0, -ch.length);
        ed.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } catch (_) {}
  }

  function clearStaleDraftStorage() {
    let removed = 0;
    const SAFE_KEEP_RE = /auth|session|token|refresh|access|csrf|pkce|oauth|user|account|device|locale|theme|statsig|intercom|cookie|consent/i;
    const DRAFT_KEY_RE = /draft|prompt[-_]?textarea|composer/i;
    const storages = [];
    try { if (window.localStorage) storages.push(window.localStorage); } catch (_) {}
    try { if (window.sessionStorage) storages.push(window.sessionStorage); } catch (_) {}
    for (const st of storages) {
      try {
        const toDel = [];
        for (let i = 0; i < st.length; i++) {
          const k = st.key(i);
          if (!k || SAFE_KEEP_RE.test(k)) continue;
          if (DRAFT_KEY_RE.test(k)) toDel.push(k);
        }
        for (const k of toDel) {
          try { st.removeItem(k); removed++; } catch (_) {}
        }
      } catch (_) {}
    }
    return removed;
  }

  function isEditorActivelyFocused(ed) {
    if (!ed) return false;
    try {
      if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false;
      const ae = document.activeElement;
      return !!(ae && (ae === ed || ed.contains(ae)));
    } catch (_) {
      return false;
    }
  }

  function clearIdleEditorDraft(ed) {
    if (!ed) return false;
    if (ed.tagName === 'TEXTAREA') {
      if (!ed.value) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(ed, ''); else ed.value = '';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
      ed.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    const before = clean(ed.textContent || '');
    clearPlainTextPreservingPills(ed);
    if (!before && !clean(ed.textContent || '')) return false;
    try { ed.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
    return true;
  }

  async function fillEditorText(ed, text) {
    clearStaleDraftStorage();
    ed.focus();
    await sleep(120);
    if (ed.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(ed, text); else ed.value = text;
      ed.dispatchEvent(new Event('input', { bubbles: true }));
      ed.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    const keepPill = hasInlinePillNode(ed) || !!o.preservePill;
    if (keepPill) {
      // Strictly preserve inline "🖼️ 创建图像" pill: clear only plain text nodes, then collapse to end and insertText
      clearPlainTextPreservingPills(ed);
      await sleep(60);
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        const lastBlock = ed.querySelector('p:last-of-type') || ed;
        range.selectNodeContents(lastBlock);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
        const existingInline = ed.querySelector('[contenteditable="false"], [data-mention], [data-testid*="pill"], [class*="pill" i], [class*="mention" i]');
        const prefix = (existingInline && !/\s$/.test(lastBlock.textContent || '')) ? ' ' : '';
        document.execCommand('insertText', false, prefix + text);
      } catch (_) {
        const p = ed.querySelector('p:last-of-type') || ed;
        p.appendChild(document.createTextNode(text));
        ed.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await sleep(200);
      return;
    }

    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(ed);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete');
      await sleep(80);
      document.execCommand('insertText', false, text);
    } catch (_) {
      ed.textContent = text;
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await sleep(200);
  }

  function b64ToFile(imgObj, idx) {
    const bin = atob(imgObj.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const mime = imgObj.type || 'image/png';
    const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
    const name = imgObj.name || `ref_${idx + 1}.${ext}`;
    const W = window.wrappedJSObject || window;
    if (typeof cloneInto === 'function' && W && typeof W.File === 'function') {
      return new W.File(cloneInto([bytes], W), name, cloneInto({ type: mime }, W));
    }
    return new File([bytes], name, { type: mime });
  }

  async function uploadReferenceImages(ed, imgs) {
    const form = ed.closest('form') || document.querySelector('main form, form') || document;
    const fileInput = document.querySelector('input[type="file"]');
    if (!fileInput) {
      const plusBtn = findPlusButton(form);
      if (plusBtn) {
        return {
          ok: true,
          needAction: 'open_plus_for_upload',
          coords: buttonCoords(plusBtn),
          fromCoords: editorFromCoords(ed)
        };
      }
      return { ok: false, error: '未找到参考图上传控件 input[type="file"]' };
    }

    const W = window.wrappedJSObject || window;
    const DT = (W && typeof W.DataTransfer === 'function') ? W.DataTransfer : DataTransfer;
    const dt = new DT();
    imgs.forEach((im, idx) => dt.items.add(b64ToFile(im, idx)));
    fileInput.files = dt.files;
    const evOpts = (typeof cloneInto === 'function' && W) ? cloneInto({ bubbles: true }, W) : { bubbles: true };
    const Ev = (W && typeof W.Event === 'function') ? W.Event : Event;
    fileInput.dispatchEvent(new Ev('input', evOpts));
    fileInput.dispatchEvent(new Ev('change', evOpts));

    const upDeadline = Date.now() + 45000;
    while (Date.now() < upDeadline) {
      const toast = readToastText();
      if (/upload limit|too many|cannot upload|达到.*上限|上传.*限制|最多/i.test(toast)) {
        return { ok: false, uploadLimited: true, error: '参考图上传受限：' + toast };
      }
      const thumbs = form.querySelectorAll('img[src^="blob:"], img[src^="data:"], [data-testid*="attachment"] img');
      const uploading = form.querySelectorAll('[role="progressbar"], .animate-spin, [data-testid*="uploading"]');
      if (thumbs.length >= imgs.length && uploading.length === 0) {
        return { ok: true, uploaded: imgs.length };
      }
      await sleep(350);
    }
    return { ok: true, uploaded: imgs.length, timedOutWaitingThumbs: true };
  }

  function findAbPreferredButton() {
    const mainEl = document.querySelector('main') || document.body;
    const mainTxt = clean(mainEl?.innerText || '');
    const hasAbPrompt = /你更喜欢哪(?:个选项|一张图[像片]?)|告诉我们哪个选项更好|which (?:response|option|image) do you prefer/i.test(mainTxt);
    if (!hasAbPrompt) return { hasAbPrompt: false, btn: null };
    const btn = [...mainEl.querySelectorAll('button, [role="button"]')].filter(vis).find(b =>
      !b.disabled && /^(我更喜欢这个选项|第\s*1\s*张图[像片]?更好|选择此项|i prefer this (?:response|option|image)|image\s*1\s*is\s*better)$/i.test(clean(b.innerText))
    ) || [...mainEl.querySelectorAll('button, [role="button"]')].filter(vis).find(b =>
      !b.disabled && /^(跳过|skip)$/i.test(clean(b.innerText))
    ) || null;
    return { hasAbPrompt: true, btn };
  }

  // ---- Phase: fetchImage ----
  if (o.phase === 'fetchImage') {
    const url = String(o.imageUrl || '').trim();
    if (!url) return { ok: false, error: '缺少图片地址' };
    const blobToB64 = blob => new Promise((ok, fail) => {
      const fr = new FileReader();
      const t = setTimeout(() => fail(new Error('FileReader 超时（15s）')), 15000);
      fr.onload = () => { clearTimeout(t); ok(String(fr.result || '')); };
      fr.onerror = () => { clearTimeout(t); fail(new Error('FileReader 失败')); };
      fr.readAsDataURL(blob);
    });
    try {
      let blob = null;
      const fetchers = [];
      if (typeof content !== 'undefined' && content && typeof content.fetch === 'function') {
        fetchers.push(content.fetch.bind(content));
      }
      const W = window.wrappedJSObject || window;
      if (W && typeof W.fetch === 'function') {
        fetchers.push(W.fetch.bind(W));
      }
      fetchers.push(window.fetch.bind(window));

      let lastErr = '';
      for (const fn of fetchers) {
        try {
          const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 25000) : null;
          let r;
          try {
            const init = /^blob:/i.test(url) ? {} : { credentials: 'include', ...(ctrl ? { signal: ctrl.signal } : {}) };
            r = await fn(url, init);
          } finally {
            if (timer) clearTimeout(timer);
          }
          if (r && r.ok) {
            const b = await r.blob();
            if (b && b.size > 0) {
              blob = b;
              break;
            }
          } else if (r) {
            lastErr = `图片下载 HTTP ${r.status}`;
          }
        } catch (fe) {
          lastErr = String(fe && fe.message || fe);
        }
      }

      if (!blob) {
        const uTurns = [...document.querySelectorAll('[data-message-author-role="user"]')];
        const anchorIdx = (o.minUserIdx != null && Number.isFinite(Number(o.minUserIdx))) ? Math.max(0, Number(o.minUserIdx)) : 0;
        const anchorU = uTurns[anchorIdx] || uTurns[0] || null;
        const domImg = [...document.querySelectorAll('main img, article img')].find(im =>
          !im.closest('[data-message-author-role="user"], form, nav, aside, header') &&
          (!anchorU || (Boolean(anchorU.compareDocumentPosition(im) & Node.DOCUMENT_POSITION_FOLLOWING) && !anchorU.contains(im))) &&
          (im.currentSrc === url || im.src === url) &&
          im.complete && im.naturalWidth >= 512 && im.naturalHeight >= 512
        );
        if (domImg) {
          const cv = document.createElement('canvas');
          cv.width = domImg.naturalWidth;
          cv.height = domImg.naturalHeight;
          const ctx = cv.getContext('2d');
          ctx.drawImage(domImg, 0, 0);
          blob = await new Promise(res => cv.toBlob(b => res(b), 'image/png'));
        }
      }

      if (!blob) return { ok: false, error: lastErr || '页内抓图失败' };
      const dataUrl = await blobToB64(blob);
      const comma = dataUrl.indexOf(',');
      const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
      if (!b64) return { ok: false, error: 'FileReader 返回空数据' };
      return {
        ok: true,
        b64,
        mimeType: blob.type || 'image/png',
        bytes: blob.size || 0
      };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  // ---- Phase: poll ----
  if (o.phase === 'poll') {
    const cloudflare = hasCloudflare();
    const notLoggedIn = await isNotLoggedIn();
    const minAssistantIdx = Math.max(0, Number(o.beforeAssistantCount) || 0);
    const minUserIdx = Math.max(0, Number(o.beforeUserCount) || 0);
    const minTurnIdx = Math.max(0, Number(o.beforeTurnCount) || 0);
    const effAssistantIdx = o.nudgeAssistantCount != null ? Math.max(0, Number(o.nudgeAssistantCount) || 0) : minAssistantIdx;
    const effOnlyAssistantIdx = o.nudgeOnlyAssistantCount != null ? Math.max(0, Number(o.nudgeOnlyAssistantCount) || 0) : Math.max(0, Number(o.beforeOnlyAssistantCount) || 0);
    const effUserIdx = o.nudgeUserCount != null ? Math.max(0, Number(o.nudgeUserCount) || 0) : minUserIdx;
    const effTurnIdx = o.nudgeTurnCount != null ? Math.max(0, Number(o.nudgeTurnCount) || 0) : minTurnIdx;
    const stopBtn = document.querySelector('button[data-testid="stop-button"], button[aria-label*="Stop streaming"], button[aria-label*="Stop"], button[aria-label*="停止"]');

    const beforeSet = new Set(Array.isArray(o.beforeSrcs) ? o.beforeSrcs : []);
    const imgInspection = inspectAssistantImages(minTurnIdx, o.userFileIds, minUserIdx);
    let imageUrls = collectAssistantImageUrls(minTurnIdx, o.userFileIds, minUserIdx).filter(u => !beforeSet.has(u));
    let pendingImageCount = imgInspection.pendingCount;

    const ab = findAbPreferredButton();
    const hasAbPrompt = ab.hasAbPrompt;
    let abBtnCoords = null;
    let abFromCoords = null;
    let abClicked = false;
    if (hasAbPrompt && !(stopBtn && vis(stopBtn)) && ab.btn) {
      const c = buttonCoords(ab.btn);
      if (o.autoDomClickAb || !c) {
        dispatchFallbackDomClick(ab.btn, c);
        abClicked = true;
        await sleep(600);
        const afterAbUrls = collectAssistantImageUrls(minTurnIdx, o.userFileIds, minUserIdx).filter(u => !beforeSet.has(u));
        if (afterAbUrls.length > 0) imageUrls = afterAbUrls;
      } else {
        abBtnCoords = c;
        abFromCoords = editorFromCoords(findEditor());
      }
    }

    const assistantTurnsAll = [...document.querySelectorAll('[data-message-author-role="assistant"], [data-message-author-role="tool"]')];
    const userTurnsAll = [...document.querySelectorAll('[data-message-author-role="user"]')];
    const allArticles = [...document.querySelectorAll('article, [data-testid^="conversation-turn-"]')];
    const hasNewAssistant = assistantTurnsAll.length > effAssistantIdx || allArticles.length > effTurnIdx + 1 || hasAbPrompt || imageUrls.length > 0;
    const sentConfirmed = userTurnsAll.length > effUserIdx || hasNewAssistant;
    const assistantText = readLatestAssistantText(effOnlyAssistantIdx, effTurnIdx);
    const latestArticle = allArticles.length > effTurnIdx ? allArticles[allArticles.length - 1] : null;
    const latestAssistantEl = assistantTurnsAll.length > effAssistantIdx ? assistantTurnsAll[assistantTurnsAll.length - 1] : null;
    if (hasNewAssistant && imageUrls.length === 0) {
      try { (latestArticle || latestAssistantEl)?.scrollIntoView?.({ block: 'end' }); } catch (_) {}
    }
    const articleText = latestArticle ? clean(latestArticle.innerText || '') : '';
    const genSelector = '[class*="shimmer"], [class*="skeleton"], [role="progressbar"], [aria-busy="true"], .animate-spin, .animate-pulse, [data-testid*="image-gen"], img[class*="blur"]';
    const genTextRe = /(?:creating\s+image|generating\s+image|正在(?:创建|生成|绘制|渲染)图[像片]|图[像片](?:正在)?(?:创建|生成|绘制|渲染)中)/i;
    const turnGenerating = !!(
      (latestArticle || latestAssistantEl || hasAbPrompt) &&
      imageUrls.length === 0 &&
      (
        (latestArticle && latestArticle.querySelector(genSelector)) ||
        (latestAssistantEl && latestAssistantEl.querySelector(genSelector)) ||
        genTextRe.test(articleText || assistantText)
      )
    );
    const streaming = !!(stopBtn && vis(stopBtn)) || turnGenerating || abClicked;
    if (sentConfirmed || streaming || hasNewAssistant || imageUrls.length > 0) {
      clearStaleDraftStorage();
    }
    const toastText = readToastText();
    const { srcs: uSrcs, fileIds: uFileIds } = collectUserImageSignals(minUserIdx);
    return {
      ok: true,
      streaming,
      sentConfirmed,
      hasNewAssistant,
      hasAbPrompt,
      ...(abBtnCoords ? { abBtnCoords, abFromCoords } : {}),
      assistantCount: assistantTurnsAll.length,
      userCount: userTurnsAll.length,
      imageUrls,
      pendingImageCount,
      userSrcs: [...uSrcs],
      userFileIds: [...uFileIds],
      assistantText,
      toastText,
      cloudflare,
      notLoggedIn
    };
  }

  // ---- Phase: probeState (onboarding / login / cloudflare check) ----
  if (o.phase === 'probeState') {
    if (hasCloudflare()) return { ok: false, cloudflare: true, error: '触发 Cloudflare 人机验证' };
    const obBtn = findOnboardingContinueBtn();
    if (obBtn) {
      const coords = buttonCoords(obBtn);
      if (o.forceDomDismiss || o.fallbackDomClick || !coords) {
        dispatchFallbackDomClick(obBtn, coords);
        try { obBtn.form?.requestSubmit?.(); } catch (_) {}
        try { obBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } catch (_) {}
        await sleep(1000);
        const edAfter = findEditor();
        if (edAfter && !findOnboardingContinueBtn()) {
          return { ok: true, ready: true, dismissedOnboarding: true, activePill: !!findActiveCreateImagePill(edAfter.closest('form') || document) };
        }
        return { ok: true, dismissedOnboarding: true };
      }
      return { ok: true, needAction: 'onboarding_continue', coords, fromCoords: editorFromCoords(findEditor()) };
    }
    if (await isNotLoggedIn()) return { ok: false, notLoggedIn: true, error: 'ChatGPT 未登录' };
    const ed = findEditor();
    if (!ed) {
      return {
        ok: true,
        ready: false,
        waitingEditor: true,
        url: location.href,
        snippet: clean(document.body?.innerText || '').slice(0, 120)
      };
    }
    return { ok: true, ready: true, activePill: !!findActiveCreateImagePill(ed.closest('form') || document) };
  }

  // ---- Phase: uploadRefs (batch DataTransfer 1~10 refs) ----
  if (o.phase === 'uploadRefs') {
    if (hasCloudflare()) return { ok: false, cloudflare: true, error: '触发 Cloudflare 人机验证' };
    const ed = findEditor();
    if (!ed) return { ok: false, error: '未找到 ChatGPT 输入框' };
    const imgs = Array.isArray(o.images) ? o.images.filter(x => x && x.base64).slice(0, 10) : [];
    if (!imgs.length) return { ok: true, uploaded: 0 };
    return uploadReferenceImages(ed, imgs);
  }

  // ---- Phase: triggerAtTool (@ or / in ProseMirror, or return direct/+ coords) ----
  if (o.phase === 'triggerAtTool') {
    const ed = findEditor();
    if (!ed) return { ok: false, error: '未找到 ChatGPT 输入框' };
    const form = ed.closest('form') || document.querySelector('main form, form') || document;
    if (findActiveCreateImagePill(form)) {
      return { ok: true, activePill: true };
    }
    const directBtn = findDirectCreateToolBtn(form);
    if (directBtn) {
      const coords = buttonCoords(directBtn);
      if (coords) {
        return { ok: true, activePill: false, needAction: 'click_direct_tool', coords, fromCoords: editorFromCoords(ed) };
      }
    }

    const triggerChar = String(o.triggerChar || '@');
    if (ed.tagName !== 'TEXTAREA') {
      ed.focus();
      await sleep(80);
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        const lastBlock = ed.querySelector('p:last-of-type') || ed;
        range.selectNodeContents(lastBlock);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand('insertText', false, triggerChar);
      } catch (_) {}
      await sleep(480);
      const menuItem = findCreateMenuItem();
      if (menuItem) {
        const coords = buttonCoords(menuItem);
        if (coords) {
          return { ok: true, activePill: false, menuFound: true, coords, fromCoords: editorFromCoords(ed) };
        }
      }
      removeTrailingTriggerChar(ed, triggerChar);
      await sleep(100);
    }

    const plusBtn = findPlusButton(form);
    return {
      ok: true,
      activePill: false,
      menuFound: false,
      ...(plusBtn ? { plusCoords: buttonCoords(plusBtn) } : {}),
      fromCoords: editorFromCoords(ed)
    };
  }

  // ---- Phase: probePlusMenu (find "创建图像" or "更多" inside open "+" popover) ----
  if (o.phase === 'probePlusMenu') {
    const isElDisabled = el => !!(el && (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled')));
    const scanOpenItems = () => [
      ...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [data-radix-popper-content-wrapper] [role="menuitem"], [data-radix-popper-content-wrapper] button, [role="listbox"] [role="option"]')
    ].filter(vis);
    let openMenuItems = scanOpenItems();
    let menuItem = findCreateMenuItem();
    let moreItem = o.afterMore ? null : findMoreMenuItem();
    for (let w = 0; w < 6 && openMenuItems.length === 0 && !menuItem && !moreItem; w++) {
      await sleep(200);
      openMenuItems = scanOpenItems();
      menuItem = findCreateMenuItem();
      moreItem = o.afterMore ? null : findMoreMenuItem();
    }
    const menuOpened = openMenuItems.length > 0;
    if (menuItem) {
      if (isElDisabled(menuItem)) {
        try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch (_) {}
        return { ok: true, found: 'none', menuOpened: true, toolUnavailable: true };
      }
      const coords = buttonCoords(menuItem);
      if (coords) return { ok: true, found: 'create_image', menuOpened, coords, fromCoords: editorFromCoords(findEditor()) };
    }
    if (!o.afterMore && moreItem && !isElDisabled(moreItem)) {
      const coords = buttonCoords(moreItem);
      if (coords) return { ok: true, found: 'more', menuOpened, coords, fromCoords: editorFromCoords(findEditor()) };
    }
    if (menuOpened) {
      try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch (_) {}
      return { ok: true, found: 'none', menuOpened: true, toolUnavailable: true };
    }
    return { ok: true, found: 'none', menuOpened: false, toolUnavailable: false };
  }

  // ---- Phase: verifyToolPill ----
  if (o.phase === 'verifyToolPill') {
    const ed = findEditor();
    const form = ed?.closest('form') || document.querySelector('main form, form') || document;
    return { ok: true, activePill: !!findActiveCreateImagePill(form) };
  }

  // ---- Phase: fillAndPrepareSend ----
  if (o.phase === 'fillAndPrepareSend') {
    if (hasCloudflare()) return { ok: false, cloudflare: true, error: '触发 Cloudflare 人机验证' };
    if (await isNotLoggedIn()) return { ok: false, notLoggedIn: true, error: 'ChatGPT 未登录' };
    const ed = findEditor();
    if (!ed) return { ok: false, error: '未找到 ChatGPT 输入框' };
    const form = ed.closest('form') || document.querySelector('main form, form') || document;

    const beforeSrcs = collectAssistantImageUrls(0);
    const beforeAssistantCount = document.querySelectorAll('[data-message-author-role="assistant"], [data-message-author-role="tool"]').length;
    const beforeOnlyAssistantCount = document.querySelectorAll('[data-message-author-role="assistant"]').length;
    const beforeUserCount = document.querySelectorAll('[data-message-author-role="user"]').length;
    const beforeTurnCount = document.querySelectorAll('article, [data-testid^="conversation-turn-"]').length;
    const createToolEnabled = !!findActiveCreateImagePill(form);

    let basePrompt = String(o.prompt || '').trim();
    if (!createToolEnabled && basePrompt && !/^(create|generate|draw|render|restyle|paint|生成|绘制|创建|画)/i.test(basePrompt)) {
      basePrompt = `Generate an image: ${basePrompt}`;
    }
    const aspect = String(o.aspect || '自动').trim();
    const aspectHint = aspect && aspect !== '自动' ? ` (${aspect})` : '';
    const finalPrompt = `${basePrompt}${aspectHint}`.trim();
    await fillEditorText(ed, finalPrompt);

    const btnDeadline = Date.now() + 15000;
    let btn = findSendButton();
    while (!buttonReady(btn) && Date.now() < btnDeadline) {
      await sleep(250);
      btn = findSendButton();
    }
    if (!buttonReady(btn)) return { ok: false, error: '发送按钮不可点击（可能仍在上传或输入为空）' };

    const coords = buttonCoords(btn);
    if (!coords) return { ok: false, error: '无法定位发送按钮坐标' };
    const fromCoords = editorFromCoords(ed);
    const { srcs: initUserSrcs, fileIds: initUserFileIds } = collectUserImageSignals();

    return {
      ok: true,
      coords,
      ...(fromCoords ? { fromCoords } : {}),
      createToolEnabled,
      beforeSrcs: [...new Set([...beforeSrcs, ...initUserSrcs])],
      userFileIds: [...initUserFileIds],
      beforeAssistantCount,
      beforeOnlyAssistantCount,
      beforeUserCount,
      beforeTurnCount,
      clicked: false
    };
  }

  // ---- Phase: nudge ----
  if (o.phase === 'nudge') {
    if (hasCloudflare()) return { ok: false, cloudflare: true, error: '触发 Cloudflare 人机验证' };
    if (await isNotLoggedIn()) return { ok: false, notLoggedIn: true, error: 'ChatGPT 未登录' };
    const ed = findEditor();
    if (!ed) return { ok: false, error: '未找到输入框' };
    const beforeAssistantCount = document.querySelectorAll('[data-message-author-role="assistant"], [data-message-author-role="tool"]').length;
    const beforeOnlyAssistantCount = document.querySelectorAll('[data-message-author-role="assistant"]').length;
    const beforeUserCount = document.querySelectorAll('[data-message-author-role="user"]').length;
    const beforeTurnCount = document.querySelectorAll('article, [data-testid^="conversation-turn-"]').length;
    const nudgeText = String(o.nudgePrompt || 'Create the image directly based on the request above.').trim();
    await fillEditorText(ed, nudgeText);
    const deadline = Date.now() + 8000;
    let btn = findSendButton();
    while (!buttonReady(btn) && Date.now() < deadline) {
      await sleep(200);
      btn = findSendButton();
    }
    if (!buttonReady(btn)) return { ok: false, error: '追发时发送按钮不可点击' };
    const coords = buttonCoords(btn);
    if (!coords) return { ok: false, error: '无法定位发送按钮坐标' };
    const fromCoords = editorFromCoords(ed);
    if (o.fallbackDomClick) {
      dispatchFallbackDomClick(btn, coords);
      return { ok: true, clicked: true, coords, beforeAssistantCount, beforeOnlyAssistantCount, beforeUserCount, beforeTurnCount, ...(fromCoords ? { fromCoords } : {}) };
    }
    return { ok: true, clicked: false, coords, beforeAssistantCount, beforeOnlyAssistantCount, beforeUserCount, beforeTurnCount, ...(fromCoords ? { fromCoords } : {}) };
  }

  // ---- Phase: clearDraft (clear container localStorage/sessionStorage drafts & optionally idle root editor) ----
  if (o.phase === 'clearDraft') {
    const clearedKeys = clearStaleDraftStorage();
    let clearedEditor = false;
    const hasTurns = document.querySelectorAll('[data-message-author-role="user"], [data-message-author-role="assistant"]').length > 0;
    const ed = findEditor();
    const editorFocused = isEditorActivelyFocused(ed);
    if (o.clearIdleRootEditor && ed && !hasTurns && !hasCloudflare() && (o.forceClearEditor || !editorFocused)) {
      clearedEditor = clearIdleEditorDraft(ed);
    }
    return { ok: true, clearedKeys, clearedEditor, hasTurns, editorFocused };
  }

  // ---- Phase: click (DOM fallback when /internal/trusted-click bridge is unavailable) ----
  if (o.phase === 'click') {
    if (o.targetCoords && Number.isFinite(o.targetCoords.x) && Number.isFinite(o.targetCoords.y)) {
      const hit = document.elementFromPoint(o.targetCoords.x, o.targetCoords.y);
      const targetBtn = hit ? (hit.closest('button, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"], a') || hit) : null;
      if (targetBtn) {
        dispatchFallbackDomClick(targetBtn, o.targetCoords);
        clearStaleDraftStorage();
        return { ok: true, clicked: true, coords: o.targetCoords };
      }
      return { ok: false, clicked: false, error: '目标坐标未命中可点击元素' };
    }
    const btn = findSendButton();
    if (!buttonReady(btn)) return { ok: false, clicked: false, error: '发送按钮不可点击' };
    const coords = buttonCoords(btn);
    if (!coords) return { ok: false, clicked: false, error: '无法定位发送按钮坐标' };
    dispatchFallbackDomClick(btn, coords);
    clearStaleDraftStorage();
    return { ok: true, clicked: true, coords };
  }

  // ---- Phase: prepare (standalone compatibility wrapper) ----
  if (o.phase === 'prepare') {
    if (hasCloudflare()) return { ok: false, cloudflare: true, error: '触发 Cloudflare 人机验证' };
    const obBtn = findOnboardingContinueBtn();
    if (obBtn) {
      dispatchFallbackDomClick(obBtn, buttonCoords(obBtn));
      await sleep(1200);
    }
    if (await isNotLoggedIn()) return { ok: false, notLoggedIn: true, error: 'ChatGPT 未登录' };

    const ed = findEditor();
    if (!ed) return { ok: false, error: '未找到 ChatGPT 输入框' };
    const form = ed.closest('form') || document.querySelector('main form, form') || document;

    const beforeSrcs = collectAssistantImageUrls(0);
    const beforeAssistantCount = document.querySelectorAll('[data-message-author-role="assistant"], [data-message-author-role="tool"]').length;
    const beforeOnlyAssistantCount = document.querySelectorAll('[data-message-author-role="assistant"]').length;
    const beforeUserCount = document.querySelectorAll('[data-message-author-role="user"]').length;
    const beforeTurnCount = document.querySelectorAll('article, [data-testid^="conversation-turn-"]').length;

    const imgs = Array.isArray(o.images) ? o.images.filter(x => x && x.base64).slice(0, 10) : [];
    if (imgs.length > 0) {
      let up = await uploadReferenceImages(ed, imgs);
      if (up.needAction === 'open_plus_for_upload' && up.coords) {
        const plusBtn = findPlusButton(form);
        if (plusBtn) {
          dispatchFallbackDomClick(plusBtn, up.coords);
          await sleep(350);
          up = await uploadReferenceImages(ed, imgs);
        }
      }
      if (!up.ok) return up;
    }

    if (!findActiveCreateImagePill(form)) {
      const directBtn = findDirectCreateToolBtn(form);
      if (directBtn) {
        dispatchFallbackDomClick(directBtn, buttonCoords(directBtn));
        await sleep(320);
      } else {
        const plusBtn = findPlusButton(form);
        if (plusBtn) {
          dispatchFallbackDomClick(plusBtn, buttonCoords(plusBtn));
          await sleep(380);
          let menuItem = findCreateMenuItem();
          if (!menuItem) {
            const moreItem = findMoreMenuItem();
            if (moreItem) {
              dispatchFallbackDomClick(moreItem, buttonCoords(moreItem));
              await sleep(280);
              menuItem = findCreateMenuItem();
            }
          }
          if (menuItem) {
            dispatchFallbackDomClick(menuItem, buttonCoords(menuItem));
            await sleep(320);
          }
        }
      }
    }

    const createToolEnabled = !!findActiveCreateImagePill(form);
    let basePrompt = String(o.prompt || '').trim();
    if (!createToolEnabled && basePrompt && !/^(create|generate|draw|render|restyle|paint|生成|绘制|创建|画)/i.test(basePrompt)) {
      basePrompt = `Generate an image: ${basePrompt}`;
    }
    const aspect = String(o.aspect || '自动').trim();
    const aspectHint = aspect && aspect !== '自动' ? ` (${aspect})` : '';
    const finalPrompt = `${basePrompt}${aspectHint}`.trim();
    await fillEditorText(ed, finalPrompt);

    const btnDeadline = Date.now() + 15000;
    let btn = findSendButton();
    while (!buttonReady(btn) && Date.now() < btnDeadline) {
      await sleep(250);
      btn = findSendButton();
    }
    if (!buttonReady(btn)) return { ok: false, error: '发送按钮不可点击（可能仍在上传或输入为空）' };

    const coords = buttonCoords(btn);
    if (!coords) return { ok: false, error: '无法定位发送按钮坐标' };
    const fromCoords = editorFromCoords(ed);
    const { srcs: initUserSrcs, fileIds: initUserFileIds } = collectUserImageSignals();

    const prepPayload = {
      ok: true,
      coords,
      ...(fromCoords ? { fromCoords } : {}),
      createToolEnabled,
      beforeSrcs: [...new Set([...beforeSrcs, ...initUserSrcs])],
      userFileIds: [...initUserFileIds],
      beforeAssistantCount,
      beforeOnlyAssistantCount,
      beforeUserCount,
      beforeTurnCount
    };
    if (o.fallbackDomClick) {
      dispatchFallbackDomClick(btn, coords);
      return { ...prepPayload, clicked: true };
    }
    return { ...prepPayload, clicked: false };
  }

  return { ok: false, error: '未知阶段：' + o.phase };
})();
