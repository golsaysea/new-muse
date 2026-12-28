/* Muse (https://muse.ai/) 纯页内注入函数集（通过 fn.toString() 注入 tabs.executeScript 执行）
 *
 * 约束：本文件内每个 page* 函数必须 100% 自包含（零外部词法闭包引用），以便直接序列化注入页面上下文。
 */
(root => {
  'use strict';

  // 100% page-compartment visibility shield (uses w.String.bind / w.Boolean.bind / w.Function.prototype.call.bind
  // so NO closure lives in the extension sandbox -> NEVER becomes a DeadObject across extension hot-reloads!)
  const VISIBILITY_SHIELD_CODE = `(() => {
    try {
      const w = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : null;
      if (!w || !w.Object || !w.String || !w.Boolean || !w.Function) return true;
      const DocProto = w.Document && w.Document.prototype;
      if (DocProto) {
        const dVis = new w.Object();
        dVis.configurable = true;
        dVis.enumerable = true;
        dVis.get = w.String.bind(null, 'visible');
        w.Object.defineProperty(DocProto, 'visibilityState', dVis);

        const dHid = new w.Object();
        dHid.configurable = true;
        dHid.enumerable = true;
        dHid.get = w.Boolean.bind(null, false);
        w.Object.defineProperty(DocProto, 'hidden', dHid);

        if (typeof DocProto.hasFocus === 'function') {
          const dFoc = new w.Object();
          dFoc.configurable = true;
          dFoc.writable = true;
          dFoc.value = w.Boolean.bind(null, true);
          w.Object.defineProperty(DocProto, 'hasFocus', dFoc);
        }
      }
      if (!w.__bamMuseVisListener && w.Event && w.Event.prototype && w.Event.prototype.stopImmediatePropagation) {
        const blockHideEvt = w.Function.prototype.call.bind(w.Event.prototype.stopImmediatePropagation);
        w.document.addEventListener('visibilitychange', blockHideEvt, true);
        w.document.addEventListener('freeze', blockHideEvt, true);
        w.__bamMuseVisListener = true;
      }
      w.__bamMuseVisShield = Date.now();
      return true;
    } catch (_) { return false; }
  })();`;

  async function pageInspectReady() {
    try {
      const href = String(location.href || '');
      const bodyTxt = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      const low = bodyTxt.toLowerCase();
      const vis = el => {
        if (!el) return false;
        try {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            cur = cur.parentElement;
          }
          if (document.hidden) return true;
          const r = el.getBoundingClientRect();
          return r.width > 0 || r.height > 0;
        } catch (_) { return false; }
      };
      const findComposerInput = () => {
        const sels = [
          '[data-hatch-composer-chrome] textarea',
          '[data-hatch-composer-chrome] [contenteditable="true"]',
          '[data-hatch-composer-chrome] [role="textbox"]',
          'textarea[aria-label*="訊息"], textarea[placeholder*="訊息"], textarea[aria-label*="消息"], textarea[placeholder*="消息"], textarea[aria-label*="Message"], textarea[placeholder*="Message"], textarea[placeholder*="Ask"]',
          'textarea',
          '[contenteditable="true"][role="textbox"]',
          '[contenteditable="true"]'
        ];
        for (const sel of sels) {
          const list = document.querySelectorAll(sel);
          for (const cand of list) {
            if (cand.closest('nav, aside, [role="complementary"]')) continue;
            if (vis(cand)) return cand;
          }
        }
        return null;
      };
      const ta = findComposerInput();
      const pageErrorHit = !ta && /(出错了|出錯了|something went wrong|unexpected error|application error|critical error occurred|try refreshing the page)/i.test(bodyTxt);
      if (pageErrorHit) {
        return { ok: false, ready: false, pageError: true, url: href, textSample: bodyTxt.slice(0, 260) };
      }
      const captchaHit = !!document.querySelector('[src*="turnstile"], [src*="captcha"], [src*="recaptcha"], [src*="hcaptcha"], .cf-turnstile')
        || (!ta && /(verify you are human|驗證你是人類|验证你是人类|captcha|人机验证)/i.test(bodyTxt));
      if (captchaHit) {
        return { ok: false, ready: false, captchaRequired: true, url: href, textSample: bodyTxt.slice(0, 260) };
      }
      const hasComposerChrome = !!document.querySelector('[data-hatch-composer-chrome]');
      const authUrlHit = /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/access\b|\/oidc\b)/i.test(href);
      const authDomHit = !ta && !hasComposerChrome && /(登入|登录|sign in|log in|log into|continue with meta|continue with facebook|使用\s*meta|使用\s*facebook)/i.test(bodyTxt);
      if (authUrlHit) {
        return { ok: false, ready: false, authRequired: true, explicitUnauth: true, url: href, textSample: bodyTxt.slice(0, 260) };
      }
      if (authDomHit) {
        let sessionStatus = 0;
        let explicitUnauth = false;
        if (typeof fetch === 'function') {
          try {
            const res = await fetch('/api/session', { credentials: 'include', cache: 'no-store' });
            sessionStatus = Number(res?.status || 0);
            if (sessionStatus === 401 || sessionStatus === 403 || /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/access\b|\/oidc\b)/i.test(String(res?.url || ''))) {
              explicitUnauth = true;
            } else if (sessionStatus === 200) {
              let data = null;
              try { data = await res.json(); } catch (_) {}
              if (data && (data.authenticated === false || data.loggedIn === false || /^(?:unauthenticated|unauthorized|logged_out)$/i.test(String(data.status || '')))) {
                explicitUnauth = true;
              } else {
                return {
                  ok: false,
                  ready: false,
                  authRequired: false,
                  sessionAuthenticated: true,
                  hydrating: true,
                  url: href,
                  title: document.title || '',
                  threadChars: bodyTxt.length,
                  blankPage: bodyTxt.length === 0,
                  textSample: bodyTxt.slice(0, 260)
                };
              }
            }
          } catch (_) {}
        }
        return {
          ok: false,
          ready: false,
          authRequired: true,
          httpStatus: sessionStatus || undefined,
          explicitUnauth,
          url: href,
          textSample: bodyTxt.slice(0, 260)
        };
      }
      const rateHit = /(rate limit|too many requests|請稍後再試|请稍后再试|請求過於頻繁|请求过于频繁|quota exceeded)/i.test(low) && !ta;
      if (rateHit) {
        return { ok: false, ready: false, rateLimited: true, url: href, textSample: bodyTxt.slice(0, 260) };
      }
      const prehydrated = false;
      const tailSample = bodyTxt.slice(-600);
      const connectingRe = /(連結中|连接中|正在连接|正在連結|connecting|正在预热|正在預熱|warming\s*up)/i;
      const connecting = connectingRe.test(bodyTxt.slice(0, 260)) || connectingRe.test(tailSample);
      const isReady = !!ta && !connecting;
      return {
        ok: isReady,
        ready: isReady,
        prehydrated,
        connecting,
        url: href,
        title: document.title || '',
        threadChars: bodyTxt.length,
        blankPage: bodyTxt.length === 0
      };
    } catch (err) {
      return { ok: false, ready: false, error: String(err && err.message || err), url: String(location.href || '') };
    }
  }

  function pageSnapshotAndStream(opts = {}) {
    try {
      const snippet = String(opts.promptSnippet || '').trim();
      const promptTail = String(opts.promptTail || '').trim();
      const baselineLen = Number(opts.baselineTextLen || 0);
      const baselineUserCount = Number(opts.baselineUserCount || 0);
      const baselineAssistantCount = Number(opts.baselineAssistantCount || 0);
      const baselineFailBadgeCount = Number(opts.baselineFailBadgeCount || 0);
      const baselineDeliveringBadgeCount = Number(opts.baselineDeliveringBadgeCount || 0);
      const baselineMarkerTail = String(opts.baselineMarkerTail || '');
      const sentPromptRaw = String(opts.sentPromptRaw || '');

      const composer = document.querySelector('[data-hatch-composer-chrome]');
      const ta = document.querySelector('[data-hatch-composer-chrome] textarea, [data-hatch-composer-chrome] [contenteditable="true"], textarea[aria-label*="訊息"], textarea[placeholder*="訊息"], textarea[aria-label*="消息"], textarea[placeholder*="消息"], textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]');
      const actionSlot = document.querySelector('[data-hatch-composer-action-slot]');

      const skipWords = new Set(['傳達心情', '传达心情', '留下心情', '回覆', '回复', '更多選項', '更多选项', '在資料庫中顯示', '在数据库中显示', '附加檔案', '附加文件', '上传', '上傳', '通話', '通话', '關閉面板', '关闭面板', '複製', '复制', '複製回覆', '复制回复', 'Copy', 'Copy response', 'Reply', 'React', 'More options', '用戶訊息：', '用户消息：', '你：', '助理訊息：', '助理消息：', '助手消息：']);

      const rootMain = document.querySelector('main') || document.body;
      const CLOSE_DRAWER_BTN_SEL = 'button[aria-label="关闭面板"], button[aria-label="關閉面板"], button[aria-label="Close panel"], [role="button"][aria-label="关闭面板"], [role="button"][aria-label="關閉面板"], [role="button"][aria-label="Close panel"]';
      const RIGHT_DRAWER_LEAD_RE = /(?:已连接|已連結|已連線|Connected)[\s\S]{0,120}(?:今天|昨天|Today|Yesterday|需要审核|需要審核|批准记录|批准記錄|Approvals|排定任務|排定任务|Scheduled\s+tasks)/i;
      const CHAT_ROLE_SR_RE = /^(?:用戶訊息|用户消息|你|You|助理訊息|助理消息|助手消息|User message|Assistant message)[:：]?$/i;
      const drawerMemo = new WeakMap();
      const hasChatRoleMarker = el => {
        if (!el || typeof el.querySelectorAll !== 'function') return false;
        for (const sr of el.querySelectorAll('.sr-only')) {
          if (CHAT_ROLE_SR_RE.test((sr.textContent || '').trim())) return true;
        }
        return false;
      };
      const isRightDrawerContainer = el => {
        if (!el || el.nodeType !== 1) return false;
        if (drawerMemo.has(el)) return drawerMemo.get(el);
        let res = false;
        if (el !== document.body && el !== document.documentElement && el !== rootMain
          && el.tagName !== 'MAIN' && el.getAttribute?.('role') !== 'main'
          && !(composer && (el === composer || el.contains?.(composer) || composer.contains?.(el)))
          && el.getAttribute?.('role') !== 'log'
          && !el.querySelector?.('[role="log"], [data-message-author-role]')
          && !hasChatRoleMarker(el)) {
          if (el.querySelector?.(CLOSE_DRAWER_BTN_SEL)) {
            res = true;
          } else {
            const leadTxt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 260);
            if (leadTxt && RIGHT_DRAWER_LEAD_RE.test(leadTxt)) {
              res = true;
            }
          }
        }
        drawerMemo.set(el, res);
        return res;
      };
      const isInsideRightDrawer = el => {
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== rootMain && cur !== document.body) {
          if (isRightDrawerContainer(cur)) return true;
          cur = cur.parentElement;
        }
        return false;
      };

      const PERMISSION_CARD_RE = /显示批准详情|已允许\s*·|这项任务的网络访问权限|在\s*Google\s*云端硬盘中管理分享权限|已允许这项任务/;
      function extractFormattedText(rootEl) {
        if (!rootEl) return '';
        if (rootEl.closest?.('aside, nav, [role="complementary"]')) return '';
        if (isInsideRightDrawer(rootEl)) return '';
        const parts = [];
        const walk = node => {
          if (!node) return;
          if (node.nodeType === 3) {
            const v = node.nodeValue || '';
            if (v) parts.push(v);
            return;
          }
          if (node.nodeType !== 1) return;
          const tag = node.tagName;
          if (composer && composer.contains(node)) return;
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'ASIDE' || tag === 'NAV') return;
          if (node.getAttribute?.('role') === 'complementary') return;
          if (node.getAttribute?.('data-hatch-composer-chrome')) return;
          if (isRightDrawerContainer(node)) return;
          if (tag !== 'MAIN' && tag !== 'BODY' && node.getAttribute?.('role') !== 'main') {
            const nt = (node.textContent || '').trim();
            if (nt.length > 0 && nt.length < 400 && PERMISSION_CARD_RE.test(nt)
              && !node.querySelector?.('button[aria-label="回覆"], button[aria-label="回复"], button[aria-label="複製回覆"], button[aria-label="复制回复"], button[aria-label="Reply"], button[aria-label="Copy response"]')) {
              return;
            }
          }
          if (tag === 'BUTTON' || node.getAttribute?.('role') === 'button') {
            const al = (node.getAttribute('aria-label') || '').trim();
            const bt = (node.innerText || node.textContent || '').trim();
            if (skipWords.has(al) || skipWords.has(bt)) return;
            // "顯示資料庫" etc. can be skipped
            if (/在資料庫中顯示|複製程式碼|Copy code/i.test(bt)) return;
          }
          if ((node.classList?.contains('sr-only') || ((tag === 'SPAN' || tag === 'H5' || tag === 'H6' || tag === 'DIV') && node.childNodes.length <= 1))
            && /^(用戶訊息|用户消息|你|You|助理訊息|助理消息|助手消息|User message|Assistant message)[:：]$/i.test((node.textContent || '').trim())
            || (node.classList?.contains('sr-only') && /^(用戶訊息|用户消息|你|You|助理訊息|助理消息|助手消息|User message|Assistant message)[:：]?$/i.test((node.textContent || '').trim()))) {
            parts.push('\n@@ROLE_MARK:' + (node.textContent || '').trim() + '@@\n');
            return;
          }
          if (tag === 'PRE') {
            const codeEl = node.querySelector('code');
            const langCls = (codeEl?.className || '').match(/language-([a-z0-9_-]+)/i);
            const lang = langCls ? langCls[1] : '';
            const rawCode = (codeEl ? codeEl.textContent : node.textContent) || '';
            parts.push(`\n\`\`\`${lang}\n${rawCode.replace(/\n+$/, '')}\n\`\`\`\n`);
            return;
          }
          const isBlock = /^(DIV|P|LI|BLOCKQUOTE|H1|H2|H3|H4|H5|H6|TR|BR)$/.test(tag);
          if (tag === 'BR') { parts.push('\n'); return; }
          if (isBlock && parts.length && !String(parts[parts.length - 1]).endsWith('\n')) parts.push('\n');
          for (const ch of node.childNodes) walk(ch);
          if (tag === 'A') {
            const href = String(node.href || node.getAttribute?.('href') || '').trim();
            const linkTxt = String(node.textContent || '');
            const isLinkFileUrl = href
              && !/\.\.\./.test(href)
              && !/\/(?:_next\/static|static\/chunks|favicon)\//i.test(href)
              && (
                /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/[^\s"'<>`]+$/i.test(href)
                || (
                  !/\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|woff2?|ttf|eot|map|json|html?|xml)(?:[?#]|$)/i.test(href)
                  && /^https:\/\/(?:(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\/[^\s"'<>`]+|[^\s"'<>`]+\.mp4(?:[?#][^\s"'<>`]*)?)$/i.test(href)
                )
              );
            if (isLinkFileUrl && !linkTxt.includes(href)) {
              parts.push(` (${href}) `);
            }
          }
          if (tag === 'TD' || tag === 'TH') parts.push(' | ');
          if (isBlock && parts.length && !String(parts[parts.length - 1]).endsWith('\n')) parts.push('\n');
        };
        walk(rootEl);
        return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
      }

      // Identify user & assistant role markers to count turns reliably across consecutive identical-header prompts
      // Note: Muse renders historical user turns as "用户消息：" and live session user turns as "你："!
      const userRoleEls = [...rootMain.querySelectorAll('.sr-only, span, h5, h6, div')].filter(node => {
        if (composer && composer.contains(node)) return false;
        if (node.closest?.('aside, nav, [role="complementary"]')) return false;
        if (isInsideRightDrawer(node)) return false;
        const txt = (node.textContent || '').trim();
        if (node.classList?.contains('sr-only') && /^(用戶訊息|用户消息|你|You|User message)[:：]?$/i.test(txt)) return true;
        if (node.childNodes.length <= 1 && /^(用戶訊息|用户消息|你|You|User message)[:：]$/i.test(txt)) return true;
        return false;
      });
      const userCount = userRoleEls.length;
      const replyBtns = [...rootMain.querySelectorAll('button[aria-label="回覆"], button[aria-label="回复"], button[aria-label="Reply"]')].filter(b => !b.closest?.('aside, nav, [role="complementary"]') && !isInsideRightDrawer(b));
      const copyBtns = [...rootMain.querySelectorAll('button[aria-label="複製回覆"], button[aria-label="复制回复"], button[aria-label="Copy response"]')].filter(b => !b.closest?.('aside, nav, [role="complementary"]') && !isInsideRightDrawer(b));
      const assistantCount = copyBtns.length || replyBtns.length;

      const fullFormatted = extractFormattedText(rootMain);
      const slotHtml = actionSlot ? actionSlot.innerHTML : '';
      const isRealVisibleBtn = el => {
        if (!el) return false;
        try {
          if (getComputedStyle(el).pointerEvents === 'none') return false;
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
            cur = cur.parentElement;
          }
          const r = el.getBoundingClientRect();
          const docR = (document.body || document.documentElement)?.getBoundingClientRect?.() || { width: 0, height: 0 };
          if (docR.width > 0 && docR.height > 0) return r.width > 1 && r.height > 1;
          return true;
        } catch (_) { return false; }
      };
      const slotButtons = actionSlot ? [...actionSlot.querySelectorAll('button, [role="button"]')].filter(isRealVisibleBtn) : [];
      const hasStopBtn = slotButtons.some(b => {
        const al = (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').toLowerCase();
        return /停止|中斷|中断|取消|stop|cancel|abort/.test(al);
      });
      const busyEl = !!rootMain.querySelector('[data-streaming="true"], [data-status="streaming"]');
      const isVisibleNode = el => {
        if (!el) return false;
        try {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
            cur = cur.parentElement;
          }
          return true;
        } catch (_) { return false; }
      };
      const toolAllowRe = /^(?:allow|allow once|allow always|always allow|allow for this chat|approve|允许|允許|允许一次|允許一次|始终允许|始終允許|总是允许|總是允許|批准)$/i;
      const toolCtxRe = /(?:工具调用|調用工具|请求调用|請求調用|请求使用|想要调用|授权调用|授權調用|MCP\s*工具|tool\s*call|wants\s+to\s+(?:use|run|call)|permission\s+to\s+(?:run|use)|call\s+tool)/i;
      const toolCards = [...rootMain.querySelectorAll('[data-hatch-tool-card]')].filter(c => !(composer && composer.contains(c)) && isVisibleNode(c));
      let hasActiveToolCard = false;
      let hasPendingApprovalBtn = false;
      for (const card of toolCards) {
        const cardState = (card.getAttribute('data-status') || card.getAttribute('data-state') || '').toLowerCase();
        const spinnerEl = card.querySelector('[aria-busy="true"], [role="progressbar"], .animate-spin, svg.animate-spin, [class*="animate-spin"], [class*="spinner"], [data-status="running"], [data-status="pending"], [data-state="running"], [data-state="pending"]');
        const hasSpinner = card.getAttribute('aria-busy') === 'true'
          || /^(?:running|pending|loading|executing|in_progress|streaming)$/.test(cardState)
          || Boolean(spinnerEl && isVisibleNode(spinnerEl));
        const cardAllowBtn = [...card.querySelectorAll('button, [role="button"]')].some(b => {
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
          if (!isRealVisibleBtn(b)) return false;
          const bt = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
          return Boolean(bt && bt.length <= 36 && toolAllowRe.test(bt));
        });
        if (cardAllowBtn) hasPendingApprovalBtn = true;
        if (hasSpinner || cardAllowBtn) {
          hasActiveToolCard = true;
          if (hasPendingApprovalBtn) break;
        }
      }
      if (!hasPendingApprovalBtn) {
        const standaloneAllow = [...rootMain.querySelectorAll('button, [role="button"]')].some(b => {
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
          if (b.closest('nav, aside, header, [data-hatch-composer-chrome]')) return false;
          if (!isRealVisibleBtn(b)) return false;
          const bt = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
          if (!bt || bt.length > 36 || !toolAllowRe.test(bt)) return false;
          const sem = b.closest('[role="dialog"], [role="alertdialog"], article, section, [data-hatch-tool-card]') || b.parentElement?.parentElement;
          const ctxTxt = String(sem?.innerText || sem?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500);
          return toolCtxRe.test(ctxTxt);
        });
        if (standaloneAllow) {
          hasPendingApprovalBtn = true;
          hasActiveToolCard = true;
        }
      }
      const bodyRaw = (document.body?.innerText || '').trim();
      const captchaHit = !!document.querySelector('[src*="turnstile"], [src*="captcha"], [src*="recaptcha"], .cf-turnstile')
        || (!ta && /(verify you are human|驗證你是人類|captcha)/i.test(bodyRaw));
      const buildNonUserRateScanText = () => {
        const alertParts = [];
        for (const al of document.querySelectorAll('[role="alert"], [role="status"]')) {
          if (composer && composer.contains(al)) continue;
          if (al.closest?.('[data-message-author-role="user"]')) continue;
          if (isVisibleNode(al)) {
            const at = (al.innerText || al.textContent || '').trim();
            if (at && at.length <= 400) alertParts.push(at);
          }
        }
        if (/@@ROLE_MARK:/.test(fullFormatted)) {
          const toks = fullFormatted.split(/@@ROLE_MARK:([^@]+)@@/);
          const assistChunks = [];
          for (let ti = 1; ti < toks.length; ti += 2) {
            if (/^(?:助理訊息|助理消息|助手消息|Assistant message)/i.test(toks[ti].trim())) {
              assistChunks.push(toks[ti + 1] || '');
            }
          }
          return (assistChunks.join('\n') + '\n' + alertParts.join('\n')).slice(-800);
        }
        if (!ta && userCount === 0) {
          return (sentPromptRaw ? bodyRaw.replace(sentPromptRaw, '') : bodyRaw).slice(-800);
        }
        return alertParts.join('\n').slice(-800);
      };
      const rateHit = /(rate limit|too many requests|請稍後再試|請求過於頻繁|quota exceeded)/i.test(buildNonUserRateScanText());

      // Count ONLY standalone leaf delivery-status badges (never prose inside <p>/<li>/<pre>/<code> or chat history text!)
      const failBadgeRe = /^(?:未确认送达|未確認送達|消息未确认送达|訊息未確認送達|failed to send)[!！.。]?$/i;
      const deliveringBadgeRe = /^(?:仍在发送中|仍在傳送中|still sending(?:\.\.\.|…)?)$/i;
      let failBadgeCount = 0;
      let deliveringBadgeCount = 0;
      for (const node of rootMain.querySelectorAll('span, div, small')) {
        if (node.childElementCount > 0) continue;
        if (composer && composer.contains(node)) continue;
        if (node.closest('p, pre, code, blockquote, li, td, th, nav, aside')) continue;
        if (isInsideRightDrawer(node)) continue;
        const t = (node.textContent || '').trim();
        if (!t || t.length > 20) continue;
        if (sentPromptRaw && sentPromptRaw.includes(t)) continue;
        if (failBadgeRe.test(t) && isRealVisibleBtn(node)) failBadgeCount += 1;
        else if (deliveringBadgeRe.test(t) && isRealVisibleBtn(node)) deliveringBadgeCount += 1;
      }

      if (!snippet && opts.mode === 'baseline') {
        return {
          ok: true,
          url: location.href,
          hasStopBtn,
          hasActiveToolCard,
          hasPendingApprovalBtn,
          baselineTextLen: fullFormatted.length,
          baselineUserCount: userCount,
          baselineAssistantCount: assistantCount,
          baselineFailBadgeCount: failBadgeCount,
          baselineDeliveringBadgeCount: deliveringBadgeCount,
          baselineMarkerTail: fullFormatted.slice(-240)
        };
      }

      let extractedReply = '';
      let userAppeared = false;
      let hasAssistRole = false;
      let siblingTurnFound = false;
      const gainedAssistantTurn = assistantCount > baselineAssistantCount;
      const cleanReplyText = raw => String(raw || '')
        .replace(/@@ROLE_MARK:[^@]+@@/g, '')
        .replace(/\[\[hatch_widget:[^\]]+\]\]/g, '')
        .replace(/^(?:助理訊息|助理消息|助手消息|Assistant message|AI 訊息|AI 消息)\s*[:：]?\s*/i, '')
        .replace(/^\s*(?:傳達心情|传达心情|留下心情|回覆|回复|更多選項|更多选项|在資料庫中顯示|在数据库中显示|傳送訊息|发送消息|Copy code|複製程式碼|复制代码)\s*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      const turnBtnSel = 'button[aria-label="回覆"], button[aria-label="回复"], button[aria-label="複製回覆"], button[aria-label="复制回复"], button[aria-label="傳達心情"], button[aria-label="传达心情"], button[aria-label="留下心情"], button[aria-label="Reply"], button[aria-label="Copy response"]';
      const isComposerRel = el => !!(composer && (el === composer || el.contains(composer) || composer.contains(el)));
      const isAfterComposer = el => !!(composer && (composer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));

      if (snippet) {
        // Anchor on newly added user role marker (userCount > baselineUserCount) so consecutive turns with identical headers never collide
        let reqEl = null;
        let matchedUserRoleEl = null;
        let lastUserBody = '';
        const matchKey = (promptTail || snippet).slice(-28).trim();
        const snipHead = snippet.slice(0, 24).trim();
        if (userCount > baselineUserCount && userRoleEls.length > 0) {
          const lastRoleEl = userRoleEls[userRoleEls.length - 1];
          const roleTokensChk = fullFormatted.split(/@@ROLE_MARK:([^@]+)@@/);
          for (let rIdx = roleTokensChk.length - 2; rIdx >= 1; rIdx -= 2) {
            if (/^(?:用戶訊息|用户消息|你|You|User message)/i.test(roleTokensChk[rIdx].trim())) {
              lastUserBody = String(roleTokensChk[rIdx + 1] || '');
              break;
            }
          }
          const bodyMatches = matchKey ? lastUserBody.includes(matchKey) : (snipHead && lastUserBody.includes(snipHead));
          if (bodyMatches) {
            reqEl = lastRoleEl;
            matchedUserRoleEl = lastRoleEl;
          }
        }
        if (!reqEl && fullFormatted.slice(-240) !== baselineMarkerTail.slice(-240)) {
          const allEls = [...rootMain.querySelectorAll('*')];
          const key = matchKey || promptTail || snippet;
          for (let k = allEls.length - 1; k >= 0; k--) {
            const candidate = allEls[k];
            if (isComposerRel(candidate)) continue;
            if (candidate.closest?.('aside, nav, [role="complementary"]')) continue;
            if (isInsideRightDrawer(candidate)) continue;
            if ((candidate.textContent || '').includes(key)) {
              reqEl = candidate;
              break;
            }
          }
        }
        if (reqEl) {
          userAppeared = true;
          const revChain = [];
          for (let cur = reqEl; cur && cur !== rootMain; cur = cur.parentElement) {
            revChain.push(cur);
          }
          const chain = revChain.reverse().filter(a => !isComposerRel(a));
          const mainTxt = rootMain.textContent || '';
          const hasHeadInDom = Boolean(snipHead && mainTxt.includes(snipHead));
          const hasTailInDom = Boolean(matchKey && mainTxt.includes(matchKey));
          const USER_ROLE_LABEL_RE = /^(?:用戶訊息|用户消息|你|You|User message)[:：]?$/i;
          const ASSIST_ROLE_LABEL_RE = /^(?:助理訊息|助理消息|助手消息|Assistant message)[:：]?$/i;
          const isValidUserTurnRow = a => {
            if (!a || a.classList?.contains('sr-only')) return false;
            const at = (a.textContent || '').trim();
            if (!at || USER_ROLE_LABEL_RE.test(at)) return false;
            if (a.parentElement?.closest?.('[data-message-author-role="user"]')) return false;
            if (matchedUserRoleEl && !a.contains(matchedUserRoleEl)) return false;
            if (hasHeadInDom && !at.includes(snipHead)) return false;
            if (hasTailInDom && !at.includes(matchKey)) return false;
            return hasHeadInDom || hasTailInDom;
          };
          const isUserOnlyTurnNode = sib => {
            if (!sib) return false;
            const roleAttr = (sib.getAttribute?.('data-message-author-role') || '').toLowerCase();
            if (roleAttr === 'user') return true;
            if (roleAttr === 'assistant') return false;
            if (sib.querySelector?.(turnBtnSel) || sib.querySelector?.('[data-message-author-role="assistant"]')) return false;
            if (sib.querySelector?.('[data-message-author-role="user"]')) return true;
            let sawUserSr = false;
            let sawAssistSr = false;
            for (const sr of (sib.querySelectorAll ? sib.querySelectorAll('.sr-only, span, h5, h6, div') : [])) {
              if (!sr.classList?.contains('sr-only') && sr.childNodes.length > 1) continue;
              const st = (sr.textContent || '').trim();
              if (USER_ROLE_LABEL_RE.test(st)) sawUserSr = true;
              else if (ASSIST_ROLE_LABEL_RE.test(st)) sawAssistSr = true;
            }
            return sawUserSr && !sawAssistSr;
          };
          const isEchoedUserFormattedChunk = (formattedChunk, sibNode) => {
            const raw = String(formattedChunk || '').trim();
            if (!raw) return true;
            const hasAssistMark = /@@ROLE_MARK:(?:助理訊息|助理消息|助手消息|Assistant message)/i.test(raw);
            if (/^@@ROLE_MARK:(?:用戶訊息|用户消息|你|You|User message)/i.test(raw) && !hasAssistMark) {
              return true;
            }
            if (hasAssistMark || sibNode?.querySelector?.(turnBtnSel) || sibNode?.getAttribute?.('data-message-author-role') === 'assistant') {
              return false;
            }
            const normChunk = cleanReplyText(raw).replace(/\s+/g, ' ').trim();
            const normUser = cleanReplyText(lastUserBody || sentPromptRaw || '').replace(/\s+/g, ' ').trim();
            if (normChunk && normUser && normUser.length >= 16 && (normChunk === normUser || (normChunk.length >= 16 && normUser.includes(normChunk)))) {
              return true;
            }
            return false;
          };
          const isSidebarPane = sib => {
            if (!sib) return false;
            if (sib.matches?.('aside, nav, [role="complementary"]') || sib.closest?.('aside, nav, [role="complementary"]')) return true;
            if (sib.querySelector?.('aside, nav, [role="complementary"], [data-testid*="activity"], [data-testid*="sidebar"]')) return true;
            if (isRightDrawerContainer(sib) || isInsideRightDrawer(sib)) return true;
            const txt = (sib.innerText || sib.textContent || '').slice(0, 320);
            return /(?:(?:已连接|已連結|已連線|Connected)[\s\S]{0,120}(?:今天|昨天|Today|Yesterday|需要审核|需要審核|排定任務|排定任务)|查看所有排定任務|查看所有排定任务|排定任務[\s\S]{0,40}Heartbeat|Scheduled tasks)/i.test(txt);
          };
          let turnRow = null;
          for (const a of chain) {
            if (!isValidUserTurnRow(a)) continue;
            const parent = a.parentElement;
            if (!parent || parent === rootMain.parentElement) continue;
            const children = [...parent.children];
            const hasBtnSib = children.some(sib => sib !== a && !isComposerRel(sib) && !isAfterComposer(sib) && !isSidebarPane(sib) && !isUserOnlyTurnNode(sib) && !!sib.querySelector(turnBtnSel));
            if (hasBtnSib) {
              turnRow = a;
              break;
            }
          }
          if (!turnRow) {
            for (const a of chain) {
              if (!isValidUserTurnRow(a)) continue;
              const parent = a.parentElement;
              if (!parent || parent === rootMain.parentElement) continue;
              const children = [...parent.children];
              const hasSiblingTurn = children.some(sib => {
                if (sib === a || isComposerRel(sib) || isAfterComposer(sib) || isSidebarPane(sib) || isUserOnlyTurnNode(sib)) return false;
                if (a.compareDocumentPosition(sib) & Node.DOCUMENT_POSITION_FOLLOWING) {
                  const stxt = extractFormattedText(sib);
                  return stxt.length > 0 && !isEchoedUserFormattedChunk(stxt, sib);
                }
                return false;
              });
              if (hasSiblingTurn) {
                turnRow = a;
                break;
              }
            }
          }
          if (turnRow) {
            const replyParts = [];
            let sib = turnRow.nextElementSibling;
            while (sib) {
              if (!isComposerRel(sib) && !isAfterComposer(sib) && !isSidebarPane(sib) && !isUserOnlyTurnNode(sib)) {
                const t = extractFormattedText(sib);
                if (t && !isEchoedUserFormattedChunk(t, sib)) replyParts.push(t);
              }
              sib = sib.nextElementSibling;
            }
            if (replyParts.length > 0) {
              siblingTurnFound = true;
              hasAssistRole = true;
              extractedReply = cleanReplyText(replyParts.join('\n\n'));
            } else if (gainedAssistantTurn) {
              hasAssistRole = true;
            }
          }
          if (!extractedReply && userAppeared) {
            // Fallback via @@ROLE_MARK: delimiters (100% immune to DOM wrapper changes when images/widgets are attached)
            const roleTokens = fullFormatted.split(/@@ROLE_MARK:([^@]+)@@/);
            let lastUserIdx = -1;
            for (let rIdx = 1; rIdx < roleTokens.length; rIdx += 2) {
              if (/^(?:用戶訊息|用户消息|你|You|User message)/i.test(roleTokens[rIdx].trim())) {
                lastUserIdx = rIdx;
              }
            }
            if (lastUserIdx >= 0) {
              const afterAssistParts = [];
              for (let aIdx = lastUserIdx + 2; aIdx < roleTokens.length; aIdx += 2) {
                if (/^(?:助理訊息|助理消息|助手消息|Assistant message)/i.test(roleTokens[aIdx].trim())) {
                  const body = cleanReplyText(roleTokens[aIdx + 1] || '');
                  if (body) afterAssistParts.push(body);
                }
              }
              if (afterAssistParts.length > 0) {
                siblingTurnFound = true;
                hasAssistRole = true;
                extractedReply = afterAssistParts.join('\n\n');
              }
            }
          }
        }
      }

      const domProgressed = userAppeared
        || userCount > baselineUserCount
        || gainedAssistantTurn
        || fullFormatted.length !== baselineLen
        || fullFormatted.slice(-240) !== baselineMarkerTail.slice(-240);

      if (!extractedReply && domProgressed) {
        const isBadFallbackNode = el => !el
          || el.closest?.('aside, nav, [role="complementary"]')
          || (composer && (el === composer || el.contains?.(composer) || composer.contains?.(el)))
          || (composer && (composer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
          || isInsideRightDrawer(el);
        const userRoleNodes = [...rootMain.querySelectorAll('[data-message-author-role="user"]')].filter(el => !isBadFallbackNode(el));
        const lastUserNode = userRoleNodes[userRoleNodes.length - 1] || userRoleEls[userRoleEls.length - 1] || null;
        const assistRoleNodes = [...rootMain.querySelectorAll('[data-message-author-role="assistant"]')].filter(el => !isBadFallbackNode(el));
        const afterAssistNodes = lastUserNode
          ? assistRoleNodes.filter(el => Boolean(lastUserNode.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
          : assistRoleNodes;
        if (afterAssistNodes.length > 0) {
          const parts = [];
          for (const an of afterAssistNodes) {
            const txt = cleanReplyText(extractFormattedText(an));
            if (txt) parts.push(txt);
          }
          if (parts.length > 0) {
            siblingTurnFound = true;
            hasAssistRole = true;
            extractedReply = parts.join('\n\n');
          }
        }
        if (!extractedReply && /@@ROLE_MARK:/.test(fullFormatted)) {
          const roleTokens = fullFormatted.split(/@@ROLE_MARK:([^@]+)@@/);
          let lastUserIdx = -1;
          for (let rIdx = 1; rIdx < roleTokens.length; rIdx += 2) {
            if (/^(?:用戶訊息|用户消息|你|You|User message)/i.test(roleTokens[rIdx].trim())) {
              lastUserIdx = rIdx;
            }
          }
          const afterParts = [];
          for (let aIdx = (lastUserIdx >= 0 ? lastUserIdx + 2 : 1); aIdx < roleTokens.length; aIdx += 2) {
            if (/^(?:助理訊息|助理消息|助手消息|Assistant message)/i.test(roleTokens[aIdx].trim())) {
              const body = cleanReplyText(roleTokens[aIdx + 1] || '');
              if (body) afterParts.push(body);
            }
          }
          if (afterParts.length > 0) {
            siblingTurnFound = true;
            hasAssistRole = true;
            extractedReply = afterParts.join('\n\n');
          }
        }
        if (!extractedReply) {
          const actionBtns = [...rootMain.querySelectorAll(turnBtnSel)].filter(b => !isBadFallbackNode(b));
          const afterBtns = lastUserNode
            ? actionBtns.filter(b => Boolean(lastUserNode.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING))
            : (gainedAssistantTurn ? actionBtns : []);
          const lastBtn = afterBtns[afterBtns.length - 1] || null;
          if (lastBtn) {
            let turnContainer = lastBtn.parentElement;
            while (turnContainer && turnContainer !== rootMain && turnContainer.parentElement !== rootMain) {
              if (lastUserNode && turnContainer.contains(lastUserNode)) break;
              const parent = turnContainer.parentElement;
              if (!parent || parent === rootMain) break;
              if (parent.querySelectorAll(turnBtnSel).length > 1) break;
              turnContainer = parent;
            }
            if (turnContainer && turnContainer !== rootMain && !(lastUserNode && turnContainer.contains(lastUserNode))) {
              const t = cleanReplyText(extractFormattedText(turnContainer));
              if (t) {
                siblingTurnFound = true;
                hasAssistRole = true;
                extractedReply = t;
              }
            }
          }
        }
      }

      const trailingThinkRe = /(?:^|\n)\s*(?:thinking|processing|思考中|正在思考|正在產生|正在處理|generating(?:\.\.\.|…)?)\s*$/i;
      const stillThinkingHint = trailingThinkRe.test(extractedReply.slice(-80));
      const cleanOutReply = extractedReply.replace(trailingThinkRe, '').trim();
      const composerValue = ta
        ? (ta.tagName === 'TEXTAREA' || ta.tagName === 'INPUT' ? String(ta.value || '') : String(ta.innerText || ta.textContent || ''))
        : '';
      const pageErrorHit = !ta && /(出错了|出錯了|something went wrong|unexpected error|application error|critical error occurred|try refreshing the page)/i.test(bodyRaw);
      const deliveryFailed = failBadgeCount > baselineFailBadgeCount && !cleanOutReply && !hasStopBtn;
      const stillDelivering = deliveringBadgeCount > baselineDeliveringBadgeCount && !cleanOutReply && !hasStopBtn;

      return {
        ok: true,
        url: location.href,
        captchaHit,
        rateHit,
        pageErrorHit,
        deliveryFailed,
        stillDelivering,
        failBadgeCount,
        deliveringBadgeCount,
        userAppeared,
        hasAssistRole,
        siblingTurnFound: !!(extractedReply || gainedAssistantTurn),
        assistantCount,
        gainedAssistantTurn,
        hasStopBtn,
        hasActiveToolCard,
        hasPendingApprovalBtn,
        busyEl,
        stillThinkingHint,
        composerValueLen: composerValue.length,
        baselineTextLenNow: fullFormatted.length,
        slotHtml: slotHtml.slice(0, 300),
        replyText: cleanOutReply
      };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err), url: String(location.href || '') };
    }
  }

  async function pageSubmitPromptAndImages({ prompt, images = [], audios = [], requireImages = false, useStashedImages = false }) {
    const waitMs = ms => new Promise(r => setTimeout(r, ms));
    const w = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window;
    const origRaf = w.requestAnimationFrame;
    const origCaf = w.cancelAnimationFrame;
    let rafBridged = false;
    let nextRafId = 1000000;
    const rafTimers = new Map();
    if (document.hidden && typeof origRaf === 'function') {
      try {
        const bridgedRaf = function (cb) {
          if (typeof cb !== 'function') return 0;
          const id = ++nextRafId;
          const tm = setTimeout(() => {
            rafTimers.delete(id);
            try {
              const ts = (typeof performance !== 'undefined' && typeof performance.now === 'function')
                ? performance.now()
                : Date.now();
              cb.call(w, ts);
            } catch (_) {}
          }, 24);
          rafTimers.set(id, tm);
          return id;
        };
        const bridgedCaf = function (id) {
          const numId = Number(id);
          if (rafTimers.has(numId)) {
            clearTimeout(rafTimers.get(numId));
            rafTimers.delete(numId);
            return;
          }
          if (typeof origCaf === 'function') {
            try { origCaf.call(w, id); } catch (_) {}
          }
        };
        w.requestAnimationFrame = (typeof exportFunction === 'function' && w !== window)
          ? exportFunction(bridgedRaf, w, { allowCallbacks: true })
          : bridgedRaf;
        if (typeof origCaf === 'function') {
          w.cancelAnimationFrame = (typeof exportFunction === 'function' && w !== window)
            ? exportFunction(bridgedCaf, w)
            : bridgedCaf;
        }
        rafBridged = true;
      } catch (_) {
        try { w.requestAnimationFrame = origRaf; } catch (_2) {}
        try { if (typeof origCaf === 'function') w.cancelAnimationFrame = origCaf; } catch (_3) {}
        rafBridged = false;
      }
    }
    try {
    const toPage = (obj, wrap = false) => (typeof cloneInto === 'function' && w !== window)
      ? cloneInto(obj, w, wrap ? { wrapReflectors: true } : undefined)
      : obj;
    let effImages = Array.isArray(images) ? images : [];
    let effAudios = Array.isArray(audios) ? audios : [];
    if (useStashedImages) {
      const stashed = Array.isArray(w.__bamPendingMusesImages)
        ? w.__bamPendingMusesImages
        : (Array.isArray(window.__bamPendingMusesImages) ? window.__bamPendingMusesImages : null);
      if (stashed) effImages = stashed.slice();
      try { delete w.__bamPendingMusesImages; } catch (_) {}
      try { delete window.__bamPendingMusesImages; } catch (_) {}
      const stashedAudios = Array.isArray(w.__bamPendingMusesAudios)
        ? w.__bamPendingMusesAudios
        : (Array.isArray(window.__bamPendingMusesAudios) ? window.__bamPendingMusesAudios : null);
      if (stashedAudios) effAudios = stashedAudios.slice();
      try { delete w.__bamPendingMusesAudios; } catch (_) {}
      try { delete window.__bamPendingMusesAudios; } catch (_) {}
    }
    const effFiles = [...effImages, ...effAudios];
    const hasAudioFiles = effAudios.length > 0;
    const getComposerRoot = () => document.querySelector('[data-hatch-composer-chrome]');
    const findInput = () => {
      const sels = [
        '[data-hatch-composer-chrome] textarea',
        'textarea[aria-label*="訊息"], textarea[placeholder*="訊息"], textarea[aria-label*="消息"], textarea[placeholder*="消息"], textarea[aria-label*="Message"], textarea[placeholder*="Message"], textarea[placeholder*="Ask"]',
        'textarea',
        '[data-hatch-composer-chrome] [contenteditable="true"]',
        '[data-hatch-composer-chrome] [role="textbox"]',
        '[contenteditable="true"][role="textbox"]',
        '[contenteditable="true"]'
      ];
      for (const sel of sels) {
        const list = document.querySelectorAll(sel);
        for (const cand of list) {
          if (cand.closest('nav, aside, [role="complementary"]')) continue;
          return cand;
        }
      }
      return null;
    };
    let composer = getComposerRoot();
    let ta = findInput();
    if (!ta) {
      const pathNow = String(location?.pathname || '');
      const hrefNow = String(location?.href || '');
      const authUrlHit = /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/(?:login|signin|auth|access|oidc)\b)/i.test(hrefNow)
        || /\/(?:login|signin|auth)\b/i.test(pathNow);
      let session401 = false;
      let session200 = false;
      if (!authUrlHit && typeof fetch === 'function') {
        try {
          const r = await fetch('/api/session', { credentials: 'include', cache: 'no-store' });
          if (r && (r.status === 401 || r.status === 403)) {
            session401 = true;
          } else if (r && r.status === 200) {
            let data = null;
            try { data = await r.json(); } catch (_) {}
            if (data && (data.authenticated === false || data.loggedIn === false || /^(?:unauthenticated|unauthorized|logged_out)$/i.test(String(data.status || '')))) {
              session401 = true;
            } else {
              session200 = true;
            }
          }
        } catch (_) {}
      }
      if (authUrlHit || session401) {
        return { ok: false, error: '未找到 Muse 输入框（账号未登录）', authRequired: true };
      }
      return {
        ok: false,
        error: session200 ? '未找到 Muse 输入框（页面未就绪，已确认登录态）' : '未找到 Muse 输入框（页面未就绪）',
        authRequired: false,
        uiNotReady: true
      };
    }
    const getValOf = el => {
      if (!el) return '';
      const isTa = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
      return String(isTa ? (el.value || '') : (el.innerText || el.textContent || '')).trim();
    };
    const isVisibleComposerEl = el => {
      if (!el) return false;
      try {
        if (getComputedStyle(el).pointerEvents === 'none') return false;
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
          const cs = getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
          cur = cur.parentElement;
        }
        if (document.hidden) return true;
        const r = el.getBoundingClientRect();
        const docR = (document.body || document.documentElement)?.getBoundingClientRect?.() || { width: 0, height: 0 };
        if (docR.width > 0 && docR.height > 0) return r.width > 1 && r.height > 1;
        return true;
      } catch (_) { return false; }
    };
    const isMountedComposerEl = el => {
      if (!el) return false;
      try {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
          const cs = getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          cur = cur.parentElement;
        }
        return true;
      } catch (_) { return false; }
    };
    const removeBtnSel = 'button[aria-label*="移除"], button[aria-label*="删除"], button[aria-label*="刪除"], button[aria-label*="Remove"], [role="button"][aria-label*="移除"], [role="button"][aria-label*="Remove"]';
    const getVisibleRemoveBtns = () => {
      const c = getComposerRoot();
      // NOTE: Hover-reveal ✕ buttons on image thumbnails use CSS opacity:0 until hovered, so use isMountedComposerEl!
      return c ? [...c.querySelectorAll(removeBtnSel)].filter(isMountedComposerEl) : [];
    };
    const countRemoveBtns = () => getVisibleRemoveBtns().length;
    const hasUploadSpinner = () => {
      const cNow = getComposerRoot();
      return Boolean(cNow && cNow.querySelector('[aria-busy="true"], [role="progressbar"], svg.animate-spin, [class*="animate-spin"], [class*="spinner"]'));
    };
    const triggerBtnClick = btn => {
      if (!btn) return;
      const rawBtn = btn.wrappedJSObject || btn;
      try {
        const rect = typeof btn.getBoundingClientRect === 'function'
          ? btn.getBoundingClientRect()
          : { left: 16, top: 16, width: 32, height: 32 };
        const cx = Math.round((rect.left || 0) + Math.max(4, (rect.width || 24) / 2));
        const cy = Math.round((rect.top || 0) + Math.max(4, (rect.height || 24) / 2));
        const downInit = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, button: 0, buttons: 1 };
        const upInit = { ...downInit, buttons: 0 };
        const PE = w.PointerEvent || window.PointerEvent;
        const ME = w.MouseEvent || window.MouseEvent;
        if (typeof PE === 'function') {
          rawBtn.dispatchEvent(new PE('pointerdown', toPage({ ...downInit, pointerId: 1, pointerType: 'mouse', isPrimary: true })));
        }
        if (typeof ME === 'function') {
          rawBtn.dispatchEvent(new ME('mousedown', toPage(downInit)));
        }
        if (typeof PE === 'function') {
          rawBtn.dispatchEvent(new PE('pointerup', toPage({ ...upInit, pointerId: 1, pointerType: 'mouse', isPrimary: true })));
        }
        if (typeof ME === 'function') {
          rawBtn.dispatchEvent(new ME('mouseup', toPage(upInit)));
        }
      } catch (_) {}
      try {
        rawBtn.click();
      } catch (_) {
        try { btn.click(); } catch (_2) {}
      }
    };
    const collectNonRemoveBtns = () => {
      const cNow = getComposerRoot();
      if (!cNow) return [];
      const slot = cNow.querySelector('[data-hatch-composer-action-slot]');
      return [...cNow.querySelectorAll('button, [role="button"]')]
        .map(b => ({
          al: (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim().slice(0, 36),
          txt: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24),
          pel: (b.getAttribute('data-pel-click') || b.getAttribute('data-testid') || '').trim().slice(0, 28),
          dis: Boolean(b.disabled || b.getAttribute('aria-disabled') === 'true'),
          slot: Boolean(slot && slot.contains(b))
        }))
        .filter(x => !/移除|删除|刪除|remove/i.test(x.al));
    };
    const countUserTurns = () => {
      return document.querySelectorAll('[data-message-author-role="user"], [role="log"] [data-testid*="user"], main [data-message-author-role="user"]').length;
    };
    const collectComposerDiag = () => {
      try {
        const alerts = [...document.querySelectorAll('[role="alert"], [data-sonner-toast], [data-testid*="toast"], [data-testid*="error"]')]
          .map(el => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 3);
        const curTa = findInput();
        return {
          taTag: curTa ? curTa.tagName : null,
          taLen: getValOf(curTa).length,
          rmCnt: countRemoveBtns(),
          nonRmBtns: collectNonRemoveBtns(),
          alerts
        };
      } catch (e) {
        return { diagErr: String(e && e.message || e) };
      }
    };
    const hasStopBtnNow = () => {
      const c = getComposerRoot();
      if (!c) return false;
      const directStop = c.querySelector('[data-pel-click="chat_stop_response"]');
      if (directStop && isVisibleComposerEl(directStop)) return true;
      return [...c.querySelectorAll('button, [role="button"]')].filter(isVisibleComposerEl).some(b => {
        const pel = (b.getAttribute('data-pel-click') || '').trim();
        if (pel === 'chat_stop_response') return true;
        if (pel === 'chat_tap_dictation' || pel === 'chat_tap_attachment') return false;
        const al = (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').toLowerCase();
        return /^(?:停止|中斷|中断|stop|abort)$/i.test(al.trim()) || /停止生成|stop generating/i.test(al);
      });
    };
    const promptNeedle = String(prompt || '').trim().slice(0, 32);
    const countChatPromptHits = () => {
      if (!promptNeedle) return 0;
      try {
        const chatRoot = document.querySelector('main, [role="main"], [role="log"]') || document.body;
        if (!chatRoot) return 0;
        let hits = 0;
        if (typeof document.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
          const walker = document.createTreeWalker(chatRoot, NodeFilter.SHOW_TEXT);
          let n = walker.nextNode();
          while (n) {
            const p = n.parentElement;
            if (p && !p.closest('[data-hatch-composer-chrome], aside, nav, script, style, [role="complementary"]')) {
              const v = n.nodeValue || '';
              if (v.includes(promptNeedle)) {
                let pos = 0;
                while ((pos = v.indexOf(promptNeedle, pos)) !== -1) {
                  hits += 1;
                  pos += promptNeedle.length;
                }
              }
            }
            n = walker.nextNode();
          }
        }
        if (hits > 0) return hits;
        const blocks = chatRoot.querySelectorAll('[data-message-author-role="user"], article, [role="listitem"], p, div');
        for (const b of blocks) {
          if (b.closest('[data-hatch-composer-chrome], aside, nav, [role="complementary"]')) continue;
          if (b.querySelector('[data-hatch-composer-chrome]')) continue;
          const txt = String(b.innerText || b.textContent || '');
          if (txt.includes(promptNeedle) && txt.length <= Math.max(4000, String(prompt || '').length * 3)) {
            hits += 1;
            break;
          }
        }
        return hits;
      } catch (_) { return 0; }
    };
    const hasSendingBadgeOnUserBubble = () => {
      try {
        const chatRoot = document.querySelector('main, [role="main"], [role="log"]') || document.body;
        if (!chatRoot) return false;
        const SENDING_RE = /(?:仍在发送中|仍在發送中|传送中|傳送中|\bsending\b)/i;
        const nodes = chatRoot.querySelectorAll('[data-message-author-role="user"], [role="status"], span, div');
        for (const el of nodes) {
          if (el.closest('[data-hatch-composer-chrome], aside, nav, [role="complementary"]')) continue;
          if (el.querySelector('[data-hatch-composer-chrome]')) continue;
          const t = String(el.innerText || el.textContent || '').trim();
          if (t && t.length <= 120 && SENDING_RE.test(t)) return true;
        }
        return false;
      } catch (_) { return false; }
    };

    // Step 0: Clean up any leftover unsent attachments from an earlier interrupted turn
    for (let clr = 0; clr < 8 && countRemoveBtns() > 0; clr++) {
      const rmBtns = getVisibleRemoveBtns();
      for (const b of rmBtns) triggerBtnClick(b);
      await waitMs(220);
    }

    composer = getComposerRoot();
    ta = findInput() || ta;
    const baseThumbCount = composer ? composer.querySelectorAll('img, canvas, [style*="blob:"]').length : 0;
    const baseAudioChipCount = composer ? composer.querySelectorAll('audio, [aria-label*="audio" i]').length : 0;
    const allFileNames = effFiles.map((item, idx) => {
      if (item && typeof item === 'object' && item.name) return String(item.name);
      return idx < effImages.length ? `reference_${idx + 1}` : `audio_${idx - effImages.length + 1}`;
    }).filter(Boolean);
    const audioFileNames = effAudios.map((item, idx) => (
      item && typeof item === 'object' && item.name ? String(item.name) : `audio_${idx + 1}`
    )).filter(Boolean);
    const countAttachments = () => {
      const rmCnt = countRemoveBtns();
      if (rmCnt > 0) return rmCnt;
      const c = getComposerRoot();
      if (!c) return 0;
      const thumbDiff = Math.max(0, c.querySelectorAll('img, canvas, [style*="blob:"]').length - baseThumbCount);
      const attCards = c.querySelectorAll('[data-testid*="attachment"]').length;
      const cTxt = c.innerText || '';
      const matchedNames = allFileNames.length
        ? allFileNames.filter(fn => fn && cTxt.includes(fn)).length
        : 0;
      if (hasAudioFiles) {
        const audioElDiff = Math.max(0, c.querySelectorAll('audio, [aria-label*="audio" i]').length - baseAudioChipCount);
        const matchedAudioNames = audioFileNames.length
          ? audioFileNames.filter(fn => fn && cTxt.includes(fn)).length
          : 0;
        const audioCnt = Math.max(audioElDiff, matchedAudioNames);
        if (effImages.length > 0) {
          return Math.max(attCards, matchedNames, Math.min(effImages.length, thumbDiff) + audioCnt);
        }
        return Math.max(attCards, matchedNames, audioElDiff, thumbDiff);
      }
      if (thumbDiff > 0) return thumbDiff;
      if (attCards > 0) return attCards;
      if (matchedNames > 0) return matchedNames;
      return 0;
    };

    const makePageFileAt = idx => {
      const item = effFiles[idx];
      const dataUrl = typeof item === 'string' ? item : String(item?.dataUrl || '');
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
      if (!m) return null;
      const mime = m[1];
      const mimeLow = mime.toLowerCase();
      const bin = atob(m[2]);
      const u8 = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
      let ext = '.jpg';
      if (mimeLow === 'audio/wav' || mimeLow === 'audio/x-wav' || mimeLow === 'audio/wave') ext = '.wav';
      else if (mimeLow === 'audio/mpeg' || mimeLow === 'audio/mp3') ext = '.mp3';
      else if (mimeLow === 'audio/mp4' || mimeLow === 'audio/x-m4a' || mimeLow === 'audio/aac') ext = '.m4a';
      else if (mimeLow === 'audio/ogg' || mimeLow === 'audio/opus') ext = '.ogg';
      else if (mimeLow.includes('png')) ext = '.png';
      else if (mimeLow.includes('webp')) ext = '.webp';
      const rawName = (item && typeof item === 'object' && item.name) ? String(item.name) : '';
      const defaultBase = idx < effImages.length ? `ref_${idx + 1}` : `audio_${idx - effImages.length + 1}`;
      const baseClean = rawName ? rawName.replace(/\.[^.]+$/, '') : defaultBase;
      const fname = `${baseClean}${ext}`;
      const fileArg = (typeof cloneInto === 'function' && w !== window) ? cloneInto([u8], w) : [u8];
      return new w.File(fileArg, fname, toPage({ type: mime }));
    };

    const makePageDtSlice = startIdx => {
      const dt = new w.DataTransfer();
      for (let i = startIdx; i < effFiles.length; i++) {
        const f = makePageFileAt(i);
        if (f) dt.items.add(f);
      }
      return dt;
    };

    let attachMethod = '';
    let attachErr = '';
    // 1. Attach image/audio files if present: fileInput-First (<0.5s all-at-once, 100% original bytes), fallback to sequential paste / intercept
    if (effFiles.length > 0) {
      const fileInput = (composer && composer.querySelector('input[type="file"]')) || document.querySelector('input[type="file"]');
      const rawInput = fileInput ? (fileInput.wrappedJSObject || fileInput) : null;
      let rawTa = ta.wrappedJSObject || ta;

      // Strategy A (Primary): Direct input[type="file"] batch attach (100% original bytes, <0.5s)
      let stratAActive = false;
      if (rawInput) {
        try {
          try { rawInput.multiple = true; } catch (_) {}
          const dtAll = makePageDtSlice(0);
          if (dtAll.files.length > 0) {
            rawInput.files = dtAll.files;
            rawInput.dispatchEvent(new w.Event('change', toPage({ bubbles: true })));
            attachMethod = 'fileInput';
            const aActStart = Date.now();
            while (Date.now() - aActStart < 3500) {
              if (countAttachments() > 0 || hasUploadSpinner()) {
                stratAActive = true;
                break;
              }
              await waitMs(120);
            }
            if (stratAActive) {
              const aWaitBudgetMs = hasAudioFiles
                ? Math.max(45000, effFiles.length * 12000)
                : Math.max(35000, effFiles.length * 10000);
              const aWaitStart = Date.now();
              while (Date.now() - aWaitStart < aWaitBudgetMs) {
                if (countAttachments() >= effFiles.length && !hasUploadSpinner()) break;
                await waitMs(250);
              }
              if (countAttachments() === 0) {
                stratAActive = false;
              }
            }
          }
        } catch (e) {
          attachErr += 'fileInput:' + String(e && e.message || e) + '; ';
        }
      }

      // Strategy B (Fallback): Only if Strategy A had ZERO activity after 3.5s
      const curAttachedB = countAttachments();
      if (!stratAActive && curAttachedB < effFiles.length) {
        try {
          for (let idx = curAttachedB; idx < effFiles.length; idx++) {
            ta = findInput() || ta;
            rawTa = ta.wrappedJSObject || ta;
            ta.focus();
            const f = makePageFileAt(idx);
            if (!f) continue;
            const dtOne = new w.DataTransfer();
            dtOne.items.add(f);
            const beforeCnt = countAttachments();
            const pasteEvt = new w.ClipboardEvent('paste', toPage({ bubbles: true, cancelable: true, clipboardData: dtOne }, true));
            rawTa.dispatchEvent(pasteEvt);
            attachMethod = attachMethod ? `${attachMethod}+paste_seq` : 'paste_seq';
            let mountedThis = false;
            for (let k = 0; k < 25; k++) {
              await waitMs(140);
              if (countAttachments() > beforeCnt) {
                mountedThis = true;
                break;
              }
            }
            if (!mountedThis) {
              // Paste did not strictly increment attachment count -> stop Strategy B
              break;
            }
            await waitMs(80);
          }
        } catch (e) {
          attachErr += 'paste:' + String(e && e.message || e) + '; ';
        }
      }

      // Strategy C: Click [aria-label="附加檔案"/"附加文件"] and intercept hidden input.click() ONLY if Strategy A had zero activity and composer is empty (or after clearing partial attachments)
      let curAttachedC = countAttachments();
      if (!stratAActive && curAttachedC < effFiles.length && typeof exportFunction === 'function' && w.HTMLInputElement?.prototype) {
        if (curAttachedC > 0) {
          for (let clr = 0; clr < 8 && countRemoveBtns() > 0; clr++) {
            const rmBtns = getVisibleRemoveBtns();
            for (const b of rmBtns) triggerBtnClick(b);
            await waitMs(220);
          }
          curAttachedC = countAttachments();
        }
        const attachBtn = curAttachedC === 0
          ? composer?.querySelector('button[aria-label="附加檔案"], button[aria-label="附加文件"], button[aria-label*="上传"], button[aria-label*="上傳"], button[aria-label*="Attach"], button[data-pel-click="chat_tap_attachment"]')
          : null;
        if (attachBtn) {
          let caught = null;
          const proto = w.HTMLInputElement.prototype;
          const origClick = proto.click;
          const origPicker = proto.showPicker;
          try {
            proto.click = exportFunction(function () { if (this.type === 'file') { caught = this; return undefined; } return origClick.call(this); }, w);
            if (origPicker) proto.showPicker = exportFunction(function () { if (this.type === 'file') { caught = this; return undefined; } return origPicker.call(this); }, w);
            triggerBtnClick(attachBtn);
            await waitMs(600);
            if (!caught) {
              const menuItem = [...document.querySelectorAll('[role="menuitem"], [role="option"], button')].find(el => /上傳|上传|電腦|电脑|upload|file|image|照片|圖片/i.test(`${el.innerText} ${el.getAttribute('aria-label') || ''}`));
              if (menuItem && menuItem !== attachBtn) {
                triggerBtnClick(menuItem);
                await waitMs(500);
              }
            }
          } catch (e) {
            attachErr += 'intercept:' + String(e && e.message || e) + '; ';
          } finally {
            proto.click = origClick;
            if (origPicker) proto.showPicker = origPicker;
          }
          if (caught) {
            try {
              try { caught.multiple = true; } catch (_) {}
              const dtCaught = makePageDtSlice(0);
              caught.files = dtCaught.files;
              caught.dispatchEvent(new w.Event('change', toPage({ bubbles: true })));
              attachMethod = attachMethod ? `${attachMethod}+intercept` : 'intercept';
              for (let k = 0; k < 25; k++) {
                await waitMs(200);
                if (countAttachments() >= effFiles.length) break;
              }
            } catch (e2) {
              attachErr += 'caughtSet:' + String(e2 && e2.message || e2) + '; ';
            }
          }
        }
      }

      // Wait up to max(45s, 18s * fileCount) for uncompressed original media upload over proxy to complete
      if (!stratAActive) {
        const uploadWaitBudgetMs = Math.max(45000, effFiles.length * 18000);
        const dlStart = Date.now();
        while (Date.now() - dlStart < uploadWaitBudgetMs) {
          if (countAttachments() >= effFiles.length && !hasUploadSpinner()) break;
          await waitMs(250);
        }
      }
      await waitMs(350);
    }

    let attachedBeforeSend = effFiles.length > 0 ? countAttachments() : 0;
    if (effFiles.length > 0 && attachedBeforeSend > effFiles.length) {
      for (let trim = 0; trim < 12 && countAttachments() > effFiles.length; trim++) {
        const rmBtns = getVisibleRemoveBtns();
        if (!rmBtns.length) break;
        triggerBtnClick(rmBtns[rmBtns.length - 1]);
        await waitMs(220);
      }
      attachedBeforeSend = countAttachments();
    }
    if (requireImages && effFiles.length > 0 && attachedBeforeSend !== effFiles.length) {
      const failDiag = collectComposerDiag();
      for (let clr = 0; clr < 6 && countRemoveBtns() > 0; clr++) {
        const rmBtns = getVisibleRemoveBtns();
        for (const b of rmBtns) triggerBtnClick(b);
        await waitMs(180);
      }
      return {
        ok: false,
        attachFailed: true,
        requestedImages: effImages.length,
        requestedAudios: effAudios.length,
        requestedFiles: effFiles.length,
        attachedBeforeSend,
        attachMethod,
        attachErr: attachErr.trim(),
        diag: failDiag,
        error: hasAudioFiles
          ? `参考素材附加数量不匹配（期望 ${effFiles.length} 个[${effImages.length}图/${effAudios.length}音频]，实际挂载 ${attachedBeforeSend} 个）`
          : `参考图附加数量不匹配（期望 ${effImages.length} 张，实际挂载 ${attachedBeforeSend} 张）`
      };
    }

    // 2. Re-query composer & input fresh (React may remount <textarea> when attachment preview mounts!)
    composer = getComposerRoot();
    ta = findInput();
    if (!ta) return { ok: false, error: '附加图片后未找到 Muse 输入框', authRequired: false };
    const btnsBeforeFill = collectNonRemoveBtns();
    const baseUserTurns = countUserTurns();
    const fillTextInto = async targetEl => {
      if (!targetEl) return;
      const isTa = targetEl.tagName === 'TEXTAREA' || targetEl.tagName === 'INPUT';
      targetEl.focus();
      const rawEl = targetEl.wrappedJSObject || targetEl;
      if (isTa) {
        const prevVal = String(rawEl.value || '');
        const setter = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')?.set
          || Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        try {
          // Set via Xray wrapper first (calls C++ HTMLTextAreaElement::SetValue directly), then prototype setter
          targetEl.value = prompt;
        } catch (_) {}
        try {
          if (setter) setter.call(rawEl, prompt);
          else rawEl.value = prompt;
        } catch (_) {}
        // Critical for React 18/19 controlled inputs: reset _valueTracker so React sees prevVal !== prompt!
        try {
          if (rawEl._valueTracker && typeof rawEl._valueTracker.setValue === 'function') {
            rawEl._valueTracker.setValue(prevVal === prompt ? '' : prevVal);
          }
        } catch (_) {}
        rawEl.dispatchEvent(new w.InputEvent('input', toPage({ bubbles: true, cancelable: true, inputType: 'insertText', data: prompt })));
        rawEl.dispatchEvent(new w.Event('change', toPage({ bubbles: true })));
      } else {
        try {
          const dtText = new w.DataTransfer();
          dtText.setData('text/plain', prompt);
          rawEl.dispatchEvent(new w.ClipboardEvent('paste', toPage({ bubbles: true, cancelable: true, clipboardData: dtText }, true)));
        } catch (_) {}
        await waitMs(80);
        if (!getValOf(targetEl)) {
          try {
            rawEl.dispatchEvent(new w.InputEvent('beforeinput', toPage({ bubbles: true, cancelable: true, inputType: 'insertText', data: prompt })));
          } catch (_) {}
          await waitMs(80);
        }
      }
    };
    await fillTextInto(ta);
    await waitMs(120);
    const btnsAfterFill = collectNonRemoveBtns();

    // 3. Strictly find ONLY the real Send button (prioritize [data-pel-click="chat_send_message"], strictly exclude dictation/attachment/stop)
    const findSendBtn = () => {
      const cNow = getComposerRoot();
      const curTa = findInput() || ta;
      const rootEl = cNow || curTa?.closest?.('form') || curTa?.parentElement?.parentElement || document;
      const directSend = rootEl.querySelector('[data-pel-click="chat_send_message"]');
      if (directSend && !directSend.disabled && directSend.getAttribute('aria-disabled') !== 'true' && isVisibleComposerEl(directSend)) {
        return directSend;
      }
      const slot = rootEl.querySelector('[data-hatch-composer-action-slot]');
      const candidates = [
        ...(slot ? slot.querySelectorAll('button, [role="button"]') : []),
        ...rootEl.querySelectorAll('button[type="submit"], button[aria-label*="传送"], button[aria-label*="傳送"], button[aria-label*="發送"], button[aria-label*="发送"], button[aria-label*="提交"], button[aria-label*="Send"], button[data-testid*="send"], button[data-pel-click*="send"]')
      ];
      const EXCLUDE_BTN_RE = /语音|語音|对话|對話|实时|實時|通话|通話|voice|mic|dictat|audio|speech|live|talk|call|录音|錄音|附加|上传|上傳|attach|upload|關閉|关闭|移除|删除|刪除|remove|delete|stop|停止|中斷|中断|留下心情|更多|plus|model|模型/i;
      return candidates.find(btn => {
        const pel = (btn.getAttribute('data-pel-click') || btn.getAttribute('data-testid') || '').trim();
        if (pel === 'chat_tap_dictation' || pel === 'chat_tap_attachment' || pel === 'chat_stop_response') return false;
        const al = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
        const txt = (btn.textContent || '').trim();
        const combined = `${al} ${txt} ${pel}`.toLowerCase();
        if (EXCLUDE_BTN_RE.test(combined)) return false;
        const inSlot = Boolean(slot && slot.contains(btn));
        const isExplicitSend = pel === 'chat_send_message' || /传送|傳送|發送|发送|提交|提问|提問|send|submit|ask/i.test(combined) || btn.getAttribute('type') === 'submit';
        // Inside action-slot: accept explicit Send label OR unlabeled arrow icon button (never an unknown labeled feature button!)
        if (!isExplicitSend && (!inSlot || al || txt)) return false;
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        if (!isVisibleComposerEl(btn)) return false;
        return true;
      }) || null;
    };

    const dispatchEnterOn = targetEl => {
      if (!targetEl) return;
      targetEl.focus();
      const rawEl = targetEl.wrappedJSObject || targetEl;
      rawEl.dispatchEvent(new w.KeyboardEvent('keydown', toPage({ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })));
      rawEl.dispatchEvent(new w.KeyboardEvent('keypress', toPage({ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })));
      rawEl.dispatchEvent(new w.KeyboardEvent('keyup', toPage({ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })));
    };

    // Zero-Duplicate-Send state machine:
    // Count chat-area hits of prompt.slice(0, 32) outside [data-hatch-composer-chrome] & aside before clicking Send.
    const basePromptHits = countChatPromptHits();
    const checkSendConfirmReason = () => {
      if (countChatPromptHits() > basePromptHits) return 'prompt_bubble';
      if (hasSendingBadgeOnUserBubble()) return 'sending_badge';
      if (hasStopBtnNow()) return 'stop_btn';
      const curTa = findInput();
      if (!getValOf(curTa) && countRemoveBtns() === 0) return 'composer_cleared';
      return '';
    };
    const hasExternalSendSignal = () => (
      countChatPromptHits() > basePromptHits
      || hasSendingBadgeOnUserBubble()
      || hasStopBtnNow()
    );
    const buildOkReturn = (confirmReason, sentBtnRef, attemptsCount, btnInfo, refills) => ({
      ok: true,
      confirmReason,
      clickedSendBtn: !!sentBtnRef,
      sendAttempts: attemptsCount,
      sendBtnLabel: sentBtnRef ? (sentBtnRef.getAttribute('aria-label') || sentBtnRef.textContent || '').trim() : '',
      textareaRemainingLen: getValOf(findInput()).length,
      requestedImages: effImages.length,
      requestedAudios: effAudios.length,
      requestedFiles: effFiles.length,
      attachedBeforeSend,
      attachCount: countAttachments(),
      attachMethod,
      attachErr: attachErr.trim(),
      probe: {
        btnsBeforeFill,
        btnsAfterFill,
        sentBtnInfo: btnInfo,
        refillCount: refills,
        userTurnsDelta: countUserTurns() - baseUserTurns,
        promptHitsDelta: countChatPromptHits() - basePromptHits,
        confirmReason
      }
    });

    // Wait up to max(45s, 18s * fileCount) for media upload to enable the real Send button, click ONCE, and confirm immediately!
    let sentBtn = null;
    let sentBtnInfo = '';
    let sendAttempts = 0;
    let refillCount = 0;
    const sendConfirmMs = effFiles.length > 0 ? 12000 : 5000;
    const sendDeadline = Date.now() + (effFiles.length > 0 ? Math.max(45000, effFiles.length * 18000) : 12000);
    while (Date.now() < sendDeadline) {
      if (hasExternalSendSignal()) {
        return buildOkReturn(checkSendConfirmReason() || 'signal', sentBtn, sendAttempts, sentBtnInfo, refillCount);
      }
      ta = findInput() || ta;
      // Only refill BEFORE clicking Send if React re-render wiped textarea while attachments mounted and no bubble/stop/sending appeared
      if (sendAttempts === 0 && !getValOf(ta) && !hasExternalSendSignal() && countUserTurns() <= baseUserTurns && (effFiles.length === 0 || countAttachments() > 0) && refillCount < 8) {
        refillCount += 1;
        await fillTextInto(ta);
        await waitMs(120);
      }
      if (sendAttempts === 0) {
        const candBtn = findSendBtn();
        if (candBtn) {
          sentBtn = candBtn;
          sentBtnInfo = `${candBtn.getAttribute('aria-label') || ''}|${candBtn.getAttribute('data-pel-click') || ''}`.slice(0, 60);
          sendAttempts += 1;
          triggerBtnClick(candBtn);
          const confirmDeadline = Date.now() + sendConfirmMs;
          while (Date.now() < confirmDeadline) {
            await waitMs(150);
            const reason = checkSendConfirmReason();
            if (reason) {
              return buildOkReturn(reason, sentBtn, sendAttempts, sentBtnInfo, refillCount);
            }
          }
          // If still not confirmed AND zero bubble/stop/sending badge appeared, try Enter once (never click Send a 2nd time if any signal appeared!)
          const postClickTa = findInput();
          if (!hasExternalSendSignal() && getValOf(postClickTa) && !hasUploadSpinner()) {
            dispatchEnterOn(postClickTa);
            const enterDeadline = Date.now() + 3000;
            while (Date.now() < enterDeadline) {
              await waitMs(150);
              const reason = checkSendConfirmReason();
              if (reason) {
                return buildOkReturn(reason, sentBtn, sendAttempts, sentBtnInfo, refillCount);
              }
            }
          }
          break;
        }
      }
      await waitMs(250);
    }

    const preFinalReason = checkSendConfirmReason();
    if (preFinalReason) {
      return buildOkReturn(preFinalReason, sentBtn, sendAttempts, sentBtnInfo, refillCount);
    }

    ta = findInput() || ta;
    if (sendAttempts === 0 && !hasExternalSendSignal() && getValOf(ta) && !hasUploadSpinner()) {
      dispatchEnterOn(ta);
      const enterDeadline = Date.now() + 4000;
      while (Date.now() < enterDeadline) {
        await waitMs(150);
        const reason = checkSendConfirmReason();
        if (reason) {
          return buildOkReturn(reason, sentBtn, sendAttempts, sentBtnInfo, refillCount);
        }
      }
    }

    const finalReason = checkSendConfirmReason();
    if (finalReason) {
      return buildOkReturn(finalReason, sentBtn, sendAttempts, sentBtnInfo, refillCount);
    }

    const finalTa = findInput();
    const remainingLen = getValOf(finalTa).length;
    const remainingAttach = countRemoveBtns();
    const probeSummary = {
      btnsBeforeFill,
      btnsAfterFill,
      sentBtnInfo,
      refillCount,
      userTurnsDelta: countUserTurns() - baseUserTurns
    };
    if (remainingLen > 0 || (remainingAttach > 0 && !hasStopBtnNow())) {
      const failDiag = collectComposerDiag();
      // Actively clean up leftover attachments & text so failed turns leave zero composer residue
      for (let clr = 0; clr < 6 && countRemoveBtns() > 0; clr++) {
        const rmBtns = getVisibleRemoveBtns();
        for (const b of rmBtns) triggerBtnClick(b);
        await waitMs(180);
      }
      const cleanTa = findInput();
      if (cleanTa && (cleanTa.tagName === 'TEXTAREA' || cleanTa.tagName === 'INPUT') && getValOf(cleanTa)) {
        try {
          const rawClean = cleanTa.wrappedJSObject || cleanTa;
          const setter = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')?.set
            || Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          if (setter) setter.call(rawClean, '');
          else rawClean.value = '';
          rawClean.dispatchEvent(new w.InputEvent('input', toPage({ bubbles: true, cancelable: true, inputType: 'deleteContentBackward', data: null })));
        } catch (_) {}
      }
      return {
        ok: false,
        error: remainingAttach > 0
          ? 'Muse 附件上传超时或发送按钮未就绪，已中止避免残留'
          : 'Muse 消息未能送出（发送按钮未激活）',
        requestedImages: effImages.length,
        requestedAudios: effAudios.length,
        requestedFiles: effFiles.length,
        attachedBeforeSend,
        attachMethod,
        attachErr: attachErr.trim(),
        textareaRemainingLen: remainingLen,
        remainingAttach,
        sendAttempts,
        probe: probeSummary,
        diag: failDiag
      };
    }

    return {
      ok: true,
      clickedSendBtn: !!sentBtn,
      sendAttempts,
      sendBtnLabel: sentBtn ? (sentBtn.getAttribute('aria-label') || sentBtn.textContent || '').trim() : '',
      textareaRemainingLen: 0,
      requestedImages: effImages.length,
      requestedAudios: effAudios.length,
      requestedFiles: effFiles.length,
      attachedBeforeSend,
      attachCount: countAttachments(),
      attachMethod,
      attachErr: attachErr.trim(),
      probe: probeSummary
    };
    } finally {
      if (rafTimers.size > 0) {
        await waitMs(400);
      }
      for (const tm of rafTimers.values()) {
        clearTimeout(tm);
      }
      rafTimers.clear();
      if (rafBridged) {
        try { w.requestAnimationFrame = origRaf; } catch (_) {}
        try { if (typeof origCaf === 'function') w.cancelAnimationFrame = origCaf; } catch (_) {}
      }
    }
  }

  function pageAutoApproveOnce() {
    try {
      const w = (typeof window.wrappedJSObject === 'object' && window.wrappedJSObject) ? window.wrappedJSObject : window;
      if (!w.__bamUserInputTrackerInstalled) {
        w.__bamUserInputTrackerInstalled = true;
        const mark = ev => { if (ev && ev.isTrusted) w.__bamLastUserInputAt = Date.now(); };
        document.addEventListener('pointerdown', mark, true);
        document.addEventListener('keydown', mark, true);
      }
      if (/\/(?:settings|connectors|mcp|account|profile)(?:\/|$|\?|#)/i.test(String(location.pathname || ''))) {
        return { clicked: false, blocked: false };
      }
      if (document.querySelector('[role="dialog"] input, [role="dialog"] textarea, [role="alertdialog"] input, [role="alertdialog"] textarea')) {
        return { clicked: false, blocked: false };
      }
      const lastInput = Number(w.__bamLastUserInputAt || 0);
      if (lastInput > 0 && (Date.now() - lastInput) < 5000) {
        return { clicked: false, blocked: false };
      }
      const dangerRe = /(delete|remove|drop|clear|destroy|reset|overwrite|wipe|revoke|format|删除|刪除|清空|移除|销毁|銷毀|覆盖|覆蓋)/i;
      const allowRe = /^(?:allow|allow once|allow always|always allow|allow for this chat|approve|允许|允許|允许一次|允許一次|始终允许|始終允許|总是允许|總是允許|批准)$/i;
      const ctxRe = /(?:工具调用|調用工具|请求调用|請求調用|请求使用|想要调用|授权调用|授權調用|MCP\s*工具|tool\s*call|wants\s+to\s+(?:use|run|call)|permission\s+to\s+(?:run|use)|call\s+tool|Muse\s*存储的批准请求|允许\s*Muse\s*上传这个文件并创建公开链接|上传到远程存储[\s\S]{0,60}muse\.ai\/files\/|remote[\s-]*storage|upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link)/i;
      const APPROVAL_LOCK_MS = 45000;
      let lockObj = null;
      try {
        if (!w.__bamApprovalLockMap || typeof w.__bamApprovalLockMap !== 'object') {
          w.__bamApprovalLockMap = w.Object ? new w.Object() : {};
        }
        lockObj = w.__bamApprovalLockMap;
      } catch (_) {
        if (!window.__bamApprovalLockMap) window.__bamApprovalLockMap = {};
        lockObj = window.__bamApprovalLockMap;
      }
      const getLockAt = fp => {
        try {
          if (!lockObj || !fp) return 0;
          if (typeof lockObj.get === 'function') return Number(lockObj.get(fp) || 0) || 0;
          return Number(lockObj[fp] || 0) || 0;
        } catch (_) { return 0; }
      };
      const setLockAt = (fp, ts) => {
        try {
          if (!lockObj || !fp) return;
          if (typeof lockObj.set === 'function') lockObj.set(fp, ts);
          else lockObj[fp] = ts;
        } catch (_) {}
      };
      const extractApprovalFp = rawCtx => {
        const s = String(rawCtx || '').replace(/\s+/g, ' ').trim();
        const mMedia = s.match(/media-generation-[a-z0-9._-]+\.mp4/i);
        if (mMedia) return mMedia[0].toLowerCase();
        const mFiles = s.match(/files\/[A-Za-z0-9._%-]{4,}/i);
        if (mFiles) return mFiles[0].toLowerCase();
        return s.toLowerCase().slice(0, 140);
      };
      const bodyTxtNow = String(document.body?.innerText || document.body?.textContent || '');
      const hasDecisionInFlightToast = /decision\s+already\s+in\s+flight/i.test(bodyTxtNow);
      const composerEl = document.querySelector('[data-hatch-composer-chrome]');
      const closePanelSel = 'button[aria-label="关闭面板"], button[aria-label="關閉面板"], button[aria-label="Close panel"], [role="button"][aria-label="关闭面板"], [role="button"][aria-label="關閉面板"], [role="button"][aria-label="Close panel"]';
      const isInSideDrawer = el => {
        if (!el) return false;
        if (el.closest('aside, [role="complementary"]')) return true;
        let anc = el.parentElement;
        while (anc && anc.nodeType === 1 && anc !== document.body && anc.tagName !== 'MAIN') {
          if (composerEl && anc.contains(composerEl)) break;
          if (anc.querySelector?.(closePanelSel)) return true;
          anc = anc.parentElement;
        }
        return false;
      };

      const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
      const inFlightFps = new Set();
      const candidates = [];
      for (const b of btns) {
        if (b.closest('nav, header, [data-hatch-composer-chrome]')) continue;
        const inAside = !!b.closest('aside');
        if (inAside && !b.closest('[role="group"], [data-hatch-tool-card], [role="dialog"], [role="alertdialog"]')) continue;
        let cur = b;
        let hidden = false;
        while (cur && cur.nodeType === 1) {
          const cs = getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden') { hidden = true; break; }
          cur = cur.parentElement;
        }
        if (hidden) continue;
        if (!document.hidden) {
          const r = b.getBoundingClientRect();
          if (r.width < 12 || r.height < 12) continue;
        }
        const txt = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 36 || !allowRe.test(txt)) continue;
        const parts = [];
        const seen = new Set();
        const pushTxt = el => {
          if (!el || seen.has(el)) return;
          seen.add(el);
          const t = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) parts.push(t);
        };
        let ancNear = b.parentElement;
        for (let d = 0; d < 5 && ancNear && ancNear.nodeType === 1; d++) {
          if (ancNear === document.body || ancNear === document.documentElement) break;
          pushTxt(ancNear);
          ancNear = ancNear.parentElement;
        }
        const sem = b.closest('[role="dialog"], [role="alertdialog"], [role="group"], [data-hatch-tool-card], article');
        if (sem && sem !== document.body && sem !== document.documentElement) {
          const aria = String(sem.getAttribute?.('aria-label') || '').trim();
          if (aria) parts.push(aria);
          pushTxt(sem);
        }
        const ctxTxt = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 1200);
        const isBtnBusy = Boolean(
          b.disabled
          || b.getAttribute('aria-disabled') === 'true'
          || b.getAttribute('aria-busy') === 'true'
          || sem?.getAttribute?.('aria-busy') === 'true'
        );
        if (dangerRe.test(ctxTxt)) {
          if (!isBtnBusy) {
            return { clicked: false, blocked: true, reason: '高危操作拦截: ' + txt, snippet: ctxTxt.slice(0, 120) };
          }
          continue;
        }
        if (!ctxRe.test(ctxTxt)) continue;
        const fp = extractApprovalFp(ctxTxt);
        if (isBtnBusy) {
          if (fp) inFlightFps.add(fp);
          continue;
        }
        candidates.push({ b, txt, ctxTxt, fp, inSide: isInSideDrawer(b) });
      }

      const nowTs = Date.now();
      if (hasDecisionInFlightToast) {
        for (const c of candidates) {
          if (c.fp) setLockAt(c.fp, nowTs);
        }
        return { clicked: false, blocked: false, skippedInFlight: true };
      }

      // Prioritize main-chat Allow buttons ahead of right-drawer / aside Allow buttons
      candidates.sort((a, b) => Number(a.inSide) - Number(b.inSide));

      for (const { b, txt, ctxTxt, fp } of candidates) {
        if (fp) {
          if (inFlightFps.has(fp)) {
            setLockAt(fp, nowTs);
            continue;
          }
          const lockedAt = getLockAt(fp);
          if (lockedAt > 0 && (nowTs - lockedAt) < APPROVAL_LOCK_MS) {
            continue;
          }
        }
        const rawB = b.wrappedJSObject || b;
        const toPage = obj => (typeof cloneInto === 'function' && w !== window) ? cloneInto(obj, w) : obj;
        const r = b.getBoundingClientRect();
        const cx = Math.round((r.left || 0) + Math.max(4, (r.width || 24) / 2));
        const cy = Math.round((r.top || 0) + Math.max(4, (r.height || 16) / 2));
        const base = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, button: 0, buttons: 1 };
        const PE = w.PointerEvent || (typeof PointerEvent === 'function' ? PointerEvent : null);
        const ME = w.MouseEvent || (typeof MouseEvent === 'function' ? MouseEvent : null);
        try { if (typeof PE === 'function') rawB.dispatchEvent(new PE('pointerdown', toPage({ ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }))); } catch (_) {}
        try { if (typeof ME === 'function') rawB.dispatchEvent(new ME('mousedown', toPage(base))); } catch (_) {}
        try { if (typeof PE === 'function') rawB.dispatchEvent(new PE('pointerup', toPage({ ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }))); } catch (_) {}
        try { if (typeof ME === 'function') rawB.dispatchEvent(new ME('mouseup', toPage({ ...base, buttons: 0 }))); } catch (_) {}
        if (typeof rawB.click === 'function') {
          try { rawB.click(); } catch (_) { try { b.click(); } catch (_2) {} }
        } else if (typeof ME === 'function') {
          try { rawB.dispatchEvent(new ME('click', toPage({ ...base, buttons: 0 }))); } catch (_) {}
        }
        if (fp) setLockAt(fp, Date.now());
        return { clicked: true, label: txt, fingerprint: fp, snippet: ctxTxt.slice(0, 100) };
      }
      return { clicked: false, blocked: false };
    } catch (_) {
      return { clicked: false, blocked: false };
    }
  }

  function pageCheckMusesSession() {
    return (async () => {
      try {
        const isAuthUrl = u => /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/access\b|\/oidc\b)/i.test(String(u || ''));
        if (isAuthUrl(location.href)) {
          return { ok: false, loggedIn: false, authRequired: true, url: String(location.href || '') };
        }
        const res = await fetch('/api/session', { credentials: 'include', cache: 'no-store' });
        const status = res.status;
        const finalUrl = String(res.url || location.href || '');
        let data = null;
        try { data = await res.json(); } catch (_) {}
        if (status === 401 || status === 403 || isAuthUrl(finalUrl)) {
          return {
            ok: false,
            loggedIn: false,
            authRequired: true,
            httpStatus: status,
            url: finalUrl,
            sessionStatus: String(data?.status || '')
          };
        }
        const explicitUnauth = Boolean(
          data
          && (data.authenticated === false
            || data.loggedIn === false
            || /^(?:unauthenticated|unauthorized|logged_out)$/i.test(String(data.status || '')))
        );
        if (explicitUnauth) {
          return {
            ok: false,
            loggedIn: false,
            assigned: false,
            authRequired: true,
            httpStatus: status,
            url: finalUrl,
            sessionStatus: String(data?.status || '')
          };
        }
        if (res.ok) {
          return {
            ok: true,
            loggedIn: true,
            assigned: Boolean(data && data.status === 'assigned'),
            httpStatus: status,
            url: finalUrl,
            sessionStatus: String(data?.status || ''),
            email: String(data?.user?.email || data?.email || '')
          };
        }
        return {
          ok: false,
          loggedIn: false,
          assigned: false,
          authRequired: false,
          httpStatus: status,
          url: finalUrl,
          sessionStatus: String(data?.status || '')
        };
      } catch (err) {
        return { ok: false, loggedIn: false, error: String(err && err.message || err), url: String(location.href || '') };
      }
    })();
  }

  function pageDismissMusesPromo() {
    try {
      const PROMO_RE = /(?:试试\s*Windows\s*版\s*Muse|試試\s*Windows\s*版\s*Muse|Try\s+(?:the\s+)?Muse\s+(?:Windows\s+)?app|Windows\s*版\s*Muse|下载\s*Windows\s*版|Muse\s*Network|与他人的\s*Muse\s*相连|與他人的\s*Muse\s*相連|前往\s*Muse\s*Network|connect\s+(?:your\s+)?Muse|what['’]?s\s+new|新功能介绍|新功能介紹|共同处理任务[^\n]{0,20}协调计划)/i;
      const EXCLUDE_RE = /(?:sign\s*in|log\s*in|登录|登入|captcha|verify\s+you\s+are\s+human|人机验证|权限|允许|批准|approve|allow|确认删除|confirm\s+delete|退出登录|log\s*out)/i;
      const MODAL_CTA_RE = /(?:前往|立即体验|了解更多|知道了|开始体验|try\s+now|get\s+started|learn\s+more|got\s+it|explore)/i;
      const CLOSE_BTN_RE = /^(?:×|✕|✖|关闭|關閉|取消|暂不|暫不|以后再说|以後再說|不用了|跳过|跳過|不再提示|no\s*thanks|not\s*now|maybe\s*later|dismiss|close)$/i;
      const CLOSE_ARIA_RE = /(?:close|dismiss|关闭|關閉|取消|跳过|跳過)/i;
      const vis = el => {
        if (!el) return false;
        try {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') return false;
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
            cur = cur.parentElement;
          }
          if (document.hidden) return true;
          const r = el.getBoundingClientRect();
          return r.width > 0 || r.height > 0;
        } catch (_) { return false; }
      };
      const clickReal = btn => {
        if (!btn) return false;
        try { (btn.wrappedJSObject || btn).click(); return true; } catch (_) {}
        try { btn.click(); return true; } catch (_) {}
        return false;
      };
      const pickCloseBtn = (box, btns) => {
        const explicit = btns.find(b => {
          const bt = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
          const al = (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
          return (bt && CLOSE_BTN_RE.test(bt)) || (al && CLOSE_ARIA_RE.test(al));
        });
        if (explicit) return explicit;
        const svgBtns = btns.filter(b => {
          const bt = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
          return !bt && !!b.querySelector('svg');
        });
        if (!svgBtns.length) return null;
        if (svgBtns.length === 1) return svgBtns[0];
        // Multiple icon-only buttons (e.g. carousel < > arrows + top-right X): pick strictly top-right quadrant
        let br = null;
        try { br = box.getBoundingClientRect(); } catch (_) {}
        const scored = svgBtns.map(b => {
          let r = null;
          try { r = b.getBoundingClientRect(); } catch (_) {}
          const hasRect = !!(r && (r.width > 0 || r.height > 0) && br && br.width > 0 && br.height > 0);
          const inTopRight = hasRect
            && r.top <= br.top + br.height * 0.35
            && (r.left + r.width / 2) >= br.left + br.width * 0.6;
          const topScore = hasRect ? (r.top - br.top) : 9999;
          const rightDist = hasRect ? Math.abs(br.right - r.right) : 9999;
          return { b, inTopRight, topScore, rightDist };
        });
        const topRightOnly = scored.filter(x => x.inTopRight);
        const pool = topRightOnly.length ? topRightOnly : scored;
        pool.sort((a, b) => (a.topScore - b.topScore) || (a.rightDist - b.rightDist));
        return pool[0]?.b || null;
      };
      const candidates = [];
      for (const box of document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-radix-portal] > div, [class*="modal"], [class*="banner"], [class*="toast"], [class*="promo"], div, section')) {
        if (box === document.body || box === document.documentElement) continue;
        if (!vis(box)) continue;
        if (box.closest?.('#bam-muse-hud-host, [data-hatch-composer-chrome], [role="log"]')) continue;
        const txt = String(box.innerText || box.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 480) continue;
        if (EXCLUDE_RE.test(txt)) continue;
        const isExplicitModal = Boolean(box.matches?.('[role="dialog"], [role="alertdialog"], [data-radix-portal] > div'));
        const promoHit = PROMO_RE.test(txt);
        const genericOnboardingHit = !promoHit && isExplicitModal
          && !box.querySelector('input, textarea')
          && MODAL_CTA_RE.test(txt);
        if (!promoHit && !genericOnboardingHit) continue;
        candidates.push({ box, txt, len: txt.length, promoHit });
      }
      candidates.sort((a, b) => (Number(b.promoHit) - Number(a.promoHit)) || (a.len - b.len));
      for (const { box, txt } of candidates) {
        const btns = [...box.querySelectorAll('button, [role="button"]')].filter(vis);
        const target = pickCloseBtn(box, btns);
        if (target && clickReal(target)) {
          return { closed: true, matched: txt.slice(0, 120) };
        }
      }
      return { closed: false };
    } catch (err) {
      return { closed: false, error: String(err && err.message || err) };
    }
  }

  function pageInspectMusesExtra(opts = {}) {
    try {
      const HOST_ID = 'bam-muse-hud-host';
      const composer = document.querySelector('[data-hatch-composer-chrome]');
      const STORAGE_RE = /(?:Muse\s*存储|Muse\s*存儲|(?:批准|审核|審核)请求|允许\s*Muse\s*上传|允許\s*Muse\s*上傳|上传到远程存储|remote[\s-]*storage|upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link)/i;
      const REVIEW_BANNER_RE = /(?:(?:[一二三四五六七八九十两\d]+\s*(?:项|項|个|個)|多项|多項)?任务需要(?:审核|審核|批准)|Muse\s*·\s*需要(?:审核|審核|批准)|^(?:需要审核|需要審核|需要批准|待审核|待批准|Approval\s+needed|Review\s+needed)$|\b(?:\d+|one|two|multiple)\s+tasks?\s+need(?:s)?\s+(?:review|approval)\b)/i;
      const APPROVAL_HISTORY_RE = /(?:批准记录|批准記錄|审核记录|審核記錄|approval\s+history|review\s+history)/i;
      const ALLOW_RE = /^(?:allow|allow\s+once|allow\s+always|always\s+allow|allow\s+for\s+this\s+chat|approve|允许|允許|允许一次|允許一次|始终允许|始終允許|总是允许|總是允許|批准|通过|通過|同意)$/i;
      const STOP_RE = /^(?:停止|Stop|停止生成|Stop generating|中斷|中断|cancel|abort)$/i;
      const vis = el => {
        if (!el) return false;
        try {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.id === HOST_ID || cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
            cur = cur.parentElement;
          }
          if (document.hidden) return true;
          const r = el.getBoundingClientRect();
          return r.width > 0 || r.height > 0;
        } catch (_) { return false; }
      };
      const isMediaVisible = el => {
        if (!el) return false;
        try {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.id === HOST_ID || cur.hidden || cur.inert || cur.hasAttribute?.('hidden') || cur.hasAttribute?.('inert')) return false;
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            cur = cur.parentElement;
          }
          return true;
        } catch (_) { return false; }
      };

      if (document.hidden || (opts && opts.autoScroll)) {
        try {
          const scrollTargets = new Set();
          const logEl = document.querySelector('[role="log"]');
          const mainEl = document.querySelector('main');
          if (logEl) {
            scrollTargets.add(logEl);
            let p = logEl.parentElement;
            for (let d = 0; d < 4 && p && p !== document.body; d++) {
              scrollTargets.add(p);
              p = p.parentElement;
            }
          }
          if (mainEl) {
            scrollTargets.add(mainEl);
            for (const sc of mainEl.querySelectorAll('[role="log"], [data-hatch-scroll-container], div')) {
              if (sc.closest?.(`#${HOST_ID}, nav, aside, [role="complementary"], pre, code, [data-hatch-composer-chrome]`)) continue;
              if (sc.childElementCount === 0 && !sc.hasAttribute?.('data-hatch-scroll-container')) continue;
              if (sc.scrollHeight > sc.clientHeight + 24) {
                const ov = getComputedStyle(sc).overflowY;
                if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') {
                  scrollTargets.add(sc);
                }
              }
            }
          }
          for (const sc of scrollTargets) {
            if (sc && sc.scrollHeight > sc.clientHeight + 8 && (sc.scrollHeight - sc.scrollTop - sc.clientHeight) > 8) {
              sc.scrollTop = sc.scrollHeight;
            }
          }
        } catch (_) {}
      }

      const videoAttachments = [];
      const seenVideos = new Set();
      const allVideoSrcs = [];
      const seenAllVideoSrcs = new Set();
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
        if (v.closest?.(`#${HOST_ID}, nav, header, [data-hatch-composer-chrome], [data-message-author-role="user"], [data-role="user"], [data-author="user"]`)) return false;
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
      for (const v of document.querySelectorAll('video')) {
        const vs = getVideoSrc(v);
        if (vs && !seenAllVideoSrcs.has(vs)) {
          seenAllVideoSrcs.add(vs);
          allVideoSrcs.push(vs);
        }
      }
      const wrappers = document.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-video"] [data-hatch-video-wrapper="true"], [data-hatch-video-wrapper="true"]');
      for (const el of wrappers) {
        if (!isMediaVisible(el)) continue;
        if (composer && composer.contains(el)) continue;
        if (el.closest?.(`#${HOST_ID}, nav, header, [data-hatch-composer-chrome], [data-message-author-role="user"], [data-role="user"], [data-author="user"]`)) continue;
        const v = el.tagName === 'VIDEO' ? el : el.querySelector?.('video');
        const readyAttr = el.getAttribute?.('data-hatch-video-ready');
        const loading = readyAttr === 'false' || Boolean(el.querySelector?.('[data-testid="chat-video-loading"]'));
        const src = String(el.getAttribute?.('data-hatch-video-src') || getVideoSrc(v) || '').trim();
        const ready = readyAttr === 'true' || (!loading && Boolean(src));
        const width = Number(v?.videoWidth || 0) || 0;
        const height = Number(v?.videoHeight || 0) || 0;
        if (src) {
          if (seenVideos.has(src)) continue;
          seenVideos.add(src);
        }
        videoAttachments.push({ ready, loading, src, width, height, inWrapper: true });
      }
      for (const v of document.querySelectorAll('video')) {
        if (!isMediaVisible(v) || !isEligibleGeneratedVideoEl(v)) continue;
        const src = getVideoSrc(v);
        if (src && seenVideos.has(src)) continue;
        const wrap = v.closest?.('[data-hatch-video-wrapper="true"]');
        const loading = Boolean(wrap?.getAttribute?.('data-hatch-video-ready') === 'false' || wrap?.querySelector?.('[data-testid="chat-video-loading"]'));
        const ready = !loading && Boolean(src);
        const width = Number(v.videoWidth || 0) || 0;
        const height = Number(v.videoHeight || 0) || 0;
        if (src) seenVideos.add(src);
        videoAttachments.push({ ready, loading, src, width, height, inWrapper: Boolean(wrap) });
      }

      const loadingNodes = [...document.querySelectorAll('[data-testid="chat-video-loading"], [data-hatch-video-ready="false"]')].filter(
        el => isMediaVisible(el) && !(composer && composer.contains(el)) && !el.closest?.(`#${HOST_ID}, nav, header, [data-hatch-composer-chrome]`)
      );
      const videoLoading = videoAttachments.some(v => v.loading) || loadingNodes.length > 0;

      const filesUrls = [];
      const seenFiles = new Set();
      const MUSE_FILES_RE = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\/[^\s"'<>`]+$/i;
      const CDN_HOST_RE = /^https:\/\/(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\//i;
      const MP4_URL_RE = /^https:\/\/[^\s"'<>`]+\.mp4(?:[?#][^\s"'<>`]*)?$/i;
      const SIGNED_QUERY_RE = /[?&](?:Signature|X-Amz-Signature|X-Goog-Signature|Policy|Expires|token|auth|sig|oh|oe)=/i;
      const GENERATED_MEDIA_PATH_RE = /\/(?:files|renders|outputs?|generated|generations|videos?|media)\//i;
      const STATIC_ASSET_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|woff2?|ttf|eot|map|json|html?|xml)(?:[?#]|$)/i;
      const STATIC_UI_PATH_RE = /\/(?:_next\/static|static\/chunks|static|assets|mascot|onboarding|avatars?|bundles?|chunks|favicon)\//i;
      const USER_UPLOAD_PATH_RE = /\/(?:user[-_]?uploads?|uploaded[-_]?refs?|ref[-_]?images?)\//i;
      const INLINE_MUSE_RE = /https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#"'<>`]+\/files)\/[^\s"'<>`)\]]+/gi;
      const INLINE_CDN_RE = /https:\/\/(?:[a-z0-9-]+\.)*(?:cloudfront\.net|amazonaws\.com|r2\.dev|fbcdn\.net|metaaivm\.com)\/[^\s"'<>`)\]]+/gi;
      const INLINE_MP4_RE = /https:\/\/[^\s"'<>`)\]]+\.mp4(?:[?#][^\s"'<>`)\]]*)?/gi;
      const EXCLUDE_URL_SEL = `#${HOST_ID}, nav, header, [data-message-author-role="user"], [data-role="user"], [data-author="user"], [data-hatch-composer-chrome], textarea, [contenteditable="true"]`;
      const isApprovalHistoryAncestor = el => {
        let cur = el;
        for (let d = 0; d < 6 && cur && cur.nodeType === 1 && cur !== document.body && cur.tagName !== 'MAIN'; d++) {
          const lbl = String(cur.getAttribute?.('aria-label') || '');
          if (lbl && APPROVAL_HISTORY_RE.test(lbl)) return true;
          if (cur.tagName === 'ASIDE' || cur.getAttribute?.('role') === 'complementary' || cur.getAttribute?.('role') === 'dialog' || cur.hasAttribute?.('data-hatch-tool-card')) {
            const headTxt = String(cur.innerText || cur.textContent || '').slice(0, 240);
            if (APPROVAL_HISTORY_RE.test(headTxt)) return true;
          }
          cur = cur.parentElement;
        }
        return false;
      };
      const isSkippedUrlEl = el => {
        if (!el) return true;
        if (composer && composer.contains(el)) return true;
        if (el.closest?.(EXCLUDE_URL_SEL)) return true;
        if (isApprovalHistoryAncestor(el)) return true;
        return false;
      };
      const addFilesUrl = (raw, strictResourceOnly = false) => {
        const u = String(raw || '').trim().replace(/[).,;!?。，；！？`'"\]]+$/, '');
        if (!u || /\.\.\./.test(u) || seenFiles.has(u) || USER_UPLOAD_PATH_RE.test(u) || STATIC_ASSET_EXT_RE.test(u)) return;
        const tail = u.replace(/^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\//i, '').replace(/[?#].*$/, '');
        const isMuseFile = MUSE_FILES_RE.test(u) && tail.length >= 6 && /[A-Za-z0-9]/.test(tail);
        if (!isMuseFile && (STATIC_UI_PATH_RE.test(u) || MASCOT_FILENAME_RE.test(u))) return;
        const isCdnOrMp4 = CDN_HOST_RE.test(u) || (MP4_URL_RE.test(u) && (!strictResourceOnly || SIGNED_QUERY_RE.test(u) || GENERATED_MEDIA_PATH_RE.test(u)));
        if (!isMuseFile && !isCdnOrMp4) return;
        seenFiles.add(u);
        filesUrls.push(u);
      };
      const scanTextForUrls = txt => {
        const s = String(txt || '');
        if (!s || !s.includes('https://')) return;
        let m;
        INLINE_MUSE_RE.lastIndex = 0;
        while ((m = INLINE_MUSE_RE.exec(s))) addFilesUrl(m[0]);
        INLINE_CDN_RE.lastIndex = 0;
        while ((m = INLINE_CDN_RE.exec(s))) addFilesUrl(m[0]);
        INLINE_MP4_RE.lastIndex = 0;
        while ((m = INLINE_MP4_RE.exec(s))) addFilesUrl(m[0]);
      };
      const linkScope = document.querySelectorAll('[role="log"] a[href], main a[href], [data-hatch-tool-card] a[href], [role="dialog"] a[href], aside a[href], [role="complementary"] a[href]');
      const links = linkScope.length ? linkScope : document.querySelectorAll('a[href]');
      for (const a of links) {
        if (isSkippedUrlEl(a)) continue;
        addFilesUrl(a.href || a.getAttribute?.('href'));
      }
      const codeNodes = document.querySelectorAll('[role="log"] code, [role="log"] pre, main code, main pre, [data-hatch-tool-card] code, [data-hatch-tool-card] pre, [role="dialog"] code, [role="dialog"] pre, aside code, aside pre, [role="complementary"] code, [role="complementary"] pre');
      for (const c of codeNodes) {
        if (isSkippedUrlEl(c)) continue;
        scanTextForUrls(c.textContent || '');
      }
      const textRootsAll = [...document.querySelectorAll('[role="log"], main, [data-hatch-tool-card], [role="dialog"], aside, [role="complementary"]')].filter(
        r => r && !isSkippedUrlEl(r)
      );
      const textRoots = textRootsAll.filter(r => !textRootsAll.some(other => other !== r && other.contains(r)));
      for (const rootEl of textRoots) {
        try {
          const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
          let tNode;
          while ((tNode = walker.nextNode())) {
            const val = tNode.nodeValue || '';
            if (!val.includes('https://')) continue;
            const p = tNode.parentElement;
            if (!p || p.tagName === 'SCRIPT' || p.tagName === 'STYLE' || isSkippedUrlEl(p)) continue;
            scanTextForUrls(val);
          }
        } catch (_) {}
      }
      for (const va of videoAttachments) {
        if (va && va.src) addFilesUrl(va.src);
      }
      for (const el of document.querySelectorAll('[data-hatch-video-wrapper="true"], [data-testid*="video-attachment"], [data-testid*="hatch-chat-attachment"], [data-hatch-video-src]')) {
        if (isSkippedUrlEl(el)) continue;
        addFilesUrl(el.getAttribute?.('data-hatch-video-src'));
        const v = el.tagName === 'VIDEO' ? el : el.querySelector?.('video');
        if (v) addFilesUrl(getVideoSrc(v));
      }
      for (const v of document.querySelectorAll('video')) {
        if (isSkippedUrlEl(v) || !isEligibleGeneratedVideoEl(v)) continue;
        addFilesUrl(getVideoSrc(v));
      }
      const resourceMp4Urls = [];
      try {
        if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
          const resEntries = performance.getEntriesByType('resource') || [];
          for (const entry of resEntries) {
            const name = String(entry?.name || '').trim();
            if (name && /\.mp4(?:[?#]|$)/i.test(name)) resourceMp4Urls.push(name);
            addFilesUrl(name, true);
          }
        }
      } catch (_) {}

      let sideChatActive = false;
      const sideRoots = [...document.querySelectorAll('aside, [role="complementary"], [role="dialog"], [role="alertdialog"], [data-hatch-tool-card]')].filter(
        el => vis(el) && !el.closest?.(`nav, #${HOST_ID}, [data-hatch-composer-chrome]`)
      );
      for (const sr of sideRoots) {
        const stAttr = String(sr.getAttribute?.('data-status') || sr.getAttribute?.('data-state') || '').toLowerCase();
        if (sr.getAttribute?.('aria-busy') === 'true' || /^(?:running|pending|loading|executing|in_progress|streaming)$/.test(stAttr)) {
          sideChatActive = true;
          break;
        }
        if (sr.querySelector?.('[data-streaming="true"], [data-status="streaming"], [aria-busy="true"], [role="progressbar"], .animate-spin, svg.animate-spin, [class*="animate-spin"], [class*="spinner"]')) {
          sideChatActive = true;
          break;
        }
        const stopInSide = [...sr.querySelectorAll('button, [role="button"]')].some(b => {
          if (!vis(b)) return false;
          const txt = ((b.textContent || '') + ' ' + (b.getAttribute?.('aria-label') || '') + ' ' + (b.getAttribute?.('title') || '')).trim();
          return STOP_RE.test(txt);
        });
        if (stopInSide) {
          sideChatActive = true;
          break;
        }
      }

      let hasPendingApproval = false;
      for (const el of document.querySelectorAll('[role="status"], [data-hatch-tool-card], [data-hatch-composer-chrome] div, [role="group"], span, div, p, button')) {
        if (!vis(el)) continue;
        if (el.closest?.(`#${HOST_ID}, nav, header, pre, code, textarea, [contenteditable="true"]`)) continue;
        const lbl = String(el.getAttribute?.('aria-label') || '');
        const t = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (composer && composer.contains(el)) {
          if (t.length <= 96 && REVIEW_BANNER_RE.test(t)) {
            hasPendingApproval = true;
            break;
          }
          continue;
        }
        if (t.length <= 84 && REVIEW_BANNER_RE.test(t)) {
          hasPendingApproval = true;
          break;
        }
        if (t.length <= 1500 && STORAGE_RE.test(`${lbl} ${t}`)) {
          const hasAllow = [...el.querySelectorAll('button, [role="button"]')].some(b => {
            if (!vis(b) || b.disabled || b.getAttribute?.('aria-disabled') === 'true') return false;
            const bt = String(b.innerText || b.textContent || b.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
            return ALLOW_RE.test(bt);
          });
          if (hasAllow) {
            hasPendingApproval = true;
            break;
          }
        }
      }
      if (!hasPendingApproval) {
        for (const b of document.querySelectorAll('button, [role="button"]')) {
          if (!vis(b) || b.disabled || b.getAttribute?.('aria-disabled') === 'true') continue;
          if (b.closest?.(`#${HOST_ID}, nav, header, [data-hatch-composer-chrome]`)) continue;
          const bt = String(b.innerText || b.textContent || b.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
          if (!ALLOW_RE.test(bt)) continue;
          let anc = b.parentElement;
          for (let d = 0; d < 6 && anc && anc.nodeType === 1 && anc !== document.body; d++) {
            const at = String(anc.innerText || anc.textContent || '').replace(/\s+/g, ' ').trim();
            if (at.length <= 1500 && STORAGE_RE.test(at)) {
              hasPendingApproval = true;
              break;
            }
            anc = anc.parentElement;
          }
          if (hasPendingApproval) break;
        }
      }

      let hasMuseVideoCard = false;
      for (const el of document.querySelectorAll('main [data-hatch-tool-card], [role="log"] [data-hatch-tool-card], main button, [role="log"] button')) {
        if (!vis(el) || (composer && composer.contains(el))) continue;
        const t = String(el.innerText || el.textContent || el.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
        if (t && t.length <= 160 && /Muse\s*Video/i.test(t)) {
          hasMuseVideoCard = true;
          break;
        }
      }

      return {
        ok: true,
        videoAttachments,
        allVideoSrcs,
        resourceMp4Urls,
        videoLoading,
        filesUrls,
        sideChatActive,
        hasPendingApproval,
        hasMuseVideoCard
      };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  async function pageSalvageMusesBlobVideo(opts = {}) {
    try {
      const targetUrl = String((opts && opts.blobUrl) || '').trim();
      const isMock = Boolean(opts && opts.isMock);
      const isExplicitFilesUrl = /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\/(?:files|api\/[^/\s?#]+\/files)\//i.test(targetUrl);
      const defaultMinBytes = (isMock || isExplicitFilesUrl) ? (10 * 1024) : 250000;
      const minBytes = Number(opts && opts.minBytes) || defaultMinBytes;
      const maxBytes = Number(opts && opts.maxBytes) || (64 * 1024 * 1024);
      const isBlob = /^blob:/i.test(targetUrl);
      const isHttps = /^https:\/\//i.test(targetUrl);
      if (!targetUrl || (!isBlob && !isHttps)) {
        return { ok: false, error: 'invalid_video_url' };
      }
      if (!isMock && isHttps && !isExplicitFilesUrl && (
        /\/(?:_next\/static|static\/chunks|static|assets|mascot|onboarding|avatars?|bundles?|chunks|favicon)\//i.test(targetUrl)
        || /(?:^|\/)(?:mascot|onboarding|avatar|plush|welcome|intro)[-_.\w]*\.mp4(?:[?#]|$)/i.test(targetUrl)
      )) {
        return { ok: false, error: 'mascot_video_url_rejected' };
      }
      if (isBlob && !isMock && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        let matched = false;
        let inWrapper = false;
        let inAttachment = false;
        let isMascot = false;
        const wrappers = document.querySelectorAll('[data-hatch-video-wrapper="true"], [data-testid*="video-attachment"], [data-testid*="hatch-chat-attachment"]');
        for (const w of wrappers) {
          const v = w.tagName === 'VIDEO' ? w : w.querySelector?.('video');
          const wSrc = String(
            w.getAttribute?.('data-hatch-video-src')
            || v?.currentSrc
            || v?.src
            || v?.getAttribute?.('src')
            || v?.querySelector?.('source[src]')?.src
            || v?.querySelector?.('source[src]')?.getAttribute?.('src')
            || ''
          ).trim();
          if (wSrc === targetUrl) {
            matched = true;
            inWrapper = Boolean(w.getAttribute?.('data-hatch-video-wrapper') === 'true' || w.closest?.('[data-hatch-video-wrapper="true"]'));
            inAttachment = true;
            if (!inWrapper && v) {
              const vw = Number(v.videoWidth || 0) || 0;
              const vh = Number(v.videoHeight || 0) || 0;
              const loopMuted = Boolean((v.loop || v.hasAttribute?.('loop')) && (v.muted || v.hasAttribute?.('muted')) && !(v.controls || v.hasAttribute?.('controls')));
              if (loopMuted || (vw === 480 && vh === 480)) isMascot = true;
            }
            break;
          }
        }
        if (!matched) {
          for (const v of document.querySelectorAll('video')) {
            const vSrc = String(
              v.currentSrc
              || v.src
              || v.getAttribute?.('src')
              || v.querySelector?.('source[src]')?.src
              || v.querySelector?.('source[src]')?.getAttribute?.('src')
              || ''
            ).trim();
            if (vSrc !== targetUrl) continue;
            matched = true;
            inWrapper = Boolean(v.closest?.('[data-hatch-video-wrapper="true"]'));
            const attachWrap = v.closest?.('[data-testid*="video-attachment"], [data-testid*="hatch-chat-attachment"]');
            const assistMsg = v.closest?.('[data-message-author-role="assistant"], [data-testid*="assistant-message"], [data-testid*="chat-message"]');
            const hasAssistControls = Boolean(assistMsg && (v.controls || v.hasAttribute?.('controls') || assistMsg.querySelector?.('a[download], a[href*="/files/"], button[aria-label*="download" i], button[aria-label*="下载"], button[aria-label*="下載"], [data-testid*="download"], video[controls]')));
            inAttachment = Boolean(inWrapper || attachWrap || hasAssistControls);
            const vw = Number(v.videoWidth || 0) || 0;
            const vh = Number(v.videoHeight || 0) || 0;
            const loopMuted = Boolean((v.loop || v.hasAttribute?.('loop')) && (v.muted || v.hasAttribute?.('muted')) && !(v.controls || v.hasAttribute?.('controls')));
            isMascot = !inWrapper && (loopMuted || (vw === 480 && vh === 480));
            break;
          }
        }
        if (!matched) {
          return { ok: false, error: 'blob_not_in_attachment_dom' };
        }
        if (isMascot) {
          return { ok: false, error: 'mascot_video_rejected' };
        }
        if (!inWrapper && !inAttachment) {
          return { ok: false, error: 'non_attachment_video_rejected' };
        }
      }
      const W = (typeof window !== 'undefined' && typeof window.wrappedJSObject === 'object' && window.wrappedJSObject)
        ? window.wrappedJSObject
        : (typeof window !== 'undefined' ? window : globalThis);
      const fetchOpts = isHttps ? { credentials: 'include' } : undefined;
      let resp = null;
      try {
        resp = await fetch(targetUrl, fetchOpts);
      } catch (_) {}
      if ((!resp || !resp.ok) && W && typeof W.fetch === 'function' && W.fetch !== fetch) {
        try {
          resp = await W.fetch(targetUrl, fetchOpts);
        } catch (_) {}
      }
      if (!resp || !resp.ok) {
        return { ok: false, error: 'HTTP ' + (resp ? resp.status : 'fetch_failed') };
      }
      let rawMime = String(resp.headers?.get?.('content-type') || '').split('\x3b')[0].trim().toLowerCase();
      let buf = null;
      if (typeof resp.blob === 'function') {
        const blob = await resp.blob();
        if (blob && blob.type) {
          rawMime = String(blob.type).split('\x3b')[0].trim().toLowerCase() || rawMime;
        }
        const size = Number(blob && blob.size);
        if (Number.isFinite(size)) {
          if (!(size >= minBytes)) {
            return { ok: false, error: `blob_too_small (${size} < ${minBytes})`, bytes: size };
          }
          if (size > maxBytes) {
            return { ok: false, error: `blob_too_large (${size} > ${maxBytes})`, bytes: size };
          }
        }
        buf = await blob.arrayBuffer();
      } else {
        buf = await resp.arrayBuffer();
      }
      let u8;
      try {
        u8 = new Uint8Array(buf);
      } catch (_) {
        const pageU8 = new W.Uint8Array(buf);
        u8 = new Uint8Array(pageU8.length);
        for (let i = 0; i < pageU8.length; i++) u8[i] = pageU8[i];
      }
      if (!(u8.length >= minBytes)) {
        return { ok: false, error: `blob_too_small (${u8.length} < ${minBytes})`, bytes: u8.length };
      }
      if (u8.length > maxBytes) {
        return { ok: false, error: `blob_too_large (${u8.length} > ${maxBytes})`, bytes: u8.length };
      }
      const CHUNK = 0x8000;
      const parts = [];
      for (let i = 0; i < u8.length; i += CHUNK) {
        parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
      }
      const mimeType = /^video\//i.test(rawMime) ? rawMime : 'video/mp4';
      return {
        ok: true,
        base64Data: btoa(parts.join('')),
        mimeType,
        bytes: u8.length
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  function pageInspectMusesImageExtra(opts = {}) {
    try {
      const minPerfTime = Number(opts && opts.minPerfTime) || 0;
      const HOST_ID = 'bam-muse-hud-host';
      const composer = document.querySelector('[data-hatch-composer-chrome]');
      const STORAGE_RE = /(?:Muse\s*存储|Muse\s*存儲|(?:批准|审核|審核)请求|允许\s*Muse\s*上传|允許\s*Muse\s*上傳|上传到远程存储|remote[\s-]*storage|upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link)/i;
      const REVIEW_BANNER_RE = /(?:(?:[一二三四五六七八九十两\d]+\s*(?:项|項|个|個)|多项|多項)?任务需要(?:审核|審核|批准)|Muse\s*·\s*需要(?:审核|審核|批准)|^(?:需要审核|需要審核|需要批准|待审核|待批准|Approval\s+needed|Review\s+needed)$|\b(?:\d+|one|two|multiple)\s+tasks?\s+need(?:s)?\s+(?:review|approval)\b)/i;
      const ALLOW_RE = /^(?:allow|allow\s+once|allow\s+always|always\s+allow|allow\s+for\s+this\s+chat|approve|允许|允許|允许一次|允許一次|始终允许|始終允許|总是允许|總是允許|批准|通过|通過|同意)$/i;
      const STOP_RE = /^(?:停止|Stop|停止生成|Stop generating|中斷|中断|cancel|abort)$/i;
      const vis = el => {
        if (!el) return false;
        try {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.id === HOST_ID || cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true') return false;
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
            cur = cur.parentElement;
          }
          if (document.hidden) return true;
          const r = el.getBoundingClientRect();
          return r.width > 0 || r.height > 0;
        } catch (_) { return false; }
      };

      const filesUrls = [];
      const seenFiles = new Set();
      const addFilesUrl = raw => {
        const u = String(raw || '').trim();
        if (!/^https:\/\/muse\.ai\/files\/[A-Za-z0-9][A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]{4,}$/i.test(u) || /\.\.\./.test(u) || seenFiles.has(u)) return;
        if (/\.(?:mp4|webm|mov|m4v|mp3|wav|ogg|css|js|woff2?|ttf|ico)(?:[?#]|$)/i.test(u)) return;
        seenFiles.add(u);
        filesUrls.push(u);
      };

      const USER_MSG_TEXT_RE = /(?:\[生图参数\]|remote-storage\s+upload-file|请不要反问或确认|交付要求)/i;
      const isInUserMessageBubble = el => {
        if (!el) return false;
        if (el.closest?.('[data-message-author-role="user"], [data-role="user"], [data-author="user"], [data-hatch-composer-chrome]')) return true;
        let cur = el.parentElement;
        for (let depth = 0; depth < 7 && cur && cur.nodeType === 1 && cur !== document.body && cur.tagName !== 'MAIN'; depth++) {
          const roleAttr = String(cur.getAttribute?.('data-message-author-role') || cur.getAttribute?.('data-role') || cur.getAttribute?.('data-author') || '').toLowerCase();
          if (roleAttr === 'user') return true;
          const cls = String(cur.className || '');
          if (/\b(?:justify-end|ml-auto|self-end|items-end)\b/.test(cls)) return true;
          try {
            const cs = getComputedStyle(cur);
            if (cs.justifyContent === 'flex-end' || cs.alignSelf === 'flex-end') return true;
          } catch (_) {}
          const isMsgBox = cur.tagName === 'ARTICLE'
            || /(?:message|bubble|turn|chat-item|user)/i.test(cls)
            || cur.hasAttribute?.('data-role')
            || cur.hasAttribute?.('data-message-id');
          if (isMsgBox) {
            const txt = String(cur.innerText || cur.textContent || '');
            if (txt.length <= 4000 && USER_MSG_TEXT_RE.test(txt)) return true;
          }
          cur = cur.parentElement;
        }
        return false;
      };

      const linkScope = document.querySelectorAll('[role="log"] a[href], main a[href]');
      const links = linkScope.length ? linkScope : document.querySelectorAll('a[href]');
      for (const a of links) {
        if (composer && composer.contains(a)) continue;
        if (a.closest?.(`#${HOST_ID}, nav, header, aside, [role="complementary"], [data-message-author-role="user"], [data-hatch-composer-chrome]`)) continue;
        if (isInUserMessageBubble(a)) continue;
        addFilesUrl(a.href || a.getAttribute?.('href'));
      }

      const userImgUrls = new Set();
      const assistantImages = [];
      const seenImgs = new Set();
      const imgScope = document.querySelectorAll('[role="log"] img, main img');
      for (const img of imgScope) {
        if (!vis(img) || (composer && composer.contains(img))) continue;
        const src = String(img.currentSrc || img.src || img.getAttribute?.('src') || '').trim();
        if (img.closest?.(`#${HOST_ID}, nav, header, aside, [role="complementary"], [data-message-author-role="user"], [data-hatch-composer-chrome]`)) {
          if (src) userImgUrls.add(src);
          continue;
        }
        if (isInUserMessageBubble(img)) {
          if (src) userImgUrls.add(src);
          continue;
        }
        if (!src || seenImgs.has(src)) continue;
        if (/^data:image\/svg/i.test(src) || /\.svg(?:[?#]|$)/i.test(src)) continue;
        const nw = Number(img.naturalWidth || 0);
        const nh = Number(img.naturalHeight || 0);
        const rect = img.getBoundingClientRect ? img.getBoundingClientRect() : { width: 0, height: 0 };
        if (img.complete && nw > 0 && nh > 0 && nw < 128 && nh < 128) continue;
        if (!nw && !nh && rect.width > 0 && rect.height > 0 && rect.width < 96 && rect.height < 96) continue;
        seenImgs.add(src);
        addFilesUrl(src);
        assistantImages.push({
          src,
          width: nw || Math.round(rect.width || 0),
          height: nh || Math.round(rect.height || 0),
          complete: Boolean(img.complete && (nw >= 128 || nh >= 128 || !nw))
        });
      }

      try {
        for (const uImg of document.querySelectorAll('[data-message-author-role="user"] img, [data-role="user"] img, [data-hatch-composer-chrome] img')) {
          const us = String(uImg.currentSrc || uImg.src || uImg.getAttribute?.('src') || '').trim();
          if (us) userImgUrls.add(us);
        }
      } catch (_) {}

      try {
        if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
          const resEntries = performance.getEntriesByType('resource') || [];
          for (const entry of resEntries) {
            if (minPerfTime > 0 && Number(entry?.startTime || 0) < minPerfTime) continue;
            const name = String(entry?.name || '').trim();
            if (!name || userImgUrls.has(name)) continue;
            if (/^https:\/\/muse\.ai\/files\//i.test(name) && /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i.test(name)) {
              addFilesUrl(name);
            }
          }
        }
      } catch (_) {}

      let sideChatActive = false;
      const sideRoots = [...document.querySelectorAll('aside, [role="complementary"], [role="dialog"], [role="alertdialog"], [data-hatch-tool-card]')].filter(
        el => vis(el) && !el.closest?.(`nav, #${HOST_ID}, [data-hatch-composer-chrome]`)
      );
      for (const sr of sideRoots) {
        const stAttr = String(sr.getAttribute?.('data-status') || sr.getAttribute?.('data-state') || '').toLowerCase();
        if (sr.getAttribute?.('aria-busy') === 'true' || /^(?:running|pending|loading|executing|in_progress|streaming)$/.test(stAttr)) {
          sideChatActive = true;
          break;
        }
        if (sr.querySelector?.('[data-streaming="true"], [data-status="streaming"], [aria-busy="true"], [role="progressbar"], .animate-spin, svg.animate-spin, [class*="animate-spin"], [class*="spinner"]')) {
          sideChatActive = true;
          break;
        }
        const stopInSide = [...sr.querySelectorAll('button, [role="button"]')].some(b => {
          if (!vis(b)) return false;
          const txt = ((b.textContent || '') + ' ' + (b.getAttribute?.('aria-label') || '') + ' ' + (b.getAttribute?.('title') || '')).trim();
          return STOP_RE.test(txt);
        });
        if (stopInSide) {
          sideChatActive = true;
          break;
        }
      }

      let hasPendingApproval = false;
      for (const el of document.querySelectorAll('[role="status"], [data-hatch-tool-card], [data-hatch-composer-chrome] div, [role="group"], span, div, p, button')) {
        if (!vis(el)) continue;
        if (el.closest?.(`#${HOST_ID}, nav, header, pre, code, textarea, [contenteditable="true"]`)) continue;
        const lbl = String(el.getAttribute?.('aria-label') || '');
        const t = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (composer && composer.contains(el)) {
          if (t.length <= 96 && REVIEW_BANNER_RE.test(t)) {
            hasPendingApproval = true;
            break;
          }
          continue;
        }
        if (t.length <= 84 && REVIEW_BANNER_RE.test(t)) {
          hasPendingApproval = true;
          break;
        }
        if (t.length <= 1500 && STORAGE_RE.test(`${lbl} ${t}`)) {
          const hasAllow = [...el.querySelectorAll('button, [role="button"]')].some(b => {
            if (!vis(b) || b.disabled || b.getAttribute?.('aria-disabled') === 'true') return false;
            const bt = String(b.innerText || b.textContent || b.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
            return ALLOW_RE.test(bt);
          });
          if (hasAllow) {
            hasPendingApproval = true;
            break;
          }
        }
      }
      if (!hasPendingApproval) {
        for (const b of document.querySelectorAll('button, [role="button"]')) {
          if (!vis(b) || b.disabled || b.getAttribute?.('aria-disabled') === 'true') continue;
          if (b.closest?.(`#${HOST_ID}, nav, header, [data-hatch-composer-chrome]`)) continue;
          const bt = String(b.innerText || b.textContent || b.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
          if (!ALLOW_RE.test(bt)) continue;
          let anc = b.parentElement;
          for (let d = 0; d < 6 && anc && anc.nodeType === 1 && anc !== document.body; d++) {
            const at = String(anc.innerText || anc.textContent || '').replace(/\s+/g, ' ').trim();
            if (at.length <= 1500 && STORAGE_RE.test(at)) {
              hasPendingApproval = true;
              break;
            }
            anc = anc.parentElement;
          }
          if (hasPendingApproval) break;
        }
      }

      const perfNow = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : 0;
      return {
        ok: true,
        filesUrls,
        assistantImages,
        userImageUrls: [...userImgUrls],
        perfNow,
        sideChatActive,
        hasPendingApproval
      };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  root.BAMMusePageInject = {
    VISIBILITY_SHIELD_CODE,
    pageInspectReady,
    pageSnapshotAndStream,
    pageSubmitPromptAndImages,
    pageAutoApproveOnce,
    pageCheckMusesSession,
    pageDismissMusesPromo,
    pageInspectMusesExtra,
    pageSalvageMusesBlobVideo,
    pageInspectMusesImageExtra
  };
})(typeof globalThis === 'object' ? globalThis : this);
