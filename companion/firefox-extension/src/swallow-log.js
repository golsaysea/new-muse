/* Silent-catch diagnostic ring buffer with secret redaction & 60s per-scope deduplication.
 * Loaded in background.scripts right after boot-guard.js; never throws. */
(function (root) {
  'use strict';

  const MAX_ENTRIES = 300;
  const DEDUP_WINDOW_MS = 60 * 1000;
  const MAX_SCOPE_TRACK = 1000;

  const buffer = [];
  const lastByScope = new Map();

  function shannonEntropy(str) {
    const len = str.length;
    if (!len) return 0;
    const freq = Object.create(null);
    for (let i = 0; i < len; i++) {
      const ch = str[i];
      freq[ch] = (freq[ch] || 0) + 1;
    }
    let ent = 0;
    const keys = Object.keys(freq);
    for (let i = 0; i < keys.length; i++) {
      const p = freq[keys[i]] / len;
      ent -= p * Math.log2(p);
    }
    return ent;
  }

  function isHighEntropyToken(tok) {
    if (!tok || tok.length < 32 || tok === '[REDACTED]') return false;
    const hasLower = /[a-z]/.test(tok);
    const hasUpper = /[A-Z]/.test(tok);
    const hasDigit = /[0-9]/.test(tok);
    const hasSym = /[+/=_-]/.test(tok);
    const classes = (hasLower ? 1 : 0) + (hasUpper ? 1 : 0) + (hasDigit ? 1 : 0) + (hasSym ? 1 : 0);
    if (classes < 2) return false;
    if (!hasDigit && !(hasLower && hasUpper && hasSym)) return false;
    return shannonEntropy(tok) >= 3.2;
  }

  function redact(text) {
    try {
      if (text == null) return '';
      let s = String(text);
      if (!s) return '';
      // 1. Bearer tokens
      s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
      // 2. Key-value credentials: apiKey/token/authorization/cookie/password/secret=...
      s = s.replace(
        /((?:[a-z0-9_-]*?(?:api[_-]?key|token|authorization|cookie|password|passwd|secret))\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;'"&]+)/gi,
        '$1[REDACTED]'
      );
      // 3. >= 32-char high-entropy continuous credential strings
      s = s.replace(/[A-Za-z0-9_.+/=-]{32,}/g, (match) => (isHighEntropyToken(match) ? '[REDACTED]' : match));
      return s;
    } catch (_) {
      return '';
    }
  }

  function extractErrMessage(err) {
    try {
      if (err == null) return '';
      if (typeof err === 'string') return err;
      if (typeof err === 'object') {
        const msg = err.message || err.reason?.message || '';
        const name = err.name && err.name !== 'Error' ? `${err.name}: ` : '';
        if (msg) return `${name}${msg}`;
      }
      return String(err);
    } catch (_) {
      return '[unstringifiable error]';
    }
  }

  function pruneOldScopes(now) {
    if (lastByScope.size <= MAX_SCOPE_TRACK) return;
    for (const [k, entry] of lastByScope.entries()) {
      if (now - entry.ts >= DEDUP_WINDOW_MS) {
        lastByScope.delete(k);
      }
    }
  }

  function swallow(scope, err) {
    try {
      const now = Date.now();
      const normScope = redact(String(scope || 'unknown')).slice(0, 120) || 'unknown';
      const msg = redact(extractErrMessage(err)).slice(0, 500);
      const prev = lastByScope.get(normScope);
      if (prev && (now - prev.ts) < DEDUP_WINDOW_MS) {
        prev.suppressed = (prev.suppressed || 0) + 1;
        prev.lastTs = now;
        return prev;
      }
      pruneOldScopes(now);
      const entry = {
        scope: normScope,
        message: msg,
        ts: now,
        lastTs: now,
        suppressed: 0
      };
      buffer.push(entry);
      if (buffer.length > MAX_ENTRIES) {
        buffer.splice(0, buffer.length - MAX_ENTRIES);
      }
      lastByScope.set(normScope, entry);
      return entry;
    } catch (_) {
      return null;
    }
  }

  function getRecent(limit) {
    try {
      const list = (typeof limit === 'number' && limit > 0)
        ? buffer.slice(-Math.floor(limit))
        : buffer.slice();
      return list.map(e => ({ ...e }));
    } catch (_) {
      return [];
    }
  }

  function clear() {
    try {
      buffer.length = 0;
      lastByScope.clear();
    } catch (_) {}
  }

  const api = { swallow, getRecent, clear, redact };
  try {
    root.__bamSwallow = swallow;
    root.BAMSwallow = api;
  } catch (_) {}

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
})(typeof globalThis === 'object' ? globalThis : this);
