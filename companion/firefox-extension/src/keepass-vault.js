/* Background KeePass (.kdbx) Vault Session, Strict 1:1 Container Pairing, Real-Time File Sync & One-Shot Autofill.
 * Strictly isolated from AI / MCP / Cloud endpoints: accessible ONLY to extension UI & internal auto-login. */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'bam_keepass_cfg_v1';
  const IDB_FALLBACK_KEY = 'keepass_kdbx_fallback_bytes';

  function parseContainerNo(cid, explicitNo = '') {
    const exp = String(explicitNo || '').trim();
    if (exp) return exp;
    const m = /^firefox-container-(\d+)$/i.exec(String(cid || '').trim());
    return m ? m[1] : '';
  }

  function emailKey(rawEmail) {
    if (root.BAMModel?.emailKey) return root.BAMModel.emailKey(rawEmail);
    const s = String(rawEmail || '').trim().toLowerCase();
    if (!s || /\s/.test(s)) return '';
    const parts = s.split('@');
    if (parts.length !== 2) return '';
    let [local, domain] = parts;
    if (!local || !domain || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return '';
    if (domain === 'googlemail.com') domain = 'gmail.com';
    const plusIdx = local.indexOf('+');
    if (plusIdx >= 0) local = local.slice(0, plusIdx);
    if (domain === 'gmail.com') local = local.replace(/\./g, '');
    return local ? `${local}@${domain}` : '';
  }

  function normalizeEntryHttpUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) ? s : ('https://' + s);
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) {
        return parsed.href;
      }
    } catch (_) {}
    return '';
  }

  const MULTI_PART_TLDS = new Set([
    'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'me.uk',
    'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
    'com.hk', 'com.tw', 'org.tw', 'idv.tw',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
    'com.au', 'net.au', 'org.au', 'edu.au',
    'co.kr', 'or.kr', 'go.kr',
    'com.br', 'net.br', 'org.br',
    'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
    'com.sg', 'edu.sg', 'gov.sg',
    'com.my', 'net.my', 'org.my',
    'co.id', 'or.id', 'ac.id',
    'com.ph', 'net.ph', 'org.ph',
    'co.th', 'in.th', 'or.th',
    'co.in', 'net.in', 'org.in',
    'com.mx', 'com.tr', 'co.nz', 'co.za', 'com.ar', 'com.co',
    // Multi-tenant hosting public suffixes: isolate each tenant subdomain!
    'workers.dev', 'pages.dev', 'trycloudflare.com', 'github.io', 'gitlab.io',
    'vercel.app', 'netlify.app', 'web.app', 'firebaseapp.com', 'onrender.com',
    'ngrok-free.app', 'ngrok.io', 'fly.dev', 'railway.app'
  ]);

  function getEtldPlusOne(urlStr) {
    if (!urlStr) return '';
    try {
      const parsed = new URL(urlStr);
      const host = String(parsed.hostname || '').toLowerCase().replace(/\.+$/, '');
      if (!host || host === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
        return host;
      }
      const parts = host.split('.').filter(Boolean);
      if (parts.length <= 2) return host;
      const last2 = parts.slice(-2).join('.');
      if (MULTI_PART_TLDS.has(last2)) {
        if (last2 === 'workers.dev' && parts.length >= 4) return parts.slice(-4).join('.');
        return parts.slice(-3).join('.');
      }
      return last2;
    } catch (_) {
      return '';
    }
  }

  const GOOGLE_SSO_ROOTS = new Set(['google.com', 'youtube.com', 'gmail.com', 'googlemail.com', 'labs.google']);
  function isHttpsUrl(urlStr) {
    try {
      const parsed = new URL(String(urlStr || '').trim());
      return parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch (_) {
      return false;
    }
  }
  function isPlainHttpUrl(urlStr) {
    try {
      const parsed = new URL(String(urlStr || '').trim());
      return parsed.protocol === 'http:' && Boolean(parsed.hostname);
    } catch (_) {
      return false;
    }
  }
  function doesUrlsMatchDomain(urlA, urlB) {
    const rA = getEtldPlusOne(urlA);
    const rB = getEtldPlusOne(urlB);
    if (!rA || !rB) return false;
    if (rA === rB) return true;
    if (GOOGLE_SSO_ROOTS.has(rA) && GOOGLE_SSO_ROOTS.has(rB)) return true;
    return false;
  }
  function doesTabMatchEntryUrl(tabUrl, entryUrl) {
    if (!isHttpsUrl(tabUrl)) return false;
    if (!entryUrl) return true;
    if (!isHttpsUrl(entryUrl)) return false;
    return doesUrlsMatchDomain(tabUrl, entryUrl);
  }

  const PLATFORM_ALIAS_MAP = {
    muse: 'muses',
    muse_image: 'muses',
    'muse-image': 'muses',
    muses_image: 'muses',
    'muses-image': 'muses',
    nanobanana: 'flow',
    'nano-banana': 'flow',
    'flow-paid': 'flow_paid',
    chatgpt: 'gpt',
    openai: 'gpt',
    rh: 'runninghub'
  };

  const PLATFORM_ETLD_MAP = {
    flow: ['labs.google'],
    flow_paid: ['labs.google'],
    vids: [],
    colab: [],
    heygen: ['heygen.com', 'heygen.ai'],
    muses: ['muse.ai', 'metaaivm.com'],
    gpt: ['chatgpt.com', 'openai.com'],
    dreamina: ['capcut.com', 'capcutapi.com', 'capcutapi.us'],
    runninghub: ['runninghub.ai', 'runninghub.cn'],
    dola: ['dola.com'],
    higgsfield: ['higgsfield.ai'],
    google: ['google.com', 'gmail.com', 'googlemail.com', 'youtube.com']
  };

  const PLATFORM_HOST_MAP = {
    flow: ['flow.google.com', 'labs.google'],
    flow_paid: ['flow.google.com', 'labs.google'],
    vids: ['vids.google.com'],
    colab: ['colab.research.google.com', 'colab.google'],
    dreamina: ['dreamina.capcut.com']
  };

  function canonicalVaultPlatform(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    const mapped = PLATFORM_ALIAS_MAP[s] || s;
    if (root.BAMPlatformRegistry && typeof root.BAMPlatformRegistry.canonicalPlatform === 'function') {
      const reg = root.BAMPlatformRegistry.canonicalPlatform(mapped);
      if (reg) return PLATFORM_ALIAS_MAP[reg] || reg;
    }
    return mapped;
  }

  function parseEntryPlatforms(rawVal) {
    const s = String(rawVal || '').trim();
    if (!s) return [];
    const seen = new Set();
    const out = [];
    for (const part of s.split(/[,;\s|]+/)) {
      const c = canonicalVaultPlatform(part);
      if (c && !seen.has(c)) {
        seen.add(c);
        out.push(c);
      }
    }
    return out;
  }

  function inferPlatformFromUrl(urlStr) {
    const norm = normalizeEntryHttpUrl(urlStr);
    if (!norm) return '';
    try {
      const host = new URL(norm).hostname.toLowerCase().replace(/\.+$/, '');
      const rootDomain = getEtldPlusOne(norm);
      if (rootDomain === 'labs.google' || host === 'flow.google.com' || host.endsWith('.flow.google.com')) return 'flow';
      if (host === 'vids.google.com' || host.endsWith('.vids.google.com')) return 'vids';
      if (host === 'colab.research.google.com' || host === 'colab.google' || host.endsWith('.colab.google')) return 'colab';
      if (rootDomain === 'heygen.com' || rootDomain === 'heygen.ai') return 'heygen';
      if (rootDomain === 'muse.ai' || rootDomain === 'metaaivm.com') return 'muses';
      if (rootDomain === 'chatgpt.com' || rootDomain === 'openai.com') return 'gpt';
      if (host === 'dreamina.capcut.com' || rootDomain === 'capcut.com' || rootDomain === 'capcutapi.com' || rootDomain === 'capcutapi.us') return 'dreamina';
      if (rootDomain === 'runninghub.ai' || rootDomain === 'runninghub.cn') return 'runninghub';
      if (rootDomain === 'dola.com') return 'dola';
      if (rootDomain === 'higgsfield.ai') return 'higgsfield';
    } catch (_) {}
    return '';
  }

  function parseTargetPlatformOrUrl(targetPlatformOrUrl) {
    const raw = String(targetPlatformOrUrl || '').trim();
    if (!raw) {
      return { hasTarget: false, raw: '', platform: '', url: '', host: '', root: '', knownRoots: [], knownHosts: [] };
    }
    const looksLikeUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) || raw.includes('/') || (raw.includes('.') && !/\s/.test(raw));
    if (looksLikeUrl) {
      const normUrl = normalizeEntryHttpUrl(raw);
      let host = '';
      if (normUrl) {
        try { host = new URL(normUrl).hostname.toLowerCase().replace(/\.+$/, ''); } catch (_) {}
      }
      const rootDomain = normUrl ? getEtldPlusOne(normUrl) : '';
      const inferredPlat = normUrl ? inferPlatformFromUrl(normUrl) : '';
      return {
        hasTarget: Boolean(normUrl || rootDomain || inferredPlat),
        raw,
        platform: inferredPlat,
        url: normUrl,
        host,
        root: rootDomain,
        knownRoots: inferredPlat ? (PLATFORM_ETLD_MAP[inferredPlat] || []) : [],
        knownHosts: inferredPlat ? (PLATFORM_HOST_MAP[inferredPlat] || []) : []
      };
    }
    const platform = canonicalVaultPlatform(raw);
    return {
      hasTarget: Boolean(platform),
      raw,
      platform,
      url: '',
      host: '',
      root: '',
      knownRoots: PLATFORM_ETLD_MAP[platform] || [],
      knownHosts: PLATFORM_HOST_MAP[platform] || []
    };
  }

  function readEntryPlatformFromAst(entryEl, session) {
    if (!entryEl || !Array.isArray(entryEl.children)) return '';
    for (const ch of entryEl.children) {
      if (!ch || ch.type !== 'el' || ch.name !== 'String') continue;
      let key = '';
      let valEl = null;
      for (const sc of (ch.children || [])) {
        if (!sc || sc.type !== 'el') continue;
        if (sc.name === 'Key') key = (sc.children || []).map(t => t.value || '').join('').trim();
        else if (sc.name === 'Value') valEl = sc;
      }
      if (key.toLowerCase() === 'bam_platform' && valEl) {
        if (valEl._secret && session && typeof session.unmaskString === 'function') {
          return String(session.unmaskString(valEl._secret) || '').trim();
        }
        return (valEl.children || []).map(t => t.value || '').join('').trim();
      }
    }
    return '';
  }

  function getEntryScopeKey(entry, platformByUuid = null) {
    const rawPlat = (platformByUuid && platformByUuid.get(entry?.uuid))
      ?? entry?.bamPlatform
      ?? entry?.bam_platform
      ?? '';
    const plats = parseEntryPlatforms(rawPlat);
    if (plats.length > 0) return `plat:${[...plats].sort().join(',')}`;
    const normUrl = normalizeEntryHttpUrl(entry?.url);
    const urlPlat = inferPlatformFromUrl(normUrl);
    if (urlPlat) return `plat:${urlPlat}`;
    const urlRoot = normUrl ? getEtldPlusOne(normUrl) : '';
    if (urlRoot) return `root:${urlRoot}`;
    return 'default';
  }

  function scoreEntryForTarget(entry, platformByUuid, target) {
    if (!entry || !target || !target.hasTarget) return 0;
    const rawPlat = (platformByUuid && platformByUuid.get(entry.uuid))
      ?? entry.bamPlatform
      ?? entry.bam_platform
      ?? '';
    const entryPlatforms = parseEntryPlatforms(rawPlat);
    const entryUrl = normalizeEntryHttpUrl(entry.url);
    let entryHost = '';
    if (entryUrl) {
      try { entryHost = new URL(entryUrl).hostname.toLowerCase().replace(/\.+$/, ''); } catch (_) {}
    }
    const entryRoot = entryUrl ? getEtldPlusOne(entryUrl) : '';
    const entryUrlPlatform = entryUrl ? inferPlatformFromUrl(entryUrl) : '';

    if (entryPlatforms.length > 0) {
      if (target.platform && entryPlatforms.includes(target.platform)) return 100;
      if (!target.platform && target.root && entryRoot && entryRoot === target.root) {
        return (target.host && entryHost === target.host) ? 95 : 80;
      }
      return 0;
    }

    if (!entryUrl) return 0;
    if (target.host && entryHost && entryHost === target.host) {
      if (target.platform && entryUrlPlatform && entryUrlPlatform !== target.platform) return 0;
      return 95;
    }
    if (target.platform) {
      if (entryUrlPlatform) {
        return entryUrlPlatform === target.platform ? 90 : 0;
      }
      if (target.knownHosts.includes(entryHost)) return 90;
      if (target.knownRoots.includes(entryRoot)) return 80;
      return 0;
    }
    if (target.root && entryRoot && entryRoot === target.root) {
      if (entryUrlPlatform && entryRoot === 'google.com') return 0;
      return 80;
    }
    return 0;
  }

  function pickPrimaryEntryForContainer(entriesOnContainer, platformByUuid = null, knownEmail = '') {
    if (!Array.isArray(entriesOnContainer) || !entriesOnContainer.length) return null;
    if (entriesOnContainer.length === 1) return entriesOnContainer[0];
    const knownEk = emailKey(knownEmail);
    const rank = (e, idx) => {
      const rawPlat = (platformByUuid && platformByUuid.get(e.uuid)) ?? e.bamPlatform ?? e.bam_platform ?? '';
      const plats = parseEntryPlatforms(rawPlat);
      const normUrl = normalizeEntryHttpUrl(e.url);
      const urlPlat = inferPlatformFromUrl(normUrl);
      const urlRoot = normUrl ? getEtldPlusOne(normUrl) : '';
      let tier = 3;
      if (plats.length === 0 && (!normUrl || (!urlPlat && GOOGLE_SSO_ROOTS.has(urlRoot)))) {
        tier = 0;
      } else if (plats.includes('flow') || urlPlat === 'flow') {
        tier = 1;
      } else if (plats.length === 0 && !urlPlat) {
        tier = 2;
      }
      const ek = emailKey(e.username);
      const emailMatch = (knownEk && ek && knownEk === ek) ? 0 : 1;
      const hasPass = e.hasPassword ? 0 : 1;
      const hasOtp = e.hasOtp ? 0 : 1;
      return [tier, emailMatch, hasPass, hasOtp, idx];
    };
    let best = entriesOnContainer[0];
    let bestKey = rank(best, 0);
    for (let i = 1; i < entriesOnContainer.length; i++) {
      const k = rank(entriesOnContainer[i], i);
      for (let j = 0; j < k.length; j++) {
        if (k[j] !== bestKey[j]) {
          if (k[j] < bestKey[j]) {
            best = entriesOnContainer[i];
            bestKey = k;
          }
          break;
        }
      }
    }
    return best;
  }

  // Self-contained universal single-button autofill engine (serialized via .toString() into frame & exported for unit tests).
  // NEVER reference outer lexical bindings inside universalFillInFrame!
  function universalFillInFrame(payload, docOverride) {
    const { username = '', password = '', totpCode = '' } = payload || {};
    const doc = docOverride || (typeof document !== 'undefined' ? document : null);
    if (!doc) return { filledUser: false, filledPass: false, filledTotp: false };
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : globalThis);
    const computeStyle = typeof win.getComputedStyle === 'function'
      ? el => win.getComputedStyle(el)
      : (typeof getComputedStyle === 'function' ? el => getComputedStyle(el) : el => el?.style || {});

    const seen = new Set();
    const allInputs = [];
    const pushInput = el => {
      if (el && !seen.has(el)) {
        seen.add(el);
        allInputs.push(el);
      }
    };
    const walkRoot = (node, depth) => {
      if (!node || depth > 5) return;
      let usedQsa = false;
      try {
        if (typeof node.querySelectorAll === 'function') {
          usedQsa = true;
          const direct = node.querySelectorAll('input');
          for (let i = 0; i < direct.length; i++) pushInput(direct[i]);
          if (depth < 5) {
            const allEls = node.querySelectorAll('*');
            for (let i = 0; i < allEls.length; i++) {
              const el = allEls[i];
              if (el && el.shadowRoot) walkRoot(el.shadowRoot, depth + 1);
            }
          }
        }
      } catch (_) {}
      if (!usedQsa) {
        const kids = node.children || node.childNodes;
        if (kids && kids.length) {
          for (let i = 0; i < kids.length; i++) {
            const ch = kids[i];
            if (!ch) continue;
            if (String(ch.tagName || ch.nodeName || '').toUpperCase() === 'INPUT') pushInput(ch);
            if (ch.shadowRoot && depth < 5) walkRoot(ch.shadowRoot, depth + 1);
            walkRoot(ch, depth);
          }
        }
      }
    };
    walkRoot(doc, 0);

    let hasLayoutEngine = false;
    try {
      const rootBox = (doc.documentElement || doc.body)?.getBoundingClientRect?.();
      if (rootBox && (rootBox.width > 0 || rootBox.height > 0)) hasLayoutEngine = true;
    } catch (_) {}
    if (!hasLayoutEngine) {
      for (let i = 0; i < allInputs.length; i++) {
        try {
          const r = allInputs[i].getBoundingClientRect?.();
          if (r && (r.width > 0 || r.height > 0)) { hasLayoutEngine = true; break; }
        } catch (_) {}
      }
    }

    const NON_TEXT_TYPES = new Set([
      'hidden', 'submit', 'button', 'reset', 'checkbox', 'radio',
      'file', 'image', 'range', 'color', 'date', 'time', 'month', 'week', 'datetime-local'
    ]);

    const getAttr = (el, name) => {
      try { return typeof el.getAttribute === 'function' ? (el.getAttribute(name) || '') : (el[name] || ''); }
      catch (_) { return ''; }
    };

    const isSplitCellCandidateShape = el => {
      const maxLenAttr = String(getAttr(el, 'maxlength')).trim();
      if (Number(el.maxLength) === 1 || maxLenAttr === '1') return true;
      const t = String(getAttr(el, 'type') || el.type || 'text').toLowerCase();
      const im = String(getAttr(el, 'inputmode') || el.inputMode || '').toLowerCase();
      if ((t === 'number' || im === 'numeric') && String(getAttr(el, 'max')).trim() === '9') return true;
      return false;
    };

    const parsePx = v => {
      const s = String(v ?? '').trim();
      if (!s || s === 'auto' || s === 'none') return null;
      if (s.endsWith('%')) return null;
      const n = parseFloat(s);
      return Number.isFinite(n) ? n : null;
    };

    const isStrictlyVisible = el => {
      if (!el || el.disabled || el.readOnly) return false;
      const t = String(getAttr(el, 'type') || el.type || 'text').toLowerCase();
      if (NON_TEXT_TYPES.has(t)) return false;

      const nameProbe = `${el.name || ''} ${el.id || ''} ${el.className || ''}`.toLowerCase();
      if (Number(el.tabIndex) < 0 && /honeypot|hp[-_]|bot[-_]?trap|trap[-_]?field|fake[-_]?input/.test(nameProbe)) {
        return false;
      }

      const isSingleCell = isSplitCellCandidateShape(el);
      const isOtcOverlay = String(getAttr(el, 'autocomplete') || el.autocomplete || '').toLowerCase().includes('one-time-code');
      const minW = (isSingleCell || isOtcOverlay) ? 12 : 24;
      const minH = (isSingleCell || isOtcOverlay) ? 12 : 14;

      let cur = el;
      let hop = 0;
      while (cur && hop++ < 40) {
        if (cur.nodeType === 1) {
          if (cur.hidden === true || cur.inert === true) return false;
          if (typeof cur.hasAttribute === 'function' && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) return false;
          if (String(getAttr(cur, 'aria-hidden')).toLowerCase() === 'true') return false;
          let st = null;
          try { st = computeStyle(cur); } catch (_) { st = cur.style || null; }
          if (st) {
            if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
            if (!(cur === el && isOtcOverlay) && st.opacity !== undefined && st.opacity !== '' && Number(st.opacity) < 0.05) return false;
            const clipStr = `${st.clip || ''} ${st.clipPath || ''}`.toLowerCase();
            if (/rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)|inset\(\s*(?:50|100)%|circle\(\s*0|polygon\(\s*0\s+0\s*,\s*0\s+0/.test(clipStr)) {
              return false;
            }
            const leftPx = parsePx(st.left);
            const topPx = parsePx(st.top);
            if ((leftPx !== null && leftPx < -500) || (topPx !== null && topPx < -500)) return false;
            if (cur === el) {
              const wPx = parsePx(st.width);
              const hPx = parsePx(st.height);
              if ((wPx !== null && wPx < minW) || (hPx !== null && hPx < minH)) return false;
            } else if (
              hasLayoutEngine
              && (st.overflow === 'hidden' || st.overflowX === 'hidden' || st.overflowY === 'hidden')
              && typeof cur.getBoundingClientRect === 'function'
            ) {
              const cr = cur.getBoundingClientRect();
              if (cr && (cr.width < 4 || cr.height < 4)) return false;
            }
          }
        }
        if (cur.parentElement) {
          cur = cur.parentElement;
        } else if (cur.parentNode && cur.parentNode.host) {
          cur = cur.parentNode.host;
        } else {
          break;
        }
      }

      if (hasLayoutEngine && typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect();
        if (!r || r.width < minW || r.height < minH) return false;
        if (r.right <= 0 || r.bottom <= 0 || r.left < -500 || r.top < -500) return false;
        const vw = Number(win.innerWidth) || 0;
        if (vw > 0 && r.left > vw + 500) return false;
      }
      return true;
    };

    const readLabelText = el => {
      const parts = [];
      try {
        if (el.labels && el.labels.length) {
          for (let i = 0; i < el.labels.length; i++) parts.push(el.labels[i].textContent || '');
        }
      } catch (_) {}
      try {
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) parts.push(wrapLbl.textContent || '');
      } catch (_) {}
      const id = el.id || getAttr(el, 'id');
      if (id) {
        try {
          const rootNode = typeof el.getRootNode === 'function' ? el.getRootNode() : doc;
          const esc = win.CSS && typeof win.CSS.escape === 'function'
            ? win.CSS.escape(id)
            : String(id).replace(/(["\\])/g, '\\$1');
          const lbl = rootNode?.querySelector?.(`label[for="${esc}"]`) || doc.querySelector?.(`label[for="${esc}"]`);
          if (lbl) parts.push(lbl.textContent || '');
        } catch (_) {}
      }
      const labelledBy = getAttr(el, 'aria-labelledby').trim();
      if (labelledBy) {
        const rootNode = typeof el.getRootNode === 'function' ? el.getRootNode() : doc;
        for (const lid of labelledBy.split(/\s+/)) {
          if (!lid) continue;
          try {
            const refEl = rootNode?.getElementById?.(lid) || doc.getElementById?.(lid);
            if (refEl) parts.push(refEl.textContent || '');
          } catch (_) {}
        }
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    };

    const visibleInputs = allInputs.filter(isStrictlyVisible);
    if (!visibleInputs.length) return { filledUser: false, filledPass: false, filledTotp: false };

    const metas = visibleInputs.map((el, idx) => {
      const type = String(getAttr(el, 'type') || el.type || 'text').toLowerCase();
      const ac = String(getAttr(el, 'autocomplete') || el.autocomplete || '').toLowerCase().trim();
      const inputMode = String(getAttr(el, 'inputmode') || el.inputMode || '').toLowerCase().trim();
      const rawAttrs = [
        el.name,
        el.id,
        getAttr(el, 'placeholder'),
        getAttr(el, 'aria-label'),
        getAttr(el, 'title'),
        getAttr(el, 'data-testid'),
        getAttr(el, 'data-test'),
        getAttr(el, 'formcontrolname'),
        readLabelText(el)
      ].filter(Boolean).join(' ');
      return {
        el,
        idx,
        type,
        ac,
        inputMode,
        metaLower: `${ac} ${rawAttrs}`.toLowerCase(),
        isSingleCell: isSplitCellCandidateShape(el)
      };
    });

    // 1. Detect 6-box split OTP (maxLength=1 / max=9 single-digit boxes grouped in >= 6 cells)
    let splitOtpBoxes = null;
    const singleCells = metas.filter(m =>
      m.isSingleCell
      && ['text', 'tel', 'number', 'password', ''].includes(m.type)
      && !/search|query|honeypot|trap/.test(m.metaLower)
    );
    if (singleCells.length >= 6) {
      const ancestorBuckets = new Map();
      const getGroupAncestor = node => {
        let p = node.parentElement || node.parentNode || doc;
        for (let up = 0; up < 3 && p; up++) {
          let countHere = 0;
          for (let j = 0; j < singleCells.length; j++) {
            const other = singleCells[j].el;
            if (p === other || (typeof p.contains === 'function' && p.contains(other))) countHere++;
          }
          if (countHere >= 6) return p;
          p = p.parentElement || (p.parentNode && p.parentNode.host) || p.parentNode;
        }
        return node.form || doc;
      };
      for (const cell of singleCells) {
        const key = getGroupAncestor(cell.el);
        if (!ancestorBuckets.has(key)) ancestorBuckets.set(key, []);
        ancestorBuckets.get(key).push(cell.el);
      }
      for (const bucket of ancestorBuckets.values()) {
        if (bucket.length >= 6) {
          splitOtpBoxes = bucket.slice(0, 6);
          break;
        }
      }
    }
    const splitSet = new Set(splitOtpBoxes || []);

    // 2. Detect single-box OTP / 2FA input (when no 6-box split OTP matched)
    let otpInput = null;
    if (!splitOtpBoxes) {
      let bestOtpScore = 0;
      for (const m of metas) {
        if (splitSet.has(m.el)) continue;
        if (m.type === 'password' && !m.ac.includes('one-time-code')) continue;
        if (!['text', 'tel', 'number', 'password', ''].includes(m.type)) continue;
        if (/honeypot|hp[-_]|bot[-_]?trap/.test(m.metaLower)) continue;
        let score = 0;
        if (m.ac.includes('one-time-code')) score += 100;
        if (/\b(totp|otp|2fa|mfa|otc|approvals_code|two[-_]?factor|auth[-_]?code|verification[-_]?code|security[-_]?code|passcode|pin)\b|(?:totp|otp|mfa|twofactor)(?:pin|code|token|input|field)|验证码|驗證碼|动态码|安全码|二步验证|两步验证|mã\s*xác\s*(?:nhận|minh)/i.test(m.metaLower)) {
          score += 75;
        } else if (
          /\bcode\b/i.test(m.metaLower)
          && !/\b(promo|coupon|discount|invite|referral|zip|postal|area|country|phone|error)\b|优惠|兑换|邀请|邮编|区号/.test(m.metaLower)
        ) {
          score += 50;
        }
        const maxLen = Number(m.el.maxLength) > 0 ? Number(m.el.maxLength) : (Number(getAttr(m.el, 'maxlength')) || 0);
        if ((maxLen === 6 || maxLen === 8) && (m.inputMode === 'numeric' || m.type === 'tel' || m.type === 'number')) {
          score += 35;
        }
        if (!m.ac.includes('one-time-code') && /\b(email|e-mail|username|user[-_]?id|search|query|coupon|promo)\b|邮箱|用户名|搜索/.test(m.metaLower)) {
          score = 0;
        }
        if (score >= 45 && score > bestOtpScore) {
          bestOtpScore = score;
          otpInput = m.el;
        }
      }
    }

    // 3. Detect Password input
    let passMeta = null;
    let bestPassScore = -1;
    for (const m of metas) {
      if (splitSet.has(m.el) || m.el === otpInput) continue;
      if (m.type !== 'password' && !m.ac.includes('current-password')) continue;
      if (/honeypot|hp[-_]|bot[-_]?trap|fake[-_]?pass/.test(m.metaLower)) continue;
      let score = 20;
      if (m.ac.includes('current-password')) score += 50;
      else if (m.ac.includes('new-password')) score += 15;
      if (/\b(pass|password|passwd|pwd)\b|密码|密碼|mật\s*khẩu/.test(m.metaLower)) score += 30;
      if (m.el.form) score += 10;
      if (score > bestPassScore) {
        bestPassScore = score;
        passMeta = m;
      }
    }
    const passInput = passMeta ? passMeta.el : null;

    // 4. Detect Username / Email / Phone input (strictly excluding search / coupon / captcha / address fields)
    let userInput = null;
    let bestUserScore = 0;
    for (const m of metas) {
      if (splitSet.has(m.el) || m.el === otpInput || m.el === passInput) continue;
      if (!['text', 'email', 'tel', ''].includes(m.type)) continue;
      if (typeof m.el.closest === 'function' && m.el.closest('[role="search"], search')) continue;
      if (/honeypot|hp[-_]|bot[-_]?trap/.test(m.metaLower)) continue;
      if (/\b(search|filter|keyword|coupon|promo|discount|voucher|gift|captcha|zip|postal|address|city|first[-_]?name|last[-_]?name|pass|password|passwd|pwd)\b|搜索|查找|筛选|优惠码|兑换码|图形验证码|邮编|地址|密码|密碼|mật\s*khẩu/i.test(m.metaLower)) {
        continue;
      }
      const exactNameId = `${m.el.name || ''} ${m.el.id || ''}`.trim().toLowerCase();
      if ((exactNameId === 'q' || exactNameId === 'query') && !/user|email|login|account/.test(m.metaLower)) {
        continue;
      }

      let score = 0;
      if (m.ac.includes('username') || m.ac.includes('email')) score += 85;
      if (m.type === 'email') score += 65;
      if (/\b(email|e-mail|mail|username|user[-_]?name|userid|user[-_]?id|login|loginfmt|identifier|account|handle|phone|mobile|tel)\b|邮箱|邮件|账号|帐号|用户名|手机|手机号|登录名|tài\s*khoản|số\s*điện\s*thoại/i.test(m.metaLower)) {
        score += 60;
      }
      if (passMeta) {
        if (m.el.form && m.el.form === passMeta.el.form && m.idx < passMeta.idx) score += 50;
        const dist = passMeta.idx - m.idx;
        if (dist === 1) score += 35;
        else if (dist === 2) score += 20;
      } else if (!otpInput && !splitOtpBoxes && score === 0) {
        const formCtx = typeof m.el.closest === 'function' ? m.el.closest('form, [role="form"], main') : m.el.form;
        const formText = formCtx
          ? `${formCtx.id || ''} ${formCtx.className || ''} ${getAttr(formCtx, 'action')} ${getAttr(formCtx, 'aria-label')}`.toLowerCase()
          : '';
        if (/login|sign[-_\s]*in|auth|account|session|sso|登录|登入|đăng\s*nhập/.test(formText) || visibleInputs.length === 1) {
          score += 30;
        }
      }

      if (score >= 25 && score > bestUserScore) {
        bestUserScore = score;
        userInput = m.el;
      }
    }

    //Controlled input setter supporting React 16-19 (_valueTracker), Vue, Angular & vanilla DOM
    const setControlledValue = (el, rawVal) => {
      if (!el || rawVal == null || String(rawVal) === '') return false;
      const next = String(rawVal);
      try { el.focus(); } catch (_) {}
      const prev = el.value;
      const tracker = el._valueTracker;
      const proto = Object.getPrototypeOf(el);
      const ownDesc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
      const inputProto = (win.HTMLInputElement && win.HTMLInputElement.prototype)
        || (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null);
      const fallbackDesc = inputProto ? Object.getOwnPropertyDescriptor(inputProto, 'value') : null;
      const setter = (ownDesc && typeof ownDesc.set === 'function')
        ? ownDesc.set
        : (fallbackDesc && typeof fallbackDesc.set === 'function' ? fallbackDesc.set : null);
      if (setter) setter.call(el, next);
      else el.value = next;
      if (tracker && typeof tracker.setValue === 'function') {
        try { tracker.setValue(prev === next ? '' : String(prev ?? '')); } catch (_) {}
      }

      const KeyEv = win.KeyboardEvent || (typeof KeyboardEvent !== 'undefined' ? KeyboardEvent : null);
      const InpEv = win.InputEvent || null;
      const BaseEv = win.Event || Event;
      const keyChar = next.slice(-1) || 'a';
      if (typeof KeyEv === 'function') {
        try { el.dispatchEvent(new KeyEv('keydown', { key: keyChar, bubbles: true, cancelable: true, composed: true })); } catch (_) {}
      }
      let inputDispatched = false;
      if (typeof InpEv === 'function') {
        try {
          el.dispatchEvent(new InpEv('input', { data: next, inputType: 'insertText', bubbles: true, cancelable: false, composed: true }));
          inputDispatched = true;
        } catch (_) {}
      }
      if (!inputDispatched) {
        try { el.dispatchEvent(new BaseEv('input', { bubbles: true, composed: true })); } catch (_) {}
      }
      try { el.dispatchEvent(new BaseEv('change', { bubbles: true, composed: true })); } catch (_) {}
      if (typeof KeyEv === 'function') {
        try { el.dispatchEvent(new KeyEv('keyup', { key: keyChar, bubbles: true, cancelable: true, composed: true })); } catch (_) {}
      }
      return true;
    };

    const fillTotpTargets = code => {
      const cleanCode = String(code || '').trim();
      if (!cleanCode) return false;
      if (splitOtpBoxes && splitOtpBoxes.length >= 6) {
        const digits = cleanCode.replace(/\D+/g, '');
        if (digits.length < 6) return false;
        let ok = false;
        for (let i = 0; i < 6; i++) {
          if (setControlledValue(splitOtpBoxes[i], digits[i])) ok = true;
        }
        return ok;
      }
      if (otpInput) {
        return setControlledValue(otpInput, cleanCode);
      }
      return false;
    };

    let activeEl = doc.activeElement || null;
    for (let d = 0; d < 6 && activeEl && activeEl.shadowRoot && activeEl.shadowRoot.activeElement; d++) {
      activeEl = activeEl.shadowRoot.activeElement;
    }
    const hasOtpTarget = Boolean(otpInput || (splitOtpBoxes && splitOtpBoxes.length >= 6));
    const focusInOtp = Boolean(activeEl && (activeEl === otpInput || splitSet.has(activeEl)));
    const onlyOtpOnScreen = hasOtpTarget && !userInput && !passInput;

    let filledUser = false;
    let filledPass = false;
    let filledTotp = false;

    // Step-aware perception: if 2FA-only screen or user explicitly focused 2FA box, fill ONLY 2FA
    if (onlyOtpOnScreen || focusInOtp) {
      if (totpCode) filledTotp = fillTotpTargets(totpCode);
      return { filledUser, filledPass, filledTotp };
    }

    if (userInput && username) {
      filledUser = setControlledValue(userInput, username);
    }
    if (passInput && password) {
      filledPass = setControlledValue(passInput, password);
    }
    if (hasOtpTarget && totpCode) {
      filledTotp = fillTotpTargets(totpCode);
    }

    return { filledUser, filledPass, filledTotp };
  }

  function createKeePassVault(api, deps = {}) {
    const KP = root.BAMKeePass;
    const K = root.BAMKeePassKdbx;
    const C = KP._crypto;
    const DB = deps.db || root.BAMFlowDB;
    const { engine, getFlowTasks, getGemini, getElevenLabs, getMuseBridge, getGDrive, getDolaTasks, getRunningHub, getGptTasks } = deps;
    const HOST_BASE = deps.hostBase !== undefined
      ? deps.hostBase
      : (typeof window !== 'undefined' ? (root.BAM_AI_ORIGIN || 'http://127.0.0.1:19774') : '');
    const WATCH_INTERVAL_MS = deps.watchIntervalMs ?? 30000;
    const IDLE_CHECK_INTERVAL_MS = deps.idleCheckIntervalMs ?? 15000;

    function normalizeIdleLockMinutes(val, fallback = 0) {
      if (val === undefined || val === null || val === '') return fallback;
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) return fallback;
      return Math.min(43200, Math.round(n));
    }

    let cfg = {
      kdbxPath: '',
      fileName: '',
      keyfilePath: '',
      keyfileName: '',
      idbStored: false,
      unloadedManually: false,
      migratedLegacy: false,
      migratedApiKeys: false,
      clearedLegacySecrets: false,
      boundContainerIds: [],
      otpContainerIds: [],
      autoClearSec: 20,
      idleLockMinutes: 0
    };
    let currentDoc = null;
    let lastLiveContainers = null;
    let lastLiveContainersAt = 0;
    let listContainersInFlight = null;
    const LIST_CONTAINERS_CACHE_MS = 800;
    const invalidateLiveContainersCache = () => {
      lastLiveContainers = null;
      lastLiveContainersAt = 0;
    };
    let unlockedEmailsByCid = {};
    const isUnlocked = () => Boolean(currentDoc && !currentDoc.session.isDestroyed());
    let syncEntryCache = null;
    let boundIdSetCache = { ref: null, set: new Set() };
    let otpIdSetCache = { ref: null, set: new Set() };
    const invalidateSyncCache = () => { syncEntryCache = null; };
    let syncingRuntimeApi = false;
    let lastDiskSha256 = '';
    let lastDiskMtime = 0;
    let lastDiskSize = 0;
    let bridgeSecret = '';
    let clipTimer = null;
    let lastCopiedHash = '';
    let watchTimer = null;
    let watchBusy = false;
    let postWriteRecheckTimer = null;
    let idleLockTimer = null;
    let lastActivityAt = 0;
    let activeAutofillCount = 0;
    let saveLock = Promise.resolve();
    let docDirty = false;
    let persistTimer = null;
    let persistInFlight = null;
    let vaultRev = 0;

    function bumpRev() {
      vaultRev++;
      return vaultRev;
    }

    function clearPersistTimer() {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
    }

    function schedulePersist(delayMs = 500) {
      clearPersistTimer();
      const wait = Math.max(0, Number(delayMs) || 0);
      persistTimer = setTimeout(() => {
        persistTimer = null;
        void flushPersist().catch(() => {});
      }, wait);
      if (typeof persistTimer?.unref === 'function') persistTimer.unref();
    }

    function markDocDirtyAndSchedulePersist(delayMs = 500) {
      docDirty = true;
      bumpRev();
      schedulePersist(delayMs);
    }

    async function flushPersist() {
      clearPersistTimer();
      if (!docDirty && !persistInFlight) return { flushed: false };
      if (persistInFlight) {
        await persistInFlight.catch(() => {});
        if (!docDirty) return { flushed: true };
      }
      const run = serializeOp(async () => {
        let flushed = false;
        while (docDirty && currentDoc && !currentDoc.session.isDestroyed()) {
          docDirty = false;
          try {
            await persistCurrentDoc();
            flushed = true;
          } catch (err) {
            docDirty = true;
            throw err;
          }
        }
        return { flushed };
      });
      persistInFlight = run;
      try {
        return await run;
      } finally {
        if (persistInFlight === run) persistInFlight = null;
      }
    }

    function touchActivity() {
      lastActivityAt = Date.now();
    }

    const serializeOp = fn => {
      const next = saveLock.catch(() => {}).then(fn);
      saveLock = next.catch(() => {});
      return next;
    };

    const ready = (async () => {
      try {
        const stored = await api.storage.local.get(STORAGE_KEY);
        if (stored && stored[STORAGE_KEY] && typeof stored[STORAGE_KEY] === 'object') {
          cfg = { ...cfg, ...stored[STORAGE_KEY] };
        }
      } catch (_) {}
      cfg.idleLockMinutes = 0;
      if ((cfg.kdbxPath || cfg.idbStored) && cfg.migratedLegacy && cfg.migratedApiKeys && root.BAMVault?.dispatch) {
        await root.BAMVault.dispatch({ op: 'retireToAuto', force: true }).catch(() => {});
      }
      if (Array.isArray(cfg.boundContainerIds) && cfg.boundContainerIds.length) {
        try { api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {}); } catch (_) {}
      }
    })();

    async function saveCfg() {
      await api.storage.local.set({ [STORAGE_KEY]: cfg });
    }

    function notifyChanged() {
      invalidateSyncCache();
      try { api.runtime.sendMessage({ event: 'bam.keepass.changed', rev: vaultRev }).catch(() => {}); } catch (_) {}
      try { api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {}); } catch (_) {}
    }

    const extOrig = () => {
      try { return String(api.runtime.getURL('') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
    };

    async function hostInternal(path, body = {}, timeoutMs = 15000) {
      if (!HOST_BASE || typeof fetch !== 'function') return null;
      const callOnce = async (p, method, payload) => {
        const sep = p.includes('?') ? '&' : '?';
        const url = `${HOST_BASE}${p}${sep}ext=${encodeURIComponent(extOrig())}`;
        const headers = { 'X-BAM-Ext': '1' };
        if (method === 'POST') headers['X-BAM-Local'] = '1';
        if (bridgeSecret) headers['X-BAM-Bridge'] = bridgeSecret;
        if (payload !== null) headers['Content-Type'] = 'application/json';
        const ctl = new AbortController();
        const tm = setTimeout(() => { try { ctl.abort(); } catch (_) {} }, timeoutMs);
        if (typeof tm?.unref === 'function') tm.unref();
        try {
          const r = await fetch(url, {
            method,
            headers,
            body: payload !== null ? JSON.stringify(payload) : undefined,
            signal: ctl.signal
          });
          const data = await r.json().catch(() => ({}));
          return { status: r.status, okHttp: r.ok, data };
        } finally {
          clearTimeout(tm);
        }
      };

      try {
        if (!bridgeSecret) {
          const boot = await callOnce('/internal/bootstrap', 'GET', null);
          if (boot.okHttp && boot.data?.bridgeSecret) bridgeSecret = boot.data.bridgeSecret;
          else return null;
        }
        let res = await callOnce(path, 'POST', body);
        if (res.status === 403 && path !== '/internal/bootstrap') {
          const boot = await callOnce('/internal/bootstrap', 'GET', null);
          if (boot.okHttp && boot.data?.bridgeSecret) {
            bridgeSecret = boot.data.bridgeSecret;
            res = await callOnce(path, 'POST', body);
          }
        }
        return res;
      } catch (_) {
        return null;
      }
    }

    async function computeTotpWindow(secret, nowMs = Date.now()) {
      const remMs = 30000 - (nowMs % 30000);
      const totpRemaining = Math.max(1, Math.ceil(remMs / 1000));
      if (!secret || !root.BAMFlowLogin?.totp) {
        return { totpCode: '', totpRemaining };
      }
      try {
        const totpCode = await root.BAMFlowLogin.totp(secret, nowMs);
        return { totpCode, totpRemaining };
      } catch (_) {
        return { totpCode: '', totpRemaining };
      }
    }

    async function computeSmartTotpForUse(secret) {
      if (!secret || !root.BAMFlowLogin?.totp) return { code: '', waited: false, remaining: 0 };
      let nowMs = Date.now();
      const remMs = 30000 - (nowMs % 30000);
      let waited = false;
      if (remMs <= 2500) {
        await new Promise(r => setTimeout(r, remMs + 80));
        nowMs = Date.now();
        waited = true;
      }
      const code = await root.BAMFlowLogin.totp(secret, nowMs);
      const remaining = Math.max(1, Math.ceil((30000 - (nowMs % 30000)) / 1000));
      return { code, waited, remaining };
    }

    async function listContainers(opts = null) {
      await ready;
      const force = Boolean(opts && opts.force);
      const nowMs = Date.now();
      if (!force && Array.isArray(lastLiveContainers) && (nowMs - lastLiveContainersAt) < LIST_CONTAINERS_CACHE_MS) {
        return lastLiveContainers;
      }
      if (!force && listContainersInFlight) {
        return listContainersInFlight;
      }
      const run = (async () => {
        if (engine && typeof engine.snapshot === 'function') {
          try {
            const snap = await engine.snapshot(null, { slimSidebar: true, skipRecycled: true });
            if (snap && Array.isArray(snap.accounts)) {
              const grpNameById = new Map((snap.groups || []).map(g => [g.id, g.name]));
              const out = snap.accounts.map(a => {
                const gName = (a.groupId && a.groupId !== '_ungrouped') ? (grpNameById.get(a.groupId) || '') : '';
                return {
                  id: a.id,
                  containerNo: parseContainerNo(a.id, a.containerNo),
                  vaultUid: String(a.vaultUid || ''),
                  label: a.label || a.name,
                  name: a.name,
                  color: a.color || 'blue',
                  groupName: gName
                };
              });
              lastLiveContainers = out;
              lastLiveContainersAt = Date.now();
              return out;
            }
          } catch (_) {}
        }
        const cs = await api.contextualIdentities.query({}).catch(() => []);
        const out = cs.map(c => ({
          id: c.cookieStoreId,
          containerNo: parseContainerNo(c.cookieStoreId),
          vaultUid: '',
          label: c.name,
          name: c.name,
          color: c.color || 'blue',
          groupName: ''
        }));
        lastLiveContainers = out;
        lastLiveContainersAt = Date.now();
        return out;
      })();
      listContainersInFlight = run;
      try {
        return await run;
      } finally {
        if (listContainersInFlight === run) listContainersInFlight = null;
      }
    }

    async function listRecycledContainers() {
      await ready;
      if (engine && typeof engine.snapshot === 'function') {
        try {
          const snap = await engine.snapshot(null, { slimSidebar: true });
          if (snap && Array.isArray(snap.recycledAccounts)) {
            return snap.recycledAccounts.map(a => ({
              id: a.id,
              containerNo: parseContainerNo(a.id, a.containerNo),
              vaultUid: String(a.vaultUid || ''),
              label: a.label || a.name,
              name: a.name,
              color: a.color || 'blue',
              recycledAt: a.recycledAt || 0,
              prevGroupId: a.prevGroupId || ''
            }));
          }
        } catch (_) {}
      }
      return [];
    }

    function readRecycledEntryContainerMeta(doc, entryUuid) {
      if (!doc || !entryUuid) return { containerId: '', containerNo: '', containerUid: '', containerName: '' };
      try {
        const det = K.readEntrySecretDetail(doc, entryUuid);
        if (!det || det.entryKind === 'api') return { containerId: '', containerNo: '', containerUid: '', containerName: '' };
        const customMap = new Map((det.customFields || []).map(f => [String(f.key || '').toLowerCase(), String(f.value || '').trim()]));
        const containerId = String(det.containerId || customMap.get('bam_prevcontainerid') || '').trim();
        const containerNo = parseContainerNo(containerId, det.containerNo || customMap.get('bam_prevcontainerno') || '');
        const containerUid = String(det.containerUid || customMap.get('bam_prevcontaineruid') || '').trim();
        const containerName = String(det.containerName || customMap.get('bam_prevcontainer') || '').trim();
        return { containerId, containerNo, containerUid, containerName };
      } catch (_) {
        return { containerId: '', containerNo: '', containerUid: '', containerName: '' };
      }
    }

    async function getLegacyAccountsForMigration() {
      const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
      if (!ft || typeof ft.exportLegacyCreds !== 'function') return [];
      try { return await ft.exportLegacyCreds(); } catch (_) { return []; }
    }

    async function getLegacySummary() {
      const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
      const gm = typeof getGemini === 'function' ? getGemini() : null;
      const mb = typeof getMuseBridge === 'function' ? getMuseBridge() : null;
      const gd = typeof getGDrive === 'function' ? getGDrive() : null;
      let base = null;
      if (ft && typeof ft.getLegacyCredSummary === 'function') {
        try { base = await ft.getLegacyCredSummary(); } catch (_) {}
      }
      if (!base) {
        const list = await getLegacyAccountsForMigration();
        const vs = root.BAMVault?.dispatch ? await root.BAMVault.dispatch({ op: 'state' }).catch(() => null) : null;
        base = {
          count: list.length,
          withPassword: list.filter(x => x.password || x.twoFactorCode).length,
          legacyVaultLocked: Boolean(vs?.locked),
          legacyVaultMode: vs?.mode || 'auto'
        };
      }
      let apiCount = 0;
      try { if (gm && typeof gm.getLegacyCount === 'function') apiCount += (await gm.getLegacyCount()) || 0; } catch (_) {}
      try {
        const ms = mb && typeof mb.publicState === 'function' ? mb.publicState() : null;
        if (ms && (ms.hasBridgeSecret || ms.hasMuseToken)) apiCount += 1;
      } catch (_) {}
      try {
        const gs = gd && typeof gd.publicConfig === 'function' ? await gd.publicConfig() : null;
        if (gs && (gs.hasGasSecret || gs.hasOAuthToken || gs.hasOAuthSecret)) apiCount += 1;
      } catch (_) {}
      return {
        ...base,
        apiCount
      };
    }

    async function tryUnlockLegacyVaultIfNeeded(legacyPassword, fallbackPassword = '', strict = true) {
      if (!root.BAMVault?.dispatch) return;
      const vs = await root.BAMVault.dispatch({ op: 'state' }).catch(() => null);
      if (!vs) return;
      const cand = String(legacyPassword || fallbackPassword || '');
      if (vs.locked) {
        if (!cand) {
          if (strict) throw Error('请输入原主密码以自动解密合并旧密码库与 API 密钥');
          return;
        }
        try {
          await root.BAMVault.dispatch({ op: 'retireToAuto', password: cand });
        } catch (err) {
          if (strict) throw Error('主密码不正确（若您在合并现有 .kdbx，请使用原主密码）');
        }
      } else if (vs.mode === 'password') {
        await root.BAMVault.dispatch({ op: 'retireToAuto', password: cand }).catch(() => {});
      } else if (vs.askSetup) {
        await root.BAMVault.dispatch({ op: 'dismissPrompt' }).catch(() => {});
      }
    }

    async function wipeLegacyLocalPasswords() {
      const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
      if (!ft || typeof ft.clearLegacyCreds !== 'function') return 0;
      try {
        const n = await ft.clearLegacyCreds();
        cfg.clearedLegacySecrets = true;
        await saveCfg();
        return n;
      } catch (_) {
        return 0;
      }
    }

    function maskApiPreview(k) {
      const s = String(k || '').trim();
      if (!s) return '';
      return s.length <= 10 ? (s.slice(0, 2) + '…' + s.slice(-2)) : (s.slice(0, 6) + '…' + s.slice(-4));
    }

    async function migrateLegacyApiKeysIntoDoc(doc) {
      if (!doc) return 0;
      const gm = typeof getGemini === 'function' ? getGemini() : null;
      const mb = typeof getMuseBridge === 'function' ? getMuseBridge() : null;
      const gd = typeof getGDrive === 'function' ? getGDrive() : null;
      const el = typeof getElevenLabs === 'function' ? getElevenLabs() : null;

      let added = 0;
      const snap = K.inspectDatabase(doc);
      const existingApiBySecret = new Set();
      const existingApiById = new Map();
      for (const e of snap.entries) {
        if (e.entryKind !== 'api') continue;
        if (e.apiId) existingApiById.set(`${e.apiService}:${e.apiId}`, e);
        try {
          const det = K.readEntrySecretDetail(doc, e.uuid);
          if (det.password) existingApiBySecret.add(det.password.trim());
        } catch (_) {}
      }

      if (gm && typeof gm.exportLegacyKeys === 'function') {
        const gList = await gm.exportLegacyKeys().catch(() => []);
        for (const item of gList) {
          if (!item.key || existingApiBySecret.has(item.key) || existingApiById.has(`gemini:${item.id}`)) continue;
          K.upsertEntry(doc, {
            groupName: 'API 密钥 / Gemini',
            entryKind: 'api',
            apiService: 'gemini',
            apiId: item.id,
            apiEnabled: item.enabled !== false,
            title: item.label || 'Gemini API Key',
            username: maskApiPreview(item.key),
            password: item.key,
            url: 'https://aistudio.google.com/apikey'
          });
          existingApiBySecret.add(item.key);
          added++;
        }
      }

      if (el && typeof el.exportLegacyKeys === 'function') {
        const elList = await el.exportLegacyKeys().catch(() => []);
        for (const item of elList) {
          if (!item.key || existingApiBySecret.has(item.key) || existingApiById.has(`elevenlabs:${item.id}`)) continue;
          K.upsertEntry(doc, {
            groupName: 'API 密钥 / ElevenLabs',
            entryKind: 'api',
            apiService: 'elevenlabs',
            apiId: item.id,
            apiEnabled: item.enabled !== false,
            title: item.label || 'ElevenLabs API Key',
            username: maskApiPreview(item.key),
            password: item.key,
            url: 'https://elevenlabs.io/app/settings/api-keys'
          });
          existingApiBySecret.add(item.key);
          added++;
        }
      }

      if (mb && typeof mb.exportLegacySecrets === 'function') {
        const mSec = await mb.exportLegacySecrets().catch(() => null);
        if (mSec && (mSec.museToken || mSec.bridgeSecret) && !existingApiById.has('muse:muse_primary')) {
          const mainTok = mSec.museToken || mSec.bridgeSecret;
          const cfs = [];
          if (mSec.bridgeSecret && mSec.bridgeSecret !== mainTok) {
            cfs.push({ key: 'BridgeSecret', value: mSec.bridgeSecret, protected: true });
          }
          K.upsertEntry(doc, {
            groupName: 'API 密钥 / 云服务',
            entryKind: 'api',
            apiService: 'muse',
            apiId: 'muse_primary',
            apiEnabled: true,
            title: '远程 AI 云网关密钥 (Muse)',
            username: mSec.workerUrl || 'Cloudflare Worker',
            password: mainTok,
            url: mSec.workerUrl || '',
            customFields: cfs
          });
          added++;
        }
      }

      if (gd && typeof gd.exportLegacySecrets === 'function') {
        const gSec = await gd.exportLegacySecrets().catch(() => null);
        if (gSec && (gSec.oauthRefreshToken || gSec.gasSecret || gSec.oauthClientSecret) && !existingApiById.has('gdrive:gdrive_primary')) {
          const mainSecret = gSec.oauthRefreshToken || gSec.gasSecret || gSec.oauthClientSecret;
          const cfs = [];
          if (gSec.oauthClientSecret) cfs.push({ key: 'OAuthClientSecret', value: gSec.oauthClientSecret, protected: true });
          if (gSec.oauthRefreshToken) cfs.push({ key: 'OAuthRefreshToken', value: gSec.oauthRefreshToken, protected: true });
          if (gSec.gasSecret) cfs.push({ key: 'GasSecret', value: gSec.gasSecret, protected: true });
          K.upsertEntry(doc, {
            groupName: 'API 密钥 / 云服务',
            entryKind: 'api',
            apiService: 'gdrive',
            apiId: 'gdrive_primary',
            apiEnabled: true,
            title: 'Google 网盘授权密钥',
            username: gSec.oauthClientId || gSec.gasUrl || 'Google Drive',
            password: mainSecret,
            url: gSec.gasUrl || 'https://drive.google.com',
            customFields: cfs
          });
          added++;
        }
      }

      if (!cfg.migratedApiKeys && !root.BAMVault?.isLocked?.()) {
        cfg.migratedApiKeys = true;
        await saveCfg();
      }
      return added;
    }

    async function syncDocApiKeysToRuntime(doc) {
      if (!doc || syncingRuntimeApi) return false;
      syncingRuntimeApi = true;
      let docPatched = false;
      try {
        const gm = typeof getGemini === 'function' ? getGemini() : null;
        const el = typeof getElevenLabs === 'function' ? getElevenLabs() : null;
        const mb = typeof getMuseBridge === 'function' ? getMuseBridge() : null;
        const gd = typeof getGDrive === 'function' ? getGDrive() : null;

        const snap = K.inspectDatabase(doc);
        const geminiItems = [];
        const elevenLabsItems = [];
        let musePayload = null;
        let gdrivePayload = null;

        for (const e of snap.entries) {
          if (e.entryKind !== 'api') continue;
          let det;
          try { det = K.readEntrySecretDetail(doc, e.uuid); } catch (_) { continue; }
          const pw = String(det.password || '').trim();
          if (e.apiService === 'gemini') {
            if (!pw) continue;
            geminiItems.push({
              uuid: e.uuid,
              id: e.apiId || '',
              label: det.title || 'Gemini Key',
              key: pw,
              enabled: e.apiEnabled !== false
            });
          } else if (e.apiService === 'elevenlabs') {
            if (!pw) continue;
            elevenLabsItems.push({
              uuid: e.uuid,
              id: e.apiId || '',
              label: det.title || 'ElevenLabs Key',
              key: pw,
              enabled: e.apiEnabled !== false
            });
          } else if (e.apiService === 'muse' && pw && e.apiEnabled !== false) {
            const cfBridge = (det.customFields || []).find(cf => String(cf.key || '').toLowerCase() === 'bridgesecret')?.value || '';
            musePayload = {
              workerUrl: det.url || (/^https:\/\//i.test(det.username || '') ? det.username : ''),
              museToken: pw,
              bridgeSecret: cfBridge || pw
            };
          } else if (e.apiService === 'gdrive' && e.apiEnabled !== false && (pw || (det.customFields || []).length)) {
            const cfMap = Object.fromEntries((det.customFields || []).map(cf => [String(cf.key || '').toLowerCase(), cf.value || '']));
            gdrivePayload = {
              gasUrl: /^https:\/\/script\.google\.com/i.test(det.url || '') ? det.url : '',
              oauthClientId: /\.apps\.googleusercontent\.com$/i.test(det.username || '') ? det.username : '',
              oauthClientSecret: cfMap.oauthclientsecret || '',
              oauthRefreshToken: cfMap.oauthrefreshtoken || (!/^https:\/\/script\.google\.com/i.test(det.url || '') ? pw : ''),
              gasSecret: cfMap.gassecret || (/^https:\/\/script\.google\.com/i.test(det.url || '') ? pw : '')
            };
          }
        }

        if (gm && typeof gm.syncFromVault === 'function') {
          const res = await gm.syncFromVault(geminiItems);
          for (const pair of (res?.assignedIds || [])) {
            const orig = snap.entries.find(x => x.uuid === pair.uuid);
            if (orig && pair.id && orig.apiId !== pair.id) {
              K.upsertEntry(doc, { uuid: pair.uuid, entryKind: 'api', apiService: 'gemini', apiId: pair.id });
              docPatched = true;
            }
          }
        }
        if (el && typeof el.syncFromVault === 'function' && elevenLabsItems.length > 0) {
          const res = await el.syncFromVault(elevenLabsItems);
          for (const pair of (res?.assignedIds || [])) {
            const orig = snap.entries.find(x => x.uuid === pair.uuid);
            if (orig && pair.id && orig.apiId !== pair.id) {
              K.upsertEntry(doc, { uuid: pair.uuid, entryKind: 'api', apiService: 'elevenlabs', apiId: pair.id });
              docPatched = true;
            }
          }
        }
        if (mb && typeof mb.applyVaultSecrets === 'function') {
          await mb.applyVaultSecrets(musePayload);
        }
        if (gd && typeof gd.applyVaultSecrets === 'function') {
          await gd.applyVaultSecrets(gdrivePayload);
        }
      } finally {
        syncingRuntimeApi = false;
      }
      return docPatched;
    }

    async function writeGeminiItemsIntoDoc(items = []) {
      if (!currentDoc || currentDoc.session.isDestroyed() || syncingRuntimeApi) return;
      return serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) return;
        syncingRuntimeApi = true;
        try {
          const snap = K.inspectDatabase(currentDoc);
          const existingGemini = snap.entries.filter(e => e.entryKind === 'api' && e.apiService === 'gemini');
          const byApiId = new Map(existingGemini.filter(e => e.apiId).map(e => [e.apiId, e]));
          const byRawKey = new Map();
          for (const e of existingGemini) {
            try {
              const det = K.readEntrySecretDetail(currentDoc, e.uuid);
              if (det.password) byRawKey.set(det.password.trim(), e);
            } catch (_) {}
          }
          const keepUuids = new Set();
          for (const it of items) {
            const rawKey = String(it?.key || '').trim();
            if (!rawKey) continue;
            const hit = (it.id && byApiId.get(it.id)) || byRawKey.get(rawKey) || null;
            const u = K.upsertEntry(currentDoc, {
              ...(hit ? { uuid: hit.uuid } : { groupName: 'API 密钥 / Gemini' }),
              entryKind: 'api',
              apiService: 'gemini',
              apiId: it.id || hit?.apiId || '',
              apiEnabled: it.enabled !== false,
              title: it.label || hit?.title || 'Gemini API Key',
              username: maskApiPreview(rawKey),
              password: rawKey,
              url: hit?.url || 'https://aistudio.google.com/apikey'
            });
            keepUuids.add(u);
          }
          const toRemove = existingGemini.filter(e => !keepUuids.has(e.uuid)).map(e => e.uuid);
          if (toRemove.length) K.deleteEntries(currentDoc, toRemove);
          await persistCurrentDoc();
          notifyChanged();
        } finally {
          syncingRuntimeApi = false;
        }
      });
    }

    async function writeElevenLabsItemsIntoDoc(items = []) {
      if (!currentDoc || currentDoc.session.isDestroyed() || syncingRuntimeApi) return;
      return serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) return;
        syncingRuntimeApi = true;
        try {
          const snap = K.inspectDatabase(currentDoc);
          const existingEl = snap.entries.filter(e => e.entryKind === 'api' && e.apiService === 'elevenlabs');
          const byApiId = new Map(existingEl.filter(e => e.apiId).map(e => [e.apiId, e]));
          const byRawKey = new Map();
          for (const e of existingEl) {
            try {
              const det = K.readEntrySecretDetail(currentDoc, e.uuid);
              if (det.password) byRawKey.set(det.password.trim(), e);
            } catch (_) {}
          }
          const keepUuids = new Set();
          for (const it of items) {
            const rawKey = String(it?.key || '').trim();
            if (!rawKey) continue;
            const hit = (it.id && byApiId.get(it.id)) || byRawKey.get(rawKey) || null;
            const u = K.upsertEntry(currentDoc, {
              ...(hit ? { uuid: hit.uuid } : { groupName: 'API 密钥 / ElevenLabs' }),
              entryKind: 'api',
              apiService: 'elevenlabs',
              apiId: it.id || hit?.apiId || '',
              apiEnabled: it.enabled !== false,
              title: it.label || hit?.title || 'ElevenLabs API Key',
              username: maskApiPreview(rawKey),
              password: rawKey,
              url: hit?.url || 'https://elevenlabs.io/app/settings/api-keys'
            });
            keepUuids.add(u);
          }
          const toRemove = existingEl.filter(e => !keepUuids.has(e.uuid)).map(e => e.uuid);
          if (toRemove.length) K.deleteEntries(currentDoc, toRemove);
          await persistCurrentDoc();
          notifyChanged();
        } finally {
          syncingRuntimeApi = false;
        }
      });
    }

    async function writeMuseSecretsIntoDoc(sec = {}) {
      if (!currentDoc || currentDoc.session.isDestroyed() || syncingRuntimeApi) return;
      return serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) return;
        syncingRuntimeApi = true;
        try {
          const snap = K.inspectDatabase(currentDoc);
          const hit = snap.entries.find(e => e.entryKind === 'api' && e.apiService === 'muse');
          const mainTok = String(sec.museToken || sec.bridgeSecret || '').trim();
          if (!mainTok) {
            if (hit) {
              K.deleteEntries(currentDoc, [hit.uuid]);
              await persistCurrentDoc();
              notifyChanged();
            }
            return;
          }
          const cfs = [];
          if (sec.bridgeSecret && sec.bridgeSecret !== mainTok) {
            cfs.push({ key: 'BridgeSecret', value: sec.bridgeSecret, protected: true });
          }
          K.upsertEntry(currentDoc, {
            ...(hit ? { uuid: hit.uuid } : { groupName: 'API 密钥 / 云服务' }),
            entryKind: 'api',
            apiService: 'muse',
            apiId: 'muse_primary',
            apiEnabled: true,
            title: hit?.title || '远程 AI 云网关密钥 (Muse)',
            username: sec.workerUrl || hit?.username || 'Cloudflare Worker',
            password: mainTok,
            url: sec.workerUrl || hit?.url || '',
            customFields: cfs
          });
          await persistCurrentDoc();
          notifyChanged();
        } finally {
          syncingRuntimeApi = false;
        }
      });
    }

    async function writeGDriveSecretsIntoDoc(sec = {}) {
      if (!currentDoc || currentDoc.session.isDestroyed() || syncingRuntimeApi) return;
      return serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) return;
        syncingRuntimeApi = true;
        try {
          const snap = K.inspectDatabase(currentDoc);
          const hit = snap.entries.find(e => e.entryKind === 'api' && e.apiService === 'gdrive');
          const mainSecret = String(sec.oauthRefreshToken || sec.gasSecret || sec.oauthClientSecret || '').trim();
          if (!mainSecret) {
            if (hit) {
              K.deleteEntries(currentDoc, [hit.uuid]);
              await persistCurrentDoc();
              notifyChanged();
            }
            return;
          }
          const cfs = [];
          if (sec.oauthClientSecret) cfs.push({ key: 'OAuthClientSecret', value: sec.oauthClientSecret, protected: true });
          if (sec.oauthRefreshToken) cfs.push({ key: 'OAuthRefreshToken', value: sec.oauthRefreshToken, protected: true });
          if (sec.gasSecret) cfs.push({ key: 'GasSecret', value: sec.gasSecret, protected: true });
          K.upsertEntry(currentDoc, {
            ...(hit ? { uuid: hit.uuid } : { groupName: 'API 密钥 / 云服务' }),
            entryKind: 'api',
            apiService: 'gdrive',
            apiId: 'gdrive_primary',
            apiEnabled: true,
            title: hit?.title || 'Google 网盘授权密钥',
            username: sec.oauthClientId || sec.gasUrl || hit?.username || 'Google Drive',
            password: mainSecret,
            url: sec.gasUrl || hit?.url || 'https://drive.google.com',
            customFields: cfs
          });
          await persistCurrentDoc();
          notifyChanged();
        } finally {
          syncingRuntimeApi = false;
        }
      });
    }

    function registerCoordinatorEmailProvider() {
      if (root.BAMContainerCoordinator && typeof root.BAMContainerCoordinator.registerProvider === 'function') {
        root.BAMContainerCoordinator.registerProvider('keepass', () => ({
          busyIds: [],
          emailsById: isUnlocked() ? unlockedEmailsByCid : {}
        }));
      }
    }
    registerCoordinatorEmailProvider();

    function wireRuntimeApiHooks() {
      registerCoordinatorEmailProvider();
      const isConfigured = () => Boolean(cfg.kdbxPath || cfg.idbStored);
      const gm = typeof getGemini === 'function' ? getGemini() : null;
      const el = typeof getElevenLabs === 'function' ? getElevenLabs() : null;
      const mb = typeof getMuseBridge === 'function' ? getMuseBridge() : null;
      const gd = typeof getGDrive === 'function' ? getGDrive() : null;
      gm?.setVaultHooks?.({ isConfigured, isUnlocked, onMutate: items => writeGeminiItemsIntoDoc(items) });
      el?.setVaultHooks?.({ isConfigured, isUnlocked, onMutate: items => writeElevenLabsItemsIntoDoc(items) });
      mb?.setVaultHooks?.({ isConfigured, isUnlocked, onMutate: sec => writeMuseSecretsIntoDoc(sec) });
      gd?.setVaultHooks?.({ isConfigured, isUnlocked, onMutate: sec => writeGDriveSecretsIntoDoc(sec) });
    }
    const wireTimer = setTimeout(wireRuntimeApiHooks, 0);
    if (typeof wireTimer?.unref === 'function') wireTimer.unref();

    function getFlowEmailMap() {
      const out = {};
      const coordEmails = root.BAMContainerCoordinator?.getAllKnownEmails?.();
      if (coordEmails && typeof coordEmails === 'object') {
        for (const [cid, mail] of Object.entries(coordEmails)) {
          if (cid && typeof mail === 'string' && mail.trim()) out[cid] = mail.trim();
        }
      }
      const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
      const ftEmails = (ft && typeof ft.getEmailMap === 'function') ? (ft.getEmailMap() || {}) : {};
      if (ftEmails && typeof ftEmails === 'object') {
        for (const [cid, mail] of Object.entries(ftEmails)) {
          if (cid && typeof mail === 'string' && mail.trim()) out[cid] = mail.trim();
        }
      }
      return out;
    }

    function getUnifiedEmailMap(entries, containers = null) {
      const out = getFlowEmailMap();
      const liveSet = Array.isArray(containers) ? new Set(containers.map(c => c.id)) : null;
      const uidToId = Array.isArray(containers)
        ? new Map(containers.filter(c => c && c.vaultUid).map(c => [c.vaultUid, c.id]))
        : null;
      for (const e of (entries || [])) {
        if (!e || e.entryKind === 'api' || !emailKey(e.username)) continue;
        if (e.containerUid && uidToId && uidToId.has(e.containerUid)) {
          const cid = uidToId.get(e.containerUid);
          if (!out[cid]) out[cid] = String(e.username).trim();
        }
      }
      for (const e of (entries || [])) {
        if (!e || e.entryKind === 'api' || !e.containerId || !emailKey(e.username)) continue;
        if ((!liveSet || liveSet.has(e.containerId)) && !out[e.containerId]) {
          out[e.containerId] = String(e.username).trim();
        }
      }
      return out;
    }

    function buildEntryPlatformMap(doc, entries = null) {
      const map = new Map();
      if (doc && doc.tree) {
        const walk = node => {
          if (!node || node.type !== 'el') return;
          if (node.name === 'Entry') {
            let uuid = '';
            for (const ch of (node.children || [])) {
              if (ch && ch.type === 'el' && ch.name === 'UUID') {
                uuid = (ch.children || []).map(t => t.value || '').join('').trim();
                break;
              }
            }
            if (uuid) {
              const plat = readEntryPlatformFromAst(node, doc.session);
              if (plat) map.set(uuid, plat);
            }
            return;
          }
          for (const ch of (node.children || [])) {
            if (ch && ch.type === 'el') walk(ch);
          }
        };
        walk(doc.tree);
      }
      if (Array.isArray(entries)) {
        for (const e of entries) {
          if (!e || !e.uuid || map.has(e.uuid)) continue;
          const direct = e.bamPlatform ?? e.bam_platform ?? e.platform ?? '';
          if (String(direct || '').trim()) {
            map.set(e.uuid, String(direct).trim());
          } else if (doc && !doc.tree && typeof K.readEntrySecretDetail === 'function') {
            try {
              const det = K.readEntrySecretDetail(doc, e.uuid);
              const cf = (det?.customFields || []).find(f => String(f?.key || '').trim().toLowerCase() === 'bam_platform');
              if (cf && String(cf.value || '').trim()) map.set(e.uuid, String(cf.value).trim());
            } catch (_) {}
          }
        }
      }
      return map;
    }

    // Container-to-entry matching (preferred -> containerUid -> containerId/containerNo -> legacy name/email)
    // Allows secondary entries sharing containerUid/containerId or primary emailKey with distinct bam_platform/url domain to co-bind.
    function matchEntriesToLiveContainers(entries, containers, emailMap = {}, preferred = null, allowEmailFallback = true, platformByUuid = null) {
      const accountEntries = (entries || []).filter(e => e.entryKind !== 'api');
      const byId = new Map();
      const byUid = new Map();
      const byNo = new Map();
      const byLabelList = new Map();
      for (const c of (containers || [])) {
        byId.set(c.id, c);
        if (c.vaultUid) byUid.set(c.vaultUid, c);
        const cNo = parseContainerNo(c.id, c.containerNo);
        if (cNo && !byNo.has(cNo)) byNo.set(cNo, c);
        const lbl = String(c.label || '').trim().toLowerCase();
        if (lbl) {
          if (!byLabelList.has(lbl)) byLabelList.set(lbl, []);
          byLabelList.get(lbl).push(c);
        }
      }
      const effectiveEmailMap = {};
      if (emailMap && typeof emailMap === 'object') {
        for (const [cid, mail] of Object.entries(emailMap)) {
          if (cid && mail && emailKey(mail)) effectiveEmailMap[cid] = String(mail).trim();
        }
      }
      for (const e of accountEntries) {
        if (e.containerUid && byUid.has(e.containerUid) && emailKey(e.username)) {
          const c = byUid.get(e.containerUid);
          if (!effectiveEmailMap[c.id]) effectiveEmailMap[c.id] = String(e.username).trim();
        }
      }
      for (const e of accountEntries) {
        if (e.containerId && byId.has(e.containerId) && emailKey(e.username)) {
          if (!effectiveEmailMap[e.containerId]) effectiveEmailMap[e.containerId] = String(e.username).trim();
        }
      }
      const mailToContainer = new Map();
      const registerMailContainer = (cid, mail) => {
        if (!allowEmailFallback) return;
        const ek = emailKey(mail);
        if (ek && byId.has(cid) && !mailToContainer.has(ek)) {
          mailToContainer.set(ek, byId.get(cid));
        }
      };
      if (allowEmailFallback) {
        for (const [cid, mail] of Object.entries(effectiveEmailMap)) {
          registerMailContainer(cid, mail);
        }
      }
      const matchedByEntryUuid = new Map();
      const boundByContainerId = new Map();
      const usedContainerIds = new Set();

      const hasEmailConflict = (entryUser, cid) => {
        const ek1 = emailKey(entryUser);
        const boundList = boundByContainerId.get(cid) || [];
        const ek2 = emailKey(effectiveEmailMap[cid]) || boundList.map(x => emailKey(x.username)).find(Boolean) || '';
        return Boolean(ek1 && ek2 && ek1 !== ek2);
      };

      const canBindToContainer = (entry, cand, sourceKind) => {
        if (!cand) return false;
        const existing = boundByContainerId.get(cand.id);
        if (!existing || !existing.length) return true;
        if (sourceKind === 'name') return false;
        if (hasEmailConflict(entry.username, cand.id)) return false;
        const candScope = getEntryScopeKey(entry, platformByUuid);
        for (const ex of existing) {
          if (getEntryScopeKey(ex, platformByUuid) === candScope) return false;
        }
        return true;
      };

      const recordMatch = (entry, cand) => {
        matchedByEntryUuid.set(entry.uuid, cand);
        usedContainerIds.add(cand.id);
        let list = boundByContainerId.get(cand.id);
        if (!list) {
          list = [];
          boundByContainerId.set(cand.id, list);
        }
        list.push(entry);
        if (emailKey(entry.username)) {
          if (!effectiveEmailMap[cand.id]) effectiveEmailMap[cand.id] = String(entry.username).trim();
          registerMailContainer(cand.id, entry.username);
        }
      };

      // Priority 0: Explicit preferred container binding
      if (preferred?.uuid && preferred?.containerId && byId.has(preferred.containerId)) {
        const hitEntry = accountEntries.find(e => e.uuid === preferred.uuid);
        if (hitEntry) {
          recordMatch(hitEntry, byId.get(preferred.containerId));
        }
      }

      // Priority 1: Persistent containerUid -> live container.vaultUid
      for (const e of accountEntries) {
        if (matchedByEntryUuid.has(e.uuid) || !e.containerUid) continue;
        const cand = byUid.get(e.containerUid);
        if (cand && canBindToContainer(e, cand, 'uid')) {
          recordMatch(e, cand);
        }
      }

      // Priority 2: Exact containerId or containerNo (`firefox-container-${containerNo}`) -> live container
      for (const e of accountEntries) {
        if (matchedByEntryUuid.has(e.uuid)) continue;
        const eNo = parseContainerNo(e.containerId, e.containerNo);
        const cand = (e.containerId && byId.get(e.containerId))
          || (eNo && (byNo.get(eNo) || byId.get(`firefox-container-${eNo}`)))
          || null;
        if (cand && !hasEmailConflict(e.username, cand.id) && canBindToContainer(e, cand, 'id')) {
          recordMatch(e, cand);
        }
      }

      // Priority 3: Email match (even when stale foreign historyRef exists) -> legacy label match (only when !hasHistoryRef & no email collision)
      for (const e of accountEntries) {
        if (matchedByEntryUuid.has(e.uuid)) continue;
        let cand = null;
        const ek = emailKey(e.username);
        if (allowEmailFallback && ek) {
          const mc = mailToContainer.get(ek);
          if (mc && canBindToContainer(e, mc, 'email')) cand = mc;
        }
        const hasHistoryRef = Boolean(e.containerId || e.containerNo || e.containerUid);
        if (!cand && !hasHistoryRef && e.containerName) {
          const cands = byLabelList.get(e.containerName.trim().toLowerCase()) || [];
          cand = cands.find(x =>
            !usedContainerIds.has(x.id)
            && !hasEmailConflict(e.username, x.id)
            && !(ek && emailKey(effectiveEmailMap[x.id]))
          ) || null;
        }
        if (cand) {
          recordMatch(e, cand);
        }
      }

      return { matchedByEntryUuid, usedContainerIds, boundByContainerId };
    }

    async function createContainersViaEngine(targetEntries, createPrefix = '账号', syncGroup = true) {
      if (!Array.isArray(targetEntries) || !targetEntries.length || !engine || typeof engine.dispatch !== 'function') {
        return [];
      }
      const customPrefix = String(createPrefix || '').trim();
      const specs = targetEntries.map((e, idx) => {
        const rawTitle = String(e.title || '').trim();
        const rawGrp = String(e.groupName || '').trim();
        const grpLeaf = rawGrp.split('/').pop().trim();
        let title = '';
        if (customPrefix && customPrefix !== '账号') {
          title = (targetEntries.length === 1 && rawTitle && rawTitle !== grpLeaf && !/^(根目录|默认分组|未分组|账号)$/i.test(rawTitle))
            ? rawTitle
            : `${customPrefix}${idx + 1}`;
        } else if (
          rawTitle
          && !/^(根目录|默认分组|未分组|账号)$/i.test(rawTitle)
          && !(targetEntries.length > 1 && rawTitle === grpLeaf)
        ) {
          title = rawTitle;
        }
        const groupName = (syncGroup !== false && rawGrp && !/^(根目录|默认分组|未分组)$/i.test(rawGrp))
          ? grpLeaf
          : '';
        return { title, groupName };
      });

      const createdItems = [];
      let supportedVaultCreate = false;
      for (let offset = 0; offset < specs.length; offset += 2000) {
        const chunk = specs.slice(offset, offset + 2000);
        const res = await engine.dispatch({ type: 'account.createVaultContainers', specs: chunk }).catch(() => null);
        if (res && Array.isArray(res.items)) {
          supportedVaultCreate = true;
          for (const it of res.items) {
            if (!it || !it.id) continue;
            createdItems.push({
              id: it.id,
              containerNo: parseContainerNo(it.id, it.containerNo),
              vaultUid: String(it.vaultUid || ''),
              label: it.label || it.name || it.id
            });
          }
        } else {
          break;
        }
      }
      if (supportedVaultCreate) {
        await listContainers({ force: true }).catch(() => {});
        return createdItems;
      }

      // Fallback for unit test stubs that only implement account.batchCreate (chunked by 100 to bypass 100-cap)
      const cleanPrefix = customPrefix || '账号';
      const fallbackIds = [];
      for (let offset = 0; offset < specs.length; offset += 100) {
        const count = Math.min(100, specs.length - offset);
        const res = await engine.dispatch({ type: 'account.batchCreate', count, prefix: cleanPrefix }).catch(() => null);
        const chunkIds = Array.isArray(res?.created) ? res.created : (Array.isArray(res?.ids) ? res.ids : []);
        if (!chunkIds.length) break;
        fallbackIds.push(...chunkIds);
      }
      if (!fallbackIds.length) return [];
      const refreshed = await listContainers({ force: true });
      const freshById = new Map(refreshed.map(c => [c.id, c]));
      return fallbackIds.map(id => {
        const c = freshById.get(id);
        return c || { id, containerNo: parseContainerNo(id), vaultUid: '', label: id };
      });
    }

    const deletingContainerIds = new Set();
    async function deleteContainersViaEngine(containerIds, opts = {}) {
      const wanted = [...new Set((containerIds || []).map(id => String(id || '').trim()).filter(Boolean))]
        .filter(id => !deletingContainerIds.has(id));
      if (!wanted.length) return { deleted: [], softDeleted: [], failures: [] };
      const permanent = Boolean(opts && opts.permanent);
      const softIds = !permanent
        ? (Array.isArray(opts?.softIds) ? opts.softIds : wanted)
        : [];
      for (const id of wanted) deletingContainerIds.add(id);
      const deleted = [];
      const softDeleted = [];
      const failures = [];
      try {
        let handledByEngine = false;
        if (engine && typeof engine.dispatch === 'function') {
          try {
            const res = await engine.dispatch({
              type: 'account.delete',
              ids: wanted,
              confirmed: true,
              permanent,
              ...(softIds.length ? { softIds } : {})
            });
            if (res && (Array.isArray(res.deleted) || Array.isArray(res.softDeleted) || Array.isArray(res.failures))) {
              handledByEngine = true;
              if (Array.isArray(res.deleted)) deleted.push(...res.deleted);
              if (Array.isArray(res.softDeleted)) softDeleted.push(...res.softDeleted);
              if (Array.isArray(res.failures)) failures.push(...res.failures);
            }
          } catch (err) {
            failures.push(String(err?.message || err));
          }
        }
        if (!handledByEngine && permanent && api?.contextualIdentities?.remove) {
          for (const id of wanted) {
            try {
              await api.contextualIdentities.remove(id);
              deleted.push(id);
            } catch (err) {
              failures.push(`${id}: ${String(err?.message || err)}`);
            }
          }
        }
        const softSet = new Set(softDeleted);
        const hardDeleted = deleted.filter(id => !softSet.has(id));
        if (hardDeleted.length) {
          const dt = typeof getDolaTasks === 'function' ? getDolaTasks() : null;
          if (dt && typeof dt.deleteAccount === 'function') {
            for (const id of hardDeleted) {
              await dt.deleteAccount(id).catch(() => {});
            }
          }
        }
        if (deleted.length || softDeleted.length) {
          invalidateLiveContainersCache();
        }
        return { deleted, softDeleted, failures };
      } finally {
        for (const id of wanted) deletingContainerIds.delete(id);
      }
    }

    // Reconciles 1:1 container bindings without EVER stealing unrelated idle containers or auto-creating unless explicitly requested.
    async function reconcileContainerBindings(doc, {
      preferred = null,
      autoCreateContainers = false,
      targetCreateUuids = null,
      createPrefix = '账号',
      syncGroup = true,
      allowEmailFallback = true,
      containers: providedContainers = null
    } = {}) {
      if (!doc) return { changed: false, createdContainers: 0, createdIds: [] };
      const containers = Array.isArray(providedContainers) ? providedContainers : await listContainers();
      const emailMap = getFlowEmailMap();
      const snap = K.inspectDatabase(doc);
      const platformByUuid = buildEntryPlatformMap(doc, snap.entries);
      const accountEntries = snap.entries.filter(e => e.entryKind !== 'api');
      const { matchedByEntryUuid } = matchEntriesToLiveContainers(
        accountEntries,
        containers,
        emailMap,
        preferred,
        allowEmailFallback,
        platformByUuid
      );

      const credContainerIds = new Set();
      const otpContainerIds = new Set();
      const unboundEntries = [];
      const matchedByEmail = new Map();
      const matchedByRef = new Map();
      let changed = false;

      for (const e of accountEntries) {
        const matched = matchedByEntryUuid.get(e.uuid) || null;
        if (matched) {
          const ek = emailKey(e.username);
          if (ek && !matchedByEmail.has(ek)) matchedByEmail.set(ek, matched);
          if (e.containerUid && !matchedByRef.has(`uid:${e.containerUid}`)) matchedByRef.set(`uid:${e.containerUid}`, { container: matched, entries: [] });
          if (e.containerId && !matchedByRef.has(`cid:${e.containerId}`)) matchedByRef.set(`cid:${e.containerId}`, { container: matched, entries: [] });
          if (e.containerUid) matchedByRef.get(`uid:${e.containerUid}`)?.entries.push(e);
          if (e.containerId) matchedByRef.get(`cid:${e.containerId}`)?.entries.push(e);
          if (e.hasPassword || e.username) credContainerIds.add(matched.id);
          if (e.hasOtp) otpContainerIds.add(matched.id);
          const nextNo = parseContainerNo(matched.id, matched.containerNo);
          const nextUid = matched.vaultUid || e.containerUid || '';
          const nextName = matched.label || '';
          if (
            e.containerId !== matched.id
            || e.containerNo !== nextNo
            || (nextUid && e.containerUid !== nextUid)
            || e.containerName !== nextName
          ) {
            K.upsertEntry(doc, {
              uuid: e.uuid,
              containerId: matched.id,
              containerNo: nextNo,
              containerUid: nextUid,
              containerName: nextName
            });
            changed = true;
          }
        } else {
          unboundEntries.push(e);
        }
      }

      const createdIds = [];
      if (autoCreateContainers && unboundEntries.length > 0) {
        const toCreate = targetCreateUuids instanceof Set
          ? unboundEntries.filter(e => targetCreateUuids.has(e.uuid))
          : unboundEntries;
        if (toCreate.length > 0) {
          const uniqueCreateList = [];
          const seenCreateEmails = new Map();
          const seenCreateRefs = new Map();
          const dupCreateEntries = [];
          const canGroupSecondary = (entry, existingList) => {
            const eEk = emailKey(entry.username);
            const primEk = existingList.map(x => emailKey(x.username)).find(Boolean) || '';
            if (eEk && primEk && eEk !== primEk) return false;
            const eScope = getEntryScopeKey(entry, platformByUuid);
            return !existingList.some(x => getEntryScopeKey(x, platformByUuid) === eScope);
          };
          const bindEntryToContainer = (e, c) => {
            if (!c || !c.id) return;
            const cNo = parseContainerNo(c.id, c.containerNo);
            if (e.hasPassword || e.username) credContainerIds.add(c.id);
            if (e.hasOtp) otpContainerIds.add(c.id);
            K.upsertEntry(doc, {
              uuid: e.uuid,
              containerId: c.id,
              containerNo: cNo,
              containerUid: c.vaultUid || '',
              containerName: c.label || ''
            });
            changed = true;
          };
          for (const e of toCreate) {
            const ek = emailKey(e.username);
            if (ek && matchedByEmail.has(ek)) {
              bindEntryToContainer(e, matchedByEmail.get(ek));
              continue;
            }
            const uidRefKey = e.containerUid ? `uid:${e.containerUid}` : '';
            const cidRefKey = e.containerId ? `cid:${e.containerId}` : '';
            const existingRefHit = (uidRefKey && matchedByRef.get(uidRefKey)) || (cidRefKey && matchedByRef.get(cidRefKey)) || null;
            if (existingRefHit && canGroupSecondary(e, existingRefHit.entries)) {
              existingRefHit.entries.push(e);
              bindEntryToContainer(e, existingRefHit.container);
              continue;
            }
            if (ek && seenCreateEmails.has(ek)) {
              const bucket = seenCreateEmails.get(ek);
              bucket.entries.push(e);
              dupCreateEntries.push({ entry: e, primaryEntry: bucket.primary });
              continue;
            }
            const seenRefHit = (uidRefKey && seenCreateRefs.get(uidRefKey)) || (cidRefKey && seenCreateRefs.get(cidRefKey)) || null;
            if (seenRefHit && canGroupSecondary(e, seenRefHit.entries)) {
              seenRefHit.entries.push(e);
              dupCreateEntries.push({ entry: e, primaryEntry: seenRefHit.primary });
              continue;
            }
            const groupRec = { primary: e, entries: [e] };
            if (ek) seenCreateEmails.set(ek, groupRec);
            if (uidRefKey && !seenCreateRefs.has(uidRefKey)) seenCreateRefs.set(uidRefKey, groupRec);
            if (cidRefKey && !seenCreateRefs.has(cidRefKey)) seenCreateRefs.set(cidRefKey, groupRec);
            uniqueCreateList.push(e);
          }
          const createdByEntryUuid = new Map();
          if (uniqueCreateList.length > 0) {
            const createdItems = await createContainersViaEngine(uniqueCreateList, createPrefix, syncGroup);
            for (let i = 0; i < uniqueCreateList.length && i < createdItems.length; i++) {
              const e = uniqueCreateList[i];
              const c = createdItems[i];
              if (!c || !c.id) continue;
              bindEntryToContainer(e, c);
              createdByEntryUuid.set(e.uuid, c);
              matchedByEntryUuid.set(e.uuid, c);
              createdIds.push(c.id);
            }
          }
          for (const { entry, primaryEntry } of dupCreateEntries) {
            const c = createdByEntryUuid.get(primaryEntry.uuid);
            if (c && c.id) {
              bindEntryToContainer(entry, c);
              matchedByEntryUuid.set(entry.uuid, c);
            }
          }
        }
      }

      const nextBoundList = [...credContainerIds];
      const nextOtpList = [...otpContainerIds];
      if (
        JSON.stringify(cfg.boundContainerIds || []) !== JSON.stringify(nextBoundList)
        || JSON.stringify(cfg.otpContainerIds || []) !== JSON.stringify(nextOtpList)
      ) {
        cfg.boundContainerIds = nextBoundList;
        cfg.otpContainerIds = nextOtpList;
        await saveCfg();
      }
      invalidateSyncCache();
      const finalContainers = createdIds.length > 0 ? await listContainers({ force: true }) : containers;
      const finalSnap = changed ? K.inspectDatabase(doc) : snap;
      return { changed, createdContainers: createdIds.length, createdIds, containers: finalContainers, snap: finalSnap, matchedByEntryUuid, platformByUuid };
    }

    function isSecondaryOnContainer(entry, entriesOnSameCid, platformByUuid = null, knownEmail = '') {
      if (!entry || entry.entryKind === 'api') return true;
      if (!Array.isArray(entriesOnSameCid) || entriesOnSameCid.length <= 1) return false;
      const primary = pickPrimaryEntryForContainer(entriesOnSameCid, platformByUuid, knownEmail);
      return Boolean(primary && primary.uuid !== entry.uuid);
    }

    async function refreshUnlockedEmailsCache(doc, precomputed = null) {
      if (!doc || doc.session.isDestroyed()) {
        unlockedEmailsByCid = {};
        return unlockedEmailsByCid;
      }
      const containers = precomputed?.containers || await listContainers();
      const snap = precomputed?.snap || K.inspectDatabase(doc);
      const platformByUuid = precomputed?.platformByUuid || buildEntryPlatformMap(doc, snap.entries);
      const emailMap = getFlowEmailMap();
      const matchedByEntryUuid = precomputed?.matchedByEntryUuid
        || matchEntriesToLiveContainers(snap.entries, containers, emailMap, null, true, platformByUuid).matchedByEntryUuid;
      const byCid = new Map();
      for (const e of snap.entries) {
        if (!e || e.entryKind === 'api') continue;
        const matched = matchedByEntryUuid.get(e.uuid);
        if (!matched || !matched.id) continue;
        let list = byCid.get(matched.id);
        if (!list) {
          list = [];
          byCid.set(matched.id, list);
        }
        list.push(e);
      }
      const nextMap = {};
      for (const [cid, entriesOnCid] of byCid.entries()) {
        const primary = pickPrimaryEntryForContainer(entriesOnCid, platformByUuid, emailMap[cid] || '') || entriesOnCid[0];
        const mailHolder = (primary?.username && /@/.test(primary.username))
          ? primary
          : entriesOnCid.find(e => e.username && /@/.test(e.username));
        if (mailHolder?.username && /@/.test(mailHolder.username)) {
          nextMap[cid] = String(mailHolder.username).trim();
        }
      }
      unlockedEmailsByCid = nextMap;
      return unlockedEmailsByCid;
    }

    function triggerAuthTypeDetection(opts = null) {
      if (!engine || typeof engine.dispatch !== 'function') return;
      const payload = {
        type: 'account.detectAuthTypes',
        staleOnly: opts?.staleOnly !== false,
        ...(Array.isArray(opts?.ids) && opts.ids.length ? { ids: opts.ids } : {})
      };
      (async () => {
        try {
          await engine.dispatch(payload);
        } catch (_) {}
      })();
    }

    async function syncEmailsToFlowAccountPool(doc, newlyImportedContainerIds = [], precomputed = null) {
      const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
      if (!doc || !ft || typeof ft.dispatch !== 'function') return;
      const containers = precomputed?.containers || await listContainers();
      const snap = precomputed?.snap || K.inspectDatabase(doc);
      const platformByUuid = buildEntryPlatformMap(doc, snap.entries);
      const emailMap = getFlowEmailMap();
      const matchedByEntryUuid = precomputed?.matchedByEntryUuid
        || matchEntriesToLiveContainers(snap.entries, containers, emailMap, null, true, platformByUuid).matchedByEntryUuid;
      const newSet = new Set(newlyImportedContainerIds || []);
      const byCid = new Map();
      for (const e of snap.entries) {
        if (e.entryKind === 'api') continue;
        const matched = matchedByEntryUuid.get(e.uuid);
        if (!matched) continue;
        let list = byCid.get(matched.id);
        if (!list) {
          list = [];
          byCid.set(matched.id, list);
        }
        list.push(e);
      }
      const syncItems = [];
      for (const [cid, entriesOnCid] of byCid.entries()) {
        const primary = pickPrimaryEntryForContainer(entriesOnCid, platformByUuid, emailMap[cid] || '') || entriesOnCid[0];
        const mailHolder = (primary?.username && /@/.test(primary.username))
          ? primary
          : entriesOnCid.find(e => e.username && /@/.test(e.username));
        syncItems.push({
          id: cid,
          email: (mailHolder?.username && /@/.test(mailHolder.username)) ? mailHolder.username.trim() : '',
          hasCreds: entriesOnCid.some(e => Boolean(e.username && e.hasPassword)),
          isNewImport: newSet.has(cid)
        });
      }
      if (syncItems.length) {
        const synced = await ft.dispatch({ op: 'syncVaultAccounts', items: syncItems }).catch(() => null);
        if (synced === null) {
          for (const it of syncItems) {
            if (it.email) await ft.dispatch({ op: 'setEmail', id: it.id, email: it.email }).catch(() => {});
          }
        }
      }
    }

    async function persistCurrentDoc() {
      invalidateSyncCache();
      clearPersistTimer();
      docDirty = false;
      if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
      let bytes = await K.saveKdbxDocumentToBytes(currentDoc);
      let b64 = K.bytesToB64(bytes);

      if (cfg.kdbxPath) {
        let expectedSha = lastDiskSha256;
        let mergedExternal = false;

        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await hostInternal('/internal/kdbx-write', {
            path: cfg.kdbxPath,
            base64: b64,
            expectedSha256: expectedSha
          }, 25000);

          if (!res) {
            throw Error('无法连接本机文件桥接服务，写入本地 .kdbx 文件失败');
          }

          if (res.status === 409 && res.data?.conflict && res.data?.diskBase64 && attempt < 2) {
            // External KeePass / KeePassXC edited the .kdbx simultaneously: lossless UUID+timestamp merge & retry!
            const diskBytes = C.b64ToBytes(res.data.diskBase64);
            const comp = K.getDocCompositeKeyBytes(currentDoc);
            try {
              const remoteDoc = await K.openKdbxDocument(diskBytes, '', null, comp);
              try {
                K.mergeKdbxDocuments(currentDoc, remoteDoc);
              } finally {
                K.destroyKdbxDocument ? K.destroyKdbxDocument(remoteDoc) : remoteDoc.session.destroy();
              }
            } finally {
              comp.fill(0);
            }
            await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
            if (!syncingRuntimeApi) {
              await syncDocApiKeysToRuntime(currentDoc);
            }
            bytes = await K.saveKdbxDocumentToBytes(currentDoc);
            b64 = K.bytesToB64(bytes);
            expectedSha = res.data.diskSha256 || '';
            mergedExternal = true;
            continue;
          }

          if (!res.okHttp || !res.data?.ok) {
            throw Error(res.data?.error || '写入本地 .kdbx 文件失败');
          }
          lastDiskSha256 = res.data.sha256 || '';
          lastDiskMtime = res.data.mtime || 0;
          lastDiskSize = res.data.size || bytes.byteLength;
          schedulePostWriteDiskRecheck(500);
          if (mergedExternal) {
            await syncEmailsToFlowAccountPool(currentDoc);
          }
          return { mergedExternal };
        }
      }

      if (DB && typeof DB.set === 'function') {
        await DB.set(IDB_FALLBACK_KEY, b64);
      } else {
        await api.storage.local.set({ [IDB_FALLBACK_KEY]: b64 });
      }
      cfg.idbStored = true;
      await saveCfg();
      const sha = await C.sha256(bytes);
      lastDiskSha256 = C.bytesToHex(sha);
      lastDiskSize = bytes.byteLength;
      return { mergedExternal: false };
    }

    // Real-time background watcher: automatically detects external KeePass / KeePassXC saves without any manual sync button
    async function pollExternalDiskChangeOnce() {
      if (watchBusy || docDirty || persistInFlight || !currentDoc || currentDoc.session.isDestroyed() || !cfg.kdbxPath || !HOST_BASE) return false;
      watchBusy = true;
      try {
        const stat = await hostInternal('/internal/kdbx-stat', { path: cfg.kdbxPath }, 4000);
        if (!stat || !stat.okHttp || !stat.data?.exists) return false;
        const mtime = stat.data.mtime || 0;
        const size = stat.data.size || 0;
        if (lastDiskMtime > 0 && mtime === lastDiskMtime && size === lastDiskSize) {
          return false;
        }
        return await serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed() || !cfg.kdbxPath) return false;
          if (lastDiskMtime > 0 && mtime === lastDiskMtime && size === lastDiskSize) return false;
          const res = await hostInternal('/internal/kdbx-read', { path: cfg.kdbxPath }, 15000);
          if (!res || !res.okHttp || !res.data?.ok) return false;
          lastDiskMtime = res.data.mtime || 0;
          lastDiskSize = res.data.size || 0;
          if (!res.data.sha256 || res.data.sha256 === lastDiskSha256) return false;

          const diskBytes = C.b64ToBytes(res.data.base64);
          const comp = K.getDocCompositeKeyBytes(currentDoc);
          try {
            const remoteDoc = await K.openKdbxDocument(diskBytes, '', null, comp);
            try { K.mergeKdbxDocuments(currentDoc, remoteDoc); }
            finally { K.destroyKdbxDocument ? K.destroyKdbxDocument(remoteDoc) : remoteDoc.session.destroy(); }
          } finally {
            comp.fill(0);
          }
          lastDiskSha256 = res.data.sha256;
          const pairRes = await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
          const apiPatched = await syncDocApiKeysToRuntime(currentDoc);
          if (pairRes.changed || apiPatched) {
            await persistCurrentDoc();
          }
          await refreshUnlockedEmailsCache(currentDoc);
          await syncEmailsToFlowAccountPool(currentDoc);
          triggerAuthTypeDetection();
          bumpRev();
          notifyChanged();
          return true;
        });
      } catch (_) {
        return false;
      } finally {
        watchBusy = false;
      }
    }

    function clearPostWriteDiskRecheck() {
      if (postWriteRecheckTimer) {
        clearTimeout(postWriteRecheckTimer);
        postWriteRecheckTimer = null;
      }
    }

    function schedulePostWriteDiskRecheck(delayMs = 500) {
      clearPostWriteDiskRecheck();
      if (!HOST_BASE || !cfg.kdbxPath || !currentDoc || currentDoc.session.isDestroyed()) return;
      postWriteRecheckTimer = setTimeout(() => {
        postWriteRecheckTimer = null;
        void pollExternalDiskChangeOnce();
      }, Math.max(50, Number(delayMs) || 500));
      if (typeof postWriteRecheckTimer?.unref === 'function') postWriteRecheckTimer.unref();
    }

    function ensureExternalWatcherRunning() {
      if (watchTimer || !HOST_BASE || WATCH_INTERVAL_MS <= 0 || !cfg.kdbxPath || !currentDoc || currentDoc.session.isDestroyed()) return;
      watchTimer = setInterval(() => {
        if (!currentDoc || currentDoc.session.isDestroyed() || !cfg.kdbxPath) {
          stopExternalWatcher();
          return;
        }
        void pollExternalDiskChangeOnce();
      }, WATCH_INTERVAL_MS);
      if (typeof watchTimer?.unref === 'function') watchTimer.unref();
    }

    function stopExternalWatcher() {
      clearPostWriteDiskRecheck();
      if (watchTimer) {
        clearInterval(watchTimer);
        watchTimer = null;
      }
    }

    function stopIdleLockTimer() {
      if (idleLockTimer) {
        clearInterval(idleLockTimer);
        idleLockTimer = null;
      }
    }

    async function lockVaultSession() {
      stopExternalWatcher();
      stopIdleLockTimer();
      await flushPersist().catch(() => {});
      return serializeOp(async () => {
        stopExternalWatcher();
        stopIdleLockTimer();
        clearPersistTimer();
        docDirty = false;
        if (currentDoc) {
          const docToWipe = currentDoc;
          currentDoc = null;
          try { K.destroyKdbxDocument ? K.destroyKdbxDocument(docToWipe) : docToWipe.session.destroy(); } catch (_) {}
        }
        unlockedEmailsByCid = {};
        lastActivityAt = 0;
        // 云端 AI / 远程 MCP、Gemini TTS、ElevenLabs TTS、Google 网盘独立于密码库锁定状态，锁定密码库后保持可用
        bumpRev();
        notifyChanged();
        return buildStateSnapshot();
      });
    }

    async function checkIdleLockOnce() {
      // 密码库闲置自动锁定已取消：解锁后常驻内存，不再定时锁库
      return false;
    }

    function ensureIdleLockTimerRunning() {
      // 密码库闲置自动锁定已取消，不再启动定时锁库定时器
      stopIdleLockTimer();
    }

    async function readKeyfileBytes(keyfilePath, keyfileBase64) {
      if (keyfileBase64) return C.b64ToBytes(keyfileBase64);
      if (keyfilePath) {
        const res = await hostInternal('/internal/kdbx-read', { path: keyfilePath }, 15000);
        if (!res || !res.okHttp || !res.data?.ok) {
          throw Error(res?.data?.error || '读取密钥文件失败：' + keyfilePath);
        }
        return C.b64ToBytes(res.data.base64);
      }
      return null;
    }

    async function migrateLegacyIntoDoc(doc, containers) {
      const legacy = await getLegacyAccountsForMigration();
      if (!legacy.length) return 0;
      const existing = K.inspectDatabase(doc).entries;
      const byContainer = new Set(existing.map(e => e.containerId).filter(Boolean));
      const byEmail = new Set(existing.map(e => (e.username || '').toLowerCase()).filter(Boolean));
      const cMap = new Map(containers.map(c => [c.id, c]));
      let added = 0;

      for (const item of legacy) {
        if (!item.email && !item.password) continue;
        if (byContainer.has(item.id) || (item.email && byEmail.has(item.email.toLowerCase()))) continue;
        const c = cMap.get(item.id);
        const cId = c ? c.id : (item.id || '');
        const cLabel = c ? c.label : (item.name || '');
        const grpName = (c?.groupName && c.groupName !== '未分组') ? c.groupName : 'Google';
        K.upsertEntry(doc, {
          groupName: grpName,
          title: cLabel || item.email || 'Google 账号',
          username: item.email || '',
          password: item.password || '',
          otpSecret: item.twoFactorCode || undefined,
          url: 'https://accounts.google.com',
          notes: '',
          containerId: cId,
          containerNo: parseContainerNo(cId, c?.containerNo),
          containerUid: c?.vaultUid || '',
          containerName: cLabel
        });
        added++;
      }
      cfg.migratedLegacy = true;
      await saveCfg();
      return added;
    }

    async function ensureDefaultVaultProbed() {
      if (!cfg.unloadedManually && !cfg.kdbxPath && !cfg.idbStored && HOST_BASE) {
        const defPick = await hostInternal('/internal/kdbx-pick', { mode: 'default', defaultName: '密码库.kdbx' }, 4000);
        if (defPick && defPick.okHttp && defPick.data?.exists && defPick.data?.path) {
          cfg.kdbxPath = defPick.data.path;
          cfg.fileName = defPick.data.leafName || '密码库.kdbx';
          await saveCfg();
        }
      }
    }

    async function buildStateSnapshot(precomputed = null) {
      await ready;
      await ensureDefaultVaultProbed();
      const containers = precomputed?.containers || await listContainers();
      const recycledAccounts = precomputed?.recycledAccounts || await listRecycledContainers();
      const configured = Boolean(cfg.kdbxPath || cfg.idbStored);
      const unlocked = Boolean(currentDoc && !currentDoc.session.isDestroyed());
      const legacySum = (!cfg.unloadedManually && (!cfg.migratedLegacy || !cfg.migratedApiKeys))
        ? await getLegacySummary()
        : { count: 0, apiCount: 0, withPassword: 0, legacyVaultLocked: false };
      const nowMs = Date.now();
      const totpRemaining = Math.max(1, Math.ceil((30000 - (nowMs % 30000)) / 1000));

      if (!unlocked) {
        return {
          rev: vaultRev,
          configured,
          unlocked: false,
          unloadedManually: Boolean(cfg.unloadedManually),
          kdbxPath: cfg.kdbxPath || '',
          fileName: cfg.fileName || '',
          keyfilePath: cfg.keyfilePath || '',
          keyfileName: cfg.keyfileName || '',
          legacyCount: (cfg.migratedLegacy || cfg.unloadedManually) ? 0 : (legacySum.count || 0),
          legacyApiCount: (cfg.migratedApiKeys || cfg.unloadedManually) ? 0 : (legacySum.apiCount || 0),
          legacyWithPassword: cfg.unloadedManually ? 0 : (legacySum.withPassword || 0),
          legacyVaultLocked: cfg.unloadedManually ? false : Boolean(legacySum.legacyVaultLocked),
          containers,
          recycledAccounts,
          groups: [],
          entries: [],
          recycleBin: { uuid: '', count: 0, entries: [], groups: [] },
          recycleBinCount: 0,
          unboundAccountCount: 0,
          unboundCount: 0,
          totpRemaining,
          idleLockMinutes: normalizeIdleLockMinutes(cfg.idleLockMinutes, 30)
        };
      }

      const dbSnap = precomputed?.snap || K.inspectDatabase(currentDoc);
      const platformByUuid = precomputed?.platformByUuid || buildEntryPlatformMap(currentDoc, dbSnap.entries);
      const rawRecycleBin = typeof K.readRecycleBin === 'function'
        ? K.readRecycleBin(currentDoc)
        : { uuid: '', count: 0, entries: [], groups: [] };
      const recycledIdSet = new Set(recycledAccounts.map(c => c.id));
      const recycleBin = {
        ...rawRecycleBin,
        entries: (rawRecycleBin.entries || []).map(item => {
          const meta = readRecycledEntryContainerMeta(currentDoc, item.uuid);
          const containerId = meta.containerId || '';
          return {
            ...item,
            containerId,
            containerPreserved: Boolean(containerId && recycledIdSet.has(containerId))
          };
        })
      };
      const matchedByEntryUuid = precomputed?.matchedByEntryUuid
        || matchEntriesToLiveContainers(dbSnap.entries, containers, getFlowEmailMap(), null, true, platformByUuid).matchedByEntryUuid;
      let unboundAccountCount = 0;
      const entries = dbSnap.entries.map(e => {
        const bamPlatform = platformByUuid.get(e.uuid) || '';
        if (e.entryKind === 'api') {
          return {
            ...e,
            bamPlatform,
            containerBound: false,
            containerId: '',
            containerNo: '',
            containerUid: '',
            containerName: '',
            savedContainerNo: ''
          };
        }
        const matched = matchedByEntryUuid.get(e.uuid) || null;
        if (matched) {
          const liveNo = parseContainerNo(matched.id, matched.containerNo);
          return {
            ...e,
            bamPlatform,
            containerBound: true,
            containerId: matched.id,
            containerNo: liveNo,
            containerUid: matched.vaultUid || e.containerUid || '',
            containerName: matched.label,
            savedContainerNo: liveNo || e.containerNo || ''
          };
        }
        unboundAccountCount++;
        return {
          ...e,
          bamPlatform,
          containerBound: false,
          containerId: '',
          containerNo: '',
          containerUid: e.containerUid || '',
          containerName: '',
          savedContainerNo: e.containerNo || parseContainerNo(e.containerId) || ''
        };
      });

      return {
        rev: vaultRev,
        configured: true,
        unlocked: true,
        unloadedManually: false,
        dbName: dbSnap.rootName,
        rootUuid: dbSnap.rootUuid,
        kdbxPath: cfg.kdbxPath || '',
        fileName: cfg.fileName || (cfg.kdbxPath ? cfg.kdbxPath.split(/[\\/]/).pop() : '密码库.kdbx'),
        keyfilePath: cfg.keyfilePath || '',
        keyfileName: cfg.keyfileName || '',
        legacyCount: 0,
        containers,
        recycledAccounts,
        groups: dbSnap.groups,
        entries,
        recycleBin,
        recycleBinCount: recycleBin.count || 0,
        unboundAccountCount,
        unboundCount: unboundAccountCount,
        totpRemaining,
        idleLockMinutes: normalizeIdleLockMinutes(cfg.idleLockMinutes, 30)
      };
    }

    async function scheduleClipboardScrub(secretValue) {
      const sec = Number(cfg.autoClearSec) || 20;
      if (sec <= 0 || !secretValue || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
      const hashHex = C.bytesToHex(await C.sha256(C.utf8Enc.encode(secretValue)));
      lastCopiedHash = hashHex;
      clearTimeout(clipTimer);
      clipTimer = setTimeout(async () => {
        if (lastCopiedHash !== hashHex) return;
        try {
          if (typeof navigator.clipboard.readText === 'function') {
            const cur = await navigator.clipboard.readText().catch(() => null);
            if (cur !== null) {
              const curHash = C.bytesToHex(await C.sha256(C.utf8Enc.encode(cur)));
              if (curHash !== hashHex) return;
            }
          }
          await navigator.clipboard.writeText('');
        } catch (_) {}
      }, sec * 1000);
      if (typeof clipTimer?.unref === 'function') clipTimer.unref();
    }

    // Internal 3-tier credential lookup for Flow / Vids / HeyGen / GPT / Dola / Muses auto-login:
    // 1) Entry matching container (containerUid/containerId) AND matching bam_platform or URL eTLD+1
    // 2) Entry matching container's primary emailKey(UserName) AND matching bam_platform or URL eTLD+1
    // 3) Fallback to container's primary identity entry
    async function resolveEntryForContainer(containerId, { containerLabel = '', targetPlatformOrUrl = '' } = {}) {
      await ready;
      if (!currentDoc || currentDoc.session.isDestroyed()) return null;
      touchActivity();
      const dbSnap = K.inspectDatabase(currentDoc);
      const platformByUuid = buildEntryPlatformMap(currentDoc, dbSnap.entries);
      const containers = await listContainers();
      const emailMap = getFlowEmailMap();
      const { matchedByEntryUuid } = matchEntriesToLiveContainers(dbSnap.entries, containers, emailMap, null, true, platformByUuid);

      const wantLabel = String(containerLabel || '').trim().toLowerCase();
      let targetContainer = containerId ? containers.find(c => c.id === containerId) : null;
      if (!targetContainer && wantLabel) {
        targetContainer = containers.find(c =>
          String(c.label || '').trim().toLowerCase() === wantLabel
          || String(c.name || '').trim().toLowerCase() === wantLabel
        ) || null;
      }
      const targetCid = targetContainer?.id || String(containerId || '').trim();
      const targetUid = targetContainer?.vaultUid || '';
      const targetNo = parseContainerNo(targetCid, targetContainer?.containerNo);

      const accountEntries = dbSnap.entries.filter(e => e.entryKind !== 'api');
      const containerEntries = [];
      const seenUuids = new Set();
      const pushContainerEntry = e => {
        if (e && !seenUuids.has(e.uuid)) {
          seenUuids.add(e.uuid);
          containerEntries.push(e);
        }
      };

      for (const e of accountEntries) {
        const matched = matchedByEntryUuid.get(e.uuid);
        if (matched && targetCid && matched.id === targetCid) {
          pushContainerEntry(e);
        } else if (matched && !targetCid && wantLabel && String(matched.label || '').trim().toLowerCase() === wantLabel) {
          pushContainerEntry(e);
        }
      }
      for (const e of accountEntries) {
        if (seenUuids.has(e.uuid)) continue;
        const matched = matchedByEntryUuid.get(e.uuid);
        if (matched && targetCid && matched.id !== targetCid) continue;
        const matchesDirectUid = Boolean(targetUid && e.containerUid && e.containerUid === targetUid);
        const matchesDirectId = Boolean(targetCid && e.containerId && e.containerId === targetCid);
        const matchesDirectNo = Boolean(targetNo && !e.containerId && e.containerNo && e.containerNo === targetNo);
        if (matchesDirectUid || matchesDirectId || matchesDirectNo) {
          const knownEk = targetCid ? emailKey(emailMap[targetCid]) : '';
          const entryEk = emailKey(e.username);
          if (!knownEk || !entryEk || knownEk === entryEk || matchesDirectUid) {
            pushContainerEntry(e);
          }
        }
      }
      if (!containerEntries.length && wantLabel) {
        for (const e of accountEntries) {
          const matched = matchedByEntryUuid.get(e.uuid);
          if (matched && String(matched.label || '').trim().toLowerCase() === wantLabel) {
            pushContainerEntry(e);
          } else if (!matched && !e.containerId && !e.containerNo && !e.containerUid && String(e.containerName || '').trim().toLowerCase() === wantLabel) {
            pushContainerEntry(e);
          }
        }
      }

      const primaryEntry = pickPrimaryEntryForContainer(containerEntries, platformByUuid, targetCid ? (emailMap[targetCid] || '') : '');
      const primaryEk = emailKey(primaryEntry?.username)
        || (targetCid ? emailKey(emailMap[targetCid]) : '')
        || emailKey(containerEntries.find(e => emailKey(e.username))?.username)
        || emailKey(containerLabel)
        || '';

      const target = parseTargetPlatformOrUrl(targetPlatformOrUrl);
      let chosen = null;

      if (target.hasTarget) {
        // Tier 1: Matching container (containerUid/containerId) AND matching bam_platform or URL eTLD+1
        let bestTier1 = null;
        let bestScore1 = 0;
        for (const e of containerEntries) {
          const sc = scoreEntryForTarget(e, platformByUuid, target);
          if (sc > bestScore1 || (sc > 0 && sc === bestScore1 && e.hasPassword && !bestTier1?.hasPassword)) {
            bestScore1 = sc;
            bestTier1 = e;
          }
        }
        if (bestTier1) {
          chosen = bestTier1;
        } else if (primaryEk) {
          // Tier 2: Matching container's primary emailKey(UserName) AND matching bam_platform or URL eTLD+1
          let bestTier2 = null;
          let bestScore2 = 0;
          for (const e of accountEntries) {
            if (emailKey(e.username) !== primaryEk) continue;
            const matched = matchedByEntryUuid.get(e.uuid);
            if (matched && targetCid && matched.id !== targetCid) continue;
            const sc = scoreEntryForTarget(e, platformByUuid, target);
            if (sc > bestScore2 || (sc > 0 && sc === bestScore2 && e.hasPassword && !bestTier2?.hasPassword)) {
              bestScore2 = sc;
              bestTier2 = e;
            }
          }
          if (bestTier2) chosen = bestTier2;
        }
      }

      // Tier 3: Fallback to container's primary identity entry
      if (!chosen) chosen = primaryEntry;
      if (!chosen) return null;

      const det = K.readEntrySecretDetail(currentDoc, chosen.uuid);
      return {
        entry: chosen,
        det,
        bamPlatform: platformByUuid.get(det.uuid) || '',
        containerId: det.containerId || targetCid,
        containerUid: det.containerUid || targetUid
      };
    }

    async function getForContainer(containerId, containerLabel = '', targetPlatformOrUrl = '') {
      let label = containerLabel;
      let target = targetPlatformOrUrl;
      if (containerLabel && typeof containerLabel === 'object') {
        label = containerLabel.containerLabel ?? containerLabel.label ?? '';
        target = containerLabel.targetPlatformOrUrl ?? containerLabel.platform ?? containerLabel.url ?? targetPlatformOrUrl;
      } else if (!target && typeof containerLabel === 'string' && /^https?:\/\//i.test(containerLabel.trim())) {
        target = containerLabel.trim();
        label = '';
      }
      const res = await resolveEntryForContainer(containerId, { containerLabel: label, targetPlatformOrUrl: target });
      if (!res) return null;
      return {
        uuid: res.det.uuid,
        email: res.det.username || '',
        password: res.det.password || '',
        twoFactorCode: res.det.otpSecret || ''
      };
    }

    async function getCredentialForContainer(containerId, targetPlatformOrUrl = '', containerLabel = '') {
      let target = targetPlatformOrUrl;
      let label = containerLabel;
      if (targetPlatformOrUrl && typeof targetPlatformOrUrl === 'object') {
        target = targetPlatformOrUrl.targetPlatformOrUrl ?? targetPlatformOrUrl.platform ?? targetPlatformOrUrl.url ?? '';
        label = targetPlatformOrUrl.containerLabel ?? targetPlatformOrUrl.label ?? containerLabel;
      }
      const res = await resolveEntryForContainer(containerId, { containerLabel: label, targetPlatformOrUrl: target });
      if (!res) return null;
      return {
        uuid: res.det.uuid,
        email: res.det.username || '',
        password: res.det.password || '',
        twoFactorCode: res.det.otpSecret || ''
      };
    }

    async function getEntryForContainer(containerId, targetPlatformOrUrl = '', containerLabel = '') {
      let target = targetPlatformOrUrl;
      let label = containerLabel;
      if (targetPlatformOrUrl && typeof targetPlatformOrUrl === 'object') {
        target = targetPlatformOrUrl.targetPlatformOrUrl ?? targetPlatformOrUrl.platform ?? targetPlatformOrUrl.url ?? '';
        label = targetPlatformOrUrl.containerLabel ?? targetPlatformOrUrl.label ?? containerLabel;
      }
      const res = await resolveEntryForContainer(containerId, { containerLabel: label, targetPlatformOrUrl: target });
      if (!res) return null;
      const d = res.det;
      return {
        uuid: d.uuid,
        title: d.title || '',
        username: d.username || '',
        email: d.username || '',
        password: d.password || '',
        otpSecret: d.otpSecret || '',
        twoFactorCode: d.otpSecret || '',
        url: d.url || '',
        notes: d.notes || '',
        bamPlatform: res.bamPlatform || '',
        containerId: res.containerId || '',
        containerUid: res.containerUid || '',
        customFields: Array.isArray(d.customFields) ? d.customFields : []
      };
    }

    function getSyncEntryIndex() {
      if (!currentDoc || currentDoc.session.isDestroyed()) return null;
      const nowMs = Date.now();
      if (
        syncEntryCache
        && syncEntryCache.docRef === currentDoc
        && syncEntryCache.containersRef === lastLiveContainers
        && (nowMs - syncEntryCache.builtAt) < 30000
      ) {
        return syncEntryCache;
      }
      const dbSnap = K.inspectDatabase(currentDoc);
      const platformByUuid = buildEntryPlatformMap(currentDoc, dbSnap.entries);
      const emailMap = getFlowEmailMap();
      const byId = new Map();
      const entriesById = new Map();
      const byNo = new Map();
      const byUnboundLabel = new Map();
      const addEntryForCid = (cid, e) => {
        if (!cid || !e) return;
        let list = entriesById.get(cid);
        if (!list) {
          list = [];
          entriesById.set(cid, list);
        }
        if (!list.some(x => x.uuid === e.uuid)) list.push(e);
      };
      if (Array.isArray(lastLiveContainers) && lastLiveContainers.length) {
        const { matchedByEntryUuid } = matchEntriesToLiveContainers(dbSnap.entries, lastLiveContainers, emailMap, null, true, platformByUuid);
        for (const e of dbSnap.entries) {
          if (e.entryKind === 'api') continue;
          const matched = matchedByEntryUuid.get(e.uuid);
          if (matched && matched.id) addEntryForCid(matched.id, e);
        }
      }
      for (const e of dbSnap.entries) {
        if (e.entryKind === 'api') continue;
        if (e.containerId) addEntryForCid(e.containerId, e);
        if (e.containerNo && !byNo.has(e.containerNo)) byNo.set(e.containerNo, e);
        if (!e.containerId && !e.containerNo && !e.containerUid && e.containerName) {
          const k = e.containerName.trim().toLowerCase();
          if (k && !byUnboundLabel.has(k)) byUnboundLabel.set(k, e);
        }
      }
      for (const [cid, list] of entriesById.entries()) {
        const prim = pickPrimaryEntryForContainer(list, platformByUuid, emailMap[cid] || '') || list[0];
        if (prim) {
          byId.set(cid, {
            ...prim,
            hasPassword: prim.hasPassword || list.some(x => x.hasPassword),
            hasOtp: prim.hasOtp || list.some(x => x.hasOtp),
            username: prim.username || (list.find(x => x.username)?.username || '')
          });
        }
      }
      syncEntryCache = {
        docRef: currentDoc,
        containersRef: lastLiveContainers,
        builtAt: nowMs,
        byId,
        byNo,
        byUnboundLabel
      };
      return syncEntryCache;
    }

    function findSyncEntryForContainer(containerId, containerLabel = '') {
      const idx = getSyncEntryIndex();
      if (!idx) return null;
      if (containerId && idx.byId.has(containerId)) return idx.byId.get(containerId);
      const cidNo = parseContainerNo(containerId);
      if (cidNo && idx.byNo.has(cidNo)) return idx.byNo.get(cidNo);
      const wantLabel = String(containerLabel || '').trim().toLowerCase();
      if (wantLabel && idx.byUnboundLabel.has(wantLabel)) return idx.byUnboundLabel.get(wantLabel);
      return null;
    }

    function getBoundContainerIds() {
      if (currentDoc && !currentDoc.session.isDestroyed()) {
        const ids = new Set();
        const idx = getSyncEntryIndex();
        if (idx && idx.byId) {
          for (const [cid, e] of idx.byId.entries()) {
            if (cid && e && (e.hasPassword || e.username || e.hasOtp || e.containerId)) {
              ids.add(cid);
            }
          }
        }
        return [...ids];
      }
      return Array.isArray(cfg.boundContainerIds)
        ? [...new Set(cfg.boundContainerIds.map(x => String(x || '').trim()).filter(Boolean))]
        : [];
    }

    function hasBoundContainer(containerId, containerLabel = '') {
      if (currentDoc && !currentDoc.session.isDestroyed()) {
        const e = findSyncEntryForContainer(containerId, containerLabel);
        return Boolean(e && (e.hasPassword || e.username));
      }
      if (containerId && Array.isArray(cfg.boundContainerIds) && cfg.boundContainerIds.length) {
        if (boundIdSetCache.ref !== cfg.boundContainerIds) {
          boundIdSetCache = { ref: cfg.boundContainerIds, set: new Set(cfg.boundContainerIds) };
        }
        if (boundIdSetCache.set.has(containerId)) return true;
      }
      return null;
    }

    function hasOtpForContainer(containerId, containerLabel = '') {
      if (currentDoc && !currentDoc.session.isDestroyed()) {
        const e = findSyncEntryForContainer(containerId, containerLabel);
        return Boolean(e && e.hasOtp);
      }
      if (containerId && Array.isArray(cfg.otpContainerIds) && cfg.otpContainerIds.length) {
        if (otpIdSetCache.ref !== cfg.otpContainerIds) {
          otpIdSetCache = { ref: cfg.otpContainerIds, set: new Set(cfg.otpContainerIds) };
        }
        if (otpIdSetCache.set.has(containerId)) return true;
      }
      return false;
    }

    function extractSyncableGroupLeaf(rawGroupPath) {
      const raw = String(rawGroupPath || '').replace(/^根目录\/+/, '').trim();
      if (!raw) return '';
      if (/^(根目录|默认分组|未分组|回收站|Recycle Bin)$/i.test(raw)) return '';
      if (/(^|\/)\s*API\s*密钥(\/|$)/i.test(raw)) return '';
      const leaf = raw.split('/').pop().trim().slice(0, 60);
      if (!leaf || /^(根目录|默认分组|未分组|回收站|Recycle Bin|API\s*密钥)$/i.test(leaf)) return '';
      return leaf;
    }

    async function syncSidebarGroup(payload) {
      if (!engine || typeof engine.dispatch !== 'function') return;
      await engine.dispatch({ type: 'vault.syncGroup', ...payload }).catch(() => {});
      invalidateLiveContainersCache();
    }

    function findVaultGroupByLeafName(snap, groupName) {
      const want = extractSyncableGroupLeaf(groupName);
      if (!want || !snap || !Array.isArray(snap.groups)) return null;
      const wantLower = want.toLowerCase();
      const candidates = snap.groups.filter(g =>
        g && g.uuid && g.uuid !== snap.rootUuid && !g.isTrash
        && !/(^|\/)\s*API\s*密钥(\/|$)/i.test(String(g.path || g.name || ''))
      );
      return candidates.find(g => String(g.name || '').trim() === want)
        || candidates.find(g => String(g.name || '').trim().toLowerCase() === wantLower)
        || candidates.find(g => extractSyncableGroupLeaf(g.path || g.name).toLowerCase() === wantLower)
        || null;
    }

    const K_PENDING_LOCKED_OPS = 'bam_kp_pending_locked_ops_v1';

    async function readPendingLockedOps() {
      try {
        const box = await api.storage.local.get(K_PENDING_LOCKED_OPS);
        return Array.isArray(box?.[K_PENDING_LOCKED_OPS]) ? box[K_PENDING_LOCKED_OPS] : [];
      } catch (_) {
        return [];
      }
    }

    async function savePendingLockedOps(list) {
      const clean = Array.isArray(list) ? list.slice(-500) : [];
      try {
        if (clean.length) {
          await api.storage.local.set({ [K_PENDING_LOCKED_OPS]: clean });
        } else if (api.storage?.local?.remove) {
          await api.storage.local.remove(K_PENDING_LOCKED_OPS);
        } else {
          await api.storage.local.set({ [K_PENDING_LOCKED_OPS]: [] });
        }
      } catch (_) {}
    }

    async function queueLockedVaultOp(opItem) {
      const configured = Boolean(cfg.kdbxPath || cfg.idbStored);
      if (!configured || !opItem || typeof opItem !== 'object') return false;
      const entry = { ...opItem, queuedAt: Date.now() };
      try { console.info('[KeePassVault] queued locked op:', entry.type, entry); } catch (_) {}
      const prev = await readPendingLockedOps();
      prev.push(entry);
      await savePendingLockedOps(prev);
      return true;
    }

    async function flushPendingLockedOps(doc) {
      if (!doc || doc.session.isDestroyed()) return 0;
      const ops = await readPendingLockedOps();
      if (!ops.length) return 0;
      await savePendingLockedOps([]);
      let applied = 0;
      let snap = K.inspectDatabase(doc);
      for (const item of ops) {
        try {
          if (item.type === 'groupCreate' && item.name) {
            if (!findVaultGroupByLeafName(snap, item.name)) {
              K.createGroup(doc, { name: item.name });
              snap = K.inspectDatabase(doc);
              applied++;
            }
          } else if (item.type === 'groupRename' && item.oldName && item.newName) {
            const hit = findVaultGroupByLeafName(snap, item.oldName);
            if (hit) {
              K.renameGroup(doc, hit.uuid, item.newName);
              snap = K.inspectDatabase(doc);
              applied++;
            }
          } else if (item.type === 'groupRemove' && item.name) {
            const hit = findVaultGroupByLeafName(snap, item.name);
            if (hit && snap.rootUuid) {
              const toRescue = snap.entries
                .filter(e => e.groupUuid === hit.uuid || (hit.path && String(e.groupName || '').startsWith(hit.path + '/')))
                .map(e => e.uuid);
              if (toRescue.length) K.moveEntries(doc, { uuids: toRescue, targetGroupUuid: snap.rootUuid });
              K.deleteGroup(doc, hit.uuid);
              snap = K.inspectDatabase(doc);
              applied++;
            }
          } else if (item.type === 'accountsMove' && Array.isArray(item.ids) && item.ids.length) {
            const cidSet = new Set(item.ids);
            const targetLeaf = extractSyncableGroupLeaf(item.groupName);
            let targetGroupUuid = snap.rootUuid;
            if (targetLeaf) {
              const hit = findVaultGroupByLeafName(snap, targetLeaf);
              targetGroupUuid = hit ? hit.uuid : K.createGroup(doc, { name: targetLeaf });
            }
            const toMove = snap.entries
              .filter(e => e.entryKind !== 'api' && e.containerId && cidSet.has(e.containerId) && e.groupUuid !== targetGroupUuid)
              .map(e => e.uuid);
            if (toMove.length && K.moveEntries(doc, { uuids: toMove, targetGroupUuid }) > 0) {
              snap = K.inspectDatabase(doc);
              applied++;
            }
          } else if (item.type === 'containerRename' && item.containerId && item.label) {
            for (const e of snap.entries) {
              if (e.entryKind !== 'api' && e.containerId === item.containerId && e.containerName !== item.label) {
                K.upsertEntry(doc, { uuid: e.uuid, containerName: item.label, title: item.label });
                applied++;
              }
            }
            snap = K.inspectDatabase(doc);
          } else if (item.type === 'groupsReorder' && Array.isArray(item.names) && item.names.length) {
            if (K.reorderTopGroups(doc, item.names)) {
              snap = K.inspectDatabase(doc);
              applied++;
            }
          }
        } catch (_) {}
      }
      if (applied > 0) invalidateSyncCache();
      try { console.info(`[KeePassVault] flushed ${applied}/${ops.length} queued locked ops on unlock`); } catch (_) {}
      return applied;
    }

    async function onSidebarGroupCreated(groupName) {
      const name = extractSyncableGroupLeaf(groupName);
      if (!name) return;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        await queueLockedVaultOp({ type: 'groupCreate', name });
        return;
      }
      await serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          await queueLockedVaultOp({ type: 'groupCreate', name });
          return;
        }
        const snap = K.inspectDatabase(currentDoc);
        if (findVaultGroupByLeafName(snap, name)) return;
        K.createGroup(currentDoc, { name });
        await persistCurrentDoc().catch(() => {});
        bumpRev();
        notifyChanged();
      });
    }

    async function onSidebarGroupRenamed(oldName, newName) {
      const oldLeaf = extractSyncableGroupLeaf(oldName);
      const newLeaf = extractSyncableGroupLeaf(newName);
      if (!oldLeaf || !newLeaf || oldLeaf === newLeaf) return;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        await queueLockedVaultOp({ type: 'groupRename', oldName: oldLeaf, newName: newLeaf });
        return;
      }
      await serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          await queueLockedVaultOp({ type: 'groupRename', oldName: oldLeaf, newName: newLeaf });
          return;
        }
        const snap = K.inspectDatabase(currentDoc);
        const hit = findVaultGroupByLeafName(snap, oldLeaf);
        if (!hit) return;
        K.renameGroup(currentDoc, hit.uuid, newLeaf);
        await persistCurrentDoc().catch(() => {});
        bumpRev();
        notifyChanged();
      });
    }

    async function onSidebarGroupRemoved(groupName) {
      const leaf = extractSyncableGroupLeaf(groupName);
      if (!leaf) return;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        await queueLockedVaultOp({ type: 'groupRemove', name: leaf });
        return;
      }
      await serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          await queueLockedVaultOp({ type: 'groupRemove', name: leaf });
          return;
        }
        const snap = K.inspectDatabase(currentDoc);
        const hit = findVaultGroupByLeafName(snap, leaf);
        if (!hit || !snap.rootUuid) return;
        // Sidebar group removal preserves accounts ("删除分组（保留账号）"): move entries to root before removing group.
        const toRescue = snap.entries
          .filter(e => e.groupUuid === hit.uuid || (hit.path && String(e.groupName || '').startsWith(hit.path + '/')))
          .map(e => e.uuid);
        if (toRescue.length) {
          K.moveEntries(currentDoc, { uuids: toRescue, targetGroupUuid: snap.rootUuid });
        }
        K.deleteGroup(currentDoc, hit.uuid);
        await persistCurrentDoc().catch(() => {});
        bumpRev();
        notifyChanged();
      });
    }

    async function onSidebarAccountsMoved(containerIds, targetGroupName) {
      const cidSet = new Set((Array.isArray(containerIds) ? containerIds : []).filter(Boolean));
      if (!cidSet.size) return;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        await queueLockedVaultOp({ type: 'accountsMove', ids: [...cidSet], groupName: String(targetGroupName || '') });
        return;
      }
      await serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          await queueLockedVaultOp({ type: 'accountsMove', ids: [...cidSet], groupName: String(targetGroupName || '') });
          return;
        }
        const containers = await listContainers({ force: true });
        const snap = K.inspectDatabase(currentDoc);
        const platformByUuid = buildEntryPlatformMap(currentDoc, snap.entries);
        const { matchedByEntryUuid } = matchEntriesToLiveContainers(snap.entries, containers, getFlowEmailMap(), null, true, platformByUuid);
        const targetLeaf = extractSyncableGroupLeaf(targetGroupName);
        let targetGroupUuid = snap.rootUuid;
        if (targetLeaf) {
          const hit = findVaultGroupByLeafName(snap, targetLeaf);
          targetGroupUuid = hit ? hit.uuid : K.createGroup(currentDoc, { name: targetLeaf });
        }
        const toMove = [];
        for (const e of snap.entries) {
          if (e.entryKind === 'api') continue;
          const m = matchedByEntryUuid.get(e.uuid);
          const cid = m ? m.id : e.containerId;
          if (cid && cidSet.has(cid) && e.groupUuid !== targetGroupUuid) {
            toMove.push(e.uuid);
          }
        }
        if (toMove.length) {
          const moved = K.moveEntries(currentDoc, { uuids: toMove, targetGroupUuid });
          if (moved > 0) {
            await persistCurrentDoc().catch(() => {});
            bumpRev();
            notifyChanged();
          }
        }
      });
    }

    async function onSidebarGroupsReordered(orderedNames) {
      if (!Array.isArray(orderedNames) || !orderedNames.length) return;
      const cleanNames = orderedNames.map(extractSyncableGroupLeaf).filter(Boolean);
      if (!cleanNames.length) return;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        await queueLockedVaultOp({ type: 'groupsReorder', names: cleanNames });
        return;
      }
      await serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          await queueLockedVaultOp({ type: 'groupsReorder', names: cleanNames });
          return;
        }
        if (K.reorderTopGroups(currentDoc, cleanNames)) {
          await persistCurrentDoc().catch(() => {});
          bumpRev();
          notifyChanged();
        }
      });
    }

    const K_PENDING_DELETED_CONTAINERS = 'bam_kp_pending_deleted_containers_v1';

    async function readPendingDeletedContainers() {
      try {
        const box = await api.storage.local.get(K_PENDING_DELETED_CONTAINERS);
        const arr = box?.[K_PENDING_DELETED_CONTAINERS];
        return Array.isArray(arr) ? [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))] : [];
      } catch (_) {
        return [];
      }
    }

    async function savePendingDeletedContainers(ids) {
      const clean = [...new Set((Array.isArray(ids) ? ids : []).map(x => String(x || '').trim()).filter(Boolean))];
      try {
        if (clean.length) {
          await api.storage.local.set({ [K_PENDING_DELETED_CONTAINERS]: clean });
        } else if (api.storage?.local?.remove) {
          await api.storage.local.remove(K_PENDING_DELETED_CONTAINERS);
        } else {
          await api.storage.local.set({ [K_PENDING_DELETED_CONTAINERS]: [] });
        }
      } catch (_) {}
    }

    function recycleEntriesForDeletedContainers(doc, deletedIds) {
      if (!doc || !Array.isArray(deletedIds) || !deletedIds.length) return 0;
      const delSet = new Set(deletedIds.map(x => String(x || '').trim()).filter(Boolean));
      const delNoSet = new Set([...delSet].map(cid => parseContainerNo(cid)).filter(Boolean));
      if (!delSet.size) return 0;
      const dbSnap = K.inspectDatabase(doc);
      const matchedEntries = [];
      for (const e of dbSnap.entries) {
        if (!e || e.entryKind === 'api') continue;
        const eCid = String(e.containerId || '').trim();
        const eNo = parseContainerNo(eCid, e.containerNo);
        if ((eCid && delSet.has(eCid)) || (!eCid && eNo && delNoSet.has(eNo))) {
          const resolvedCid = eCid || [...delSet].find(cid => parseContainerNo(cid) === eNo) || '';
          matchedEntries.push({
            uuid: e.uuid,
            containerId: resolvedCid,
            containerNo: eNo || parseContainerNo(resolvedCid),
            containerUid: e.containerUid || '',
            containerName: e.containerName || ''
          });
        }
      }
      if (!matchedEntries.length) return 0;
      const recycled = K.deleteEntries(doc, matchedEntries.map(x => x.uuid));
      if (recycled > 0) {
        for (const m of matchedEntries) {
          if (!m.containerId) continue;
          try {
            K.upsertEntry(doc, {
              uuid: m.uuid,
              containerId: m.containerId,
              containerNo: m.containerNo,
              containerUid: m.containerUid,
              containerName: m.containerName
            });
          } catch (_) {}
        }
      }
      return recycled;
    }

    async function flushPendingDeletedContainers(doc) {
      const pending = await readPendingDeletedContainers();
      if (!pending.length) return 0;
      const recycled = recycleEntriesForDeletedContainers(doc, pending);
      await savePendingDeletedContainers([]);
      return recycled;
    }

    async function onContainersDeleted(containerIds = []) {
      const cleanIds = [...new Set((Array.isArray(containerIds) ? containerIds : [containerIds]).map(x => String(x || '').trim()).filter(Boolean))];
      if (!cleanIds.length) return { recycled: 0, queued: 0, locked: false };
      await ready;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        const configured = Boolean(cfg.kdbxPath || cfg.idbStored);
        if (!configured) return { recycled: 0, queued: 0, locked: false };
        const prev = await readPendingDeletedContainers();
        await savePendingDeletedContainers([...prev, ...cleanIds]);
        return { recycled: 0, queued: cleanIds.length, locked: true };
      }
      return serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          const prev = await readPendingDeletedContainers();
          await savePendingDeletedContainers([...prev, ...cleanIds]);
          return { recycled: 0, queued: cleanIds.length, locked: true };
        }
        const recycled = recycleEntriesForDeletedContainers(currentDoc, cleanIds);
        if (recycled > 0) {
          await syncDocApiKeysToRuntime(currentDoc);
          await persistCurrentDoc().catch(() => {});
          bumpRev();
          notifyChanged();
        }
        return { recycled, queued: 0, locked: false };
      });
    }

    async function onContainerRenamed(containerId, newLabel) {
      const cleanLabel = String(newLabel || '').trim();
      if (!containerId || !cleanLabel) return;
      if (!currentDoc || currentDoc.session.isDestroyed()) {
        await queueLockedVaultOp({ type: 'containerRename', containerId, label: cleanLabel });
        return;
      }
      await serializeOp(async () => {
        if (!currentDoc || currentDoc.session.isDestroyed()) {
          await queueLockedVaultOp({ type: 'containerRename', containerId, label: cleanLabel });
          return;
        }
        const containers = await listContainers({ force: true });
        const cHit = containers.find(c => c.id === containerId);
        const dbSnap = K.inspectDatabase(currentDoc);
        const platformByUuid = buildEntryPlatformMap(currentDoc, dbSnap.entries);
        const emailMap = getFlowEmailMap();
        const { matchedByEntryUuid } = matchEntriesToLiveContainers(dbSnap.entries, containers, emailMap, null, true, platformByUuid);
        const entriesOnCid = [];
        for (const e of dbSnap.entries) {
          if (e.entryKind === 'api') continue;
          const matched = matchedByEntryUuid.get(e.uuid);
          if ((matched && matched.id === containerId) || e.containerId === containerId) {
            entriesOnCid.push(e);
          }
        }
        let touched = false;
        const knownEmail = emailMap[containerId] || '';
        for (const e of entriesOnCid) {
          const isPrimary = !isSecondaryOnContainer(e, entriesOnCid, platformByUuid, knownEmail);
          const needTitleSync = isPrimary && e.title !== cleanLabel;
          if (e.containerName !== cleanLabel || e.containerId !== containerId || needTitleSync) {
            const patch = {
              uuid: e.uuid,
              containerId,
              containerNo: parseContainerNo(containerId, cHit?.containerNo || e.containerNo),
              containerUid: cHit?.vaultUid || e.containerUid || '',
              containerName: cleanLabel
            };
            if (needTitleSync) patch.title = cleanLabel;
            K.upsertEntry(currentDoc, patch);
            touched = true;
          }
        }
        if (touched) {
          markDocDirtyAndSchedulePersist(500);
          notifyChanged();
        }
      });
    }

    async function reconcileNamesAndGroupsOnUnlock(doc, precomputed = null) {
      if (!doc || doc.session.isDestroyed()) return { changed: false, renamed: 0, moved: 0, createdGroups: 0 };
      const containers = Array.isArray(precomputed?.containers) ? precomputed.containers : await listContainers();
      if (!containers.length) return { changed: false, renamed: 0, moved: 0, createdGroups: 0 };

      const snap = precomputed?.snap || K.inspectDatabase(doc);
      const platformByUuid = precomputed?.platformByUuid || buildEntryPlatformMap(doc, snap.entries);
      const emailMap = getFlowEmailMap();
      const matchedByEntryUuid = precomputed?.matchedByEntryUuid
        || matchEntriesToLiveContainers(snap.entries, containers, emailMap, null, true, platformByUuid).matchedByEntryUuid;
      const liveById = new Map(containers.map(c => [c.id, c]));
      const apiOrTrashGroupUuids = new Set(
        (snap.groups || [])
          .filter(g => g && (g.isTrash || /(^|\/)\s*API\s*密钥(\/|$)/i.test(String(g.path || g.name || ''))))
          .map(g => g.uuid)
      );

      const entriesByCid = new Map();
      const eligibleEntries = [];
      for (const e of snap.entries) {
        if (!e || e.entryKind === 'api') continue;
        if (apiOrTrashGroupUuids.has(e.groupUuid)) continue;
        const matched = matchedByEntryUuid.get(e.uuid);
        const liveC = matched || (e.containerId ? liveById.get(e.containerId) : null);
        if (!liveC) continue;
        let list = entriesByCid.get(liveC.id);
        if (!list) {
          list = [];
          entriesByCid.set(liveC.id, list);
        }
        list.push(e);
        eligibleEntries.push({ entry: e, liveC });
      }

      const primaryItems = [];
      for (const item of eligibleEntries) {
        const entriesOnCid = entriesByCid.get(item.liveC.id) || [item.entry];
        if (isSecondaryOnContainer(item.entry, entriesOnCid, platformByUuid, emailMap[item.liveC.id] || '')) continue;
        primaryItems.push(item);
      }

      // 1. Batch-update Title / BAM_Container in O(N) without ChaCha20 unmasking or repeated DFS
      const renamePatches = [];
      for (const { entry: e, liveC } of primaryItems) {
        const wantLabel = String(liveC.label || liveC.name || '').trim();
        if (!wantLabel) continue;
        if (e.title !== wantLabel || e.containerName !== wantLabel) {
          renamePatches.push({ uuid: e.uuid, title: wantLabel, containerName: wantLabel });
          e.title = wantLabel;
          e.containerName = wantLabel;
        }
      }
      let renamed = 0;
      if (renamePatches.length) {
        if (typeof K.batchPatchEntryFields === 'function') {
          renamed = K.batchPatchEntryFields(doc, renamePatches);
        } else {
          for (const patch of renamePatches) {
            K.upsertEntry(doc, patch);
            renamed++;
          }
        }
      }

      // 2. Group reconciliation: ONLY move when sidebar container has a real non-empty named group
      //    that differs from the entry's current KeePass group (NEVER yank ungrouped containers out of KeePass folders into rootGroup!)
      const groupByExactName = new Map();
      const groupByLowerName = new Map();
      const groupByLeafLower = new Map();
      for (const g of (snap.groups || [])) {
        if (!g || !g.uuid || g.uuid === snap.rootUuid || g.isTrash) continue;
        if (/(^|\/)\s*API\s*密钥(\/|$)/i.test(String(g.path || g.name || ''))) continue;
        const gName = String(g.name || '').trim();
        if (gName && !groupByExactName.has(gName)) groupByExactName.set(gName, g.uuid);
        if (gName && !groupByLowerName.has(gName.toLowerCase())) groupByLowerName.set(gName.toLowerCase(), g.uuid);
        const leafKey = extractSyncableGroupLeaf(g.path || g.name).toLowerCase();
        if (leafKey && !groupByLeafLower.has(leafKey)) groupByLeafLower.set(leafKey, g.uuid);
      }

      const resolveGroupUuid = wantLeaf => {
        const lower = wantLeaf.toLowerCase();
        return groupByExactName.get(wantLeaf)
          || groupByLowerName.get(lower)
          || groupByLeafLower.get(lower)
          || '';
      };

      const missingGroups = new Map();
      const pendingMoves = [];
      for (const { entry: e, liveC } of primaryItems) {
        const wantLeaf = extractSyncableGroupLeaf(liveC.groupName || '');
        if (!wantLeaf) continue;
        const curLeaf = extractSyncableGroupLeaf(e.groupName || '');
        if (curLeaf && curLeaf.toLowerCase() === wantLeaf.toLowerCase()) continue;
        const wantLower = wantLeaf.toLowerCase();
        if (!resolveGroupUuid(wantLeaf) && !missingGroups.has(wantLower)) {
          missingGroups.set(wantLower, wantLeaf);
        }
        pendingMoves.push({ entry: e, wantLeaf });
      }

      let createdGroups = 0;
      for (const [lowerKey, leafName] of missingGroups.entries()) {
        const newUuid = K.createGroup(doc, { name: leafName });
        createdGroups++;
        groupByExactName.set(leafName, newUuid);
        groupByLowerName.set(lowerKey, newUuid);
        groupByLeafLower.set(lowerKey, newUuid);
      }

      const moveBuckets = new Map();
      for (const { entry: e, wantLeaf } of pendingMoves) {
        const targetGroupUuid = resolveGroupUuid(wantLeaf);
        if (targetGroupUuid && e.groupUuid !== targetGroupUuid) {
          let bucket = moveBuckets.get(targetGroupUuid);
          if (!bucket) {
            bucket = [];
            moveBuckets.set(targetGroupUuid, bucket);
          }
          bucket.push(e.uuid);
        }
      }

      let moved = 0;
      for (const [targetGroupUuid, uuids] of moveBuckets.entries()) {
        moved += K.moveEntries(doc, { uuids, targetGroupUuid });
      }

      const changed = renamed > 0 || moved > 0 || createdGroups > 0;
      if (changed) invalidateSyncCache();
      return { changed, renamed, moved, createdGroups };
    }

    async function dispatch(msg = {}) {
      await ready;
      const op = msg.op;

      if (op === 'state') {
        return buildStateSnapshot();
      }

      if (op === 'getSettings') {
        return { idleLockMinutes: normalizeIdleLockMinutes(cfg.idleLockMinutes, 30) };
      }

      if (op === 'setIdleLockMinutes' || op === 'setSettings') {
        const rawVal = msg.idleLockMinutes !== undefined ? msg.idleLockMinutes : (msg.minutes !== undefined ? msg.minutes : msg.value);
        const nextMins = normalizeIdleLockMinutes(rawVal, NaN);
        if (!Number.isFinite(nextMins)) {
          throw Error('无效的闲置自动锁定时间');
        }
        cfg.idleLockMinutes = nextMins;
        await saveCfg();
        if (currentDoc && !currentDoc.session.isDestroyed()) {
          touchActivity();
          if (nextMins > 0) ensureIdleLockTimerRunning();
          else stopIdleLockTimer();
        }
        bumpRev();
        notifyChanged();
        return buildStateSnapshot();
      }

      if (op === 'flushPersist') {
        const res = await flushPersist();
        return { ok: true, ...res, rev: vaultRev };
      }

      if (op === 'pickFile') {
        const res = await hostInternal('/internal/kdbx-pick', {
          mode: msg.mode || 'open',
          defaultName: msg.defaultName || '密码库.kdbx'
        }, 120000);
        if (!res) return { ok: false, hostOffline: true };
        if (!res.okHttp) throw Error(res.data?.error || '打开系统文件窗口失败');
        return { ...res.data, hostOffline: false };
      }

      if (op === 'createVault') {
        return serializeOp(async () => {
          const pw = String(msg.password ?? '');
          const kfBytes = await readKeyfileBytes(msg.keyfilePath || '', msg.keyfileBase64 || '');
          if (!pw && (!kfBytes || !kfBytes.length)) {
            throw Error('请设置 KeePass 主密码');
          }
          let targetPath = String(msg.path || '').trim();
          let fileName = String(msg.fileName || '').trim();
          if (!targetPath && !msg.forceFallback) {
            const defPick = await hostInternal('/internal/kdbx-pick', { mode: 'default', defaultName: fileName || '密码库.kdbx' }, 8000);
            if (defPick && defPick.okHttp && defPick.data?.path) {
              targetPath = defPick.data.path;
              fileName = defPick.data.leafName || '密码库.kdbx';
            }
          }
          if (!fileName) fileName = targetPath ? targetPath.split(/[\\/]/).pop() : '密码库.kdbx';

          if (currentDoc) {
            try { K.destroyKdbxDocument ? K.destroyKdbxDocument(currentDoc) : currentDoc.session.destroy(); } catch (_) {}
            currentDoc = null;
          }
          const doc = await K.createNewKdbxDocument({
            dbName: String(msg.dbName || '火狐多账号密码库').trim() || '火狐多账号密码库',
            password: pw,
            keyfileBuffer: kfBytes
          });
          if (kfBytes) kfBytes.fill(0);

          const containers = await listContainers();
          let migrated = 0;
          let migratedApi = 0;
          if (msg.migrateLegacy !== false) {
            await tryUnlockLegacyVaultIfNeeded(msg.legacyMasterPassword, pw, true);
            migrated = await migrateLegacyIntoDoc(doc, containers);
            migratedApi = await migrateLegacyApiKeysIntoDoc(doc);
          } else if (root.BAMVault?.dispatch && !root.BAMVault?.isLocked?.()) {
            await root.BAMVault.dispatch({ op: 'retireToAuto', password: pw, force: true }).catch(() => {});
          }

          currentDoc = doc;
          cfg.kdbxPath = targetPath;
          cfg.fileName = fileName;
          cfg.keyfilePath = String(msg.keyfilePath || '');
          cfg.keyfileName = String(msg.keyfileName || '');
          cfg.idbStored = !targetPath;
          cfg.unloadedManually = false;
          lastDiskSha256 = '';
          lastDiskMtime = 0;
          lastDiskSize = 0;
          wireRuntimeApiHooks();
          await reconcileContainerBindings(currentDoc, { autoCreateContainers: msg.migrateLegacy !== false });
          await syncDocApiKeysToRuntime(currentDoc);
          await saveCfg();
          await persistCurrentDoc();
          if (msg.migrateLegacy !== false) await wipeLegacyLocalPasswords();
          await refreshUnlockedEmailsCache(currentDoc);
          await syncEmailsToFlowAccountPool(currentDoc);
          triggerAuthTypeDetection();
          touchActivity();
          ensureExternalWatcherRunning();
          ensureIdleLockTimerRunning();
          bumpRev();
          notifyChanged();
          return { ...(await buildStateSnapshot()), migrated, migratedApi };
        });
      }

      if (op === 'openVault' || op === 'unlock') {
        return serializeOp(async () => {
          const pw = String(msg.password ?? '');
          const nextPath = msg.path !== undefined ? String(msg.path || '').trim() : cfg.kdbxPath;
          const nextKfPath = msg.keyfilePath !== undefined ? String(msg.keyfilePath || '').trim() : cfg.keyfilePath;
          const kfBytes = await readKeyfileBytes(nextKfPath, msg.keyfileBase64 || '');

          let kdbxBytes = null;
          let diskSha = '';
          let diskMtime = 0;
          let diskSize = 0;
          let leafName = msg.fileName || cfg.fileName || '';

          if (msg.base64) {
            kdbxBytes = C.b64ToBytes(msg.base64);
            diskSha = C.bytesToHex(await C.sha256(kdbxBytes));
            diskSize = kdbxBytes.byteLength;
          } else if (nextPath) {
            const res = await hostInternal('/internal/kdbx-read', { path: nextPath }, 20000);
            if (!res) throw Error('无法连接本机文件桥接服务，请确认使用火狐多账户管理启动');
            if (!res.okHttp || !res.data?.ok) throw Error(res.data?.error || '读取本地 .kdbx 文件失败');
            kdbxBytes = C.b64ToBytes(res.data.base64);
            diskSha = res.data.sha256 || '';
            diskMtime = res.data.mtime || 0;
            diskSize = res.data.size || kdbxBytes.byteLength;
            leafName = res.data.leafName || leafName;
          } else {
            let b64 = '';
            if (DB && typeof DB.get === 'function') b64 = (await DB.get(IDB_FALLBACK_KEY)) || '';
            if (!b64) {
              const st = await api.storage.local.get(IDB_FALLBACK_KEY);
              b64 = st?.[IDB_FALLBACK_KEY] || '';
            }
            if (!b64) throw Error('尚未选择或创建 KeePass (.kdbx) 密码库文件');
            kdbxBytes = C.b64ToBytes(b64);
            diskSha = C.bytesToHex(await C.sha256(kdbxBytes));
            diskSize = kdbxBytes.byteLength;
          }

          let doc;
          try {
            doc = await K.openKdbxDocument(kdbxBytes, pw, kfBytes);
          } finally {
            if (kfBytes) kfBytes.fill(0);
          }

          if (currentDoc) {
            try { K.destroyKdbxDocument ? K.destroyKdbxDocument(currentDoc) : currentDoc.session.destroy(); } catch (_) {}
            currentDoc = null;
          }
          currentDoc = doc;
          lastDiskSha256 = diskSha;
          lastDiskMtime = diskMtime;
          lastDiskSize = diskSize;
          cfg.kdbxPath = nextPath;
          cfg.fileName = leafName || (nextPath ? nextPath.split(/[\\/]/).pop() : '密码库.kdbx');
          cfg.keyfilePath = nextKfPath;
          if (msg.keyfileName !== undefined) cfg.keyfileName = String(msg.keyfileName || '');
          cfg.idbStored = !nextPath;
          cfg.unloadedManually = false;
          await saveCfg();
          wireRuntimeApiHooks();

          const containers = await listContainers({ force: true });
          let migrated = 0;
          let migratedApi = 0;
          await tryUnlockLegacyVaultIfNeeded(msg.legacyMasterPassword, pw, Boolean(msg.migrateLegacy));
          if (msg.migrateLegacy) {
            migrated = await migrateLegacyIntoDoc(currentDoc, containers);
          }
          if (msg.migrateLegacy || !cfg.migratedApiKeys) {
            migratedApi = await migrateLegacyApiKeysIntoDoc(currentDoc);
          }
          if (!msg.migrateLegacy && !root.BAMVault?.isLocked?.() && root.BAMVault?.dispatch) {
            await root.BAMVault.dispatch({ op: 'retireToAuto', password: pw, force: true }).catch(() => {});
          }
          // Flush any containers deleted or ops queued while the vault was locked
          const autoRecycledCount = await flushPendingDeletedContainers(currentDoc);
          const flushedLockedOpsCount = await flushPendingLockedOps(currentDoc);
          // Strictly do NOT auto-create or steal idle containers on openVault / unlock!
          const pairRes = await reconcileContainerBindings(currentDoc, { autoCreateContainers: false, containers });
          const diffRes = await reconcileNamesAndGroupsOnUnlock(currentDoc, {
            containers: pairRes.containers,
            snap: pairRes.snap,
            platformByUuid: pairRes.platformByUuid,
            matchedByEntryUuid: pairRes.matchedByEntryUuid
          });
          const apiPatched = await syncDocApiKeysToRuntime(currentDoc);
          if (autoRecycledCount > 0 || flushedLockedOpsCount > 0 || pairRes.changed || diffRes.changed || migrated > 0 || migratedApi > 0 || apiPatched || msg.base64) {
            await persistCurrentDoc();
          }
          if (msg.migrateLegacy || (cfg.migratedLegacy && !cfg.clearedLegacySecrets)) {
            await wipeLegacyLocalPasswords();
          }
          const finalSnap = (diffRes.moved > 0 || diffRes.createdGroups > 0 || apiPatched)
            ? K.inspectDatabase(currentDoc)
            : pairRes.snap;
          const unlockPre = {
            containers: pairRes.containers,
            snap: finalSnap,
            platformByUuid: pairRes.platformByUuid,
            matchedByEntryUuid: pairRes.matchedByEntryUuid
          };
          await refreshUnlockedEmailsCache(currentDoc, unlockPre);
          await syncEmailsToFlowAccountPool(currentDoc, [], unlockPre);
          triggerAuthTypeDetection();
          touchActivity();
          ensureExternalWatcherRunning();
          ensureIdleLockTimerRunning();
          bumpRev();
          notifyChanged();
          return { ...(await buildStateSnapshot(unlockPre)), migrated, migratedApi, autoRecycledCount };
        });
      }

      if (op === 'lock') {
        return lockVaultSession();
      }

      if (op === 'unloadVault') {
        stopExternalWatcher();
        stopIdleLockTimer();
        await flushPersist().catch(() => {});
        return serializeOp(async () => {
          stopExternalWatcher();
          stopIdleLockTimer();
          clearPersistTimer();
          docDirty = false;
          if (currentDoc) {
            const docToWipe = currentDoc;
            currentDoc = null;
            try { K.destroyKdbxDocument ? K.destroyKdbxDocument(docToWipe) : docToWipe.session.destroy(); } catch (_) {}
          }
          unlockedEmailsByCid = {};
          lastActivityAt = 0;
          // 卸载密码库挂载时同样保持云端 AI / 远程 MCP 与 TTS 等本地加密运行态服务可用
          // Clear browser-side fallback bytes ONLY; NEVER delete user's .kdbx file on disk!
          try {
            if (DB && typeof DB.del === 'function') await DB.del(IDB_FALLBACK_KEY);
            else if (DB && typeof DB.set === 'function') await DB.set(IDB_FALLBACK_KEY, '');
          } catch (_) {}
          try {
            if (typeof api.storage?.local?.remove === 'function') await api.storage.local.remove(IDB_FALLBACK_KEY);
            else await api.storage.local.set({ [IDB_FALLBACK_KEY]: '' });
          } catch (_) {}
          cfg.kdbxPath = '';
          cfg.fileName = '';
          cfg.keyfilePath = '';
          cfg.keyfileName = '';
          cfg.idbStored = false;
          cfg.boundContainerIds = [];
          cfg.otpContainerIds = [];
          cfg.unloadedManually = true;
          lastDiskSha256 = '';
          lastDiskMtime = 0;
          lastDiskSize = 0;
          await saveCfg();
          bumpRev();
          notifyChanged();
          return buildStateSnapshot();
        });
      }

      if (op === 'syncDisk' || op === 'checkExternalChange') {
        await flushPersist().catch(() => {});
        const changed = await pollExternalDiskChangeOnce();
        return { synced: true, changed, ...(await buildStateSnapshot()) };
      }

      if (op === 'totpOnly') {
        if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
        touchActivity();
        const nowMs = Date.now();
        const fallbackRem = Math.max(1, Math.ceil((30000 - (nowMs % 30000)) / 1000));
        if (Array.isArray(msg.uuids)) {
          const items = [];
          for (const u of msg.uuids) {
            const uid = String(u || '').trim();
            if (!uid) continue;
            try {
              const det = K.readEntrySecretDetail(currentDoc, uid);
              const tw = det.otpSecret
                ? await computeTotpWindow(det.otpSecret, nowMs)
                : { totpCode: '', totpRemaining: fallbackRem };
              items.push({ uuid: uid, hasOtp: Boolean(det.otpSecret), totpCode: tw.totpCode, totpRemaining: tw.totpRemaining });
            } catch (_) {}
          }
          return { items, totpRemaining: fallbackRem };
        }
        const uid = String(msg.uuid || '').trim();
        const det = K.readEntrySecretDetail(currentDoc, uid);
        const tw = det.otpSecret
          ? await computeTotpWindow(det.otpSecret, nowMs)
          : { totpCode: '', totpRemaining: fallbackRem };
        return { uuid: uid, hasOtp: Boolean(det.otpSecret), totpCode: tw.totpCode, totpRemaining: tw.totpRemaining };
      }

      if (op === 'getEntrySecret') {
        if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
        touchActivity();
        const det = K.readEntrySecretDetail(currentDoc, String(msg.uuid || ''));
        const tw = await computeTotpWindow(det.otpSecret);
        return { entry: det, ...tw };
      }

      if (op === 'previewTotp') {
        const cleaned = KP.cleanOtpSecret(String(msg.otpSecret || ''));
        if (!cleaned) return { valid: false, totpCode: '', totpRemaining: 0 };
        const tw = await computeTotpWindow(cleaned);
        return { valid: true, ...tw };
      }

      if (op === 'upsertEntry') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const p = { ...(msg.entry || {}) };
          const isNew = !p.uuid;
          const explicitUnbind = p.containerId === '' && !msg.preferContainerId && !msg.createContainer;
          const preferCid = explicitUnbind ? '' : String(msg.preferContainerId || p.containerId || '').trim();
          if (explicitUnbind) {
            p.containerId = '';
            delete p.containerName;
            delete p.containerNo;
            delete p.containerUid;
          } else {
            delete p.containerId;
            delete p.containerName;
            delete p.containerNo;
            delete p.containerUid;
          }
          const prevSnap = p.uuid ? K.inspectDatabase(currentDoc) : null;
          const prevEntrySnap = prevSnap ? prevSnap.entries.find(x => x.uuid === p.uuid) : null;
          const prevGroupLeaf = prevEntrySnap
            ? (prevEntrySnap.groupUuid === prevSnap.rootUuid ? '' : extractSyncableGroupLeaf(prevEntrySnap.groupName))
            : null;
          const explicitPlat = p.bamPlatform !== undefined ? p.bamPlatform : p.bam_platform;
          if (explicitPlat !== undefined) {
            const cleanPlat = String(explicitPlat ?? '').trim();
            let baseFields = Array.isArray(p.customFields) ? [...p.customFields] : null;
            if (!baseFields && p.uuid) {
              try {
                baseFields = [...(K.readEntrySecretDetail(currentDoc, p.uuid).customFields || [])];
              } catch (_) {
                baseFields = [];
              }
            }
            if (!baseFields) baseFields = [];
            baseFields = baseFields.filter(cf => String(cf?.key || '').trim().toLowerCase() !== 'bam_platform');
            if (cleanPlat) baseFields.push({ key: 'BAM_Platform', value: cleanPlat, protected: false });
            p.customFields = baseFields;
            delete p.bamPlatform;
            delete p.bam_platform;
          }
          const uuid = K.upsertEntry(currentDoc, p);
          const wantCreate = Boolean(!preferCid && msg.createContainer === true);
          const pairRes = await reconcileContainerBindings(currentDoc, {
            preferred: preferCid ? { uuid, containerId: preferCid } : null,
            autoCreateContainers: wantCreate,
            targetCreateUuids: new Set([uuid]),
            syncGroup: msg.syncGroup !== false,
            allowEmailFallback: false
          });
          const upSnap = pairRes.snap;
          const upHit = upSnap.entries.find(x => x.uuid === uuid);
          const platformByUuid = buildEntryPlatformMap(currentDoc, upSnap.entries);
          const boundCid = upHit && upHit.entryKind !== 'api'
            ? (upHit.containerId || (pairRes.createdIds.length ? pairRes.createdIds[0] : preferCid))
            : '';
          if (upHit && upHit.entryKind !== 'api' && boundCid) {
            const entriesOnCid = upSnap.entries.filter(e => {
              if (!e || e.entryKind === 'api') return false;
              const m = pairRes.matchedByEntryUuid?.get(e.uuid);
              return (m && m.id === boundCid) || e.containerId === boundCid;
            });
            const knownEmail = getFlowEmailMap()[boundCid] || '';
            if (!isSecondaryOnContainer(upHit, entriesOnCid, platformByUuid, knownEmail)) {
              const nextTitle = String(upHit.title || '').trim();
              const liveC = (pairRes.containers || []).find(c => c.id === boundCid);
              const liveLabel = liveC ? String(liveC.label || liveC.name || '').trim() : '';
              if (liveC && nextTitle && nextTitle !== liveLabel) {
                if (engine && typeof engine.dispatch === 'function') {
                  await engine.dispatch({ type: 'account.rename', id: boundCid, label: nextTitle, _fromVault: true }).catch(() => {});
                }
                K.upsertEntry(currentDoc, { uuid, containerName: nextTitle });
                upHit.containerName = nextTitle;
                liveC.label = nextTitle;
                liveC.name = nextTitle;
                invalidateLiveContainersCache();
                try {
                  api.runtime.sendMessage({ event: 'bam.accounts.membership.changed', reason: 'account.rename', ids: [boundCid] }).catch(() => {});
                } catch (_) {}
              }
            }
          }
          if (upHit?.entryKind === 'api' || p.entryKind === 'api') {
            await syncDocApiKeysToRuntime(currentDoc);
          }
          if (upHit && upHit.entryKind !== 'api' && msg.syncGroup !== false) {
            const afterGroupLeaf = (upHit.groupUuid === upSnap.rootUuid)
              ? ''
              : extractSyncableGroupLeaf(upHit.groupName);
            if (boundCid && (prevGroupLeaf !== afterGroupLeaf) && (prevGroupLeaf !== null || afterGroupLeaf || p.groupUuid === upSnap.rootUuid)) {
              await syncSidebarGroup({ action: 'moveAccounts', ids: [boundCid], groupName: afterGroupLeaf });
            }
          }
          const newIds = pairRes.createdIds.length
            ? pairRes.createdIds
            : ((isNew && preferCid && upHit && upHit.entryKind !== 'api') ? [preferCid] : []);
          markDocDirtyAndSchedulePersist(500);
          const stateSnap = await buildStateSnapshot({
            snap: upSnap,
            containers: pairRes.containers,
            matchedByEntryUuid: pairRes.matchedByEntryUuid,
            platformByUuid
          });
          notifyChanged();
          const docRef = currentDoc;
          Promise.resolve().then(async () => {
            if (!docRef || docRef !== currentDoc || docRef.session.isDestroyed()) return;
            const pre = { snap: upSnap, containers: pairRes.containers, matchedByEntryUuid: pairRes.matchedByEntryUuid, platformByUuid };
            await refreshUnlockedEmailsCache(docRef, pre).catch(() => {});
            await syncEmailsToFlowAccountPool(docRef, newIds, pre).catch(() => {});
            triggerAuthTypeDetection(boundCid ? { staleOnly: true, ids: [boundCid] } : { staleOnly: true });
            if (msg.autoLogin === true && newIds.length) {
              const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
              await ft?.dispatch?.({ op: 'loginAccounts', ids: newIds }).catch(() => {});
            }
          });
          return { uuid, createdContainers: pairRes.createdContainers, mergedExternal: false, ...stateSnap };
        });
      }

      if (op === 'batchImportText') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const fileBytes = msg.fileBase64 ? C.b64ToBytes(msg.fileBase64) : null;
          const kfBytes = msg.fileKeyfileBase64 ? C.b64ToBytes(msg.fileKeyfileBase64) : null;
          const impRes = await K.importExternalIntoDoc(currentDoc, {
            fileName: msg.fileName || '',
            bytes: fileBytes,
            text: String(msg.text || ''),
            password: String(msg.filePassword || ''),
            keyfileBuffer: kfBytes,
            defaultGroupUuid: String(msg.groupUuid || ''),
            defaultGroupName: String(msg.groupName || 'Google').trim() || 'Google'
          });
          if (kfBytes) kfBytes.fill(0);

          const touchedSet = new Set(impRes.touchedUuids || []);
          const wantCreate = msg.autoCreateContainers !== false;
          const prefix = String(msg.prefix || '账号').trim() || '账号';
          const pairRes = await reconcileContainerBindings(currentDoc, {
            preferred: null,
            autoCreateContainers: wantCreate,
            targetCreateUuids: touchedSet,
            createPrefix: prefix,
            syncGroup: msg.syncGroup !== false,
            allowEmailFallback: wantCreate
          });
          await syncDocApiKeysToRuntime(currentDoc);
          await persistCurrentDoc();

          const containers = pairRes.containers;
          const afterSnap = pairRes.snap;
          const matchedByEntryUuid = pairRes.matchedByEntryUuid;
          const importedContainerIds = [];
          const groupSyncBuckets = new Map();
          for (const e of afterSnap.entries) {
            if (e.entryKind === 'api' || !touchedSet.has(e.uuid)) continue;
            const m = matchedByEntryUuid.get(e.uuid);
            if (m) {
              importedContainerIds.push(m.id);
              if (msg.syncGroup !== false) {
                const leaf = extractSyncableGroupLeaf(e.groupName);
                if (leaf) {
                  if (!groupSyncBuckets.has(leaf)) groupSyncBuckets.set(leaf, []);
                  groupSyncBuckets.get(leaf).push(m.id);
                }
              }
            }
          }
          for (const [grpLeaf, cids] of groupSyncBuckets.entries()) {
            await syncSidebarGroup({ action: 'moveAccounts', ids: cids, groupName: grpLeaf });
          }

          await refreshUnlockedEmailsCache(
            currentDoc,
            wantCreate ? { snap: afterSnap, containers, matchedByEntryUuid } : { snap: afterSnap, containers }
          );
          await syncEmailsToFlowAccountPool(
            currentDoc,
            importedContainerIds,
            wantCreate ? { snap: afterSnap, containers, matchedByEntryUuid } : { snap: afterSnap, containers }
          );
          triggerAuthTypeDetection();

          let autoLoginQueued = 0;
          if (msg.autoLogin === true && importedContainerIds.length > 0) {
            const plat = String(msg.loginPlatform || 'flow').toLowerCase();
            if (plat === 'dola') {
              const dt = typeof getDolaTasks === 'function' ? getDolaTasks() : null;
              if (dt && typeof dt.loginAccounts === 'function') {
                await dt.loginAccounts(importedContainerIds);
                autoLoginQueued = importedContainerIds.length;
              }
            } else if (plat === 'runninghub') {
              const rh = typeof getRunningHub === 'function' ? getRunningHub() : null;
              if (rh && typeof rh.dispatch === 'function') {
                await rh.dispatch({ op: 'login', ids: importedContainerIds });
                autoLoginQueued = importedContainerIds.length;
              }
            } else if (plat === 'gpt') {
              const gt = typeof getGptTasks === 'function' ? getGptTasks() : null;
              if (gt && typeof gt.dispatch === 'function') {
                const r = await gt.dispatch({ op: 'loginAccounts', ids: importedContainerIds });
                autoLoginQueued = r?.queued ?? importedContainerIds.length;
              }
            } else if (plat === 'flow') {
              const ft = typeof getFlowTasks === 'function' ? getFlowTasks() : null;
              if (ft && typeof ft.dispatch === 'function') {
                const r = await ft.dispatch({ op: 'loginAccounts', ids: importedContainerIds });
                autoLoginQueued = r?.queued ?? importedContainerIds.length;
              }
            }
          }

          bumpRev();
          notifyChanged();
          return {
            format: impRes.format,
            added: impRes.added,
            updated: impRes.updated,
            deduped: impRes.deduped || 0,
            backfilled: impRes.backfilled || 0,
            createdContainers: pairRes.createdContainers,
            ids: importedContainerIds,
            autoLoginQueued,
            ...(await buildStateSnapshot())
          };
        });
      }

      if (op === 'createContainersForEntries') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
          const containers = await listContainers();
          const dbSnap = K.inspectDatabase(currentDoc);
          const platformByUuid = buildEntryPlatformMap(currentDoc, dbSnap.entries);
          const { matchedByEntryUuid } = matchEntriesToLiveContainers(dbSnap.entries, containers, getFlowEmailMap(), null, true, platformByUuid);
          const unboundAccounts = dbSnap.entries.filter(e => e.entryKind !== 'api' && !matchedByEntryUuid.has(e.uuid));
          const wantSet = Array.isArray(msg.uuids) && msg.uuids.length > 0
            ? new Set(msg.uuids.map(u => String(u || '').trim()).filter(Boolean))
            : null;
          const targetEntries = wantSet ? unboundAccounts.filter(e => wantSet.has(e.uuid)) : unboundAccounts;
          if (!targetEntries.length) {
            return { createdContainers: 0, createdIds: [], ...(await buildStateSnapshot()) };
          }
          const prefix = String(msg.prefix || '账号').trim() || '账号';
          const createdItems = await createContainersViaEngine(targetEntries, prefix, msg.syncGroup !== false);
          const createdIds = [];
          for (let i = 0; i < targetEntries.length && i < createdItems.length; i++) {
            const e = targetEntries[i];
            const c = createdItems[i];
            if (!c || !c.id) continue;
            K.upsertEntry(currentDoc, {
              uuid: e.uuid,
              containerId: c.id,
              containerNo: parseContainerNo(c.id, c.containerNo),
              containerUid: c.vaultUid || '',
              containerName: c.label || ''
            });
            createdIds.push(c.id);
          }
          await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
          await persistCurrentDoc();
          // Strictly ZERO auto-login! Only sync email labels to Flow pool.
          await syncEmailsToFlowAccountPool(currentDoc, createdIds);
          bumpRev();
          notifyChanged();
          return { createdContainers: createdIds.length, createdIds, ...(await buildStateSnapshot()) };
        });
      }

      if (op === 'bindEntryContainer') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const uuid = String(msg.uuid || '').trim();
          const cid = String(msg.containerId || '').trim();
          if (!uuid || !cid) throw Error('请选择要绑定的账号与目标容器');
          const containers = await listContainers();
          const target = containers.find(c => c.id === cid);
          if (!target) throw Error('目标容器不存在或已被删除');
          const dbSnap = K.inspectDatabase(currentDoc);
          const entryHit = dbSnap.entries.find(e => e.uuid === uuid);
          if (!entryHit || entryHit.entryKind === 'api') throw Error('未找到可绑定容器的账号条目');
          const platformByUuid = buildEntryPlatformMap(currentDoc, dbSnap.entries);
          const emailMap = getFlowEmailMap();
          const { matchedByEntryUuid } = matchEntriesToLiveContainers(dbSnap.entries, containers, emailMap, null, true, platformByUuid);
          const existingOnCid = [];
          for (const [eu, mc] of matchedByEntryUuid.entries()) {
            if (mc.id === cid && eu !== uuid) {
              const ex = dbSnap.entries.find(x => x.uuid === eu);
              if (ex) existingOnCid.push(ex);
            }
          }
          if (existingOnCid.length > 0) {
            const entryEk = emailKey(entryHit.username);
            const cidEk = emailKey(emailMap[cid]) || existingOnCid.map(x => emailKey(x.username)).find(Boolean) || '';
            const entryScope = getEntryScopeKey(entryHit, platformByUuid);
            const hasConflict = Boolean(entryEk && cidEk && entryEk !== cidEk);
            const sameScope = existingOnCid.some(x => getEntryScopeKey(x, platformByUuid) === entryScope);
            if (hasConflict || sameScope) {
              throw Error('该容器已绑定其他账号，请保持 1 容器 = 1 账号');
            }
          }
          const cNo = parseContainerNo(target.id, target.containerNo);
          K.upsertEntry(currentDoc, {
            uuid,
            containerId: target.id,
            containerNo: cNo,
            containerUid: target.vaultUid || '',
            containerName: target.label || ''
          });
          await reconcileContainerBindings(currentDoc, { preferred: { uuid, containerId: cid }, autoCreateContainers: false });
          await persistCurrentDoc();
          await syncEmailsToFlowAccountPool(currentDoc, []);
          bumpRev();
          notifyChanged();
          return { uuid, containerId: target.id, containerNo: cNo, ...(await buildStateSnapshot()) };
        });
      }

      if (op === 'exportVault') {
        if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
        touchActivity();
        await flushPersist().catch(() => {});
        const fmt = String(msg.format || 'kdbx').toLowerCase();
        if (fmt === 'csv') {
          throw Error('已停用 CSV 格式导出，请导出加密 .kdbx 文件');
        }
        const baseLeaf = (cfg.fileName || '密码库').replace(/\.(kdbx|csv|xml)$/i, '');
        if (fmt === 'xml') {
          const xmlText = K.exportToKeePass2Xml(currentDoc);
          return { format: 'xml', fileName: `${baseLeaf}-KeePass2.xml`, mime: 'application/xml;charset=utf-8', text: xmlText };
        }
        const bytes = await K.saveKdbxDocumentToBytes(currentDoc, { forceRekey: true });
        const b64 = K.bytesToB64(bytes);
        if (msg.savePath) {
          const wr = await hostInternal('/internal/kdbx-write', { path: String(msg.savePath), base64: b64 }, 25000);
          if (!wr || !wr.okHttp || !wr.data?.ok) {
            throw Error(wr?.data?.error || '导出 .kdbx 文件失败');
          }
          return { format: 'kdbx', savedToDisk: true, path: wr.data.path, fileName: wr.data.leafName };
        }
        return { format: 'kdbx', fileName: `${baseLeaf}.kdbx`, mime: 'application/octet-stream', base64: b64 };
      }

      if (op === 'deleteEntries') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const uuids = Array.isArray(msg.uuids) ? msg.uuids : (msg.uuid ? [msg.uuid] : []);
          const shouldDeleteContainers = msg.deleteContainers !== false;
          let boundCidsToDelete = [];
          const entryContainerMetaByUuid = new Map();
          if (uuids.length) {
            const beforeSnap = K.inspectDatabase(currentDoc);
            const platformByUuid = buildEntryPlatformMap(currentDoc, beforeSnap.entries);
            const liveContainers = await listContainers();
            const liveIdSet = new Set(liveContainers.map(c => c.id));
            const { matchedByEntryUuid } = matchEntriesToLiveContainers(beforeSnap.entries, liveContainers, getFlowEmailMap(), null, true, platformByUuid);
            const uuidSet = new Set(uuids);
            const claimedByKept = new Set();
            for (const e of beforeSnap.entries) {
              if (e.entryKind === 'api' || uuidSet.has(e.uuid)) continue;
              const m = matchedByEntryUuid.get(e.uuid);
              if (m && m.id) claimedByKept.add(m.id);
              else if (e.containerId && liveIdSet.has(e.containerId)) claimedByKept.add(e.containerId);
            }
            const cidSet = new Set();
            for (const e of beforeSnap.entries) {
              if (e.entryKind === 'api' || !uuidSet.has(e.uuid)) continue;
              const m = matchedByEntryUuid.get(e.uuid);
              const cid = (m && m.id)
                || (e.containerId && liveIdSet.has(e.containerId) ? e.containerId : '');
              if (cid) {
                if (!claimedByKept.has(cid)) cidSet.add(cid);
                entryContainerMetaByUuid.set(e.uuid, {
                  containerId: cid,
                  containerNo: parseContainerNo(cid, m?.containerNo || e.containerNo),
                  containerUid: m?.vaultUid || e.containerUid || '',
                  containerName: m?.label || e.containerName || ''
                });
              }
            }
            if (shouldDeleteContainers) {
              boundCidsToDelete = [...cidSet];
            }
          }
          const deleted = K.deleteEntries(currentDoc, uuids);
          let containerDeleteRes = { deleted: [], softDeleted: [], failures: [] };
          if (deleted > 0) {
            for (const [entryUuid, meta] of entryContainerMetaByUuid.entries()) {
              if (!meta.containerId) continue;
              try {
                K.upsertEntry(currentDoc, {
                  uuid: entryUuid,
                  containerId: meta.containerId,
                  containerNo: meta.containerNo,
                  containerUid: meta.containerUid,
                  containerName: meta.containerName
                });
              } catch (_) {}
            }
            if (shouldDeleteContainers && boundCidsToDelete.length) {
              containerDeleteRes = await deleteContainersViaEngine(boundCidsToDelete, {
                permanent: false,
                softIds: boundCidsToDelete
              });
            }
            await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
            await syncDocApiKeysToRuntime(currentDoc);
            await persistCurrentDoc();
            bumpRev();
            notifyChanged();
          }
          return {
            deleted,
            deletedContainers: containerDeleteRes.deleted,
            softDeletedContainers: containerDeleteRes.softDeleted || [],
            containerDeleteFailures: containerDeleteRes.failures,
            ...(await buildStateSnapshot())
          };
        });
      }

      if (op === 'restoreEntries') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const uuids = Array.isArray(msg.uuids) ? msg.uuids : (msg.uuid ? [msg.uuid] : []);
          const targetGroupUuid = String(msg.targetGroupUuid || '').trim();
          const metaByUuid = new Map();
          const boundCidSet = new Set();
          for (const u of uuids) {
            const meta = readRecycledEntryContainerMeta(currentDoc, u);
            if (meta.containerId) {
              metaByUuid.set(u, meta);
              boundCidSet.add(meta.containerId);
            }
          }
          const boundCids = [...boundCidSet];
          const restored = K.restoreEntries(currentDoc, uuids, targetGroupUuid);
          const restoredContainers = [];
          if (restored > 0) {
            if (boundCids.length && engine && typeof engine.dispatch === 'function') {
              await engine.dispatch({ type: 'account.restore', ids: boundCids }).catch(() => null);
              invalidateLiveContainersCache();
            }
            if (metaByUuid.size > 0) {
              const liveContainers = await listContainers();
              const liveById = new Map(liveContainers.map(c => [c.id, c]));
              for (const [u, meta] of metaByUuid.entries()) {
                const liveC = liveById.get(meta.containerId);
                if (!liveC) continue;
                try {
                  K.upsertEntry(currentDoc, {
                    uuid: u,
                    containerId: liveC.id,
                    containerNo: parseContainerNo(liveC.id, liveC.containerNo || meta.containerNo),
                    containerUid: liveC.vaultUid || meta.containerUid || '',
                    containerName: liveC.label || meta.containerName || ''
                  });
                  restoredContainers.push(liveC.id);
                } catch (_) {}
              }
            }
            if (restoredContainers.length > 0) {
              await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
              await syncEmailsToFlowAccountPool(currentDoc, []);
            }
            await syncDocApiKeysToRuntime(currentDoc);
            await persistCurrentDoc();
            bumpRev();
            notifyChanged();
          }
          return { restored, restoredContainers, ...(await buildStateSnapshot()) };
        });
      }

      if (op === 'restoreGroup') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const gUuid = String(msg.groupUuid || '').trim();
          const metaByUuid = new Map();
          const boundCidSet = new Set();
          if (gUuid && typeof K.readRecycleBin === 'function') {
            const rb = K.readRecycleBin(currentDoc);
            const targetGrp = (rb.groups || []).find(g => g.uuid === gUuid);
            const subtreeGids = new Set([gUuid]);
            if (targetGrp && targetGrp.path) {
              const prefix = targetGrp.path + ' / ';
              for (const g of (rb.groups || [])) {
                if (g && g.path && g.path.startsWith(prefix)) subtreeGids.add(g.uuid);
              }
            }
            for (const e of (rb.entries || [])) {
              if (!subtreeGids.has(e.groupUuid)) continue;
              const meta = readRecycledEntryContainerMeta(currentDoc, e.uuid);
              if (meta.containerId) {
                metaByUuid.set(e.uuid, meta);
                boundCidSet.add(meta.containerId);
              }
            }
          }
          const boundCids = [...boundCidSet];
          const restored = K.restoreGroup(currentDoc, gUuid, String(msg.targetParentUuid || '').trim());
          const restoredContainers = [];
          if (restored) {
            if (boundCids.length && engine && typeof engine.dispatch === 'function') {
              await engine.dispatch({ type: 'account.restore', ids: boundCids }).catch(() => null);
              invalidateLiveContainersCache();
            }
            if (metaByUuid.size > 0) {
              const liveContainers = await listContainers();
              const liveById = new Map(liveContainers.map(c => [c.id, c]));
              for (const [u, meta] of metaByUuid.entries()) {
                const liveC = liveById.get(meta.containerId);
                if (!liveC) continue;
                try {
                  K.upsertEntry(currentDoc, {
                    uuid: u,
                    containerId: liveC.id,
                    containerNo: parseContainerNo(liveC.id, liveC.containerNo || meta.containerNo),
                    containerUid: liveC.vaultUid || meta.containerUid || '',
                    containerName: liveC.label || meta.containerName || ''
                  });
                  restoredContainers.push(liveC.id);
                } catch (_) {}
              }
            }
            if (restoredContainers.length > 0) {
              await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
              await syncEmailsToFlowAccountPool(currentDoc, []);
            }
            await syncDocApiKeysToRuntime(currentDoc);
            await persistCurrentDoc();
            bumpRev();
            notifyChanged();
          }
          return { restored, restoredContainers, ...(await buildStateSnapshot()) };
        });
      }

      if (op === 'permanentDeleteEntries') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const uuids = Array.isArray(msg.uuids) ? msg.uuids : (msg.uuid ? [msg.uuid] : []);
          const uuidSet = new Set(uuids);
          const activeSnap = K.inspectDatabase(currentDoc);
          const claimedByActive = new Set();
          for (const e of activeSnap.entries) {
            if (e.entryKind === 'api' || uuidSet.has(e.uuid)) continue;
            if (e.containerId) claimedByActive.add(e.containerId);
          }
          const boundCidSet = new Set();
          for (const u of uuids) {
            const meta = readRecycledEntryContainerMeta(currentDoc, u);
            if (meta.containerId && !claimedByActive.has(meta.containerId)) {
              boundCidSet.add(meta.containerId);
            }
          }
          const boundCids = [...boundCidSet];
          let containerDeleteRes = { deleted: [], softDeleted: [], failures: [] };
          if (boundCids.length) {
            containerDeleteRes = await deleteContainersViaEngine(boundCids, { permanent: true });
          }
          const deleted = K.deleteEntries(currentDoc, uuids, { permanent: true });
          if (deleted > 0) {
            await persistCurrentDoc();
            bumpRev();
            notifyChanged();
          }
          return {
            deleted,
            deletedContainers: containerDeleteRes.deleted,
            containerDeleteFailures: containerDeleteRes.failures,
            ...(await buildStateSnapshot())
          };
        });
      }

      if (op === 'emptyRecycleBin') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const activeSnap = K.inspectDatabase(currentDoc);
          const claimedByActive = new Set();
          for (const e of activeSnap.entries) {
            if (e.entryKind !== 'api' && e.containerId) claimedByActive.add(e.containerId);
          }
          const boundCidSet = new Set();
          if (typeof K.readRecycleBin === 'function') {
            const rb = K.readRecycleBin(currentDoc);
            for (const e of (rb.entries || [])) {
              const meta = readRecycledEntryContainerMeta(currentDoc, e.uuid);
              if (meta.containerId && !claimedByActive.has(meta.containerId)) {
                boundCidSet.add(meta.containerId);
              }
            }
          }
          const boundCids = [...boundCidSet];
          let containerDeleteRes = { deleted: [], softDeleted: [], failures: [] };
          if (boundCids.length) {
            containerDeleteRes = await deleteContainersViaEngine(boundCids, { permanent: true });
          }
          const removed = K.emptyRecycleBin(currentDoc);
          if (removed > 0) {
            await persistCurrentDoc();
            bumpRev();
            notifyChanged();
          }
          return {
            removed,
            deletedContainers: containerDeleteRes.deleted,
            containerDeleteFailures: containerDeleteRes.failures,
            ...(await buildStateSnapshot())
          };
        });
      }

      if (op === 'moveEntries' || op === 'moveEntriesToGroup') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const uuids = Array.isArray(msg.uuids) ? msg.uuids : [];
          let targetGroupUuid = String(msg.targetGroupUuid || msg.groupUuid || '');
          if (!targetGroupUuid && msg.groupName) {
            const gEl = K.ensureGroupByNameOrUuid(currentDoc, '', String(msg.groupName));
            const snap = K.inspectDatabase(currentDoc);
            const gHit = snap.groups.find(g => g.name.toLowerCase() === String(msg.groupName).trim().toLowerCase() || g.path.toLowerCase() === String(msg.groupName).trim().toLowerCase());
            if (gHit) targetGroupUuid = gHit.uuid;
            else void gEl;
          }
          const moved = K.moveEntries(currentDoc, {
            uuids,
            targetGroupUuid,
            beforeEntryUuid: String(msg.beforeEntryUuid || '')
          });
          if (moved > 0) {
            const afterSnap = K.inspectDatabase(currentDoc);
            const platformByUuid = buildEntryPlatformMap(currentDoc, afterSnap.entries);
            const targetGrp = afterSnap.groups.find(g => g.uuid === targetGroupUuid);
            const isTargetRoot = Boolean(afterSnap.rootUuid && targetGroupUuid === afterSnap.rootUuid);
            const isTargetTrash = Boolean(targetGrp?.isTrash);
            const targetLeaf = isTargetRoot
              ? ''
              : (targetGrp ? extractSyncableGroupLeaf(targetGrp.path || targetGrp.name) : '');
            const containers = await listContainers();
            const { matchedByEntryUuid } = matchEntriesToLiveContainers(afterSnap.entries, containers, getFlowEmailMap(), null, true, platformByUuid);
            const movedSet = new Set(uuids);
            const boundCids = [];
            for (const e of afterSnap.entries) {
              if (e.entryKind === 'api' || !movedSet.has(e.uuid)) continue;
              const m = matchedByEntryUuid.get(e.uuid);
              const cid = m ? m.id : e.containerId;
              if (cid) boundCids.push(cid);
            }
            if (boundCids.length && !isTargetTrash) {
              await syncSidebarGroup({ action: 'moveAccounts', ids: boundCids, groupName: targetLeaf });
            }
            markDocDirtyAndSchedulePersist(500);
            const stateSnap = await buildStateSnapshot({ snap: afterSnap, containers, matchedByEntryUuid, platformByUuid });
            notifyChanged();
            return stateSnap;
          }
          return buildStateSnapshot();
        });
      }

      if (op === 'moveGroup') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          K.moveGroup(currentDoc, {
            groupUuid: String(msg.groupUuid || ''),
            targetParentUuid: String(msg.targetParentUuid || ''),
            beforeGroupUuid: String(msg.beforeGroupUuid || '')
          });
          const afterSnap = K.inspectDatabase(currentDoc);
          const orderedNames = afterSnap.groups
            .filter(g => g && g.uuid !== afterSnap.rootUuid && !g.isTrash && (!g.parentUuid || g.parentUuid === afterSnap.rootUuid))
            .map(g => extractSyncableGroupLeaf(g.path || g.name))
            .filter(Boolean);
          if (orderedNames.length) {
            await syncSidebarGroup({ action: 'reorder', names: orderedNames });
          }
          markDocDirtyAndSchedulePersist(500);
          const stateSnap = await buildStateSnapshot({ snap: afterSnap });
          notifyChanged();
          return stateSnap;
        });
      }

      if (op === 'syncAllGroups') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          if (!engine || typeof engine.snapshot !== 'function') throw Error('容器引擎不可用');
          const direction = msg.direction === 'toSidebar' ? 'toSidebar' : 'fromSidebar';
          const sbSnap = await engine.snapshot(0);
          const containers = await listContainers({ force: true });
          const emailMap = getFlowEmailMap();

          if (direction === 'fromSidebar') {
            const sbGroupById = new Map((sbSnap.groups || []).map(g => [g.id, extractSyncableGroupLeaf(g.name)]));
            const sbOrderNames = (sbSnap.groups || [])
              .filter(g => g && g.id !== '_ungrouped')
              .map(g => extractSyncableGroupLeaf(g.name))
              .filter(Boolean);
            const cidToGroupName = new Map();
            for (const a of (sbSnap.accounts || [])) {
              if (!a || !a.id) continue;
              cidToGroupName.set(a.id, sbGroupById.get(a.groupId) || '');
            }

            let createdGroups = 0;
            let movedEntries = 0;
            let snap = K.inspectDatabase(currentDoc);
            for (const gName of sbOrderNames) {
              if (!findVaultGroupByLeafName(snap, gName)) {
                K.createGroup(currentDoc, { name: gName });
                createdGroups++;
                snap = K.inspectDatabase(currentDoc);
              }
            }
            const reordered = K.reorderTopGroups(currentDoc, sbOrderNames);
            snap = K.inspectDatabase(currentDoc);
            const platformByUuid = buildEntryPlatformMap(currentDoc, snap.entries);
            const { matchedByEntryUuid } = matchEntriesToLiveContainers(snap.entries, containers, emailMap, null, true, platformByUuid);
            const moveBuckets = new Map();
            for (const e of snap.entries) {
              if (e.entryKind === 'api') continue;
              const m = matchedByEntryUuid.get(e.uuid);
              const cid = m ? m.id : e.containerId;
              if (!cid || !cidToGroupName.has(cid)) continue;
              const wantName = cidToGroupName.get(cid);
              let targetUuid = snap.rootUuid;
              if (wantName) {
                const hit = findVaultGroupByLeafName(snap, wantName);
                if (hit) targetUuid = hit.uuid;
              }
              if (e.groupUuid !== targetUuid) {
                if (!moveBuckets.has(targetUuid)) moveBuckets.set(targetUuid, []);
                moveBuckets.get(targetUuid).push(e.uuid);
              }
            }
            for (const [targetGroupUuid, uuids] of moveBuckets.entries()) {
              movedEntries += K.moveEntries(currentDoc, { uuids, targetGroupUuid });
            }
            if (createdGroups || reordered || movedEntries) {
              await persistCurrentDoc();
              bumpRev();
              notifyChanged();
            }
            return { direction, createdGroups, reordered, movedEntries, ...(await buildStateSnapshot()) };
          } else {
            const snap = K.inspectDatabase(currentDoc);
            const platformByUuid = buildEntryPlatformMap(currentDoc, snap.entries);
            const orderedNames = snap.groups
              .filter(g => g && g.uuid !== snap.rootUuid && !g.isTrash)
              .map(g => extractSyncableGroupLeaf(g.path || g.name))
              .filter(Boolean);
            const uniqueNames = [...new Set(orderedNames)];
            const { matchedByEntryUuid } = matchEntriesToLiveContainers(snap.entries, containers, emailMap, null, true, platformByUuid);
            const bucketMap = new Map();
            for (const e of snap.entries) {
              if (e.entryKind === 'api') continue;
              const m = matchedByEntryUuid.get(e.uuid);
              const cid = m ? m.id : e.containerId;
              if (!cid) continue;
              const leaf = extractSyncableGroupLeaf(e.groupName);
              if (!bucketMap.has(leaf)) bucketMap.set(leaf, []);
              bucketMap.get(leaf).push(cid);
            }
            const accountMoves = [...bucketMap.entries()].map(([groupName, ids]) => ({ groupName, ids }));
            const syncRes = await engine.dispatch({ type: 'vault.syncGroup', action: 'alignAll', names: uniqueNames, accountMoves });
            bumpRev();
            notifyChanged();
            return {
              direction,
              groupsAligned: uniqueNames.length,
              containersAligned: accountMoves.reduce((s, x) => s + x.ids.length, 0),
              changed: Boolean(syncRes && syncRes.changed),
              ...(await buildStateSnapshot())
            };
          }
        });
      }

      if (op === 'createGroup') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const name = String(msg.name || '').trim() || '新建分组';
          const createdGroupUuid = K.createGroup(currentDoc, {
            name,
            parentUuid: String(msg.parentUuid || ''),
            prepend: Boolean(msg.prepend)
          });
          const createdSnap = K.inspectDatabase(currentDoc);
          const createdGrp = createdSnap.groups.find(g => g.uuid === createdGroupUuid);
          const syncLeaf = extractSyncableGroupLeaf(createdGrp ? (createdGrp.path || createdGrp.name) : name);
          if (syncLeaf) await syncSidebarGroup({ action: 'create', name: syncLeaf });
          await persistCurrentDoc();
          bumpRev();
          notifyChanged();
          return { createdGroupUuid, ...(await buildStateSnapshot()) };
        });
      }

      if (op === 'renameGroup') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const gUuid = String(msg.groupUuid || '');
          const newName = String(msg.name || '');
          const beforeGrp = K.inspectDatabase(currentDoc).groups.find(g => g.uuid === gUuid);
          const oldLeaf = beforeGrp ? extractSyncableGroupLeaf(beforeGrp.path || beforeGrp.name) : '';
          K.renameGroup(currentDoc, gUuid, newName);
          const afterSnap = K.inspectDatabase(currentDoc);
          const afterGrp = afterSnap.groups.find(g => g.uuid === gUuid);
          const newLeaf = extractSyncableGroupLeaf(afterGrp ? (afterGrp.path || afterGrp.name) : newName);
          if (oldLeaf && newLeaf && oldLeaf !== newLeaf) {
            await syncSidebarGroup({ action: 'rename', oldName: oldLeaf, newName: newLeaf });
          }
          markDocDirtyAndSchedulePersist(500);
          const stateSnap = await buildStateSnapshot({ snap: afterSnap });
          notifyChanged();
          return stateSnap;
        });
      }

      if (op === 'deleteGroup') {
        return serializeOp(async () => {
          if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
          touchActivity();
          const gUuid = String(msg.groupUuid || '');
          const beforeGrp = K.inspectDatabase(currentDoc).groups.find(g => g.uuid === gUuid);
          const oldLeaf = beforeGrp ? extractSyncableGroupLeaf(beforeGrp.path || beforeGrp.name) : '';
          K.deleteGroup(currentDoc, gUuid);
          if (oldLeaf) await syncSidebarGroup({ action: 'remove', name: oldLeaf });
          await reconcileContainerBindings(currentDoc, { autoCreateContainers: false });
          await syncDocApiKeysToRuntime(currentDoc);
          await persistCurrentDoc();
          bumpRev();
          notifyChanged();
          return buildStateSnapshot();
        });
      }

      if (op === 'containerCreds') {
        await ensureDefaultVaultProbed();
        const cid = String(msg.containerId || '');
        const containers = await listContainers();
        const cHit = containers.find(c => c.id === cid);
        const cLabel = cHit ? cHit.label : cid;
        const containerNo = parseContainerNo(cid, cHit?.containerNo);
        const configured = Boolean(cfg.kdbxPath || cfg.idbStored);
        const unlocked = Boolean(currentDoc && !currentDoc.session.isDestroyed());
        if (!configured || !unlocked) {
          return {
            configured,
            unlocked,
            fileName: cfg.fileName || (cfg.kdbxPath ? cfg.kdbxPath.split(/[\\/]/).pop() : ''),
            containerId: cid,
            containerNo,
            containerName: cLabel,
            unboundEntries: [],
            groups: [],
            items: []
          };
        }
        touchActivity();

        const dbSnap = K.inspectDatabase(currentDoc);
        const platformByUuid = buildEntryPlatformMap(currentDoc, dbSnap.entries);
        const emailMap = getFlowEmailMap();
        const { matchedByEntryUuid } = matchEntriesToLiveContainers(dbSnap.entries, containers, emailMap, null, true, platformByUuid);
        const queryStr = String(msg.query || msg.search || '').trim().toLowerCase();
        const maxUnbound = Math.max(1, Math.min(500, Number(msg.limit) || 200));
        const matchedEntries = [];
        const unboundEntries = [];
        let unboundTotal = 0;
        for (const e of dbSnap.entries) {
          if (e.entryKind === 'api') continue;
          const m = matchedByEntryUuid.get(e.uuid);
          if (m && m.id === cid) {
            matchedEntries.push(e);
          } else if (!m) {
            if (queryStr) {
              const hay = `${e.title || ''} ${e.username || ''} ${e.groupName || ''} ${e.url || ''} ${e.notes || ''}`.toLowerCase();
              if (!hay.includes(queryStr)) continue;
            }
            unboundTotal++;
            if (unboundEntries.length < maxUnbound) {
              unboundEntries.push({
                uuid: e.uuid,
                title: e.title || '',
                username: e.username || '',
                groupName: e.groupName || ''
              });
            }
          }
        }

        const primaryHit = pickPrimaryEntryForContainer(matchedEntries, platformByUuid, emailMap[cid] || '');
        const orderedHits = primaryHit
          ? [primaryHit, ...matchedEntries.filter(e => e.uuid !== primaryHit.uuid)]
          : matchedEntries;

        const nowMs = Date.now();
        const items = [];
        for (const hit of orderedHits) {
          const det = K.readEntrySecretDetail(currentDoc, hit.uuid);
          const tw = det.otpSecret ? await computeTotpWindow(det.otpSecret, nowMs) : { totpCode: '', totpRemaining: 0 };
          items.push({
            uuid: hit.uuid,
            title: hit.title || hit.groupName || '账号',
            groupUuid: hit.groupUuid || '',
            groupName: hit.groupName || '',
            username: det.username || '',
            url: det.url || '',
            bamPlatform: platformByUuid.get(hit.uuid) || '',
            hasPassword: Boolean(det.password),
            hasOtp: Boolean(det.otpSecret),
            totpCode: tw.totpCode,
            totpRemaining: tw.totpRemaining
          });
        }

        return {
          configured: true,
          unlocked: true,
          fileName: cfg.fileName || '',
          containerId: cid,
          containerNo,
          containerName: cLabel,
          unboundEntries,
          unboundTotal,
          unboundHasMore: unboundTotal > unboundEntries.length,
          groups: dbSnap.groups,
          items
        };
      }

      if (op === 'copySecret') {
        if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
        touchActivity();
        const det = K.readEntrySecretDetail(currentDoc, String(msg.uuid || ''));
        const field = String(msg.field || 'password');
        let valueToCopy = '';
        let sensitive = false;
        let waited = false;
        let remaining = 0;

        if (field === 'username') {
          valueToCopy = det.username || '';
        } else if (field === 'password') {
          valueToCopy = det.password || '';
          sensitive = true;
        } else if (field === 'totp') {
          if (!det.otpSecret) throw Error('该账号未设置二步验证密钥');
          const smart = await computeSmartTotpForUse(det.otpSecret);
          valueToCopy = smart.code;
          waited = smart.waited;
          remaining = smart.remaining;
          sensitive = true;
        } else {
          throw Error('未知的复制字段');
        }

        if (!valueToCopy) throw Error('该字段为空');
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(valueToCopy);
          if (sensitive) void scheduleClipboardScrub(valueToCopy);
        }
        return {
          copied: true,
          field,
          waited,
          remaining,
          preview: field === 'totp' ? valueToCopy : (field === 'username' ? valueToCopy : '')
        };
      }

      async function runFillTab(fillMsg) {
        if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
        touchActivity();
        activeAutofillCount++;
        try {
          const cid = String(fillMsg.containerId || '');
          const det = K.readEntrySecretDetail(currentDoc, String(fillMsg.uuid || ''));
          const entryUrl = normalizeEntryHttpUrl(det.url);

          if (entryUrl && isPlainHttpUrl(entryUrl)) {
            throw Error('条目网址为 http:// 明文协议，为保护凭据安全已拒绝自动填入（请改为 https://）');
          }

          const tabs = await api.tabs.query({ cookieStoreId: cid, ...(fillMsg.win != null ? { windowId: fillMsg.win } : {}) }).catch(() => []);
          const activeTab = tabs.find(t => t.active) || null;
          if (activeTab && isPlainHttpUrl(activeTab.url)) {
            if (!entryUrl || doesUrlsMatchDomain(activeTab.url, entryUrl)) {
              throw Error('当前网页为 http:// 明文页面，为保护凭据安全已拒绝自动填入（请改用 https://）');
            }
          }

          let targetTab = entryUrl
            ? (tabs.find(t => t.active && doesTabMatchEntryUrl(t.url, entryUrl))
              || tabs.find(t => doesTabMatchEntryUrl(t.url, entryUrl))
              || null)
            : (tabs.find(t => t.active && isHttpsUrl(t.url)) || null);
          let openedNewTab = false;

          if (!targetTab) {
            if (!entryUrl) {
              throw Error('该账号当前未停留在可填入的 HTTPS 登录网页（且未填写登录网址），请先切换到目标 HTTPS 登录页后再点「自动填入」');
            }
            targetTab = await api.tabs.create({
              ...(fillMsg.win != null ? { windowId: fillMsg.win } : {}),
              cookieStoreId: cid,
              url: entryUrl,
              active: true
            });
            openedNewTab = true;
            if (targetTab?.id != null && typeof api.tabs.get === 'function') {
              const deadline = Date.now() + 8000;
              while (Date.now() < deadline) {
                const curTab = await api.tabs.get(targetTab.id).catch(() => null);
                if (curTab) {
                  targetTab = curTab;
                  if (curTab.status === 'complete' && isHttpsUrl(curTab.url || entryUrl)) {
                    await new Promise(r => setTimeout(r, 150));
                    break;
                  }
                }
                await new Promise(r => setTimeout(r, 200));
              }
            }
          } else if (!targetTab.active) {
            if (api.tabs.show) await api.tabs.show([targetTab.id]).catch(() => {});
            await api.tabs.update(targetTab.id, { active: true }).catch(() => {});
          }

          let totpCode = '';
          if (det.otpSecret) {
            const smart = await computeSmartTotpForUse(det.otpSecret);
            totpCode = smart.code;
          }

          if (targetTab?.id != null && typeof api.tabs.get === 'function') {
            const latestTab = await api.tabs.get(targetTab.id).catch(() => null);
            if (latestTab) targetTab = latestTab;
          }
          if (!isHttpsUrl(targetTab?.url || '')) {
            throw Error('目标网页不是安全的 HTTPS 页面（拒绝 http:// 明文填密），已中止自动填入');
          }
          if (entryUrl && !doesTabMatchEntryUrl(targetTab.url, entryUrl)) {
            throw Error('目标网页已跳转到其他域名，为保护凭据安全已中止自动填入');
          }

          const payloadJson = JSON.stringify({
            username: det.username || '',
            password: det.password || '',
            totpCode
          });
          const scriptCode = `(${universalFillInFrame.toString()})(${payloadJson})`;

          let fillRes = { filledUser: false, filledPass: false, filledTotp: false };
          try {
            const mainOut = await api.tabs.executeScript(targetTab.id, { frameId: 0, code: scriptCode });
            if (Array.isArray(mainOut) && mainOut[0]) fillRes = mainOut[0];
          } catch (err) {
            if (!openedNewTab && typeof api.webNavigation?.getAllFrames !== 'function') throw err;
          }

          // Only if main frame (frameId: 0) found nothing, check same-eTLD+1 https: child iframes (blocks cross-origin ad iframes!)
          if (!fillRes.filledUser && !fillRes.filledPass && !fillRes.filledTotp && typeof api.webNavigation?.getAllFrames === 'function') {
            const allowedRoots = new Set(
              [getEtldPlusOne(targetTab?.url || ''), getEtldPlusOne(entryUrl)].filter(Boolean)
            );
            if (allowedRoots.size > 0) {
              const allFrames = await api.webNavigation.getAllFrames({ tabId: targetTab.id }).catch(() => []);
              for (const f of (allFrames || [])) {
                if (!f || !(f.frameId > 0) || !/^https:\/\//i.test(f.url || '')) continue;
                const fRoot = getEtldPlusOne(f.url);
                if (!fRoot || !allowedRoots.has(fRoot)) continue;
                const subOut = await api.tabs.executeScript(targetTab.id, { frameId: f.frameId, code: scriptCode }).catch(() => null);
                if (Array.isArray(subOut) && subOut[0] && (subOut[0].filledUser || subOut[0].filledPass || subOut[0].filledTotp)) {
                  fillRes = subOut[0];
                  break;
                }
              }
            }
          }

          return {
            openedNewTab,
            filledUser: Boolean(fillRes.filledUser),
            filledPass: Boolean(fillRes.filledPass),
            filledTotp: Boolean(fillRes.filledTotp)
          };
        } finally {
          activeAutofillCount = Math.max(0, activeAutofillCount - 1);
          if (currentDoc && !currentDoc.session.isDestroyed()) touchActivity();
        }
      }

      if (op === 'fillTab') {
        return runFillTab(msg);
      }

      if (op === 'autoLogin') {
        if (!currentDoc || currentDoc.session.isDestroyed()) throw Error('密码库已锁定');
        touchActivity();
        activeAutofillCount++;
        try {
          const cid = String(msg.containerId || '');
          const det = K.readEntrySecretDetail(currentDoc, String(msg.uuid || ''));
          const entryUrl = normalizeEntryHttpUrl(det.url);

          if (entryUrl && isPlainHttpUrl(entryUrl)) {
            throw Error('条目网址为 http:// 明文协议，为保护凭据安全已拒绝自动登录（请改为 https://）');
          }

          const isGoogleLoginHost = u => {
            try {
              const parsed = new URL(String(u || ''));
              if (parsed.protocol !== 'https:') return false;
              const h = parsed.hostname.toLowerCase();
              return h === 'accounts.google.com' || h === 'gds.google.com' || h === 'myaccount.google.com';
            } catch (_) {
              return false;
            }
          };
          const isGoogleHost = u => {
            try {
              const parsed = new URL(String(u || ''));
              if (parsed.protocol !== 'https:') return false;
              const h = parsed.hostname.toLowerCase();
              return h === 'google.com' || h.endsWith('.google.com');
            } catch (_) {
              return false;
            }
          };
          const isOAuthRedirectUrl = u => {
            try {
              const parsed = new URL(String(u || ''));
              if (parsed.protocol !== 'https:') return false;
              const h = parsed.hostname.toLowerCase();
              if (h !== 'accounts.google.com' && h !== 'gds.google.com') return false;
              if (/\/o\/oauth2\//i.test(parsed.pathname)) return true;
              const cont = parsed.searchParams.get('continue') || parsed.searchParams.get('followup') || '';
              if (cont && /^https?:\/\//i.test(cont)) {
                const ch = new URL(cont).hostname.toLowerCase();
                if (ch && ch !== 'google.com' && !ch.endsWith('.google.com')) return true;
              }
              return false;
            } catch (_) {
              return false;
            }
          };

          const tabs = await api.tabs.query({ cookieStoreId: cid, ...(msg.win != null ? { windowId: msg.win } : {}) }).catch(() => []);
          const activeTab = tabs.find(t => t.active) || null;
          const existingGoogleTab = (activeTab && isGoogleLoginHost(activeTab.url) ? activeTab : null)
            || tabs.find(t => isGoogleLoginHost(t.url))
            || null;
          const entryIsGoogle = Boolean(entryUrl && isGoogleHost(entryUrl));
          const activeIsNonGoogleHttps = Boolean(activeTab && isHttpsUrl(activeTab.url) && !isGoogleHost(activeTab.url));
          const isGoogleEmail = /@(gmail|googlemail)\.com$/i.test(String(det.username || '').trim());
          const useGoogleFlow = Boolean(existingGoogleTab || entryIsGoogle || (isGoogleEmail && !activeIsNonGoogleHttps && !isPlainHttpUrl(activeTab?.url || '')));

          if (!useGoogleFlow) {
            const fillResult = await runFillTab(msg);
            return { ...fillResult, mode: 'autofill' };
          }

          let targetTab = existingGoogleTab;
          if (!targetTab) {
            const launchUrl = entryUrl || 'https://accounts.google.com/ServiceLogin';
            targetTab = await api.tabs.create({
              ...(msg.win != null ? { windowId: msg.win } : {}),
              cookieStoreId: cid,
              url: launchUrl,
              active: true
            });
          } else if (!targetTab.active) {
            if (api.tabs.show) await api.tabs.show([targetTab.id]).catch(() => {});
            await api.tabs.update(targetTab.id, { active: true }).catch(() => {});
          }

          const isOAuthFlow = Boolean(
            (existingGoogleTab && isOAuthRedirectUrl(existingGoogleTab.url))
            || (entryUrl && !entryIsGoogle)
          );
          const doneWhen = u => {
            const s = String(u || '');
            if (!/^https:\/\//i.test(s)) return false;
            let parsed = null;
            try { parsed = new URL(s); } catch (_) { return false; }
            const h = parsed.hostname.toLowerCase();
            const p = parsed.pathname.toLowerCase();
            if (h === 'accounts.google.com' || h === 'gds.google.com') return false;
            if (h === 'myaccount.google.com' && /^\/(verification\/selfie|interstitials|web\/recoveryoptions|web\/homeaddress)/i.test(p)) {
              return false;
            }
            if (isOAuthFlow) return true;
            return h === 'myaccount.google.com' || h === 'google.com' || h.endsWith('.google.com');
          };

          const flowLogin = globalThis.BAMFlowLogin || root.BAMFlowLogin;
          if (!flowLogin || typeof flowLogin.runFlowLogin !== 'function') {
            throw Error('谷歌自动登录模块未加载');
          }
          const res = await flowLogin.runFlowLogin(
            api,
            targetTab.id,
            { email: det.username || '', password: det.password || '', twoFactorCode: det.otpSecret || '' },
            () => {},
            { doneWhen }
          );
          if (res && res.ok === false) {
            throw Error(res.unusable || res.manual || res.step || '谷歌自动登录失败');
          }
          return { ok: true, mode: 'google_login', step: (res && res.step) || '谷歌自动登录成功' };
        } finally {
          activeAutofillCount = Math.max(0, activeAutofillCount - 1);
          if (currentDoc && !currentDoc.session.isDestroyed()) touchActivity();
        }
      }

      throw Error('未知的密码库操作：' + op);
    }

    return {
      ready,
      dispatch,
      getForContainer,
      getCredentialForContainer,
      getEntryForContainer,
      getBoundContainerIds,
      hasBoundContainer,
      hasOtpForContainer,
      onContainerRenamed,
      onContainersDeleted,
      onSidebarGroupCreated,
      onSidebarGroupRenamed,
      onSidebarGroupRemoved,
      onSidebarAccountsMoved,
      onSidebarGroupsReordered,
      pollExternalDiskChangeOnce,
      flushPersist,
      stopExternalWatcher,
      checkIdleLockOnce,
      stopIdleLockTimer,
      wireRuntimeApiHooks,
      isUnlocked,
      isConfigured: () => Boolean(cfg.kdbxPath || cfg.idbStored)
    };
  }

  root.BAMKeePassVault = { createKeePassVault, universalFillInFrame };
})(typeof globalThis === 'object' ? globalThis : this);
