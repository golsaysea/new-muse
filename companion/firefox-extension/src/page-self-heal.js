/* 公共页面防误触与弹窗清道夫库：
 * - 同时支持浏览器内容脚本注入（window.__bamSelfHeal）与 Node CommonJS 导入（module.exports）；
 * - 提供硬黑名单文本拦截（isForbiddenClickText）、受限弹窗白名单清扫（sweepSafePopups）、
 *   以及语义打分兜底定位器（findBySemanticScore，未命中时返回脱敏可见按钮摘要）。 */
(function (root) {
  'use strict';

  const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const CLICKABLE_SELECTOR = 'button, [role="button"], a[href], input[type="button"], input[type="submit"]';

  const FORBIDDEN_EN_RE = /\b(?:upgrade|subscribe|subscription|buy\s+now|checkout|billing|pricing|recharge|top[\s-]?up|sign\s*out|log\s*out|delete\s+(?:my\s+|your\s+)?account)\b/i;
  const FORBIDDEN_ZH_RE = /(?:开通会员|開通會員|升级|升級|充值|支付|退出登录|退出登入|永久删除|永久刪除|注销账号|註銷帳號|删除账号|刪除帳號)/;
  const FORBIDDEN_PRICE_RE = /(?:[$¥€£]\s*\d+|\d+(?:[.,]\d+)?\s*\/\s*(?:(?:mo|month|yr|year)\b|月|年))/i;

  const SAFE_POPUP_PATTERNS = [
    /^(?:ok,?\s*)?got\s+it$/i,
    /^(?:i\s+)?agree$/i,
    /^accept(?:\s+all)?$/i,
    /^ok$/i,
    /^(?:我)?同意$/,
    /^同意する$/,
    /^(?:我)?知道了$/,
    /^裁剪并保存$/,
    /^跳过$/,
    /^[×✕✖]$/
  ];

  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const normLabel = t => clean(t).toLowerCase().replace(/^[\s·•:：\-—|/\\()（）\[\]►▸▶▾▼›»]+|[\s·•:：\-—|/\\()（）\[\]►▸▶▾▼›»]+$/g, '');

  function redactText(t, max = 80) {
    return clean(String(t || '')
      .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer <令牌>')
      .replace(/\b(?:api[_-]?key|token|authorization|cookie|password|secret)\s*[:=]\s*[^\s,;]+/gi, m => m.split(/[:=]/)[0] + '=<脱敏>')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<邮箱>')
      .replace(/https?:\/\/[^\s]+/g, m => {
        try {
          const u = new URL(m);
          return u.hostname + u.pathname.split('/').slice(0, 3).join('/');
        } catch (_) {
          return '<链接>';
        }
      })
      .replace(/[A-Za-z0-9_-]{32,}/g, '<长串>')).slice(0, max);
  }

  function extractElTexts(el) {
    if (!el || typeof el !== 'object') return { raw: '', stripped: '', aria: '', title: '', value: '', combined: '', short: '' };
    const aria = clean(el.getAttribute?.('aria-label') || '');
    const title = clean(el.getAttribute?.('title') || '');
    const value = clean(el.value !== undefined && (el.localName === 'input' || el.tagName === 'INPUT') ? el.value : '');
    const raw = clean(el.textContent || '');
    let stripped = raw;
    try {
      if (typeof el.cloneNode === 'function' && typeof el.querySelectorAll === 'function') {
        const c = el.cloneNode(true);
        if (c && typeof c.querySelectorAll === 'function') {
          for (const ic of c.querySelectorAll('mat-icon, .google-symbols, [class*="symbol"]')) {
            ic.remove?.();
          }
          stripped = clean(c.textContent || '');
        }
      }
    } catch (_) {}
    const short = stripped || aria || raw || title || value;
    const combined = clean([aria, raw, stripped, title, value].filter(Boolean).join(' '));
    return { raw, stripped, aria, title, value, combined, short };
  }

  function isForbiddenClickText(text) {
    const s = (text && typeof text === 'object' && ('textContent' in text || typeof text.getAttribute === 'function'))
      ? extractElTexts(text).combined
      : clean(text);
    if (!s) return false;
    return FORBIDDEN_EN_RE.test(s) || FORBIDDEN_ZH_RE.test(s) || FORBIDDEN_PRICE_RE.test(s);
  }

  function isVisible(el) {
    if (!el || el.isConnected === false) return false;
    if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false;
    try {
      if (typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect();
        if (r && (r.width <= 0 || r.height <= 0)) return false;
      }
    } catch (_) {}
    try {
      if (typeof getComputedStyle === 'function') {
        const st = getComputedStyle(el);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity === '' ? 1 : st.opacity) <= 0)) {
          return false;
        }
      }
    } catch (_) {}
    return true;
  }

  function isDisabled(el) {
    if (!el) return true;
    return !!el.disabled || el.getAttribute?.('aria-disabled') === 'true' || !!el.classList?.contains?.('disabled');
  }

  function qaSafe(selector, scope) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return [];
    try {
      return [...scope.querySelectorAll(selector)];
    } catch (_) {
      return [];
    }
  }

  function matchesSafePopupText(el) {
    const info = extractElTexts(el);
    const probes = [info.stripped, info.raw, info.aria, info.title, info.value].filter(Boolean);
    for (const p of probes) {
      const n = normLabel(p);
      const rawTrim = clean(p);
      if (SAFE_POPUP_PATTERNS.some(re => re.test(rawTrim) || (n && re.test(n)))) {
        return true;
      }
    }
    return false;
  }

  function performClick(el) {
    if (!el) return false;
    const target = el.wrappedJSObject || el;
    if (typeof target.click === 'function') {
      target.click();
      return true;
    }
    if (typeof el.click === 'function') {
      el.click();
      return true;
    }
    return false;
  }

  function sweepSafePopups(rootNode, opts = {}) {
    const doc = rootNode || (typeof document !== 'undefined' ? document : null);
    if (!doc) return { ok: true, count: 0, clicked: [], skipped: [] };

    const dialogs = [];
    const seenDlgs = new Set();
    try {
      if (typeof doc.matches === 'function' && doc.matches(DIALOG_SELECTOR)) {
        seenDlgs.add(doc);
        dialogs.push(doc);
      }
    } catch (_) {}
    for (const d of qaSafe(DIALOG_SELECTOR, doc)) {
      if (!seenDlgs.has(d)) {
        seenDlgs.add(d);
        dialogs.push(d);
      }
    }

    const clicked = [];
    const skipped = [];
    const excludeDialog = typeof opts.excludeDialog === 'function' ? opts.excludeDialog : null;

    for (const dlg of dialogs) {
      if (!isVisible(dlg)) continue;
      if (excludeDialog && excludeDialog(dlg)) continue;

      const btns = qaSafe(CLICKABLE_SELECTOR, dlg).filter(b => isVisible(b) && !isDisabled(b));
      for (const btn of btns) {
        const info = extractElTexts(btn);
        if (isForbiddenClickText(info.combined)) {
          skipped.push({ label: redactText(info.short || info.combined, 40), reason: 'forbidden' });
          continue;
        }
        if (!matchesSafePopupText(btn)) continue;
        try {
          if (performClick(btn)) {
            clicked.push(redactText(info.short || info.combined, 40));
            break;
          }
        } catch (_) {}
      }
    }

    return { ok: true, count: clicked.length, clicked, skipped };
  }

  function toPatternList(v) {
    if (!v) return [];
    return Array.isArray(v) ? v.filter(Boolean) : [v];
  }

  function findBySemanticScore(candidates, spec = {}) {
    const normSpec = (typeof spec === 'string' || spec instanceof RegExp)
      ? { patterns: [spec] }
      : (spec && typeof spec === 'object' ? spec : {});

    let list = [];
    if (Array.isArray(candidates)) {
      list = candidates;
    } else if (candidates && typeof candidates[Symbol.iterator] === 'function') {
      list = [...candidates];
    } else if (normSpec.root) {
      list = qaSafe(CLICKABLE_SELECTOR, normSpec.root);
    }

    const visibleOnly = normSpec.visibleOnly !== false;
    const enabledOnly = normSpec.enabledOnly !== false;
    const allowForbidden = normSpec.allowForbidden === true;
    const minScore = Number.isFinite(Number(normSpec.minScore)) ? Number(normSpec.minScore) : 1;
    const summaryLimit = Math.max(1, Math.min(50, Number(normSpec.summaryLimit) || 20));

    const patterns = [
      ...toPatternList(normSpec.patterns),
      ...toPatternList(normSpec.keywords),
      ...toPatternList(normSpec.include),
      ...toPatternList(normSpec.texts),
      ...toPatternList(normSpec.text)
    ];
    const excludes = [
      ...toPatternList(normSpec.exclude),
      ...toPatternList(normSpec.negative),
      ...toPatternList(normSpec.reject)
    ];
    const roles = toPatternList(normSpec.roles).map(r => String(r).toLowerCase());
    const attrHints = toPatternList(normSpec.attrHints);

    const visibleButtons = [];
    let best = null;

    for (const el of list) {
      if (!el || (visibleOnly && !isVisible(el))) continue;
      const info = extractElTexts(el);
      if (info.short) visibleButtons.push(info.short);
      if (enabledOnly && isDisabled(el)) continue;
      if (!info.combined) continue;
      if (!allowForbidden && isForbiddenClickText(info.combined)) continue;

      const excluded = excludes.some(ex => {
        if (ex instanceof RegExp) return ex.test(info.combined);
        const s = clean(ex).toLowerCase();
        return s ? info.combined.toLowerCase().includes(s) : false;
      });
      if (excluded) continue;

      let score = 0;
      const nRaw = normLabel(info.stripped || info.raw);
      const nAria = normLabel(info.aria);
      const nFull = normLabel(info.combined);
      const lowRaw = clean(info.stripped || info.raw).toLowerCase();
      const lowAria = clean(info.aria).toLowerCase();
      const lowFull = info.combined.toLowerCase();

      for (const pat of patterns) {
        if (pat instanceof RegExp) {
          if ((nRaw && pat.test(nRaw)) || (nAria && pat.test(nAria))) {
            score += (info.short.length <= 24 ? 80 : 50);
          } else if (pat.test(info.combined) || pat.test(nFull)) {
            score += 25;
          }
        } else {
          const s = clean(pat).toLowerCase();
          if (!s) continue;
          if (nRaw === s || nAria === s) {
            score += 100;
          } else if (lowRaw.includes(s) || lowAria.includes(s)) {
            score += Math.max(20, 60 - Math.min(info.short.length, 60) * 0.2);
          } else if (lowFull.includes(s)) {
            score += 30;
          }
        }
      }

      if (score > 0 && roles.length) {
        const elRole = String(el.getAttribute?.('role') || el.localName || '').toLowerCase();
        if (roles.includes(elRole)) score += 15;
      }

      if (score > 0 && attrHints.length) {
        const attrBlob = clean([
          el.getAttribute?.('aria-label') || '',
          el.getAttribute?.('title') || '',
          el.getAttribute?.('data-testid') || '',
          typeof el.className === 'string' ? el.className : '',
          el.id || ''
        ].join(' ')).toLowerCase();
        for (const h of attrHints) {
          if (h instanceof RegExp ? h.test(attrBlob) : attrBlob.includes(clean(h).toLowerCase())) {
            score += 20;
          }
        }
      }

      if (score < minScore) continue;
      const tieScore = score - Math.min(info.short.length, 120) * 0.01;
      if (!best || tieScore > best.tieScore) {
        best = { el, score, tieScore, label: info.short || info.combined };
      }
    }

    if (best) {
      return {
        found: true,
        el: best.el,
        score: Math.round(best.score * 100) / 100,
        label: redactText(best.label, 60),
        summary: []
      };
    }

    const summary = [];
    const seen = new Set();
    for (const rawLbl of visibleButtons) {
      const red = redactText(rawLbl, 40);
      if (red && !seen.has(red)) {
        seen.add(red);
        summary.push(red);
        if (summary.length >= summaryLimit) break;
      }
    }
    return { found: false, el: null, score: 0, summary };
  }

  const api = {
    version: 1,
    DIALOG_SELECTOR,
    FORBIDDEN_EN_RE,
    FORBIDDEN_ZH_RE,
    FORBIDDEN_PRICE_RE,
    redactText,
    isForbiddenClickText,
    sweepSafePopups,
    findBySemanticScore
  };

  root.__bamSelfHeal = api;
  if (typeof window !== 'undefined' && window !== root) {
    window.__bamSelfHeal = api;
  }
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
})(typeof globalThis === 'object' ? globalThis : this);
