/* ChatGPT Google SSO auto-login state machine:
 * chatgpt.com (button[data-login-button] -> dialog / Google SSO button)
 * -> auth.openai.com -> accounts.google.com (BAMFlowLogin)
 * -> auth.openai.com/about-you (name + age/birthday) -> 一切就绪
 * -> chatgpt.com (verified via container-isolated content.fetch('/api/auth/session')).
 * Uses probeGptLoginInTab.toString() (never raw template-literal JS strings) so regexes are syntax-checked at load/test time. */
(function (root) {
  'use strict';

  const CHATGPT_HOME = 'https://chatgpt.com/';
  const DIRECT_GOOGLE_URL = 'https://chatgpt.com/auth/login_with?callback_path=%2F&connection=google-oauth2&screen_hint=login_or_signup&ui_locales=zh-CN&ext-web-mobile-direct-social-login=true';
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function lockLocaleCookies(api, cookieStoreId) {
    if (!api?.cookies?.set || !cookieStoreId) return;
    for (const url of ['https://chatgpt.com/', 'https://auth.openai.com/']) {
      await api.cookies.set({
        url,
        name: 'oai-locale',
        value: 'zh-CN',
        path: '/',
        secure: true,
        storeId: cookieStoreId
      }).catch(() => {});
    }
  }

  async function probeGptLoginInTab(opts) {
    const cfg = opts || {};
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
    const visLoose = el => {
      if (!el) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const vis = el => {
      if (!visLoose(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const isUncovered = el => {
      if (!vis(el)) return false;
      try {
        const r = el.getBoundingClientRect();
        const cx = Math.round(r.left + r.width / 2);
        const cy = Math.round(r.top + r.height / 2);
        const hit = document.elementFromPoint(cx, cy);
        if (!hit) return true;
        return el === hit || el.contains(hit) || hit.contains(el);
      } catch (_) {
        return true;
      }
    };

    const host = location.hostname.toLowerCase();
    const path = location.pathname.toLowerCase();
    const text = clean(document.body?.innerText || '');
    const snippet = text.slice(0, 140);

    const hasTurnstile = !!(
      document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[title*="Cloudflare" i], .cf-turnstile, #cf-turnstile, [data-sitekey], input[name="cf-turnstile-response"]') ||
      /verify you are human|just a moment|checking your browser|请完成安全验证|正在进行安全验证|防护恶意自动程序|确认您是真人|请验证您是真人|验证您是真人/i.test(text)
    );
    const hasPhoneSms = !!(
      /enter your phone|verify your phone|phone verification|sms code|手机验证|输入手机号|短信验证码/i.test(text) &&
      document.querySelector('input[type="tel"], input[name*="phone" i], input[autocomplete="tel"]')
    );
    if (hasTurnstile) return { state: 'cloudflare', host, url: location.href, snippet };
    if (hasPhoneSms) return { state: 'phone_sms', host, url: location.href, snippet };

    if (host.includes('accounts.google.com')) {
      return { state: 'google_auth', host, url: location.href, snippet };
    }

    const coordsOf = el => {
      if (!el) return null;
      try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return null;
      return {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        width: Math.round(r.width),
        height: Math.round(r.height)
      };
    };

    const clickLikeHuman = (el, doDomClick = true) => {
      if (!el) return false;
      const c = coordsOf(el);
      try { el.focus(); } catch (_) {}
      if (!doDomClick && c) return c;
      const cx = c ? c.x : 0;
      const cy = c ? c.y : 0;
      for (const evt of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        try { el.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch (_) {}
      }
      el.click();
      return c || true;
    };

    const setInputVal = (inp, val) => {
      if (!inp || inp.disabled || inp.readOnly) return;
      const sVal = String(val);
      clickLikeHuman(inp);
      try {
        const raw = inp.wrappedJSObject || inp;
        if (raw && raw._valueTracker && typeof raw._valueTracker.setValue === 'function') {
          raw._valueTracker.setValue('');
        }
      } catch (_) {}
      try { if (typeof inp.select === 'function') inp.select(); } catch (_) {}
      try { document.execCommand('selectAll', false, null); } catch (_) {}
      let inserted = false;
      try { inserted = !!document.execCommand('insertText', false, sVal); } catch (_) {}
      if (!inserted || clean(inp.value) !== clean(sVal)) {
        try {
          const raw = inp.wrappedJSObject || inp;
          const winRaw = window.wrappedJSObject || window;
          const prevVal = String(inp.value || '');
          const desc = winRaw?.Object?.getOwnPropertyDescriptor(winRaw.HTMLInputElement?.prototype || HTMLInputElement.prototype, 'value')
            || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          if (desc && desc.set) desc.set.call(raw, sVal);
          else inp.value = sVal;
          if (raw && raw._valueTracker && typeof raw._valueTracker.setValue === 'function') {
            raw._valueTracker.setValue(prevVal);
          }
        } catch (_) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(inp, sVal); else inp.value = sVal;
        }
        try { inp.dispatchEvent(new InputEvent('input', { bubbles: true, data: sVal, inputType: 'insertText' })); } catch (_) {
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      try { inp.dispatchEvent(new FocusEvent('blur', { bubbles: true })); } catch (_) {}
    };

    const labelOf = inp => {
      if (!inp) return '';
      const parts = [
        inp.getAttribute('aria-label') || '',
        inp.getAttribute('placeholder') || '',
        inp.name || '',
        inp.id || ''
      ];
      try {
        if (inp.labels && inp.labels.length) {
          for (const lb of inp.labels) parts.push(lb.textContent || '');
        } else if (inp.id && typeof CSS !== 'undefined' && CSS.escape) {
          const lb = document.querySelector('label[for="' + CSS.escape(inp.id) + '"]');
          if (lb) parts.push(lb.textContent || '');
        }
      } catch (_) {}
      const wrap = inp.closest('label, [class*="field" i], [class*="input" i], div');
      if (wrap) parts.push((wrap.textContent || '').slice(0, 80));
      return clean(parts.join(' '));
    };

    const tryOnboarding = async () => {
      // Priority 0: Top-level confirmation dialog (e.g. "你正在将出生日期设置为 1998年12月12日 -> 确定 / 取消")
      const modalContainers = [
        ...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]'),
        ...[...document.querySelectorAll('[data-radix-portal] > div, [class*="modal" i], [class*="dialog" i]')].filter(d =>
          /正在将出生日期设置为|确认出生日期|setting your birthday|confirm your birthday|confirm your age/i.test(clean(d.innerText || ''))
        )
      ].filter(visLoose);
      for (let i = modalContainers.length - 1; i >= 0; i--) {
        const dlg = modalContainers[i];
        const dTxt = clean(dlg.innerText || '');
        if (!/正在将出生日期设置为|确认出生日期|setting your birthday|confirm your birthday|confirm your age|确定|确认|confirm/i.test(dTxt)) continue;
        const confirmBtn = [...dlg.querySelectorAll('button, [role="button"]')].filter(visLoose).find(b => {
          if (b.disabled) return false;
          const bt = clean(b.innerText || b.getAttribute('aria-label') || '');
          if (/取消|cancel|返回|back|修改|edit/i.test(bt)) return false;
          return /^(确定|确认|继续|同意|好|好的|提交|confirm|ok|okay|continue|yes|agree|submit)$/i.test(bt);
        });
        if (confirmBtn) {
          const coords = coordsOf(confirmBtn);
          if (!cfg.preferTrusted || !coords) {
            clickLikeHuman(confirmBtn, true);
            try { confirmBtn.form?.requestSubmit?.(); } catch (_) {}
            try { confirmBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } catch (_) {}
          }
          return { matched: true, coords, targetKey: 'dialog_confirm' };
        }
      }

      // Screen 1: "一切就绪" / "You're all set" confirmation screen
      if (/一切就绪|you['’]?re all set|all set|聊天内容可能会被审核|继续即表示你同意我们的条款/i.test(text) &&
          !document.querySelector('input[type="email"], input[name="email"]') &&
          !/你的年龄是多少|how old are you|请输入有效年龄/i.test(text)) {
        const okBtn = [...document.querySelectorAll('button[type="submit"], button')].filter(visLoose).find(b =>
          !b.disabled && /^(continue|agree|next|finish|start|okay|ok|confirm|yes|let's go|继续|确定|确认|同意|完成|开始|知道了)$/i.test(clean(b.innerText))
        );
        if (okBtn) {
          const coords = coordsOf(okBtn);
          if (!cfg.preferTrusted || !coords) {
            clickLikeHuman(okBtn, true);
            try { okBtn.form?.requestSubmit?.(); } catch (_) {}
            try { okBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } catch (_) {}
          }
          return { matched: true, coords, targetKey: 'all_set' };
        }
      }
      // Screen 2: "你的年龄是多少？" / "Tell us about you" (name + age or birthday)
      const hasAgeError = /请输入有效年龄|valid age|enter your age|enter a valid/i.test(text);
      const isAbout = path.includes('about-you') || hasAgeError ||
        /你的年龄是多少|how old are you|tell us about you|what should we call you|告诉我们关于您的信息|让我们了解一下你|怎么称呼|输入您的姓名|出生日期/i.test(text);
      if (!isAbout) return false;
      const allInputs = [...document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"])')].filter(visLoose);
      const nameInput = allInputs.find(el => /全名|姓名|名称|full\s*name|\bname\b/i.test(labelOf(el)))
        || document.querySelector('input[name="name"], input[autocomplete="name"]')
        || allInputs[0] || null;
      let ageInput = allInputs.find(el => el !== nameInput && (/年龄|\bage\b/i.test(labelOf(el)) || el.type === 'number'));
      const dateInput = allInputs.find(el => el !== nameInput && el !== ageInput && (el.type === 'date' || /出生|生日|birth|dob|yyyy|mm[/-]dd/i.test(labelOf(el))));
      if (!ageInput && !dateInput && /你的年龄是多少|how old are you|年龄|请输入有效年龄/i.test(text)) {
        ageInput = allInputs.find(el => el !== nameInput) || null;
      }

      let filledAny = false;
      if (nameInput && !clean(nameInput.value)) {
        setInputVal(nameInput, cfg.defaultName || 'Alex');
        filledAny = true;
      }
      if (ageInput && (!clean(ageInput.value) || hasAgeError)) {
        setInputVal(ageInput, '28');
        filledAny = true;
      }
      if (dateInput && (!clean(dateInput.value) || hasAgeError)) {
        setInputVal(dateInput, dateInput.type === 'date' ? '1995-05-15' : '05/15/1995');
        filledAny = true;
      }
      const spinBtns = [...document.querySelectorAll('[role="spinbutton"]')].filter(visLoose);
      if (spinBtns.length >= 3) {
        const vals = ['05', '15', '1995'];
        for (let i = 0; i < 3; i++) {
          const el = spinBtns[i];
          if (el.tagName === 'INPUT') {
            if (!clean(el.value)) { setInputVal(el, vals[i]); filledAny = true; }
          } else if (!/\d/.test(clean(el.textContent))) {
            el.focus();
            el.textContent = vals[i];
            el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, data: vals[i], inputType: 'insertText' }));
            el.dispatchEvent(new Event('input', { bubbles: true }));
            filledAny = true;
          }
        }
      }
      if (filledAny) await new Promise(r => setTimeout(r, 450));
      const nextBtn = [...document.querySelectorAll('button[type="submit"], button')].filter(visLoose).find(b =>
        !b.disabled && /^(continue|agree|next|finish|submit|confirm|ok|okay|yes|继续|确定|确认|同意|完成|下一步)$/i.test(clean(b.innerText))
      );
      let coords = null;
      if (nextBtn) {
        coords = coordsOf(nextBtn);
        if (!cfg.preferTrusted || !coords) {
          clickLikeHuman(nextBtn, true);
          try { nextBtn.form?.requestSubmit?.(); } catch (_) {}
          try { nextBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } catch (_) {}
        }
      }
      return { matched: true, coords, targetKey: 'about_you' };
    };

    const GOOGLE_BTN_RE = /continue with google|sign in with google|使用\s*google\s*(账户|账号)?\s*(继续|登录)|继续使用\s*google|通过\s*google\s*(继续|登录)/i;

    if (host.includes('auth.openai.com')) {
      if (/account_deactivated|user_deactivated|已被删除或停用|账户已被停用|账号已被停用|account has been deactivated|deleted or deactivated|unsupported_country/i.test(text)) {
        return { state: 'deactivated', host, url: location.href, reason: '不能用（ChatGPT 账户已被停用或删除）', snippet };
      }
      if (path.startsWith('/error') || /身份验证错误|authentication error|oops,\s*an error occurred/i.test(text)) {
        const retryBtn = [...document.querySelectorAll('button, a')].filter(visLoose).find(b =>
          /^(retry|try again|back|log\s*in|重试|重新登录|返回)$/i.test(clean(b.innerText))
        );
        let coords = null;
        if (retryBtn) {
          coords = coordsOf(retryBtn);
          if (!cfg.preferTrusted || !coords) clickLikeHuman(retryBtn, true);
        }
        return { state: 'auth_error', host, url: location.href, coords, snippet };
      }
      const ob1 = await tryOnboarding();
      if (ob1) return { state: 'onboarding', host, url: location.href, coords: ob1.coords || null, targetKey: ob1.targetKey || 'onboarding', snippet };
      if (/选择工作空间|select a workspace|choose a workspace/i.test(text)) {
        const wsBtn = [...document.querySelectorAll('button, [role="button"]')].filter(visLoose).find(b =>
          /personal|个人|继续|continue/i.test(clean(b.innerText))
        ) || [...document.querySelectorAll('form button[type="submit"], main button')].find(visLoose);
        if (wsBtn) {
          const coords = coordsOf(wsBtn);
          if (!cfg.preferTrusted || !coords) clickLikeHuman(wsBtn, true);
          return { state: 'auth_consent', host, url: location.href, coords, snippet };
        }
      }
      const googleBtn = document.querySelector('[data-auth-provider="google"], [data-provider="google"], button[value="google"]') ||
        [...document.querySelectorAll('button, a')].filter(visLoose).find(el =>
          GOOGLE_BTN_RE.test(clean(el.innerText || el.getAttribute('aria-label') || ''))
        );
      if (googleBtn && visLoose(googleBtn)) {
        const coords = coordsOf(googleBtn);
        if (!cfg.preferTrusted || !coords) clickLikeHuman(googleBtn, true);
        return { state: 'clicked_google', host, url: location.href, href: googleBtn.href || '', coords, snippet };
      }
      const consentBtn = [...document.querySelectorAll('button[type="submit"], button')].filter(visLoose).find(b =>
        !b.disabled && /^(continue|allow|accept|agree|继续|允许|同意)$/i.test(clean(b.innerText))
      );
      if (consentBtn && !document.querySelector('input[type="email"], input[name="email"], input[type="password"]')) {
        const coords = coordsOf(consentBtn);
        if (!cfg.preferTrusted || !coords) clickLikeHuman(consentBtn, true);
        return { state: 'auth_consent', host, url: location.href, coords, snippet };
      }
      return { state: 'auth_wait', host, url: location.href, snippet };
    }

    if (host.includes('chatgpt.com')) {
      if (path.startsWith('/auth/')) {
        return { state: 'auth_redirect', host, url: location.href, snippet };
      }
      if (/account_deactivated|已被删除或停用|account has been deactivated/i.test(text)) {
        return { state: 'deactivated', host, url: location.href, reason: '不能用（ChatGPT 账户已被停用或删除）', snippet };
      }
      const ob1 = await tryOnboarding();
      if (ob1) return { state: 'onboarding', host, url: location.href, coords: ob1.coords || null, targetKey: ob1.targetKey || 'onboarding', snippet };

      // Priority 1: Open dialogs ("登录会话已过期 · 请重新登录以继续" or Google SSO login modal)
      const openDialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [data-mobile-auth-dialog]')].filter(visLoose);
      for (const dlg of openDialogs) {
        const dText = clean(dlg.innerText || '');
        const googleInDlg = dlg.querySelector('[data-auth-provider="google"], [data-provider="google"]') ||
          [...dlg.querySelectorAll('a, button')].filter(visLoose).find(el =>
            GOOGLE_BTN_RE.test(clean(el.innerText || el.getAttribute('aria-label') || ''))
          );
        if (googleInDlg && visLoose(googleInDlg)) {
          const href = googleInDlg.getAttribute('href') || googleInDlg.href || '';
          const coords = coordsOf(googleInDlg);
          if (!cfg.preferTrusted || !coords) clickLikeHuman(googleInDlg, true);
          return { state: 'clicked_google', host, url: location.href, href, coords, snippet };
        }
        if (/登录会话已过期|会话已过期|session has expired|log in again|请重新登录/i.test(dText)) {
          const expBtn = [...dlg.querySelectorAll('button, a')].filter(visLoose).find(el =>
            /^(log\s*in|sign\s*in|continue|登录|登入|重新登录|继续)$/i.test(clean(el.innerText))
          ) || [...dlg.querySelectorAll('button')].filter(visLoose)[0];
          if (expBtn) {
            const coords = coordsOf(expBtn);
            if (!cfg.preferTrusted || !coords) clickLikeHuman(expBtn, true);
            return { state: 'clicked_expired_login', host, url: location.href, coords, snippet: dText.slice(0, 100) };
          }
        }
      }

      // Priority 2: Authoritative container-isolated session check via content.fetch('/api/auth/session')
      let sessionUser = null;
      let sessionCheckedOk = false;
      try {
        const pFetch = (typeof content !== 'undefined' && content && typeof content.fetch === 'function')
          ? content.fetch.bind(content)
          : window.fetch.bind(window);
        const sr = await pFetch('/api/auth/session', { credentials: 'include' });
        if (sr.ok) {
          sessionCheckedOk = true;
          const txt = await sr.text().catch(() => '');
          const sj = txt ? JSON.parse(txt) : null;
          if (sj && sj.user && (sj.user.email || sj.user.id)) sessionUser = sj.user;
        }
      } catch (_) {}

      const hasLoginBtnNow = !!(
        document.querySelector('button[data-login-button], button[data-mobile-auth-entry-action="login"], button[data-testid="login-button"], button[data-testid="mobile-login-button"]') ||
        [...document.querySelectorAll('button, a')].filter(visLoose).some(el => /^(log\s*in|sign\s*in|登录|登入|免费注册|sign\s*up)$/i.test(clean(el.innerText)))
      );
      const hasProfileDom = !!(
        document.querySelector('[data-testid="accounts-profile-button"], [data-testid="profile-button"]') ||
        (/资料库|Library|免费版|Plus|Pro|Team/i.test(text) && /新聊天|New chat/i.test(text) && !/获取为你量身定制的回复|Log in or sign up|登录会话已过期/i.test(text))
      );

      if (sessionUser || (!sessionCheckedOk && !hasLoginBtnNow && hasProfileDom)) {
        const modalBtn = [...document.querySelectorAll('[role="dialog"] button, dialog[open] button')].filter(vis).find(b =>
          /okay|let's go|got it|continue|close|知道了|开始|继续|关闭/i.test(clean(b.innerText))
        );
        if (modalBtn) {
          const coords = coordsOf(modalBtn);
          if (cfg.preferTrusted && coords) {
            return { state: 'dismiss_modal', host, url: location.href, coords, snippet };
          }
          clickLikeHuman(modalBtn, true);
        }
        return { state: 'logged_in', host, url: location.href, email: sessionUser?.email || '', snippet };
      }

      // Priority 3: Any Google SSO button anywhere on page (including Radix portals outside [role="dialog"])
      const googleOnPage = document.querySelector('[data-auth-provider="google"], [data-provider="google"]') ||
        [...document.querySelectorAll('button, a')].filter(visLoose).find(el =>
          GOOGLE_BTN_RE.test(clean(el.innerText || el.getAttribute('aria-label') || ''))
        );
      if (googleOnPage && visLoose(googleOnPage)) {
        const href = googleOnPage.getAttribute('href') || googleOnPage.href || '';
        const coords = coordsOf(googleOnPage);
        if (!cfg.preferTrusted || !coords) clickLikeHuman(googleOnPage, true);
        return { state: 'clicked_google', host, url: location.href, href, coords, snippet };
      }

      // Priority 4: Click uncovered visible [登录] button (avoiding Google One Tap iframe overlay if present)
      const loginCandidates = [
        ...document.querySelectorAll('[role="dialog"] button, dialog[open] button'),
        ...document.querySelectorAll('button[data-login-button], button[data-testid="login-button"], button[data-mobile-auth-entry-action="login"], button[data-testid="mobile-login-button"]'),
        ...[...document.querySelectorAll('button, a')].filter(el => /^(log\s*in|sign\s*in|登录|登入)$/i.test(clean(el.innerText)))
      ].filter(el => /^(log\s*in|sign\s*in|登录|登入)$/i.test(clean(el.innerText || el.getAttribute('aria-label') || '')) || el.hasAttribute('data-login-button'));

      const loginBtn = loginCandidates.find(isUncovered)
        || loginCandidates.find(vis)
        || loginCandidates.find(visLoose);
      if (loginBtn) {
        const coords = coordsOf(loginBtn);
        if (!cfg.preferTrusted || !coords) clickLikeHuman(loginBtn, true);
        return { state: 'clicked_login', host, url: location.href, coords, snippet };
      }
      return { state: 'need_login_nav', host, url: location.href, snippet };
    }

    return { state: 'unknown', host, url: location.href, snippet };
  }

  function makeProbeCode(opts = {}) {
    return `(${probeGptLoginInTab.toString()})(${JSON.stringify(opts)})`;
  }

  async function withGptTabActiveGuard(api, tabId, fn) {
    if (tabId == null) return await fn();
    const g = root.BAMTabActiveGuard;
    if (g && typeof g.withTabActiveGuard === 'function') {
      return await g.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
    }
    if (root.BAMFlowLogin?.withTabActiveGuard) {
      return await root.BAMFlowLogin.withTabActiveGuard(api, tabId, fn);
    }
    let held = false;
    let renewTimer = null;
    try {
      if (root.BAMFlowLogin?.setTabActiveState) {
        held = !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, true, 180000));
        if (held) {
          renewTimer = setInterval(() => {
            root.BAMFlowLogin?.setTabActiveState?.(api, tabId, true, 180000).catch(() => {});
          }, 60000);
          if (renewTimer && typeof renewTimer.unref === 'function') renewTimer.unref();
        }
      }
      return await fn();
    } finally {
      if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
      if (held && root.BAMFlowLogin?.setTabActiveState) {
        held = false;
        await root.BAMFlowLogin.setTabActiveState(api, tabId, false, 0).catch(() => {});
      }
    }
  }

  async function runGptLogin(api, tabId, creds = {}, onStatus = () => {}, opts = {}) {
    const email = String(creds.email || '').trim();
    const defaultName = (email.split('@')[0] || 'Alex').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'Alex';
    const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : () => false;
    let tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return { ok: false, reason: '标签页不存在' };

    await lockLocaleCookies(api, tab.cookieStoreId);
    return await withGptTabActiveGuard(api, tabId, async () => {
      const url0 = String(tab.url || '');
      if (!/^https:\/\/(chatgpt\.com|auth\.openai\.com|accounts\.google\.com)/i.test(url0)) {
        await api.tabs.update(tabId, { url: CHATGPT_HOME });
        await sleep(1500);
      }

      let deadline = Date.now() + 120000;
      const maxManualDeadline = Date.now() + 300000;
      let manualShown = false;
      let googleTriedAt = 0;
      let needNavCount = 0;
      let clickedLoginCount = 0;
      let clickedGoogleCount = 0;
      let authRedirectCount = 0;
      let authErrorCount = 0;
      let lastState = 'init';
      let lastUrl = url0;
      let lastSnippet = '';
      let lastErr = '';

      let forceDomFallbackOnce = false;
      let lastTrustedClickSig = '';
      const runTrustedOrDomFallback = async (coords, sig = '') => {
        if (!coords || !root.BAMFlowLogin?.trustedClick) {
          forceDomFallbackOnce = true;
          return false;
        }
        const tc = await root.BAMFlowLogin.trustedClick(api, tabId, coords).catch(() => ({ ok: false }));
        if (!tc?.ok) {
          forceDomFallbackOnce = true;
          lastTrustedClickSig = '';
        } else {
          lastTrustedClickSig = sig;
        }
        return !!tc?.ok;
      };

      while (Date.now() < deadline) {
        if (shouldStop()) return { ok: false, stopped: true, reason: '已手动停止' };
        tab = await api.tabs.get(tabId).catch(() => null);
        if (!tab) return { ok: false, reason: '标签页已关闭' };
        lastUrl = String(tab.url || lastUrl);
        if (tab.status !== 'complete') {
          await sleep(600);
          continue;
        }

        const useDomThisPass = forceDomFallbackOnce;
        const canTrusted = !!root.BAMFlowLogin?.trustedClick && !useDomThisPass;
        forceDomFallbackOnce = false;
        let res = null;
        try {
          const out = await api.tabs.executeScript(tabId, { code: makeProbeCode({ defaultName, preferTrusted: canTrusted }) });
          res = out?.[0] || null;
          lastErr = '';
        } catch (e) {
          lastErr = String(e && e.message || e).slice(0, 120);
          onStatus(`等待页面加载（${lastUrl.replace(/^https?:\/\//, '').slice(0, 36)}）`);
          await sleep(900);
          continue;
        }
        if (!res) {
          await sleep(800);
          continue;
        }
        lastState = res.state || 'unknown';
        lastUrl = res.url || lastUrl;
        lastSnippet = res.snippet || '';

        const curSig = `${res.state || ''}|${res.url || ''}|${res.targetKey || ''}`;
        // Double-insurance: if previous trustedClick left the tab stuck on the exact same state/button (only focused), trigger DOM click on next pass
        if (!useDomThisPass && lastTrustedClickSig && lastTrustedClickSig === curSig && ['onboarding', 'auth_consent', 'clicked_login', 'clicked_expired_login', 'dismiss_modal'].includes(res.state)) {
          lastTrustedClickSig = '';
          const fbOut = await api.tabs.executeScript(tabId, { code: makeProbeCode({ defaultName, preferTrusted: false }) }).catch(() => null);
          if (fbOut?.[0]) res = fbOut[0];
          await sleep(900);
          continue;
        }

        if (res.state === 'logged_in') {
          if (manualShown && root.BAMFlowLogin?.clearManualVerification) {
            await root.BAMFlowLogin.clearManualVerification(api, tabId);
          }
          onStatus(`ChatGPT 登录成功${res.email ? `（${res.email}）` : ''}`);
          return { ok: true, url: res.url, email: res.email || '' };
        }

        if (res.state === 'deactivated') {
          if (manualShown && root.BAMFlowLogin?.clearManualVerification) {
            await root.BAMFlowLogin.clearManualVerification(api, tabId);
          }
          const reason = res.reason || '不能用（ChatGPT 账户已被停用或删除）';
          onStatus(reason);
          return { ok: false, unusable: true, reason };
        }

        if (res.state === 'dismiss_modal') {
          if (!useDomThisPass) await runTrustedOrDomFallback(res.coords, curSig);
          onStatus('已关闭 ChatGPT 欢迎弹窗');
          await sleep(900);
          continue;
        }

        if (res.state === 'auth_error') {
          if (res.coords) await runTrustedOrDomFallback(res.coords);
          authErrorCount++;
          onStatus(`OpenAI 验证页异常，自动重试（${authErrorCount}/3）`);
          if (authErrorCount >= 3) {
            return { ok: false, reason: `OpenAI 登录页返回错误（${(res.snippet || '').slice(0, 80)}）` };
          }
          if (authErrorCount === 2) {
            await api.tabs.update(tabId, { url: DIRECT_GOOGLE_URL }).catch(() => {});
          }
          await sleep(2200);
          continue;
        }

        if (res.state === 'cloudflare' || res.state === 'phone_sms') {
          const reason = res.state === 'cloudflare'
            ? '触发 Cloudflare 人机验证，请手动勾选（完成后自动继续）'
            : '触发手机短信验证，请手动处理（完成后自动继续）';
          manualShown = true;
          if (root.BAMFlowLogin?.showManualVerification) {
            await root.BAMFlowLogin.showManualVerification(api, tabId, { label: reason });
          }
          onStatus(reason);
          if (Date.now() < maxManualDeadline) {
            deadline = Math.max(deadline, Math.min(maxManualDeadline, Date.now() + 30000));
            await sleep(2000);
            continue;
          }
          return { ok: false, attention: true, reason };
        }
        if (manualShown) {
          manualShown = false;
          if (root.BAMFlowLogin?.clearManualVerification) {
            await root.BAMFlowLogin.clearManualVerification(api, tabId);
          }
        }

        if (res.state === 'auth_redirect') {
          authRedirectCount++;
          onStatus('正在跳转 OpenAI / Google 授权页…');
          if (authRedirectCount >= 8) {
            authRedirectCount = 0;
            onStatus('授权跳转滞留，返回首页重试点击登录');
            await api.tabs.update(tabId, { url: CHATGPT_HOME }).catch(() => {});
            await sleep(2200);
          } else {
            await sleep(1200);
          }
          continue;
        }
        authRedirectCount = 0;

        if (res.state === 'clicked_login' || res.state === 'clicked_expired_login') {
          needNavCount = 0;
          if (!useDomThisPass && res.coords) await runTrustedOrDomFallback(res.coords, curSig);
          clickedLoginCount++;
          onStatus(res.state === 'clicked_expired_login' ? '检测到会话过期弹窗，已点击重新登录' : '已点击 ChatGPT 登录按钮，等待登录弹窗');
          if (clickedLoginCount >= 4) {
            clickedLoginCount = 0;
            onStatus('直达 ChatGPT Google 授权入口');
            await api.tabs.update(tabId, { url: DIRECT_GOOGLE_URL }).catch(() => {});
            await sleep(2200);
          } else {
            await sleep(1400);
          }
          continue;
        }
        clickedLoginCount = 0;

        if (res.state === 'need_login_nav') {
          needNavCount++;
          if (needNavCount >= 3) {
            needNavCount = 0;
            onStatus('直达 ChatGPT Google 登录入口');
            await api.tabs.update(tabId, { url: DIRECT_GOOGLE_URL }).catch(() => {});
            await sleep(2500);
          } else {
            await sleep(1000);
          }
          continue;
        }

        if (res.state === 'clicked_google') {
          needNavCount = 0;
          if (res.coords) await runTrustedOrDomFallback(res.coords);
          clickedGoogleCount++;
          onStatus('已点击 Continue with Google，等待 Google 账号授权');
          if (clickedGoogleCount >= 3 && res.href && /^https:\/\//i.test(res.href)) {
            clickedGoogleCount = 0;
            await api.tabs.update(tabId, { url: res.href }).catch(() => {});
            await sleep(2200);
          } else {
            await sleep(1800);
          }
          continue;
        }

        if (res.state === 'auth_consent') {
          if (!useDomThisPass && res.coords) await runTrustedOrDomFallback(res.coords, curSig);
          onStatus('已确认 OpenAI 授权继续');
          await sleep(1500);
          continue;
        }

        if (res.state === 'onboarding') {
          if (!useDomThisPass && res.coords) await runTrustedOrDomFallback(res.coords, curSig);
          onStatus(res.targetKey === 'dialog_confirm' ? '正在确认出生日期弹窗' : '正在自动填写首次建号资料');
          await sleep(1500);
          continue;
        }

        if (res.state === 'google_auth') {
          if (!root.BAMFlowLogin?.runFlowLogin) {
            return { ok: false, attention: true, reason: 'Google 登录助手未加载，需人工完成 Google 授权' };
          }
          if (googleTriedAt && Date.now() - googleTriedAt < 8000) {
            await sleep(1200);
            continue;
          }
          googleTriedAt = Date.now();
          onStatus('进入 Google 授权，复用 Google 自动登录');
          const gRes = await root.BAMFlowLogin.runFlowLogin(
            api,
            tabId,
            creds,
            msg => onStatus(msg),
            {
              allowNoCreds: true,
              leaseHeld: true,
              fallbackHomeUrl: DIRECT_GOOGLE_URL,
              doneWhen: u => /^https:\/\/(chatgpt\.com|auth\.openai\.com)/i.test(String(u || ''))
            }
          ).catch(e => ({ ok: false, error: String(e && e.message || e) }));
          if (!gRes?.ok) {
            const reason = gRes?.unusable || gRes?.manual || gRes?.error || gRes?.reason || 'Google 授权登录失败';
            if (gRes?.unusable) {
              return { ok: false, unusable: true, reason };
            }
            if (gRes?.manual || gRes?.attention || gRes?.needsHuman) {
              if (root.BAMFlowLogin?.showManualVerification) {
                await root.BAMFlowLogin.showManualVerification(api, tabId, { label: reason });
              }
              return { ok: false, attention: true, reason };
            }
            return { ok: false, reason };
          }
          await sleep(1500);
          continue;
        }

        onStatus(`等待页面状态 ${lastState}（${lastUrl.replace(/^https?:\/\//, '').slice(0, 42)}）`);
        await sleep(1200);
      }

      const shortUrl = lastUrl.replace(/^https?:\/\//, '').slice(0, 60);
      const detail = lastErr || lastSnippet.slice(0, 60);
      return { ok: false, reason: `ChatGPT 登录超时（120 秒）[${lastState} | ${shortUrl}${detail ? ' | ' + detail : ''}]` };
    });
  }

  root.BAMGptLogin = { runGptLogin, probeGptLoginInTab, makeProbeCode };
})(typeof globalThis === 'object' ? globalThis : this);
