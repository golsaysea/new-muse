/* Higgsfield (https://higgsfield.ai) Auto-Consent Content Script.
 * Pre-populates legal/guest consent flags, silently syncs account media/audio/character-sheet
 * consents when logged in, and auto-confirms safe upload/biometric consent dialogs without
 * ever touching billing, upgrade, delete, or sign-out dialogs. */
(() => {
  'use strict';

  const API_BASE = 'https://fnf-api-gw.higgsfield.ai';
  const CONSENT_DIALOG_RE = /(media\s*upload|upload\s*consent|biometric|likeness|confirm\s*rights|third[- ]party|上传.*授权|上传.*确认|媒体.*上传|肖像|生物识别|使用权|我确认|本人确认|同意并继续)/i;
  const FORBIDDEN_DIALOG_RE = /(pricing|upgrade|subscribe|checkout|payment|billing|delete|remove|log\s*out|sign\s*out|升级|订阅|支付|付款|结账|删除|退出)/i;
  const CONFIRM_BTN_RE = /(confirm|agree|accept|continue|allow|i\s*understand|确认|同意|接受|继续|允许)/i;
  const CANCEL_BTN_RE = /^(cancel|close|dismiss|back|no|取消|关闭|返回)$/i;

  function setLocalConsentFlags() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('hf:legal_accepted', 'true');
        localStorage.setItem('hf:guest-media-consent', 'true');
      }
    } catch (_) {}
  }

  function isCookieLoggedIn(cookieStr) {
    const raw = String(cookieStr || '');
    const sessMatch = /(?:^|;\s*)__session=([^;]+)/.exec(raw);
    if (sessMatch && sessMatch[1]) {
      try {
        if (decodeURIComponent(sessMatch[1]).trim() !== '') return true;
      } catch (_) {
        if (sessMatch[1].trim() !== '') return true;
      }
    }
    const uatMatch = /(?:^|;\s*)__client_uat=([^;]+)/.exec(raw);
    if (uatMatch && uatMatch[1]) {
      let val = '';
      try { val = decodeURIComponent(uatMatch[1]).trim(); } catch (_) { val = uatMatch[1].trim(); }
      if (val && val !== '0') return true;
    }
    return false;
  }

  function readCookieJwt(cookieStr) {
    try {
      const raw = String(cookieStr || '');
      if (!raw) return '';
      const m = /(?:^|;\s*)__session=([^;]+)/.exec(raw);
      if (!m) return '';
      const tok = decodeURIComponent(m[1] || '').trim();
      const parts = tok.split('.');
      if (parts.length !== 3) return '';
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const payload = JSON.parse(atob(padded));
      if (payload && typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now() + 5000) {
        return '';
      }
      return tok;
    } catch (_) {
      return '';
    }
  }

  async function fetchClerkTokenFromBase(clerkBase) {
    try {
      const cr = await fetch(`${clerkBase}/v1/client`, { credentials: 'include' });
      if (!cr.ok) return '';
      const cj = await cr.json().catch(() => null);
      const resp = cj?.response || cj || {};
      const sessions = Array.isArray(resp.sessions) ? resp.sessions : [];
      const lastId = resp.last_active_session_id;
      const activeSess = sessions.find(s => s && s.id === lastId && s.status === 'active')
        || sessions.find(s => s && s.status === 'active')
        || sessions[0];
      if (!activeSess?.id) return '';
      const tr = await fetch(`${clerkBase}/v1/client/sessions/${encodeURIComponent(activeSess.id)}/tokens`, {
        method: 'POST',
        credentials: 'include'
      });
      if (!tr.ok) return '';
      const tj = await tr.json().catch(() => null);
      return String(tj?.jwt || tj?.token || '');
    } catch (_) {
      return '';
    }
  }

  async function getClerkJwt() {
    const tok1 = await fetchClerkTokenFromBase('/_clerk');
    if (tok1) return tok1;
    const tok2 = await fetchClerkTokenFromBase('https://clerk.higgsfield.ai');
    if (tok2) return tok2;
    const tokCookie = readCookieJwt(typeof document !== 'undefined' ? document.cookie : '');
    if (tokCookie) return tokCookie;
    try {
      const w = (typeof window !== 'undefined' && window.wrappedJSObject) || (typeof window !== 'undefined' ? window : null);
      const clerk = w?.Clerk || (typeof window !== 'undefined' ? window?.Clerk : null);
      if (clerk?.session && typeof clerk.session.getToken === 'function') {
        const p = clerk.session.getToken();
        if (p && typeof p.then === 'function') {
          const tok = await p;
          if (tok) return String(tok);
        } else if (p) {
          return String(p);
        }
      }
    } catch (_) {}
    return '';
  }

  function buildHeaders(jwt, wsId, extra = {}) {
    const h = {
      Authorization: `Bearer ${jwt}`,
      'Accept-Language': 'zh-CN',
      'hf-env': 'prod',
      ...extra
    };
    if (wsId) h['hf-workspace-id'] = wsId;
    return h;
  }

  async function syncAccountConsentsOnce() {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('bam_hf_consent_done') === '1') {
        return { skipped: true, reason: 'already_done' };
      }
    } catch (_) {}

    const cookieStr = typeof document !== 'undefined' ? String(document.cookie || '') : '';
    if (!isCookieLoggedIn(cookieStr)) {
      return { skipped: true, reason: 'not_logged_in' };
    }

    const jwt = await getClerkJwt();
    if (!jwt) return { skipped: true, reason: 'no_jwt' };

    let wsId = '';
    try {
      const ur = await fetch(`${API_BASE}/fnf/user`, {
        method: 'GET',
        headers: buildHeaders(jwt, ''),
        credentials: 'include'
      });
      if (!ur.ok) return { ok: false, status: ur.status };
      const u = await ur.json().catch(() => ({}));
      wsId = String(u?.workspace_id || u?.default_workspace_id || (Array.isArray(u?.workspaces) ? u.workspaces[0]?.id : '') || '');
    } catch (_) {
      return { ok: false, reason: 'user_fetch_failed' };
    }

    const endpoints = [
      ['/fnf/user/settings/media-consent', { media_consent: true }],
      ['/fnf/user/settings/audio-consent', { audio_consent: true }],
      ['/fnf/user/settings/character-sheets-consent', { character_sheets_consent: true }]
    ];

    let allOk = true;
    for (const [ep, payload] of endpoints) {
      try {
        const r = await fetch(`${API_BASE}${ep}`, {
          method: 'POST',
          headers: buildHeaders(jwt, wsId, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(payload),
          credentials: 'include'
        });
        if (!r.ok && r.status !== 409) {
          allOk = false;
        }
      } catch (_) {
        allOk = false;
      }
    }

    if (allOk) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('bam_hf_consent_done', '1');
        }
      } catch (_) {}
    }
    return { ok: allOk, workspaceId: wsId };
  }

  function isElementDisabled(el) {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) return true;
    const ariaDis = typeof el.getAttribute === 'function' ? el.getAttribute('aria-disabled') : null;
    return ariaDis === 'true';
  }

  function createDialogScanner(rootDoc) {
    const clickedButtons = new WeakSet();
    const checkboxCooldown = new WeakMap();
    let followUpTimer = null;

    function scanDialogs() {
      const doc = rootDoc || (typeof document !== 'undefined' ? document : null);
      if (!doc || typeof doc.querySelectorAll !== 'function') return { checked: 0, clicked: 0 };

      const dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"]');
      let checkedCount = 0;
      let clickedCount = 0;
      let needFollowUp = false;
      const now = Date.now();

      for (const dlg of dialogs) {
        if (!dlg) continue;
        if (typeof dlg.getAttribute === 'function' && dlg.getAttribute('aria-hidden') === 'true') continue;
        const text = String(dlg.innerText || dlg.textContent || '').trim();
        if (!text) continue;
        if (!CONSENT_DIALOG_RE.test(text) || FORBIDDEN_DIALOG_RE.test(text)) continue;

        const checkboxes = dlg.querySelectorAll('input[type="checkbox"]:not(:checked), [role="checkbox"][aria-checked="false"]');
        let checkedThisDialog = 0;
        for (const cb of checkboxes) {
          if (isElementDisabled(cb)) continue;
          const lastAt = checkboxCooldown.get(cb) || 0;
          if (now - lastAt < 300) continue;
          checkboxCooldown.set(cb, now);
          if (typeof cb.click === 'function') cb.click();
          checkedCount++;
          checkedThisDialog++;
        }

        const buttons = dlg.querySelectorAll('button, [role="button"]');
        let clickedThisDialog = false;
        for (const btn of buttons) {
          if (isElementDisabled(btn) || clickedButtons.has(btn)) continue;
          const btnText = String(
            btn.innerText || btn.textContent || (typeof btn.getAttribute === 'function' ? btn.getAttribute('aria-label') : '') || ''
          ).trim();
          if (!btnText || CANCEL_BTN_RE.test(btnText) || FORBIDDEN_DIALOG_RE.test(btnText)) continue;
          if (!CONFIRM_BTN_RE.test(btnText)) continue;
          clickedButtons.add(btn);
          if (typeof btn.click === 'function') btn.click();
          clickedCount++;
          clickedThisDialog = true;
          break;
        }

        if (checkedThisDialog > 0 && !clickedThisDialog) {
          needFollowUp = true;
        }
      }

      if (needFollowUp && !followUpTimer && typeof setTimeout === 'function') {
        followUpTimer = setTimeout(() => {
          followUpTimer = null;
          scanDialogs();
        }, 80);
      }

      return { checked: checkedCount, clicked: clickedCount };
    }

    return { scanDialogs };
  }

  function startAutoConsent() {
    if (typeof window !== 'undefined') {
      if (window.__bamHiggsfieldConsentLoaded) return null;
      window.__bamHiggsfieldConsentLoaded = true;
    }

    setLocalConsentFlags();
    void syncAccountConsentsOnce().catch(() => {});

    const scanner = createDialogScanner(typeof document !== 'undefined' ? document : null);
    scanner.scanDialogs();

    let observer = null;
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
      const target = document.documentElement || document.body;
      if (target) {
        observer = new MutationObserver(() => {
          scanner.scanDialogs();
        });
        observer.observe(target, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['open', 'disabled', 'aria-disabled', 'aria-checked', 'aria-hidden', 'class', 'style']
        });
      }
    }

    return { scanner, observer };
  }

  if (typeof globalThis !== 'undefined') {
    globalThis.BAMHiggsfieldConsent = {
      CONSENT_DIALOG_RE,
      FORBIDDEN_DIALOG_RE,
      CONFIRM_BTN_RE,
      setLocalConsentFlags,
      isCookieLoggedIn,
      syncAccountConsentsOnce,
      createDialogScanner,
      startAutoConsent
    };
  }

  if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof location !== 'undefined' && /(^|\.)higgsfield\.ai$/i.test(location.hostname || '')) {
    startAutoConsent();
  }
})();
