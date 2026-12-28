/* Bidirectional KDBX 4.0 Serializer, Lossless XML AST & Conflict-Free Merge Engine.
 * Works identically in Firefox WebExtension and Node.js test environments with zero external deps.
 * Preserves unknown XML nodes, custom fields, icons, history, recycle bin, and KDBX 4 binary attachments. */
(function (root) {
  'use strict';

  const KP = root.BAMKeePass;
  if (!KP || !KP._crypto) throw Error('BAMKeePass._crypto must load before keepass-kdbx.js');
  const C = KP._crypto;

  // Seconds between 0001-01-01T00:00:00Z and 1970-01-01T00:00:00Z (KDBX 4 binary DateTime epoch)
  const KDBX4_EPOCH_OFFSET_SEC = 62135596800;
  const TIME_TAG_NAMES = new Set([
    'CreationTime', 'LastModificationTime', 'LastAccessTime', 'ExpiryTime',
    'LocationChanged', 'DeletionTime', 'MasterKeyChanged', 'DatabaseNameChanged',
    'DatabaseDescriptionChanged', 'DefaultUserNameChanged', 'RecycleBinChanged',
    'EntryTemplatesGroupChanged', 'SettingsChanged'
  ]);
  const OTP_KEYS_LOWER = new Set([
    'otp', 'totp', 'timeotp-secret-base32', 'timeotp-secret',
    'timeotp-secret-hex', 'timeotp-secret-base64', 'timeotp-secret-utf8',
    'timeotp-length', 'timeotp-period', 'timeotp-algorithm',
    'totp seed', 'totp-seed', '2fa', '2fa secret', '2fa密钥', '动态码'
  ]);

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

  function entryDedupKey(username, groupName = '') {
    const mk = emailKey(username);
    if (mk) return mk;
    const uLower = String(username || '').trim().toLowerCase();
    if (!uLower) return '';
    const gLower = String(groupName || '').trim().toLowerCase();
    return `acct:${gLower}:${uLower}`;
  }

  function randBytes(len) {
    const out = new Uint8Array(len);
    const cr = root.crypto || (typeof require === 'function' ? require('node:crypto').webcrypto : null);
    cr.getRandomValues(out);
    return out;
  }

  function bytesToB64(u8) {
    const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || 0);
    if (!bytes.length) return '';
    if (typeof btoa === 'function') {
      const CHUNK = 0x8000;
      const parts = [];
      for (let i = 0; i < bytes.length; i += CHUNK) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
      }
      return btoa(parts.join(''));
    }
    return Buffer.from(bytes).toString('base64');
  }

  function newKeePassUuid() {
    return bytesToB64(randBytes(16));
  }

  const ZERO_UUID = bytesToB64(new Uint8Array(16));

  async function gzipBytes(raw) {
    const input = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (typeof require === 'function' && typeof window === 'undefined') {
      return new Uint8Array(require('node:zlib').gzipSync(input));
    }
    if (typeof globalThis.CompressionStream === 'function') {
      const cs = new globalThis.CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const reader = cs.readable.getReader();
      const chunks = [];
      const readAll = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
      })();
      await writer.write(input);
      await writer.close();
      await readAll;
      return C.concatBytes(...chunks);
    }
    throw Error('当前环境不支持 GZip 压缩');
  }

  // ---- KDBX 4 DateTime (Base64 int64 LE seconds since 0001-01-01 UTC) & ISO-8601 ----
  function msToKdbx4Time(ms = Date.now()) {
    const totalSec = Math.max(0, Math.floor(ms / 1000) + KDBX4_EPOCH_OFFSET_SEC);
    const lo = (totalSec % 4294967296) >>> 0;
    const hi = Math.floor(totalSec / 4294967296) >>> 0;
    const buf = new Uint8Array(8);
    C.writeU64LE(buf, 0, lo, hi);
    return bytesToB64(buf);
  }

  function parseKdbxTimeMs(raw) {
    const s = String(raw || '').trim();
    if (!s) return 0;
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const t = Date.parse(s);
      return Number.isFinite(t) ? t : 0;
    }
    try {
      const b = C.b64ToBytes(s);
      if (b.length === 8) {
        const sec = C.readU64LE(b, 0);
        return Math.max(0, (sec - KDBX4_EPOCH_OFFSET_SEC) * 1000);
      }
    } catch (_) {}
    return 0;
  }

  // ---- In-Memory Session XOR Vault (prevents plaintext secrets sitting in JS heap) ----
  function createSessionMask() {
    let key32 = randBytes(32);
    let nonce12 = randBytes(12);
    let seq = 1;
    let destroyed = false;

    function maskBytes(rawBytes) {
      if (destroyed) throw Error('密码库已锁定');
      const raw = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || 0);
      const ctr = seq++;
      if (!raw.length) return { ctr, cipher: new Uint8Array(0) };
      const st = C.createChaCha20Stream(key32, nonce12, ctr);
      try {
        return { ctr, cipher: st.xor(raw) };
      } finally {
        st.wipe?.();
      }
    }

    function maskString(plain) {
      if (destroyed) throw Error('密码库已锁定');
      const raw = C.utf8Enc.encode(String(plain ?? ''));
      const ctr = seq++;
      let cipher;
      if (raw.length) {
        const st = C.createChaCha20Stream(key32, nonce12, ctr);
        try { cipher = st.xor(raw); }
        finally { st.wipe?.(); }
      } else {
        cipher = new Uint8Array(0);
      }
      raw.fill(0);
      return { ctr, cipher };
    }

    function unmaskBytes(box) {
      if (destroyed) throw Error('密码库已锁定');
      if (!box || !box.cipher || !box.cipher.length) return new Uint8Array(0);
      const st = C.createChaCha20Stream(key32, nonce12, box.ctr);
      try { return st.xor(box.cipher); }
      finally { st.wipe?.(); }
    }

    function unmaskString(box) {
      const b = unmaskBytes(box);
      try { return b.length ? C.utf8Dec.decode(b) : ''; }
      finally { b.fill(0); }
    }

    function cloneBox(box, targetSession) {
      const b = unmaskBytes(box);
      try {
        const s = b.length ? C.utf8Dec.decode(b) : '';
        return (targetSession || api).maskString(s);
      } finally { b.fill(0); }
    }

    function destroy() {
      destroyed = true;
      key32.fill(0);
      nonce12.fill(0);
      try { C.wipeCryptoMemory?.(); } catch (_) {}
    }

    const api = { maskBytes, maskString, unmaskBytes, unmaskString, cloneBox, destroy, isDestroyed: () => destroyed };
    return api;
  }

  // ---- Lossless XML AST Parser & Serializer (Zero XXE, Preserves All Unknown Tags & Order) ----
  function encodeXmlText(s) {
    return String(s ?? '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function encodeXmlAttr(s) {
    return encodeXmlText(s).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function parseAttrs(attrText) {
    const out = [];
    const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(attrText)) !== null) {
      out.push({ k: m[1], v: C.decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]) });
    }
    return out;
  }

  function parseXmlTree(xml) {
    const src = String(xml || '').replace(/^\uFEFF/, '');
    const rootChildren = [];
    const stack = [{ children: rootChildren }];
    const tokRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[\s\S]*?>|<\/([A-Za-z_:][A-Za-z0-9_.:-]*)\s*>|<([A-Za-z_:][A-Za-z0-9_.:-]*)((?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*\s*)(\/?)>/g;
    let lastIdx = 0;
    let m;

    const pushText = raw => {
      if (!raw) return;
      stack[stack.length - 1].children.push({ type: 'text', value: C.decodeXmlEntities(raw) });
    };

    while ((m = tokRe.exec(src)) !== null) {
      if (m.index > lastIdx) {
        const between = src.slice(lastIdx, m.index);
        if (stack.length > 1) pushText(between);
      }
      lastIdx = tokRe.lastIndex;
      const full = m[0];
      if (m[1] !== undefined) {
        if (stack.length > 1) stack[stack.length - 1].children.push({ type: 'text', value: m[1] });
      } else if (m[2] !== undefined) {
        const closeName = m[2];
        while (stack.length > 1) {
          const popped = stack.pop();
          if (popped.name === closeName) break;
        }
      } else if (m[3] !== undefined) {
        const elNode = {
          type: 'el',
          name: m[3],
          attrs: parseAttrs(m[4] || ''),
          children: []
        };
        stack[stack.length - 1].children.push(elNode);
        if (m[5] !== '/') stack.push(elNode);
      }
    }
    const rootEl = rootChildren.find(n => n.type === 'el');
    if (!rootEl || rootEl.name !== 'KeePassFile') throw Error('不是有效的 KeePass XML 结构');
    return rootEl;
  }

  function getAttr(el, keyLower) {
    const hit = (el.attrs || []).find(a => a.k.toLowerCase() === keyLower);
    return hit ? hit.v : undefined;
  }

  function setAttr(el, key, val) {
    el.attrs = el.attrs || [];
    const hit = el.attrs.find(a => a.k.toLowerCase() === key.toLowerCase());
    if (hit) { hit.k = key; hit.v = String(val); }
    else el.attrs.push({ k: key, v: String(val) });
  }

  function removeAttr(el, keyLower) {
    if (!el.attrs) return;
    el.attrs = el.attrs.filter(a => a.k.toLowerCase() !== keyLower);
  }

  function isProtectedValueEl(el) {
    if (el.type !== 'el' || el.name !== 'Value') return false;
    return /^true$/i.test(String(getAttr(el, 'protected') || getAttr(el, 'protectinmemory') || ''));
  }

  function getElText(el) {
    if (!el) return '';
    let out = '';
    for (const ch of (el.children || [])) {
      if (ch.type === 'text') out += ch.value;
    }
    return out;
  }

  function setElText(el, text) {
    el.children = text ? [{ type: 'text', value: String(text) }] : [];
  }

  function childEl(parent, name) {
    return (parent?.children || []).find(c => c.type === 'el' && c.name === name) || null;
  }

  function childEls(parent, name) {
    return (parent?.children || []).filter(c => c.type === 'el' && c.name === name);
  }

  function ensureChildEl(parent, name, beforeName = null) {
    let found = childEl(parent, name);
    if (found) return found;
    found = { type: 'el', name, attrs: [], children: [] };
    if (beforeName) {
      const idx = parent.children.findIndex(c => c.type === 'el' && c.name === beforeName);
      if (idx >= 0) {
        parent.children.splice(idx, 0, found);
        return found;
      }
    }
    parent.children.push(found);
    return found;
  }

  function makeTextEl(name, text, attrs = []) {
    return {
      type: 'el',
      name,
      attrs,
      children: text ? [{ type: 'text', value: String(text) }] : []
    };
  }

  function cloneAstNode(node, srcSession, dstSession) {
    if (node.type === 'text') return { type: 'text', value: node.value };
    const copy = {
      type: 'el',
      name: node.name,
      attrs: (node.attrs || []).map(a => ({ k: a.k, v: a.v })),
      children: (node.children || []).map(c => cloneAstNode(c, srcSession, dstSession))
    };
    if (node._secret && srcSession) {
      copy._secret = srcSession.cloneBox(node._secret, dstSession || srcSession);
    }
    return copy;
  }

  function unmaskProtectedValuesInTree(node, unprotector, session, upgradeKdbx3Times = false) {
    if (!node || node.type !== 'el') return;
    if (isProtectedValueEl(node)) {
      let plainStr = '';
      const isStreamEnc = /^true$/i.test(String(getAttr(node, 'protected') || ''));
      if (unprotector && isStreamEnc) {
        const rawB64 = getElText(node).trim();
        const enc = rawB64 ? C.b64ToBytes(rawB64) : new Uint8Array(0);
        const plainBytes = enc.length ? unprotector.xor(enc) : enc;
        plainStr = plainBytes.length ? C.utf8Dec.decode(plainBytes) : '';
        plainBytes.fill(0);
      } else {
        plainStr = getElText(node);
      }
      removeAttr(node, 'protectinmemory');
      setAttr(node, 'Protected', 'True');
      node._secret = session.maskString(plainStr);
      node.children = [];
      return;
    }
    if (upgradeKdbx3Times && TIME_TAG_NAMES.has(node.name)) {
      const cur = getElText(node).trim();
      if (/^\d{4}-\d{2}-\d{2}T/.test(cur)) {
        setElText(node, msToKdbx4Time(parseKdbxTimeMs(cur)));
      }
    }
    for (const ch of (node.children || [])) {
      if (ch.type === 'el') unmaskProtectedValuesInTree(ch, unprotector, session, upgradeKdbx3Times);
    }
  }

  function protectSensitivePlainStringsInTree(node, session) {
    if (!node || node.type !== 'el') return;
    if (node.name === 'String') {
      const k = getElText(childEl(node, 'Key')).trim().toLowerCase();
      const vEl = childEl(node, 'Value');
      if (vEl && !isProtectedValueEl(vEl) && (k === 'password' || OTP_KEYS_LOWER.has(k))) {
        const plain = getElText(vEl);
        removeAttr(vEl, 'protectinmemory');
        setAttr(vEl, 'Protected', 'True');
        vEl._secret = session.maskString(plain);
        vEl.children = [];
      }
      return;
    }
    for (const ch of (node.children || [])) {
      if (ch.type === 'el') protectSensitivePlainStringsInTree(ch, session);
    }
  }

  function scrubAstNode(node) {
    if (!node || typeof node !== 'object') return;
    if (node._secret && node._secret.cipher instanceof Uint8Array) {
      node._secret.cipher.fill(0);
      node._secret = null;
    }
    if (typeof node.value === 'string') node.value = '';
    if (Array.isArray(node.attrs)) node.attrs.length = 0;
    if (Array.isArray(node.children)) {
      for (const ch of node.children) scrubAstNode(ch);
      node.children.length = 0;
    }
  }

  function clearDocKdfCache(doc) {
    if (!doc || !doc._kdfCache) return;
    try {
      if (doc._kdfCache.transformedKeyBox?.cipher instanceof Uint8Array) {
        doc._kdfCache.transformedKeyBox.cipher.fill(0);
      }
      if (doc._kdfCache.kdfSalt instanceof Uint8Array) {
        doc._kdfCache.kdfSalt.fill(0);
      }
      if (doc._kdfCache.kdfDictBytes instanceof Uint8Array) {
        doc._kdfCache.kdfDictBytes.fill(0);
      }
    } catch (_) {}
    doc._kdfCache = null;
  }

  function destroyKdbxDocument(doc) {
    if (!doc) return;
    clearDocKdfCache(doc);
    try { doc.session?.destroy?.(); } catch (_) {}
    if (doc._compositeB64Box?.cipher instanceof Uint8Array) {
      doc._compositeB64Box.cipher.fill(0);
      doc._compositeB64Box = null;
    }
    if (doc.publicCustomData instanceof Uint8Array) {
      doc.publicCustomData.fill(0);
      doc.publicCustomData = null;
    }
    if (Array.isArray(doc.innerBinaries)) {
      for (const b of doc.innerBinaries) if (b instanceof Uint8Array) b.fill(0);
      doc.innerBinaries.length = 0;
    }
    if (doc.tree) scrubAstNode(doc.tree);
    try { C.wipeCryptoMemory?.(); } catch (_) {}
  }

  function serializeXmlNode(node, session, protector) {
    if (node.type === 'text') return encodeXmlText(node.value);
    const attrStr = (node.attrs || []).map(a => ` ${a.k}="${encodeXmlAttr(a.v)}"`).join('');
    if (isProtectedValueEl(node)) {
      const plainBytes = node._secret ? session.unmaskBytes(node._secret) : C.utf8Enc.encode(getElText(node));
      let b64 = '';
      try {
        const enc = plainBytes.length && protector ? protector.xor(plainBytes) : plainBytes;
        b64 = bytesToB64(enc);
      } finally {
        plainBytes.fill(0);
      }
      const cleanAttrs = (node.attrs || []).filter(a => !/^(?:protected|protectinmemory)$/i.test(a.k));
      if (protector) cleanAttrs.push({ k: 'Protected', v: 'True' });
      const pAttrStr = cleanAttrs.map(a => ` ${a.k}="${encodeXmlAttr(a.v)}"`).join('');
      return b64 ? `<Value${pAttrStr}>${b64}</Value>` : `<Value${pAttrStr}/>`;
    }
    if (!node.children || !node.children.length) return `<${node.name}${attrStr}/>`;
    let inner = '';
    for (const ch of node.children) inner += serializeXmlNode(ch, session, protector);
    return `<${node.name}${attrStr}>${inner}</${node.name}>`;
  }

  function serializeXmlTree(rootEl, session, protector) {
    return '<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n' + serializeXmlNode(rootEl, session, protector);
  }

  // ---- KDBX 4 Binary Serializer ----
  function serializeVariantDict(entries) {
    // entries: [{ type: 0x04|0x05|0x42, name: string, value: number|Uint8Array }]
    const parts = [new Uint8Array([0x00, 0x01])]; // version 0x0100
    for (const e of entries) {
      const nameBytes = C.utf8Enc.encode(e.name);
      let valBytes;
      if (e.type === 0x04) {
        valBytes = new Uint8Array(4);
        C.writeU32LE(valBytes, 0, Number(e.value) >>> 0);
      } else if (e.type === 0x05) {
        valBytes = new Uint8Array(8);
        const v = Math.max(0, Math.floor(Number(e.value)));
        C.writeU64LE(valBytes, 0, (v % 4294967296) >>> 0, Math.floor(v / 4294967296) >>> 0);
      } else if (e.type === 0x42) {
        valBytes = e.value instanceof Uint8Array ? e.value : new Uint8Array(e.value);
      } else {
        throw Error('Unsupported VariantDict type: ' + e.type);
      }
      const meta = new Uint8Array(1 + 4 + nameBytes.length + 4);
      meta[0] = e.type;
      C.writeU32LE(meta, 1, nameBytes.length);
      meta.set(nameBytes, 5);
      C.writeU32LE(meta, 5 + nameBytes.length, valBytes.length);
      parts.push(meta, valBytes);
    }
    parts.push(new Uint8Array([0x00]));
    return C.concatBytes(...parts);
  }

  function makeOuterHeaderField(fid, dataBytes) {
    const d = dataBytes instanceof Uint8Array ? dataBytes : new Uint8Array(dataBytes);
    const out = new Uint8Array(1 + 4 + d.length);
    out[0] = fid;
    C.writeU32LE(out, 1, d.length);
    out.set(d, 5);
    return out;
  }

  function makeInnerHeaderField(itype, dataBytes) {
    const d = dataBytes instanceof Uint8Array ? dataBytes : new Uint8Array(dataBytes);
    const out = new Uint8Array(1 + 4 + d.length);
    out[0] = itype;
    C.writeU32LE(out, 1, d.length);
    out.set(d, 5);
    return out;
  }

  async function encryptOuterPayload(cipherUuid, masterKey32, ivBytes, plainBytes) {
    if (cipherUuid === C.UUID_CIPHER_AES) {
      const k = await C.subtle().importKey('raw', masterKey32, { name: 'AES-CBC' }, false, ['encrypt']);
      return new Uint8Array(await C.subtle().encrypt({ name: 'AES-CBC', iv: ivBytes }, k, plainBytes));
    }
    if (cipherUuid === C.UUID_CIPHER_CHACHA20) {
      const st = C.createChaCha20Stream(masterKey32, ivBytes, 0);
      try { return st.xor(plainBytes); }
      finally { st.wipe?.(); }
    }
    throw Error('不支持的 KeePass 外层加密算法: ' + cipherUuid);
  }

  function getKdfParamsSignature(kdfInfo) {
    const info = kdfInfo || {
      kind: 'argon2',
      kdfUuid: C.UUID_KDF_ARGON2ID,
      memoryBytes: 64 * 1024 * 1024,
      iterations: 3,
      parallelism: 1,
      version: 0x13,
      type: 2
    };
    if (info.kind === 'aes') {
      const rounds = Math.max(6000, Number(info.rounds) || 60000);
      return `aes:${rounds}`;
    }
    const memBytes = Math.max(1024 * 1024, Number(info.memoryBytes) || (64 * 1024 * 1024));
    const iters = Math.max(1, Number(info.iterations) || 3);
    const lanes = Math.max(1, Number(info.parallelism) || 1);
    const ver = Number(info.version || 0x13);
    const isId = info.kdfUuid !== C.UUID_KDF_ARGON2D;
    return `argon2:${isId ? 'id' : 'd'}:${memBytes}:${iters}:${lanes}:${ver}`;
  }

  async function saveKdbxDocumentToBytes(doc, opts = {}) {
    if (!doc || !doc.tree || !doc.session || doc.session.isDestroyed()) {
      throw Error('密码库已锁定或未初始化');
    }
    const usingDocComposite = !opts.compositeKey && opts.password === undefined && !opts.keyfileBuffer;
    let compositeKey = opts.compositeKey || null;
    if (!compositeKey) {
      if (usingDocComposite && doc._compositeB64Box) compositeKey = getDocCompositeKeyBytes(doc);
      else compositeKey = await C.buildCompositeKey(opts.password ?? '', opts.keyfileBuffer ? new Uint8Array(opts.keyfileBuffer) : null);
    }

    let transformedKey = null;
    let masterKey = null;
    let hmacKeyBase = null;
    let innerStreamKey = null;
    let xmlBytes = null;
    let innerPlain = null;
    let compressed = null;

    try {
      const cipherUuid = (doc.cipherUuid === C.UUID_CIPHER_AES || doc.cipherUuid === C.UUID_CIPHER_CHACHA20)
        ? doc.cipherUuid
        : C.UUID_CIPHER_CHACHA20;
      const masterSeed = randBytes(32);
      const encIv = randBytes(cipherUuid === C.UUID_CIPHER_AES ? 16 : 12);

      const kdfInfo = doc.kdfInfo || {
        kind: 'argon2',
        kdfUuid: C.UUID_KDF_ARGON2ID,
        memoryBytes: 64 * 1024 * 1024,
        iterations: 3,
        parallelism: 1,
        version: 0x13,
        type: 2
      };
      const kdfSig = getKdfParamsSignature(kdfInfo);
      const canUseCache = Boolean(
        usingDocComposite
        && !opts.forceRekey
        && doc._kdfCache
        && doc._kdfCache.kdfSig === kdfSig
        && doc._kdfCache.kdfSalt instanceof Uint8Array
        && doc._kdfCache.kdfDictBytes instanceof Uint8Array
        && doc._kdfCache.transformedKeyBox
      );

      let kdfSalt;
      let kdfDictBytes;
      if (canUseCache) {
        kdfSalt = doc._kdfCache.kdfSalt;
        kdfDictBytes = doc._kdfCache.kdfDictBytes;
        transformedKey = doc.session.unmaskBytes(doc._kdfCache.transformedKeyBox);
      } else {
        kdfSalt = randBytes(32);
        if (kdfInfo.kind === 'aes') {
          const rounds = Math.max(6000, Number(kdfInfo.rounds) || 60000);
          transformedKey = await C.deriveAesKdf(compositeKey, kdfSalt, rounds);
          kdfDictBytes = serializeVariantDict([
            { type: 0x42, name: '$UUID', value: C.hexToBytes(C.UUID_KDF_AES) },
            { type: 0x42, name: 'S', value: kdfSalt },
            { type: 0x05, name: 'R', value: rounds }
          ]);
        } else {
          const memBytes = Math.max(1024 * 1024, Number(kdfInfo.memoryBytes) || (64 * 1024 * 1024));
          const iters = Math.max(1, Number(kdfInfo.iterations) || 3);
          const lanes = Math.max(1, Number(kdfInfo.parallelism) || 1);
          const ver = Number(kdfInfo.version || 0x13);
          const isId = kdfInfo.kdfUuid !== C.UUID_KDF_ARGON2D;
          transformedKey = await (C.deriveArgon2Async || C.deriveArgon2)(compositeKey, {
            salt: kdfSalt,
            memoryKiB: Math.floor(memBytes / 1024),
            iterations: iters,
            parallelism: lanes,
            version: ver,
            type: isId ? 2 : 0
          });
          kdfDictBytes = serializeVariantDict([
            { type: 0x42, name: '$UUID', value: C.hexToBytes(isId ? C.UUID_KDF_ARGON2ID : C.UUID_KDF_ARGON2D) },
            { type: 0x42, name: 'S', value: kdfSalt },
            { type: 0x04, name: 'P', value: lanes },
            { type: 0x05, name: 'M', value: memBytes },
            { type: 0x05, name: 'I', value: iters },
            { type: 0x04, name: 'V', value: ver }
          ]);
        }
        if (usingDocComposite && doc.session && !doc.session.isDestroyed()) {
          clearDocKdfCache(doc);
          doc._kdfCache = {
            kdfSig,
            kdfSalt: kdfSalt.slice(),
            kdfDictBytes: kdfDictBytes.slice(),
            transformedKeyBox: doc.session.maskBytes(transformedKey)
          };
        }
      }

      if (!doc.tree || !doc.session || doc.session.isDestroyed()) {
        throw Error('密码库已锁定或未初始化');
      }

      const mkInput = C.concatBytes(masterSeed, transformedKey);
      masterKey = await C.sha256(mkInput);
      mkInput.fill(0);

      // Build Inner Header + Protected XML
      innerStreamKey = randBytes(64);
      const protector = await C.makeInnerStream(3, innerStreamKey); // 3 = ChaCha20
      let xmlString;
      try {
        xmlString = serializeXmlTree(doc.tree, doc.session, protector);
      } finally {
        protector?.wipe?.();
      }
      const streamIdBuf = new Uint8Array(4);
      C.writeU32LE(streamIdBuf, 0, 3);

      xmlBytes = C.utf8Enc.encode(xmlString);
      const innerParts = [
        makeInnerHeaderField(1, streamIdBuf),
        makeInnerHeaderField(2, innerStreamKey)
      ];
      for (const bin of (doc.innerBinaries || [])) {
        innerParts.push(makeInnerHeaderField(3, bin));
      }
      innerParts.push(makeInnerHeaderField(0, new Uint8Array(0)));
      innerParts.push(xmlBytes);
      innerStreamKey.fill(0);

      innerPlain = C.concatBytes(...innerParts);
      xmlBytes.fill(0);
      compressed = await gzipBytes(innerPlain);
      innerPlain.fill(0);
      const outerCiphertext = await encryptOuterPayload(cipherUuid, masterKey, encIv, compressed);
      compressed.fill(0);

      // Build KDBX 4 Outer Header
      const magic = new Uint8Array(12);
      C.writeU32LE(magic, 0, 0x9aa2d903);
      C.writeU32LE(magic, 4, 0xb54bfb67);
      const minor = (doc.major === 4 && doc.minor === 1) ? 1 : 0;
      magic[8] = minor & 0xff; magic[9] = (minor >>> 8) & 0xff;
      magic[10] = 4; magic[11] = 0; // Major = 4

      const compBuf = new Uint8Array(4);
      C.writeU32LE(compBuf, 0, 1); // GZip = 1

      const hdrParts = [
        magic,
        makeOuterHeaderField(2, C.hexToBytes(cipherUuid)),
        makeOuterHeaderField(3, compBuf),
        makeOuterHeaderField(4, masterSeed),
        makeOuterHeaderField(7, encIv),
        makeOuterHeaderField(11, kdfDictBytes)
      ];
      if (doc.publicCustomData && doc.publicCustomData.length) {
        hdrParts.push(makeOuterHeaderField(12, doc.publicCustomData));
      }
      hdrParts.push(makeOuterHeaderField(0, new Uint8Array([0x0d, 0x0a, 0x0d, 0x0a])));
      const headerBytes = C.concatBytes(...hdrParts);

      const hdrSha = await C.sha256(headerBytes);
      const hkInput = C.concatBytes(masterSeed, transformedKey, new Uint8Array([0x01]));
      hmacKeyBase = await C.sha512(hkInput);
      hkInput.fill(0);
      const blockHmacKey = async (idxLo, idxHi) => {
        const idxBuf = new Uint8Array(8);
        C.writeU64LE(idxBuf, 0, idxLo, idxHi);
        const joined = C.concatBytes(idxBuf, hmacKeyBase);
        try { return await C.sha512(joined); }
        finally { joined.fill(0); }
      };
      const hdrKey64 = await blockHmacKey(0xffffffff, 0xffffffff);
      const hdrHmac = await C.hmacSha256(hdrKey64, headerBytes);
      hdrKey64.fill(0);

      // Split ciphertext into 1 MiB HMAC-SHA-256 blocks + final 0-byte block
      const BLOCK_SIZE = 1024 * 1024;
      const blockParts = [];
      let blkIdx = 0;
      for (let off = 0; off < outerCiphertext.length; off += BLOCK_SIZE) {
        const chunk = outerCiphertext.subarray(off, Math.min(outerCiphertext.length, off + BLOCK_SIZE));
        const idxBytes = new Uint8Array(8);
        C.writeU64LE(idxBytes, 0, blkIdx, 0);
        const sizeBytes = new Uint8Array(4);
        C.writeU32LE(sizeBytes, 0, chunk.length);
        const bKey = await blockHmacKey(blkIdx, 0);
        const bHmac = await C.hmacSha256(bKey, C.concatBytes(idxBytes, sizeBytes, chunk));
        bKey.fill(0);
        blockParts.push(bHmac, sizeBytes, chunk);
        blkIdx++;
      }
      // Terminator block (size = 0)
      {
        const idxBytes = new Uint8Array(8);
        C.writeU64LE(idxBytes, 0, blkIdx, 0);
        const sizeBytes = new Uint8Array(4);
        const bKey = await blockHmacKey(blkIdx, 0);
        const bHmac = await C.hmacSha256(bKey, C.concatBytes(idxBytes, sizeBytes));
        bKey.fill(0);
        blockParts.push(bHmac, sizeBytes);
      }

      return C.concatBytes(headerBytes, hdrSha, hdrHmac, ...blockParts);
    } finally {
      if (transformedKey) transformedKey.fill(0);
      if (masterKey) masterKey.fill(0);
      if (hmacKeyBase) hmacKeyBase.fill(0);
      if (innerStreamKey) innerStreamKey.fill(0);
      if (xmlBytes) xmlBytes.fill(0);
      if (innerPlain) innerPlain.fill(0);
      if (compressed) compressed.fill(0);
      if (!opts.compositeKey && compositeKey) compositeKey.fill(0);
      try { C.wasm?.wipeAll?.(); } catch (_) {}
    }
  }

  function bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function remapBinaryRefsInAst(node, refMap) {
    if (!node || node.type !== 'el' || !refMap || !refMap.size) return;
    if (node.name === 'Binary') {
      const vEl = childEl(node, 'Value');
      if (vEl) {
        const oldRef = getAttr(vEl, 'ref');
        if (oldRef !== undefined && refMap.has(String(oldRef).trim())) {
          setAttr(vEl, 'Ref', String(refMap.get(String(oldRef).trim())));
        }
      }
      return;
    }
    for (const ch of (node.children || [])) {
      if (ch.type === 'el') remapBinaryRefsInAst(ch, refMap);
    }
  }

  const UUID_KDF_AES_ALT = '7c02bb8279a74ac0927d114a00648238';

  function parseVariantDict(bytes) {
    const out = {};
    if (!bytes || bytes.length < 2) return out;
    let pos = 2; // skip uint16 version (0x0100)
    while (pos < bytes.length) {
      const vtype = bytes[pos++];
      if (vtype === 0) break;
      if (pos + 4 > bytes.length) throw Error('KDBX KDF 参数字典损坏');
      const nameLen = C.readU32LE(bytes, pos); pos += 4;
      if (pos + nameLen + 4 > bytes.length) throw Error('KDBX KDF 参数字典损坏');
      const name = C.utf8Dec.decode(bytes.subarray(pos, pos + nameLen)); pos += nameLen;
      const valLen = C.readU32LE(bytes, pos); pos += 4;
      if (pos + valLen > bytes.length) throw Error('KDBX KDF 参数字典损坏');
      const raw = bytes.subarray(pos, pos + valLen); pos += valLen;
      if (vtype === 0x04 || vtype === 0x0c) out[name] = C.readU32LE(raw, 0);
      else if (vtype === 0x05 || vtype === 0x0d) out[name] = C.readU64LE(raw, 0);
      else if (vtype === 0x08) out[name] = raw[0] !== 0;
      else if (vtype === 0x18) out[name] = C.utf8Dec.decode(raw);
      else out[name] = raw;
    }
    return out;
  }

  async function decryptOuterPayloadForOpen(cipherUuid, masterKey32, ivBytes, ciphertext) {
    if (cipherUuid === C.UUID_CIPHER_AES) {
      const k = await C.subtle().importKey('raw', masterKey32, { name: 'AES-CBC' }, false, ['decrypt']);
      try {
        return new Uint8Array(await C.subtle().decrypt({ name: 'AES-CBC', iv: ivBytes }, k, ciphertext));
      } catch (_) {
        throw Error('KeePass 主密码或密钥文件不正确');
      }
    }
    if (cipherUuid === C.UUID_CIPHER_CHACHA20) {
      const st = C.createChaCha20Stream(masterKey32, ivBytes, 0);
      try { return st.xor(ciphertext); }
      finally { st.wipe?.(); }
    }
    throw Error('不支持的 KeePass 加密算法: ' + cipherUuid);
  }

  async function decryptKdbx4ForOpen(buf, password = '', keyfileBuffer = null, precomputedCompositeKey = null) {
    const minor = buf[8] | (buf[9] << 8);
    const major = buf[10] | (buf[11] << 8);
    let pos = 12;
    const hdr = {};
    let sawHdrEnd = false;
    while (pos < buf.length) {
      const fid = buf[pos++];
      if (pos + 4 > buf.length) throw Error('KDBX 文件头损坏');
      const flen = C.readU32LE(buf, pos);
      pos += 4;
      if (pos + flen > buf.length) throw Error('KDBX 文件头损坏');
      const fdata = buf.subarray(pos, pos + flen);
      pos += flen;
      hdr[fid] = fdata;
      if (fid === 0) { sawHdrEnd = true; break; }
    }
    if (!sawHdrEnd) throw Error('KDBX 文件头损坏');
    const headerBytes = buf.subarray(0, pos);
    const cipherUuid = C.bytesToHex(hdr[2] || new Uint8Array(0));
    const compression = hdr[3] ? C.readU32LE(hdr[3], 0) : 0;
    const masterSeed = hdr[4];
    const encIv = hdr[7];
    if (!masterSeed || !encIv) throw Error('KDBX 文件头损坏');

    const preComp = precomputedCompositeKey ? C.toU8(precomputedCompositeKey) : null;
    const composite = (preComp && preComp.length === 32)
      ? preComp.slice()
      : await C.buildCompositeKey(password, keyfileBuffer ? C.toU8(keyfileBuffer) : null);

    let transformedKey = null;
    let masterKey = null;
    let hmacKeyBase = null;
    let succeeded = false;

    try {
      const kdfDictRaw = hdr[11] || new Uint8Array(0);
      const kdf = parseVariantDict(kdfDictRaw);
      const kdfUuid = C.bytesToHex(kdf.$UUID || new Uint8Array(0));
      let kdfInfo = null;
      let kdfSalt = null;
      if (kdfUuid === C.UUID_KDF_AES || kdfUuid === UUID_KDF_AES_ALT) {
        if (!kdf.S || kdf.S.length !== 32) throw Error('KDBX KDF 参数损坏');
        transformedKey = await C.deriveAesKdf(composite, kdf.S, kdf.R);
        kdfSalt = kdf.S.slice();
        kdfInfo = { kind: 'aes', kdfUuid: C.UUID_KDF_AES, rounds: Math.max(6000, Number(kdf.R) || 60000) };
      } else if (kdfUuid === C.UUID_KDF_ARGON2D || kdfUuid === C.UUID_KDF_ARGON2ID) {
        if (!kdf.S || !kdf.S.length) throw Error('KDBX Argon2 盐值缺失');
        const memBytes = Number(kdf.M) || (16 * 1024 * 1024);
        const iters = Math.max(1, Number(kdf.I) || 2);
        const lanes = Math.max(1, Number(kdf.P) || 1);
        const ver = Number(kdf.V || 0x13);
        const type = kdfUuid === C.UUID_KDF_ARGON2ID ? 2 : 0;
        transformedKey = await (C.deriveArgon2Async || C.deriveArgon2)(composite, {
          salt: kdf.S,
          memoryKiB: Math.floor(memBytes / 1024),
          iterations: iters,
          parallelism: lanes,
          version: ver,
          type
        });
        kdfSalt = kdf.S.slice();
        kdfInfo = { kind: 'argon2', kdfUuid, memoryBytes: memBytes, iterations: iters, parallelism: lanes, version: ver, type };
      } else {
        throw Error('不支持的 KDF 算法: ' + kdfUuid);
      }

      const mkInput = C.concatBytes(masterSeed, transformedKey);
      masterKey = await C.sha256(mkInput);
      mkInput.fill(0);

      if (pos + 64 > buf.length) throw Error('KDBX 4 文件头校验失败');
      const hdrSha = buf.subarray(pos, pos + 32); pos += 32;
      const hdrHmac = buf.subarray(pos, pos + 32); pos += 32;
      const calcHdrSha = await C.sha256(headerBytes);
      for (let i = 0; i < 32; i++) if (calcHdrSha[i] !== hdrSha[i]) throw Error('KDBX 4 文件头校验失败');

      const hkInput = C.concatBytes(masterSeed, transformedKey, new Uint8Array([0x01]));
      hmacKeyBase = await C.sha512(hkInput);
      hkInput.fill(0);

      const blockHmacKey = async (idxLo, idxHi) => {
        const idxBuf = new Uint8Array(8);
        C.writeU64LE(idxBuf, 0, idxLo, idxHi);
        const joined = C.concatBytes(idxBuf, hmacKeyBase);
        try { return await C.sha512(joined); }
        finally { joined.fill(0); }
      };
      const hdrKey64 = await blockHmacKey(0xffffffff, 0xffffffff);
      const calcHdrHmac = await C.hmacSha256(hdrKey64, headerBytes);
      hdrKey64.fill(0);
      for (let i = 0; i < 32; i++) if (calcHdrHmac[i] !== hdrHmac[i]) throw Error('KeePass 主密码或密钥文件不正确');

      const encChunks = [];
      let blkIdx = 0;
      let sawTerminator = false;
      while (pos < buf.length) {
        if (pos + 36 > buf.length) throw Error('KDBX 4 数据块 HMAC 校验失败');
        const bHmac = buf.subarray(pos, pos + 32); pos += 32;
        const bSize = C.readU32LE(buf, pos);
        const sizeBytes = buf.subarray(pos, pos + 4); pos += 4;
        if (pos + bSize > buf.length) throw Error('KDBX 4 数据块 HMAC 校验失败');
        const bData = buf.subarray(pos, pos + bSize); pos += bSize;
        const idxBytes = new Uint8Array(8);
        C.writeU64LE(idxBytes, 0, blkIdx, 0);
        const bKey64 = await blockHmacKey(blkIdx, 0);
        const calcB = await C.hmacSha256(bKey64, C.concatBytes(idxBytes, sizeBytes, bData));
        bKey64.fill(0);
        for (let i = 0; i < 32; i++) if (calcB[i] !== bHmac[i]) throw Error('KDBX 4 数据块 HMAC 校验失败');
        if (bSize === 0) { sawTerminator = true; break; }
        encChunks.push(bData);
        blkIdx++;
      }
      if (!sawTerminator) throw Error('KDBX 4 数据块不完整（缺少结束块）');

      let innerPayload = await decryptOuterPayloadForOpen(cipherUuid, masterKey, encIv, C.concatBytes(...encChunks));
      try {
        if (compression === 1) {
          const decomp = await C.gunzipBytes(innerPayload);
          innerPayload.fill(0);
          innerPayload = decomp;
        }

        let ipos = 0, innerStreamId = 0, innerStreamKey = new Uint8Array(0);
        const innerBinaries = [];
        while (ipos < innerPayload.length) {
          const itype = innerPayload[ipos++];
          if (ipos + 4 > innerPayload.length) throw Error('KDBX 4 内层头损坏');
          const ilen = C.readU32LE(innerPayload, ipos); ipos += 4;
          if (ipos + ilen > innerPayload.length) throw Error('KDBX 4 内层头损坏');
          const idata = innerPayload.subarray(ipos, ipos + ilen); ipos += ilen;
          if (itype === 0) break;
          if (itype === 1) innerStreamId = C.readU32LE(idata, 0);
          else if (itype === 2) innerStreamKey = idata;
          else if (itype === 3) innerBinaries.push(idata.slice());
        }
        const unprotector = await C.makeInnerStream(innerStreamId, innerStreamKey);
        const xml = C.utf8Dec.decode(innerPayload.subarray(ipos));
        succeeded = true;
        return {
          xml,
          unprotector,
          major,
          minor,
          cipherUuid,
          compression,
          kdfInfo,
          kdfSalt,
          kdfDictBytes: kdfDictRaw.slice(),
          transformedKey,
          publicCustomData: hdr[12] ? hdr[12].slice() : null,
          innerBinaries,
          compositeKey: composite
        };
      } finally {
        innerPayload.fill(0);
      }
    } finally {
      if (masterKey) masterKey.fill(0);
      if (hmacKeyBase) hmacKeyBase.fill(0);
      if (!succeeded) {
        if (transformedKey) transformedKey.fill(0);
        if (composite) composite.fill(0);
      }
      try { C.wasm?.wipeAll?.(); } catch (_) {}
    }
  }

  // ---- High-Level KDBX Document Operations ----
  async function openKdbxDocument(bytes, password = '', keyfileBuffer = null, precomputedCompositeKey = null) {
    const rawBuf = C.toU8(bytes);
    const isKdbx4 = rawBuf.length >= 16
      && C.readU32LE(rawBuf, 0) === 0x9aa2d903
      && C.readU32LE(rawBuf, 4) === 0xb54bfb67
      && (rawBuf[10] | (rawBuf[11] << 8)) === 4;
    const dec = isKdbx4
      ? await decryptKdbx4ForOpen(rawBuf, password, keyfileBuffer, precomputedCompositeKey)
      : await KP.decryptKdbxToXml(bytes, password, keyfileBuffer, precomputedCompositeKey);
    try {
      const session = createSessionMask();
      const tree = parseXmlTree(dec.xml);
      unmaskProtectedValuesInTree(tree, dec.unprotector, session, dec.major === 3);
      protectSensitivePlainStringsInTree(tree, session);
      const innerBinaries = Array.isArray(dec.innerBinaries) ? [...dec.innerBinaries] : [];
      if (dec.major === 3) {
        const metaEl = childEl(tree, 'Meta');
        const binsEl = metaEl ? childEl(metaEl, 'Binaries') : null;
        if (binsEl) {
          const k3RefMap = new Map();
          for (const bNode of childEls(binsEl, 'Binary')) {
            const oldId = String(getAttr(bNode, 'id') ?? '').trim();
            const isComp = /^true$/i.test(String(getAttr(bNode, 'compressed') || ''));
            const b64Txt = getElText(bNode).replace(/\s+/g, '');
            let raw = b64Txt ? C.b64ToBytes(b64Txt) : new Uint8Array(0);
            if (isComp && raw.length) {
              try { raw = await C.gunzipBytes(raw); } catch (_) {}
            }
            const k4Bin = C.concatBytes(new Uint8Array([0x01]), raw);
            const newIdx = innerBinaries.length;
            innerBinaries.push(k4Bin);
            if (oldId !== '') k3RefMap.set(oldId, newIdx);
          }
          remapBinaryRefsInAst(tree, k3RefMap);
          metaEl.children = metaEl.children.filter(c => c !== binsEl);
        }
      }
      const compStr = bytesToB64(dec.compositeKey);
      dec.compositeKey.fill(0);
      let kdfCache = null;
      if (
        dec.transformedKey instanceof Uint8Array
        && dec.kdfSalt instanceof Uint8Array
        && dec.kdfDictBytes instanceof Uint8Array
        && dec.kdfDictBytes.length > 0
      ) {
        kdfCache = {
          kdfSig: getKdfParamsSignature(dec.kdfInfo),
          kdfSalt: dec.kdfSalt.slice(),
          kdfDictBytes: dec.kdfDictBytes.slice(),
          transformedKeyBox: session.maskBytes(dec.transformedKey)
        };
      }
      const doc = {
        tree,
        session,
        major: 4,
        minor: dec.major === 4 ? dec.minor : 0,
        cipherUuid: dec.cipherUuid || C.UUID_CIPHER_CHACHA20,
        kdfInfo: dec.kdfInfo,
        publicCustomData: dec.publicCustomData,
        innerBinaries,
        _compositeB64Box: session.maskString(compStr),
        _kdfCache: kdfCache
      };
      return doc;
    } finally {
      try { dec.unprotector?.wipe?.(); } catch (_) {}
      if (dec.transformedKey instanceof Uint8Array) dec.transformedKey.fill(0);
    }
  }

  function getDocCompositeKeyBytes(doc) {
    const b64 = doc.session.unmaskString(doc._compositeB64Box);
    return C.b64ToBytes(b64);
  }

  async function createNewKdbxDocument({ dbName = '火狐多账号密码库', password = '', keyfileBuffer = null } = {}) {
    const session = createSessionMask();
    const composite = await C.buildCompositeKey(password, keyfileBuffer ? new Uint8Array(keyfileBuffer) : null);
    const compB64 = bytesToB64(composite);
    composite.fill(0);

    const nowB64 = msToKdbx4Time(Date.now());
    const rootGroupUuid = newKeePassUuid();
    const recycleUuid = newKeePassUuid();
    const defaultSubGroupUuid = newKeePassUuid();
    const apiGroupUuid = newKeePassUuid();

    const makeTimes = () => ({
      type: 'el',
      name: 'Times',
      attrs: [],
      children: [
        makeTextEl('CreationTime', nowB64),
        makeTextEl('LastModificationTime', nowB64),
        makeTextEl('LastAccessTime', nowB64),
        makeTextEl('ExpiryTime', nowB64),
        makeTextEl('Expires', 'False'),
        makeTextEl('UsageCount', '0'),
        makeTextEl('LocationChanged', nowB64)
      ]
    });

    const tree = {
      type: 'el',
      name: 'KeePassFile',
      attrs: [],
      children: [
        {
          type: 'el',
          name: 'Meta',
          attrs: [],
          children: [
            makeTextEl('Generator', '火狐多账户管理 KeePass'),
            makeTextEl('DatabaseName', dbName),
            makeTextEl('DatabaseNameChanged', nowB64),
            makeTextEl('DatabaseDescription', ''),
            makeTextEl('DatabaseDescriptionChanged', nowB64),
            makeTextEl('DefaultUserName', ''),
            makeTextEl('DefaultUserNameChanged', nowB64),
            makeTextEl('MaintenanceHistoryDays', '365'),
            makeTextEl('Color', ''),
            makeTextEl('MasterKeyChanged', nowB64),
            makeTextEl('MasterKeyChangeRec', '-1'),
            makeTextEl('MasterKeyChangeForce', '-1'),
            {
              type: 'el',
              name: 'MemoryProtection',
              attrs: [],
              children: [
                makeTextEl('ProtectTitle', 'False'),
                makeTextEl('ProtectUserName', 'False'),
                makeTextEl('ProtectPassword', 'True'),
                makeTextEl('ProtectURL', 'False'),
                makeTextEl('ProtectNotes', 'False')
              ]
            },
            makeTextEl('RecycleBinEnabled', 'True'),
            makeTextEl('RecycleBinUUID', recycleUuid),
            makeTextEl('RecycleBinChanged', nowB64),
            makeTextEl('EntryTemplatesGroup', ZERO_UUID),
            makeTextEl('EntryTemplatesGroupChanged', nowB64),
            makeTextEl('HistoryMaxItems', '10'),
            makeTextEl('HistoryMaxSize', '6291456'),
            makeTextEl('LastSelectedGroup', defaultSubGroupUuid),
            makeTextEl('LastTopVisibleGroup', rootGroupUuid)
          ]
        },
        {
          type: 'el',
          name: 'Root',
          attrs: [],
          children: [
            {
              type: 'el',
              name: 'Group',
              attrs: [],
              children: [
                makeTextEl('UUID', rootGroupUuid),
                makeTextEl('Name', dbName),
                makeTextEl('Notes', ''),
                makeTextEl('IconID', '49'),
                makeTimes(),
                makeTextEl('IsExpanded', 'True'),
                {
                  type: 'el',
                  name: 'Group',
                  attrs: [],
                  children: [
                    makeTextEl('UUID', defaultSubGroupUuid),
                    makeTextEl('Name', '默认分组'),
                    makeTextEl('IconID', '48'),
                    makeTimes(),
                    makeTextEl('IsExpanded', 'True')
                  ]
                },
                {
                  type: 'el',
                  name: 'Group',
                  attrs: [],
                  children: [
                    makeTextEl('UUID', apiGroupUuid),
                    makeTextEl('Name', 'API 密钥'),
                    makeTextEl('IconID', '0'),
                    makeTimes(),
                    makeTextEl('IsExpanded', 'True')
                  ]
                },
                {
                  type: 'el',
                  name: 'Group',
                  attrs: [],
                  children: [
                    makeTextEl('UUID', recycleUuid),
                    makeTextEl('Name', '回收站'),
                    makeTextEl('IconID', '43'),
                    makeTimes(),
                    makeTextEl('IsExpanded', 'False'),
                    makeTextEl('EnableAutoType', 'false'),
                    makeTextEl('EnableSearching', 'false')
                  ]
                }
              ]
            },
            { type: 'el', name: 'DeletedObjects', attrs: [], children: [] }
          ]
        }
      ]
    };

    return {
      tree,
      session,
      major: 4,
      minor: 0,
      cipherUuid: C.UUID_CIPHER_CHACHA20,
      kdfInfo: {
        kind: 'argon2',
        kdfUuid: C.UUID_KDF_ARGON2ID,
        memoryBytes: 64 * 1024 * 1024,
        iterations: 3,
        parallelism: 1,
        version: 0x13,
        type: 2
      },
      publicCustomData: null,
      innerBinaries: [],
      _compositeB64Box: session.maskString(compB64),
      _kdfCache: null
    };
  }

  function getMetaAndRoot(doc) {
    const meta = ensureChildEl(doc.tree, 'Meta');
    const rootNode = ensureChildEl(doc.tree, 'Root');
    const rootGroup = childEl(rootNode, 'Group');
    if (!rootGroup) throw Error('KeePass Root Group 缺失');
    const rbEnabled = !/^false$/i.test(getElText(childEl(meta, 'RecycleBinEnabled')).trim() || 'True');
    let rbUuid = getElText(childEl(meta, 'RecycleBinUUID')).trim();
    if (!rbEnabled || rbUuid === ZERO_UUID) rbUuid = '';
    return { meta, rootNode, rootGroup, recycleUuid: rbUuid, recycleEnabled: rbEnabled };
  }

  function isTrashGroupEl(groupEl, recycleUuid) {
    const u = getElText(childEl(groupEl, 'UUID')).trim();
    if (recycleUuid && u === recycleUuid) return true;
    const nm = getElText(childEl(groupEl, 'Name')).trim();
    return /^(recycle bin|回收站|trash)$/i.test(nm);
  }

  function readEntryStringsMap(entryEl, session) {
    const raw = {};
    const exactKey = {};
    const protFlags = {};
    for (const sEl of childEls(entryEl, 'String')) {
      const k = getElText(childEl(sEl, 'Key')).trim();
      if (!k) continue;
      const vEl = childEl(sEl, 'Value');
      const kl = k.toLowerCase();
      exactKey[kl] = k;
      if (vEl && isProtectedValueEl(vEl)) {
        protFlags[kl] = true;
        raw[kl] = vEl._secret ? session.unmaskString(vEl._secret) : getElText(vEl);
      } else {
        raw[kl] = getElText(vEl);
      }
    }
    return { raw, exactKey, protFlags };
  }

  function setEntryString(entryEl, session, keyName, value, isProtected = false) {
    const kl = keyName.toLowerCase();
    let sEl = childEls(entryEl, 'String').find(s => getElText(childEl(s, 'Key')).trim().toLowerCase() === kl);
    if (!sEl) {
      sEl = {
        type: 'el',
        name: 'String',
        attrs: [],
        children: [
          makeTextEl('Key', keyName),
          { type: 'el', name: 'Value', attrs: [], children: [] }
        ]
      };
      const histIdx = entryEl.children.findIndex(c => c.type === 'el' && c.name === 'History');
      if (histIdx >= 0) entryEl.children.splice(histIdx, 0, sEl);
      else entryEl.children.push(sEl);
    }
    const vEl = ensureChildEl(sEl, 'Value');
    if (isProtected) {
      setAttr(vEl, 'Protected', 'True');
      vEl._secret = session.maskString(String(value ?? ''));
      vEl.children = [];
    } else {
      removeAttr(vEl, 'Protected');
      delete vEl._secret;
      setElText(vEl, String(value ?? ''));
    }
  }

  function removeEntryStringKeys(entryEl, lowerKeySet) {
    entryEl.children = (entryEl.children || []).filter(c => {
      if (c.type !== 'el' || c.name !== 'String') return true;
      const kl = getElText(childEl(c, 'Key')).trim().toLowerCase();
      return !lowerKeySet.has(kl);
    });
  }

  function touchEntryTimes(entryEl, ms = Date.now(), isCreate = false) {
    const times = ensureChildEl(entryEl, 'Times', 'String');
    const b64 = msToKdbx4Time(ms);
    if (isCreate || !childEl(times, 'CreationTime')) setElText(ensureChildEl(times, 'CreationTime'), b64);
    setElText(ensureChildEl(times, 'LastModificationTime'), b64);
    setElText(ensureChildEl(times, 'LastAccessTime'), b64);
    if (!childEl(times, 'LocationChanged')) setElText(ensureChildEl(times, 'LocationChanged'), b64);
  }

  function getElModTimeMs(elNode) {
    const times = childEl(elNode, 'Times');
    return parseKdbxTimeMs(getElText(childEl(times, 'LastModificationTime')));
  }

  function maskSecretPreview(secret) {
    const s = String(secret || '').trim();
    if (!s) return '';
    if (s.length <= 10) return s.slice(0, 2) + '…' + s.slice(-2);
    return s.slice(0, 6) + '…' + s.slice(-4);
  }

  function parseContainerNoFromId(cid) {
    const m = /^firefox-container-(\d+)$/i.exec(String(cid || '').trim());
    return m ? m[1] : '';
  }

  function isApiGroupPath(groupPath) {
    const first = String(groupPath || '').split('/')[0].trim();
    return /^(api\s*密钥|api\s*keys?|api)$/i.test(first);
  }

  function inferEntryKind(raw, groupPath = '') {
    const explicit = String(raw?.bam_entry_kind || '').trim().toLowerCase();
    if (explicit === 'api' || explicit === 'account') return explicit;
    if (isApiGroupPath(groupPath)) return 'api';
    const pw = String(raw?.password || '').trim();
    if (
      !raw?.bam_containerid
      && !raw?.bam_containerno
      && !raw?.bam_containeruid
      && !/@/.test(raw?.username || '')
      && /^(AIza[0-9A-Za-z_-]{30,45}|AQ\.[0-9A-Za-z_-]{20,120}|fbk_[0-9A-Za-z_-]{16,})$/.test(pw)
    ) {
      return 'api';
    }
    return 'account';
  }

  function inferApiService(raw, groupPath = '') {
    const explicit = String(raw?.bam_api_service || '').trim().toLowerCase();
    if (explicit) return explicit;
    const pw = String(raw?.password || '').trim();
    const ctx = `${groupPath || ''} ${raw?.title || ''} ${raw?.url || ''}`;
    if (/^(AIza[0-9A-Za-z_-]{30,45}|AQ\.[0-9A-Za-z_-]{20,120})$/.test(pw) || /gemini|aistudio\.google/i.test(ctx)) return 'gemini';
    if (/^fbk_[0-9A-Za-z_-]{16,}$/.test(pw) || /muse|云网关|远程\s*ai|workers\.dev/i.test(ctx)) return 'muse';
    if (/gdrive|google\s*drive|网盘|script\.google\.com/i.test(ctx)) return 'gdrive';
    return 'custom';
  }

  function inspectDatabase(doc) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    const rootUuid = getElText(childEl(rootGroup, 'UUID')).trim();
    const rootName = getElText(childEl(rootGroup, 'Name')).trim() || '根目录';
    const groups = [];
    const entries = [];

    function walkGroup(gEl, parentUuid, depth, pathPrefix, inTrash) {
      const gUuid = getElText(childEl(gEl, 'UUID')).trim();
      const gName = getElText(childEl(gEl, 'Name')).trim() || '未命名分组';
      const isExpanded = !/^false$/i.test(getElText(childEl(gEl, 'IsExpanded')).trim() || 'True');
      const trashHere = inTrash || isTrashGroupEl(gEl, recycleUuid);
      const displayPath = pathPrefix ? `${pathPrefix} / ${gName}` : gName;

      if (!trashHere && gEl !== rootGroup) {
        groups.push({
          uuid: gUuid,
          parentUuid: parentUuid || '',
          depth,
          name: gName,
          path: displayPath,
          isExpanded,
          isRoot: false
        });
      }

      const directEntries = childEls(gEl, 'Entry');
      if (!trashHere) {
        if (gEl === rootGroup && directEntries.length > 0) {
          groups.unshift({
            uuid: rootUuid,
            parentUuid: '',
            depth: 0,
            name: rootName,
            path: rootName,
            isExpanded: true,
            isRoot: true
          });
        }
        for (const eEl of directEntries) {
          const uuid = getElText(childEl(eEl, 'UUID')).trim();
          const { raw } = readEntryStringsMap(eEl, doc.session);
          const otpSecret = C.pickOtpFromFields(raw);
          const histEl = childEl(eEl, 'History');
          const histCount = histEl ? childEls(histEl, 'Entry').length : 0;
          const groupLabel = gEl === rootGroup ? rootName : displayPath;
          const entryKind = inferEntryKind(raw, groupLabel);
          const apiService = entryKind === 'api' ? inferApiService(raw, groupLabel) : '';
          const cId = entryKind === 'api' ? '' : (raw.bam_containerid || '');
          const cNo = entryKind === 'api' ? '' : (raw.bam_containerno || parseContainerNoFromId(cId));
          const cUid = entryKind === 'api' ? '' : (raw.bam_containeruid || '');
          const cName = entryKind === 'api' ? '' : (raw.bam_container || '');
          entries.push({
            uuid,
            groupUuid: gUuid,
            groupName: groupLabel,
            entryKind,
            apiService,
            apiId: raw.bam_api_id || '',
            apiEnabled: raw.bam_api_enabled !== '0',
            secretMask: entryKind === 'api' && raw.password ? maskSecretPreview(raw.password) : '',
            title: raw.title || '',
            username: raw.username || '',
            hasPassword: Boolean(raw.password),
            hasOtp: Boolean(otpSecret),
            url: raw.url || '',
            notes: raw.notes || '',
            containerName: cName,
            containerId: cId,
            containerNo: cNo,
            containerUid: cUid,
            modifiedAt: getElModTimeMs(eEl),
            historyCount: histCount
          });
        }
      }

      const nextParentUuid = gEl === rootGroup ? '' : gUuid;
      const nextDepth = gEl === rootGroup ? 0 : depth + 1;
      for (const sub of childEls(gEl, 'Group')) {
        walkGroup(sub, nextParentUuid, nextDepth, gEl === rootGroup ? '' : displayPath, trashHere);
      }
    }

    walkGroup(rootGroup, '', 0, '', false);
    if (!groups.length) {
      groups.push({
        uuid: rootUuid,
        parentUuid: '',
        depth: 0,
        name: rootName,
        path: rootName,
        isExpanded: true,
        isRoot: true
      });
    }
    return { rootUuid, rootName, groups, entries };
  }

  function findGroupByUuid(groupEl, targetUuid) {
    if (getElText(childEl(groupEl, 'UUID')).trim() === targetUuid) return groupEl;
    for (const sub of childEls(groupEl, 'Group')) {
      const hit = findGroupByUuid(sub, targetUuid);
      if (hit) return hit;
    }
    return null;
  }

  function findGroupWithParent(groupEl, targetUuid, parentEl = null) {
    if (getElText(childEl(groupEl, 'UUID')).trim() === targetUuid) {
      return { groupEl, parentEl };
    }
    for (const sub of childEls(groupEl, 'Group')) {
      const hit = findGroupWithParent(sub, targetUuid, groupEl);
      if (hit) return hit;
    }
    return null;
  }

  function findEntryWithParent(groupEl, entryUuid, isRoot = true, pathPrefix = '') {
    const gName = getElText(childEl(groupEl, 'Name')).trim() || (isRoot ? '根目录' : '未命名分组');
    const displayPath = isRoot ? gName : (pathPrefix ? `${pathPrefix} / ${gName}` : gName);
    for (const eEl of childEls(groupEl, 'Entry')) {
      if (getElText(childEl(eEl, 'UUID')).trim() === entryUuid) {
        return { entryEl: eEl, groupEl, groupPath: displayPath };
      }
    }
    const nextPrefix = isRoot ? '' : displayPath;
    for (const sub of childEls(groupEl, 'Group')) {
      const hit = findEntryWithParent(sub, entryUuid, false, nextPrefix);
      if (hit) return hit;
    }
    return null;
  }

  function computeGroupDisplayPath(rootGroup, targetGroupEl) {
    if (!rootGroup || !targetGroupEl) return '';
    const rootName = getElText(childEl(rootGroup, 'Name')).trim() || '根目录';
    if (targetGroupEl === rootGroup) return rootName;
    function dfs(curEl, isRoot, prefix) {
      for (const sub of childEls(curEl, 'Group')) {
        const subName = getElText(childEl(sub, 'Name')).trim() || '未命名分组';
        const subPath = prefix ? `${prefix} / ${subName}` : subName;
        if (sub === targetGroupEl) return subPath;
        const found = dfs(sub, false, subPath);
        if (found !== null) return found;
      }
      return null;
    }
    return dfs(rootGroup, true, '') || getElText(childEl(targetGroupEl, 'Name')).trim();
  }

  function isGroupInsideTrash(rootGroup, targetGroupEl, recycleUuid) {
    if (!rootGroup || !targetGroupEl || targetGroupEl === rootGroup) return false;
    function dfs(curEl, inTrash) {
      const trashNow = inTrash || (curEl !== rootGroup && isTrashGroupEl(curEl, recycleUuid));
      if (curEl === targetGroupEl) return trashNow;
      for (const sub of childEls(curEl, 'Group')) {
        const res = dfs(sub, trashNow);
        if (res !== null) return res;
      }
      return null;
    }
    return Boolean(dfs(rootGroup, false));
  }

  function makeGroupNode(uuid, name) {
    const nowB64 = msToKdbx4Time(Date.now());
    return {
      type: 'el',
      name: 'Group',
      attrs: [],
      children: [
        makeTextEl('UUID', uuid),
        makeTextEl('Name', name),
        makeTextEl('IconID', '48'),
        {
          type: 'el',
          name: 'Times',
          attrs: [],
          children: [
            makeTextEl('CreationTime', nowB64),
            makeTextEl('LastModificationTime', nowB64),
            makeTextEl('LastAccessTime', nowB64),
            makeTextEl('LocationChanged', nowB64)
          ]
        },
        makeTextEl('IsExpanded', 'True')
      ]
    };
  }

  function insertGroupIntoParent(parentEl, newGrp, recycleUuid, beforeGroupUuid = '', prepend = false) {
    if (beforeGroupUuid) {
      const bIdx = parentEl.children.findIndex(c =>
        c.type === 'el' && c.name === 'Group' && getElText(childEl(c, 'UUID')).trim() === beforeGroupUuid
      );
      if (bIdx >= 0) {
        parentEl.children.splice(bIdx, 0, newGrp);
        return;
      }
    }
    if (prepend) {
      const firstGrpIdx = parentEl.children.findIndex(c => c.type === 'el' && c.name === 'Group');
      if (firstGrpIdx >= 0) {
        parentEl.children.splice(firstGrpIdx, 0, newGrp);
        return;
      }
    }
    const rbIdx = parentEl.children.findIndex(c => c.type === 'el' && c.name === 'Group' && isTrashGroupEl(c, recycleUuid));
    if (rbIdx >= 0) parentEl.children.splice(rbIdx, 0, newGrp);
    else parentEl.children.push(newGrp);
  }

  function createGroup(doc, { name = '新建分组', parentUuid = '', uuid = '', prepend = false } = {}) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    const cleanName = String(name || '').trim() || '新建分组';
    let parentEl = rootGroup;
    if (parentUuid) {
      const hit = findGroupByUuid(rootGroup, parentUuid);
      if (hit && !isTrashGroupEl(hit, recycleUuid)) {
        parentEl = hit;
        setElText(ensureChildEl(parentEl, 'IsExpanded'), 'True');
      }
    }
    const newUuid = uuid || newKeePassUuid();
    const newGrp = makeGroupNode(newUuid, cleanName);
    insertGroupIntoParent(parentEl, newGrp, recycleUuid, '', prepend);
    return newUuid;
  }

  function ensureGroupByNameOrUuid(doc, groupUuid, groupName, parentElOverride = null) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (groupUuid) {
      const byId = findGroupByUuid(rootGroup, groupUuid);
      if (byId && !isTrashGroupEl(byId, recycleUuid)) return byId;
    }
    const parentEl = parentElOverride || rootGroup;
    const want = String(groupName || '').trim();
    if (!want) {
      const firstSub = childEls(parentEl, 'Group').find(g => !isTrashGroupEl(g, recycleUuid));
      return firstSub || parentEl;
    }
    // Support full path like "Google / 主力号" or single group name
    const segments = want.split('/').map(s => s.trim()).filter(Boolean);
    let curParent = parentEl;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      let matched = childEls(curParent, 'Group').find(sub =>
        !isTrashGroupEl(sub, recycleUuid) && getElText(childEl(sub, 'Name')).trim().toLowerCase() === seg.toLowerCase()
      );
      if (!matched) {
        const createdUuid = (i === segments.length - 1 && groupUuid) ? groupUuid : newKeePassUuid();
        matched = makeGroupNode(createdUuid, seg);
        insertGroupIntoParent(curParent, matched, recycleUuid);
      }
      curParent = matched;
    }
    return curParent;
  }

  const STANDARD_STRING_KEYS_LOWER = new Set([
    'title', 'username', 'password', 'url', 'notes',
    'bam_container', 'bam_containerid', 'bam_containerno', 'bam_containeruid',
    'bam_entry_kind', 'bam_api_service', 'bam_api_id', 'bam_api_enabled',
    ...OTP_KEYS_LOWER
  ]);

  function insertEntryIntoGroup(groupEl, entryEl, beforeEntryUuid = '') {
    if (beforeEntryUuid) {
      const bIdx = groupEl.children.findIndex(c =>
        c.type === 'el' && c.name === 'Entry' && getElText(childEl(c, 'UUID')).trim() === beforeEntryUuid
      );
      if (bIdx >= 0) {
        groupEl.children.splice(bIdx, 0, entryEl);
        return;
      }
    }
    // Canonical KeePass / KeePassXC XML order: <Entry> elements precede child <Group> elements
    const firstSubGrpIdx = groupEl.children.findIndex(c => c.type === 'el' && c.name === 'Group');
    if (firstSubGrpIdx >= 0) groupEl.children.splice(firstSubGrpIdx, 0, entryEl);
    else groupEl.children.push(entryEl);
  }

  function readEntrySecretDetail(doc, entryUuid) {
    const { rootGroup } = getMetaAndRoot(doc);
    const found = findEntryWithParent(rootGroup, entryUuid);
    if (!found) throw Error('未找到该密码条目');
    const { entryEl, groupEl } = found;
    const { raw, exactKey, protFlags } = readEntryStringsMap(entryEl, doc.session);
    const otpSecret = C.pickOtpFromFields(raw);
    const tags = getElText(childEl(entryEl, 'Tags')).trim();
    const customFields = [];
    for (const [kl, val] of Object.entries(raw)) {
      if (STANDARD_STRING_KEYS_LOWER.has(kl)) continue;
      customFields.push({
        key: exactKey[kl] || kl,
        value: val ?? '',
        protected: Boolean(protFlags[kl])
      });
    }
    const history = [];
    const histEl = childEl(entryEl, 'History');
    if (histEl) {
      for (const hEntry of childEls(histEl, 'Entry')) {
        const hMap = readEntryStringsMap(hEntry, doc.session).raw;
        history.push({
          modifiedAt: getElModTimeMs(hEntry),
          username: hMap.username || '',
          password: hMap.password || ''
        });
      }
      history.sort((a, b) => b.modifiedAt - a.modifiedAt);
    }
    const groupLabel = getElText(childEl(groupEl, 'Name')).trim();
    const fullGroupPath = found.groupPath || groupLabel;
    const entryKind = inferEntryKind(raw, fullGroupPath);
    const apiService = entryKind === 'api' ? inferApiService(raw, fullGroupPath) : '';
    const cId = entryKind === 'api' ? '' : (raw.bam_containerid || '');
    const cNo = entryKind === 'api' ? '' : (raw.bam_containerno || parseContainerNoFromId(cId));
    const cUid = entryKind === 'api' ? '' : (raw.bam_containeruid || '');
    const cName = entryKind === 'api' ? '' : (raw.bam_container || '');
    return {
      uuid: entryUuid,
      groupUuid: getElText(childEl(groupEl, 'UUID')).trim(),
      groupName: groupLabel,
      groupPath: fullGroupPath,
      entryKind,
      apiService,
      apiId: raw.bam_api_id || '',
      apiEnabled: raw.bam_api_enabled !== '0',
      title: raw.title || '',
      username: raw.username || '',
      password: raw.password || '',
      otpSecret: otpSecret || '',
      url: raw.url || '',
      notes: raw.notes || '',
      tags,
      customFields,
      containerName: cName,
      containerId: cId,
      containerNo: cNo,
      containerUid: cUid,
      history
    };
  }

  function pushEntryHistorySnapshot(doc, entryEl) {
    const snap = cloneAstNode(entryEl, doc.session, doc.session);
    snap.children = (snap.children || []).filter(c => !(c.type === 'el' && c.name === 'History'));
    const histEl = ensureChildEl(entryEl, 'History');
    histEl.children.push(snap);
    const { meta } = getMetaAndRoot(doc);
    const maxItems = Math.max(1, parseInt(getElText(childEl(meta, 'HistoryMaxItems')) || '10', 10) || 10);
    const items = childEls(histEl, 'Entry');
    if (items.length > maxItems) {
      const drop = new Set(items.slice(0, items.length - maxItems));
      histEl.children = histEl.children.filter(c => !drop.has(c));
    }
  }

  function upsertEntry(doc, payload = {}) {
    const { rootGroup } = getMetaAndRoot(doc);
    const nowMs = Date.now();
    let entryEl = null;
    let oldGroupEl = null;

    if (payload.uuid) {
      const found = findEntryWithParent(rootGroup, payload.uuid);
      if (found) {
        entryEl = found.entryEl;
        oldGroupEl = found.groupEl;
      }
    }

    const isCreate = !entryEl;
    const wantMoveGroup = isCreate || payload.groupUuid !== undefined || payload.groupName !== undefined;
    const targetGroup = wantMoveGroup
      ? ensureGroupByNameOrUuid(doc, payload.groupUuid, payload.groupName)
      : oldGroupEl;
    const uuid = isCreate ? (payload.uuid || newKeePassUuid()) : getElText(childEl(entryEl, 'UUID')).trim();

    if (isCreate) {
      entryEl = {
        type: 'el',
        name: 'Entry',
        attrs: [],
        children: [
          makeTextEl('UUID', uuid),
          makeTextEl('IconID', String(payload.iconId ?? '0')),
          ...(payload.tags ? [makeTextEl('Tags', String(payload.tags).trim())] : []),
          { type: 'el', name: 'Times', attrs: [], children: [] },
          { type: 'el', name: 'History', attrs: [], children: [] }
        ]
      };
      insertEntryIntoGroup(targetGroup, entryEl);
    } else {
      const prev = readEntryStringsMap(entryEl, doc.session).raw;
      if (payload.password !== undefined && prev.password && String(payload.password) !== prev.password) {
        pushEntryHistorySnapshot(doc, entryEl);
      }
      if (oldGroupEl && targetGroup && oldGroupEl !== targetGroup && wantMoveGroup) {
        oldGroupEl.children = oldGroupEl.children.filter(c => c !== entryEl);
        insertEntryIntoGroup(targetGroup, entryEl);
        const times = ensureChildEl(entryEl, 'Times', 'String');
        setElText(ensureChildEl(times, 'LocationChanged'), msToKdbx4Time(nowMs));
      }
    }

    touchEntryTimes(entryEl, payload.modifiedAtMs || nowMs, isCreate);
    if (payload.createdAtMs && isCreate) {
      const times = ensureChildEl(entryEl, 'Times', 'String');
      setElText(ensureChildEl(times, 'CreationTime'), msToKdbx4Time(payload.createdAtMs));
    }
    if (payload.tags !== undefined) {
      setElText(ensureChildEl(entryEl, 'Tags', 'Times'), String(payload.tags || '').trim());
    }

    const cur = readEntryStringsMap(entryEl, doc.session).raw;
    const nextTitle = payload.title !== undefined ? String(payload.title).trim() : (cur.title || '');
    const nextUser = payload.username !== undefined ? String(payload.username).trim() : (cur.username || '');
    const nextPass = payload.password !== undefined ? String(payload.password) : (cur.password || '');
    const nextUrl = payload.url !== undefined ? String(payload.url).trim() : (cur.url || '');
    const nextNotes = payload.notes !== undefined ? String(payload.notes) : (cur.notes || '');

    setEntryString(entryEl, doc.session, 'Title', nextTitle, false);
    setEntryString(entryEl, doc.session, 'UserName', nextUser, false);
    setEntryString(entryEl, doc.session, 'Password', nextPass, true);
    setEntryString(entryEl, doc.session, 'URL', nextUrl, false);
    setEntryString(entryEl, doc.session, 'Notes', nextNotes, false);

    if (payload.otpSecret !== undefined) {
      const rawOtp = String(payload.otpSecret || '').trim();
      const cleanedOtp = rawOtp ? KP.cleanOtpSecret(rawOtp) : '';
      if (rawOtp && !cleanedOtp) {
        throw Error('二步验证密钥格式无效（请粘贴至少 16 位的 Base32 密钥或 otpauth:// 链接）');
      }
      removeEntryStringKeys(entryEl, OTP_KEYS_LOWER);
      if (cleanedOtp) {
        const issuer = encodeURIComponent(nextTitle || 'Account');
        const acct = encodeURIComponent(nextUser || nextTitle || 'User');
        const otpUri = /^otpauth:\/\/totp\//i.test(rawOtp)
          ? rawOtp
          : `otpauth://totp/${issuer}:${acct}?secret=${cleanedOtp}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
        // Dual compatibility: KeePassXC ('otp') + KeePass 2.x built-in ('TimeOtp-Secret-Base32')
        setEntryString(entryEl, doc.session, 'otp', otpUri, true);
        setEntryString(entryEl, doc.session, 'TimeOtp-Secret-Base32', cleanedOtp, true);
      }
    }

    if (Array.isArray(payload.customFields)) {
      // Replace non-standard custom fields with the updated list from UI / CSV import
      const existingCustomKeys = new Set(
        Object.keys(readEntryStringsMap(entryEl, doc.session).raw).filter(kl => !STANDARD_STRING_KEYS_LOWER.has(kl))
      );
      removeEntryStringKeys(entryEl, existingCustomKeys);
      for (const cf of payload.customFields) {
        const k = String(cf?.key || '').trim();
        if (!k || STANDARD_STRING_KEYS_LOWER.has(k.toLowerCase())) continue;
        setEntryString(entryEl, doc.session, k, String(cf?.value ?? ''), Boolean(cf?.protected));
      }
    }

    const resolvedGroupPath = payload.groupName || computeGroupDisplayPath(rootGroup, targetGroup);
    const effKind = payload.entryKind !== undefined
      ? (String(payload.entryKind || '').toLowerCase() === 'api' ? 'api' : 'account')
      : inferEntryKind(readEntryStringsMap(entryEl, doc.session).raw, resolvedGroupPath);

    const CONT_KEYS_LOWER = new Set(['bam_container', 'bam_containerid', 'bam_containerno', 'bam_containeruid']);
    if (effKind === 'api') {
      setEntryString(entryEl, doc.session, 'BAM_Entry_Kind', 'api', false);
      if (payload.apiService !== undefined) {
        const svc = String(payload.apiService || '').trim().toLowerCase();
        if (svc) setEntryString(entryEl, doc.session, 'BAM_Api_Service', svc, false);
        else removeEntryStringKeys(entryEl, new Set(['bam_api_service']));
      }
      if (payload.apiId !== undefined) {
        const aid = String(payload.apiId || '').trim();
        if (aid) setEntryString(entryEl, doc.session, 'BAM_Api_Id', aid, false);
        else removeEntryStringKeys(entryEl, new Set(['bam_api_id']));
      }
      if (payload.apiEnabled !== undefined) {
        setEntryString(entryEl, doc.session, 'BAM_Api_Enabled', payload.apiEnabled === false ? '0' : '1', false);
      }
      removeEntryStringKeys(entryEl, CONT_KEYS_LOWER);
    } else {
      if (payload.entryKind === 'account') {
        removeEntryStringKeys(entryEl, new Set(['bam_api_service', 'bam_api_id', 'bam_api_enabled']));
        if (isApiGroupPath(resolvedGroupPath)) {
          setEntryString(entryEl, doc.session, 'BAM_Entry_Kind', 'account', false);
        } else {
          removeEntryStringKeys(entryEl, new Set(['bam_entry_kind']));
        }
      }
      if (payload.containerId === '') {
        removeEntryStringKeys(entryEl, CONT_KEYS_LOWER);
      } else if (
        payload.containerId !== undefined
        || payload.containerNo !== undefined
        || payload.containerUid !== undefined
        || payload.containerName !== undefined
      ) {
        const curRaw = readEntryStringsMap(entryEl, doc.session).raw;
        const cId = payload.containerId !== undefined ? String(payload.containerId ?? '').trim() : (curRaw.bam_containerid || '');
        const cNo = payload.containerNo !== undefined
          ? String(payload.containerNo ?? '').trim()
          : (payload.containerId !== undefined
            ? (parseContainerNoFromId(cId) || curRaw.bam_containerno || '')
            : (curRaw.bam_containerno || parseContainerNoFromId(cId)));
        const cUid = payload.containerUid !== undefined ? String(payload.containerUid ?? '').trim() : (curRaw.bam_containeruid || '');
        const cName = payload.containerName !== undefined ? String(payload.containerName ?? '').trim() : (curRaw.bam_container || '');
        if (cId || cNo || cUid || cName) {
          if (cName) setEntryString(entryEl, doc.session, 'BAM_Container', cName, false);
          else removeEntryStringKeys(entryEl, new Set(['bam_container']));
          if (cId) setEntryString(entryEl, doc.session, 'BAM_ContainerId', cId, false);
          else removeEntryStringKeys(entryEl, new Set(['bam_containerid']));
          if (cNo) setEntryString(entryEl, doc.session, 'BAM_ContainerNo', cNo, false);
          else removeEntryStringKeys(entryEl, new Set(['bam_containerno']));
          if (cUid) setEntryString(entryEl, doc.session, 'BAM_ContainerUid', cUid, false);
          else removeEntryStringKeys(entryEl, new Set(['bam_containeruid']));
        } else {
          removeEntryStringKeys(entryEl, CONT_KEYS_LOWER);
        }
      }
    }

    return uuid;
  }

  function batchPatchEntryFields(doc, patches = []) {
    if (!doc || !Array.isArray(patches) || !patches.length) return 0;
    const { rootGroup } = getMetaAndRoot(doc);
    const wanted = new Map();
    for (const p of patches) {
      if (p && p.uuid) wanted.set(String(p.uuid).trim(), p);
    }
    if (!wanted.size) return 0;

    const entryByUuid = new Map();
    const walk = gEl => {
      for (const ch of (gEl.children || [])) {
        if (ch.type !== 'el') continue;
        if (ch.name === 'Entry') {
          const u = getElText(childEl(ch, 'UUID')).trim();
          if (u && wanted.has(u)) entryByUuid.set(u, ch);
        } else if (ch.name === 'Group') {
          walk(ch);
        }
      }
    };
    walk(rootGroup);

    const nowMs = Date.now();
    let updated = 0;
    for (const [uuid, p] of wanted.entries()) {
      const entryEl = entryByUuid.get(uuid);
      if (!entryEl) continue;
      let touched = false;
      if (p.title !== undefined) {
        setEntryString(entryEl, doc.session, 'Title', String(p.title ?? '').trim(), false);
        touched = true;
      }
      if (p.containerName !== undefined) {
        const cName = String(p.containerName ?? '').trim();
        if (cName) setEntryString(entryEl, doc.session, 'BAM_Container', cName, false);
        else removeEntryStringKeys(entryEl, new Set(['bam_container']));
        touched = true;
      }
      if (p.containerId !== undefined) {
        const cId = String(p.containerId ?? '').trim();
        if (cId) setEntryString(entryEl, doc.session, 'BAM_ContainerId', cId, false);
        else removeEntryStringKeys(entryEl, new Set(['bam_containerid']));
        touched = true;
      }
      if (p.containerNo !== undefined) {
        const cNo = String(p.containerNo ?? '').trim();
        if (cNo) setEntryString(entryEl, doc.session, 'BAM_ContainerNo', cNo, false);
        else removeEntryStringKeys(entryEl, new Set(['bam_containerno']));
        touched = true;
      }
      if (p.containerUid !== undefined) {
        const cUid = String(p.containerUid ?? '').trim();
        if (cUid) setEntryString(entryEl, doc.session, 'BAM_ContainerUid', cUid, false);
        else removeEntryStringKeys(entryEl, new Set(['bam_containeruid']));
        touched = true;
      }
      if (touched) {
        touchEntryTimes(entryEl, nowMs, false);
        updated++;
      }
    }
    return updated;
  }

  function moveEntries(doc, { uuids = [], targetGroupUuid = '', beforeEntryUuid = '' } = {}) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (!Array.isArray(uuids) || !uuids.length) return 0;
    const movingSet = new Set(uuids);

    // Single O(N) DFS pass builds entry & group indices (eliminating O(N^2) repeated traversals)
    const entryIndex = new Map();
    const groupByUuid = new Map();
    const walkIndex = gEl => {
      const gUuid = getElText(childEl(gEl, 'UUID')).trim();
      if (gUuid) groupByUuid.set(gUuid, gEl);
      for (const ch of (gEl.children || [])) {
        if (ch.type !== 'el') continue;
        if (ch.name === 'Entry') {
          const eUuid = getElText(childEl(ch, 'UUID')).trim();
          if (eUuid) entryIndex.set(eUuid, { entryEl: ch, groupEl: gEl });
        } else if (ch.name === 'Group') {
          walkIndex(ch);
        }
      }
    };
    walkIndex(rootGroup);

    let targetGroupEl = null;
    if (beforeEntryUuid && !movingSet.has(beforeEntryUuid)) {
      const bFound = entryIndex.get(beforeEntryUuid);
      if (bFound) targetGroupEl = bFound.groupEl;
    }
    if (!targetGroupEl && targetGroupUuid) {
      const gHit = groupByUuid.get(targetGroupUuid);
      if (gHit && !isTrashGroupEl(gHit, recycleUuid)) targetGroupEl = gHit;
    }

    const foundItems = [];
    const seenUuids = new Set();
    for (const u of uuids) {
      if (seenUuids.has(u)) continue;
      const f = entryIndex.get(u);
      if (f) {
        seenUuids.add(u);
        foundItems.push(f);
      }
    }
    if (!foundItems.length) return 0;
    if (!targetGroupEl) targetGroupEl = foundItems[0].groupEl;

    // O(N) batched removal per source group using a Set
    const nowB64 = msToKdbx4Time(Date.now());
    const removeByGroup = new Map();
    for (const { entryEl, groupEl } of foundItems) {
      let remSet = removeByGroup.get(groupEl);
      if (!remSet) {
        remSet = new Set();
        removeByGroup.set(groupEl, remSet);
      }
      remSet.add(entryEl);
      if (groupEl !== targetGroupEl) {
        const times = ensureChildEl(entryEl, 'Times', 'String');
        setElText(ensureChildEl(times, 'LocationChanged'), nowB64);
        setElText(ensureChildEl(times, 'LastModificationTime'), nowB64);
      }
    }
    for (const [groupEl, remSet] of removeByGroup.entries()) {
      groupEl.children = groupEl.children.filter(c => !remSet.has(c));
    }

    // O(N) batched insertion into targetGroupEl at the single resolved insertion index
    const anchorUuid = (beforeEntryUuid && !movingSet.has(beforeEntryUuid)) ? beforeEntryUuid : '';
    const ch = targetGroupEl.children;
    let insIdx = -1;
    if (anchorUuid) {
      insIdx = ch.findIndex(c =>
        c.type === 'el' && c.name === 'Entry' && getElText(childEl(c, 'UUID')).trim() === anchorUuid
      );
    }
    if (insIdx < 0) {
      insIdx = ch.findIndex(c => c.type === 'el' && c.name === 'Group');
    }
    if (insIdx < 0) insIdx = ch.length;

    const nextChildren = new Array(ch.length + foundItems.length);
    let p = 0;
    for (let i = 0; i < insIdx; i++) nextChildren[p++] = ch[i];
    for (let i = 0; i < foundItems.length; i++) nextChildren[p++] = foundItems[i].entryEl;
    for (let i = insIdx; i < ch.length; i++) nextChildren[p++] = ch[i];
    targetGroupEl.children = nextChildren;

    setElText(ensureChildEl(targetGroupEl, 'IsExpanded'), 'True');
    return foundItems.length;
  }

  function moveGroup(doc, { groupUuid = '', targetParentUuid = '', beforeGroupUuid = '' } = {}) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    const rootUuid = getElText(childEl(rootGroup, 'UUID')).trim();
    if (!groupUuid || groupUuid === rootUuid) throw Error('根分组不能移动');
    const found = findGroupWithParent(rootGroup, groupUuid);
    if (!found || !found.parentEl || isTrashGroupEl(found.groupEl, recycleUuid)) {
      throw Error('未找到可移动的分组');
    }

    let dstParentEl = rootGroup;
    if (beforeGroupUuid && beforeGroupUuid !== groupUuid) {
      const bFound = findGroupWithParent(rootGroup, beforeGroupUuid);
      if (bFound && bFound.parentEl) dstParentEl = bFound.parentEl;
    } else if (targetParentUuid && targetParentUuid !== rootUuid) {
      const pHit = findGroupByUuid(rootGroup, targetParentUuid);
      if (pHit && !isTrashGroupEl(pHit, recycleUuid)) dstParentEl = pHit;
    }

    if (dstParentEl === found.groupEl || findGroupByUuid(found.groupEl, getElText(childEl(dstParentEl, 'UUID')).trim())) {
      throw Error('不能将分组移动到自身或其子分组下');
    }

    found.parentEl.children = found.parentEl.children.filter(c => c !== found.groupEl);
    const nowB64 = msToKdbx4Time(Date.now());
    const times = ensureChildEl(found.groupEl, 'Times', 'IsExpanded');
    setElText(ensureChildEl(times, 'LocationChanged'), nowB64);
    setElText(ensureChildEl(times, 'LastModificationTime'), nowB64);
    insertGroupIntoParent(dstParentEl, found.groupEl, recycleUuid, beforeGroupUuid !== groupUuid ? beforeGroupUuid : '');
    if (dstParentEl !== rootGroup) setElText(ensureChildEl(dstParentEl, 'IsExpanded'), 'True');
    return true;
  }

  function reorderTopGroups(doc, orderedNames = []) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    const wantList = (Array.isArray(orderedNames) ? orderedNames : [])
      .map(s => String(s || '').trim().toLowerCase())
      .filter(Boolean);
    if (!wantList.length) return false;

    const nonGroups = [];
    const syncable = [];
    const tailGroups = [];
    for (const c of rootGroup.children) {
      if (c && c.type === 'el' && c.name === 'Group') {
        const gName = getElText(childEl(c, 'Name')).trim();
        if (isTrashGroupEl(c, recycleUuid) || /^API\s*密钥$/i.test(gName)) {
          tailGroups.push(c);
        } else {
          syncable.push({ el: c, nameLower: gName.toLowerCase() });
        }
      } else {
        nonGroups.push(c);
      }
    }
    if (syncable.length < 2) return false;

    const beforeOrder = syncable.map(x => x.el);
    const used = new Set();
    const reordered = [];
    for (const want of wantList) {
      const idx = syncable.findIndex((x, i) => !used.has(i) && x.nameLower === want);
      if (idx >= 0) {
        used.add(idx);
        reordered.push(syncable[idx].el);
      }
    }
    for (let i = 0; i < syncable.length; i++) {
      if (!used.has(i)) reordered.push(syncable[i].el);
    }
    const changed = reordered.some((el, idx) => el !== beforeOrder[idx]);
    if (!changed) return false;
    rootGroup.children = [...nonGroups, ...reordered, ...tailGroups];
    return true;
  }

  function ensureRecycleBinGroup(doc) {
    const { meta, rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (recycleUuid) {
      const existing = findGroupByUuid(rootGroup, recycleUuid);
      if (existing) return existing;
    }
    const newRbUuid = newKeePassUuid();
    const nowB64 = msToKdbx4Time(Date.now());
    setElText(ensureChildEl(meta, 'RecycleBinEnabled'), 'True');
    setElText(ensureChildEl(meta, 'RecycleBinUUID'), newRbUuid);
    setElText(ensureChildEl(meta, 'RecycleBinChanged'), nowB64);
    const rbGrp = {
      type: 'el',
      name: 'Group',
      attrs: [],
      children: [
        makeTextEl('UUID', newRbUuid),
        makeTextEl('Name', '回收站'),
        makeTextEl('IconID', '43'),
        {
          type: 'el',
          name: 'Times',
          attrs: [],
          children: [
            makeTextEl('CreationTime', nowB64),
            makeTextEl('LastModificationTime', nowB64),
            makeTextEl('LastAccessTime', nowB64),
            makeTextEl('LocationChanged', nowB64)
          ]
        },
        makeTextEl('IsExpanded', 'False'),
        makeTextEl('EnableAutoType', 'false'),
        makeTextEl('EnableSearching', 'false')
      ]
    };
    rootGroup.children.push(rbGrp);
    return rbGrp;
  }

  const RECYCLE_CONT_KEYS_LOWER = new Set(['bam_container', 'bam_containerid', 'bam_containerno', 'bam_containeruid']);
  const RECYCLE_PREV_KEYS_LOWER = new Set(['bam_prevgroupuuid', 'bam_prevgroupname', 'bam_prevcontainer']);

  function deleteEntries(doc, uuids = [], opts = {}) {
    const { rootGroup } = getMetaAndRoot(doc);
    const rbGrp = ensureRecycleBinGroup(doc);
    const { recycleUuid } = getMetaAndRoot(doc);
    const forcePermanent = Boolean(opts && opts.permanent);
    const nowB64 = msToKdbx4Time(Date.now());
    let moved = 0;
    for (const u of uuids) {
      const found = findEntryWithParent(rootGroup, u);
      if (!found) continue;
      const alreadyInTrash = found.groupEl === rbGrp || isGroupInsideTrash(rootGroup, found.groupEl, recycleUuid);
      found.groupEl.children = found.groupEl.children.filter(c => c !== found.entryEl);
      if (!alreadyInTrash && !forcePermanent) {
        const prevGrpUuid = getElText(childEl(found.groupEl, 'UUID')).trim();
        const prevGrpName = getElText(childEl(found.groupEl, 'Name')).trim();
        const { raw: rawMap } = readEntryStringsMap(found.entryEl, doc.session);
        const prevCont = String(rawMap.bam_container || rawMap.bam_containerno || '').trim();
        removeEntryStringKeys(found.entryEl, RECYCLE_CONT_KEYS_LOWER);
        if (prevGrpUuid && prevGrpUuid !== recycleUuid) {
          setEntryString(found.entryEl, doc.session, 'BAM_PrevGroupUuid', prevGrpUuid, false);
        }
        if (prevGrpName) {
          setEntryString(found.entryEl, doc.session, 'BAM_PrevGroupName', prevGrpName, false);
        }
        if (prevCont) {
          setEntryString(found.entryEl, doc.session, 'BAM_PrevContainer', prevCont, false);
        }
        const times = ensureChildEl(found.entryEl, 'Times', 'String');
        setElText(ensureChildEl(times, 'LocationChanged'), nowB64);
        setElText(ensureChildEl(times, 'LastModificationTime'), nowB64);
        insertEntryIntoGroup(rbGrp, found.entryEl);
      } else {
        const delObjs = ensureChildEl(ensureChildEl(doc.tree, 'Root'), 'DeletedObjects');
        delObjs.children.push({
          type: 'el',
          name: 'DeletedObject',
          attrs: [],
          children: [makeTextEl('UUID', u), makeTextEl('DeletionTime', nowB64)]
        });
      }
      moved++;
    }
    return moved;
  }

  function readRecycleBin(doc) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (!recycleUuid) return { uuid: '', count: 0, entries: [], groups: [] };
    const rbGrp = findGroupByUuid(rootGroup, recycleUuid);
    if (!rbGrp) return { uuid: recycleUuid, count: 0, entries: [], groups: [] };

    const entries = [];
    const groups = [];

    function walkTrash(grpEl, pathParts, isRootTrash) {
      const gUuid = getElText(childEl(grpEl, 'UUID')).trim();
      const gName = getElText(childEl(grpEl, 'Name')).trim() || '回收站';
      const gEntries = childEls(grpEl, 'Entry');
      if (!isRootTrash) {
        const times = childEl(grpEl, 'Times');
        groups.push({
          uuid: gUuid,
          name: gName,
          path: pathParts.join(' / '),
          entryCount: gEntries.length,
          deletedAt: parseKdbxTimeMs(getElText(childEl(times, 'LocationChanged'))) || parseKdbxTimeMs(getElText(childEl(times, 'LastModificationTime')))
        });
      }
      for (const eEl of gEntries) {
        const eUuid = getElText(childEl(eEl, 'UUID')).trim();
        const { raw } = readEntryStringsMap(eEl, doc.session);
        const times = childEl(eEl, 'Times');
        const deletedAt = parseKdbxTimeMs(getElText(childEl(times, 'LocationChanged')))
          || parseKdbxTimeMs(getElText(childEl(times, 'LastModificationTime')));
        const entryKind = raw.bam_entry_kind === 'api' || (!raw.bam_containerid && raw.bam_api_service) ? 'api' : 'account';
        entries.push({
          uuid: eUuid,
          title: raw.title || raw.username || '(未命名)',
          username: raw.username || '',
          url: raw.url || '',
          hasPassword: Boolean(raw.password),
          hasTotp: Boolean(raw.otp || raw['timeotp-secret-base32'] || raw['timeotp-secret']),
          entryKind,
          prevGroupUuid: raw.bam_prevgroupuuid || '',
          prevGroupName: raw.bam_prevgroupname || (!isRootTrash ? pathParts.join(' / ') : ''),
          prevContainer: raw.bam_prevcontainer || '',
          groupUuid: gUuid,
          groupName: gName,
          deletedAt
        });
      }
      for (const sub of childEls(grpEl, 'Group')) {
        const subName = getElText(childEl(sub, 'Name')).trim() || '未命名分组';
        walkTrash(sub, isRootTrash ? [subName] : [...pathParts, subName], false);
      }
    }

    walkTrash(rbGrp, [], true);
    entries.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    return {
      uuid: recycleUuid,
      count: entries.length,
      entries,
      groups
    };
  }

  function restoreEntries(doc, uuids = [], targetGroupUuid = '') {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (!recycleUuid) return 0;
    const rbGrp = findGroupByUuid(rootGroup, recycleUuid);
    if (!rbGrp) return 0;
    const nowB64 = msToKdbx4Time(Date.now());
    const explicitTarget = targetGroupUuid ? findGroupByUuid(rootGroup, targetGroupUuid) : null;
    const validExplicitTarget = (explicitTarget && !isGroupInsideTrash(rootGroup, explicitTarget, recycleUuid) && explicitTarget !== rbGrp)
      ? explicitTarget
      : null;

    let restored = 0;
    for (const u of uuids) {
      const found = findEntryWithParent(rbGrp, u);
      if (!found) continue;
      const { raw } = readEntryStringsMap(found.entryEl, doc.session);
      const prevUuid = String(raw.bam_prevgroupuuid || '').trim();
      let destGrp = validExplicitTarget;
      if (!destGrp && prevUuid) {
        const prevGrp = findGroupByUuid(rootGroup, prevUuid);
        if (prevGrp && prevGrp !== rbGrp && !isGroupInsideTrash(rootGroup, prevGrp, recycleUuid)) {
          destGrp = prevGrp;
        }
      }
      if (!destGrp) destGrp = rootGroup;

      found.groupEl.children = found.groupEl.children.filter(c => c !== found.entryEl);
      removeEntryStringKeys(found.entryEl, RECYCLE_CONT_KEYS_LOWER);
      removeEntryStringKeys(found.entryEl, RECYCLE_PREV_KEYS_LOWER);
      const times = ensureChildEl(found.entryEl, 'Times', 'String');
      setElText(ensureChildEl(times, 'LocationChanged'), nowB64);
      setElText(ensureChildEl(times, 'LastModificationTime'), nowB64);
      insertEntryIntoGroup(destGrp, found.entryEl);
      restored++;
    }
    return restored;
  }

  function restoreGroup(doc, groupUuid, targetParentUuid = '') {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (!recycleUuid || !groupUuid) return false;
    const rbGrp = findGroupByUuid(rootGroup, recycleUuid);
    if (!rbGrp) return false;
    const nowB64 = msToKdbx4Time(Date.now());
    const explicitParent = targetParentUuid ? findGroupByUuid(rootGroup, targetParentUuid) : null;
    const destParent = (explicitParent && explicitParent !== rbGrp && !isGroupInsideTrash(rootGroup, explicitParent, recycleUuid))
      ? explicitParent
      : rootGroup;

    function detach(parent) {
      for (const g of childEls(parent, 'Group')) {
        if (getElText(childEl(g, 'UUID')).trim() === groupUuid) {
          parent.children = parent.children.filter(c => c !== g);
          return g;
        }
        const hit = detach(g);
        if (hit) return hit;
      }
      return null;
    }

    const grp = detach(rbGrp);
    if (!grp) return false;
    const times = ensureChildEl(grp, 'Times', 'IsExpanded');
    setElText(ensureChildEl(times, 'LocationChanged'), nowB64);
    setElText(ensureChildEl(times, 'LastModificationTime'), nowB64);
    destParent.children.push(grp);
    return true;
  }

  function emptyRecycleBin(doc) {
    const { rootGroup, recycleUuid } = getMetaAndRoot(doc);
    if (!recycleUuid) return 0;
    const rbGrp = findGroupByUuid(rootGroup, recycleUuid);
    if (!rbGrp) return 0;
    const nowB64 = msToKdbx4Time(Date.now());
    const delObjs = ensureChildEl(ensureChildEl(doc.tree, 'Root'), 'DeletedObjects');
    let removed = 0;

    function recordSubtree(grpEl, isRootTrash) {
      for (const eEl of childEls(grpEl, 'Entry')) {
        const eu = getElText(childEl(eEl, 'UUID')).trim();
        if (eu) {
          delObjs.children.push({
            type: 'el',
            name: 'DeletedObject',
            attrs: [],
            children: [makeTextEl('UUID', eu), makeTextEl('DeletionTime', nowB64)]
          });
        }
        removed++;
      }
      for (const sub of childEls(grpEl, 'Group')) {
        recordSubtree(sub, false);
        const gu = getElText(childEl(sub, 'UUID')).trim();
        if (gu) {
          delObjs.children.push({
            type: 'el',
            name: 'DeletedObject',
            attrs: [],
            children: [makeTextEl('UUID', gu), makeTextEl('DeletionTime', nowB64)]
          });
        }
      }
      if (isRootTrash) {
        grpEl.children = grpEl.children.filter(c => !(c.type === 'el' && (c.name === 'Entry' || c.name === 'Group')));
      }
    }

    recordSubtree(rbGrp, true);
    return removed;
  }

  function renameGroup(doc, groupUuid, newName) {
    const { rootGroup } = getMetaAndRoot(doc);
    const grp = findGroupByUuid(rootGroup, groupUuid);
    if (!grp) throw Error('分组不存在');
    setElText(ensureChildEl(grp, 'Name'), String(newName || '').trim() || '未命名分组');
    touchEntryTimes(grp, Date.now(), false);
  }

  function deleteGroup(doc, groupUuid) {
    const { rootGroup } = getMetaAndRoot(doc);
    if (getElText(childEl(rootGroup, 'UUID')).trim() === groupUuid) {
      throw Error('根分组不能删除');
    }
    const rbGrp = ensureRecycleBinGroup(doc);
    const { recycleUuid } = getMetaAndRoot(doc);
    const nowB64 = msToKdbx4Time(Date.now());
    function removeFrom(parent) {
      for (const g of childEls(parent, 'Group')) {
        if (isTrashGroupEl(g, recycleUuid)) continue;
        const id = getElText(childEl(g, 'UUID')).trim();
        if (id === groupUuid) {
          parent.children = parent.children.filter(c => c !== g);
          const times = ensureChildEl(g, 'Times', 'IsExpanded');
          setElText(ensureChildEl(times, 'LocationChanged'), nowB64);
          setElText(ensureChildEl(times, 'LastModificationTime'), nowB64);
          rbGrp.children.push(g);
          return true;
        }
        if (removeFrom(g)) return true;
      }
      return false;
    }
    return removeFrom(rootGroup);
  }

  function getElLocTimeMs(elNode) {
    const times = childEl(elNode, 'Times');
    return parseKdbxTimeMs(getElText(childEl(times, 'LocationChanged')));
  }

  // ---- Conflict-Free Dual-End Merge (KeePass UUID + LastModificationTime + Full Hierarchy) ----
  function collectDeletedMap(doc) {
    const map = new Map();
    const rootNode = childEl(doc.tree, 'Root');
    const delEl = childEl(rootNode, 'DeletedObjects');
    for (const d of childEls(delEl, 'DeletedObject')) {
      const u = getElText(childEl(d, 'UUID')).trim();
      const t = parseKdbxTimeMs(getElText(childEl(d, 'DeletionTime')));
      if (u) map.set(u, Math.max(map.get(u) || 0, t));
    }
    return map;
  }

  function mergeKdbxDocuments(localDoc, remoteDoc, opts = {}) {
    // Merges external KeePass / KeePassXC edits (remoteDoc) into localDoc without losing groups, binary attachments, or custom parameters.
    const deduplicateByEmail = opts && opts.deduplicateByEmail === true;
    const mergedUuids = opts && opts.mergedUuids instanceof Set ? opts.mergedUuids : null;
    const backfilledUuids = opts && opts.backfilledUuids instanceof Set ? opts.backfilledUuids : null;
    const CONTAINER_KEYS_LOWER = new Set(['bam_container', 'bam_containerid', 'bam_containerno', 'bam_containeruid']);
    const remoteBinRefMap = new Map();
    if (Array.isArray(remoteDoc.innerBinaries) && remoteDoc.innerBinaries.length > 0) {
      if (!Array.isArray(localDoc.innerBinaries)) localDoc.innerBinaries = [];
      for (let rIdx = 0; rIdx < remoteDoc.innerBinaries.length; rIdx++) {
        const rBin = remoteDoc.innerBinaries[rIdx];
        if (!(rBin instanceof Uint8Array)) continue;
        let matchIdx = -1;
        for (let lIdx = 0; lIdx < localDoc.innerBinaries.length; lIdx++) {
          if (bytesEqual(localDoc.innerBinaries[lIdx], rBin)) {
            matchIdx = lIdx;
            break;
          }
        }
        if (matchIdx < 0) {
          matchIdx = localDoc.innerBinaries.length;
          localDoc.innerBinaries.push(rBin.slice());
        }
        remoteBinRefMap.set(String(rIdx), matchIdx);
      }
    }
    const cloneRemoteNode = node => {
      const cloned = cloneAstNode(node, remoteDoc.session, localDoc.session);
      if (remoteBinRefMap.size > 0) remapBinaryRefsInAst(cloned, remoteBinRefMap);
      return cloned;
    };

    const localDel = collectDeletedMap(localDoc);
    const remoteDel = collectDeletedMap(remoteDoc);
    const { rootGroup: localRoot, recycleUuid: initialLocalRb } = getMetaAndRoot(localDoc);
    const { rootGroup: remoteRoot, recycleUuid: remoteRb } = getMetaAndRoot(remoteDoc);
    let localRb = initialLocalRb;

    // 1. Apply remote permanent deletions if remote DeletionTime is newer than local modification
    for (const [delUuid, delMs] of remoteDel.entries()) {
      const found = findEntryWithParent(localRoot, delUuid);
      if (found && delMs >= getElModTimeMs(found.entryEl)) {
        found.groupEl.children = found.groupEl.children.filter(c => c !== found.entryEl);
      }
      const gFound = findGroupWithParent(localRoot, delUuid);
      if (gFound && gFound.parentEl && delMs >= getElModTimeMs(gFound.groupEl)) {
        gFound.parentEl.children = gFound.parentEl.children.filter(c => c !== gFound.groupEl);
      }
      if (!localDel.has(delUuid)) {
        const delObjs = ensureChildEl(ensureChildEl(localDoc.tree, 'Root'), 'DeletedObjects');
        delObjs.children.push({
          type: 'el',
          name: 'DeletedObject',
          attrs: [],
          children: [makeTextEl('UUID', delUuid), makeTextEl('DeletionTime', msToKdbx4Time(delMs || Date.now()))]
        });
      }
    }

    // 1b. Apply external RecycleBin soft-deletions for entries/groups that already exist in local active tree
    function syncRemoteTrashWalk(rTrashGrp) {
      for (const rEntry of childEls(rTrashGrp, 'Entry')) {
        const eUuid = getElText(childEl(rEntry, 'UUID')).trim();
        if (!eUuid) continue;
        const lFound = findEntryWithParent(localRoot, eUuid);
        if (!lFound || isGroupInsideTrash(localRoot, lFound.groupEl, localRb)) continue;
        const rTrashMs = Math.max(getElLocTimeMs(rEntry), getElModTimeMs(rEntry));
        const lActiveMs = Math.max(getElLocTimeMs(lFound.entryEl), getElModTimeMs(lFound.entryEl));
        if (rTrashMs > lActiveMs) {
          const rbGrp = ensureRecycleBinGroup(localDoc);
          localRb = getMetaAndRoot(localDoc).recycleUuid;
          lFound.groupEl.children = lFound.groupEl.children.filter(c => c !== lFound.entryEl);
          const cloned = cloneRemoteNode(rEntry);
          insertEntryIntoGroup(rbGrp, cloned);
        }
      }
      for (const rSub of childEls(rTrashGrp, 'Group')) {
        const subUuid = getElText(childEl(rSub, 'UUID')).trim();
        if (subUuid) {
          const lGrpFound = findGroupWithParent(localRoot, subUuid);
          if (lGrpFound && lGrpFound.parentEl && !isGroupInsideTrash(localRoot, lGrpFound.groupEl, localRb)) {
            const rTrashMs = Math.max(getElLocTimeMs(rSub), getElModTimeMs(rSub));
            const lActiveMs = Math.max(getElLocTimeMs(lGrpFound.groupEl), getElModTimeMs(lGrpFound.groupEl));
            if (rTrashMs > lActiveMs) {
              const rbGrp = ensureRecycleBinGroup(localDoc);
              localRb = getMetaAndRoot(localDoc).recycleUuid;
              lGrpFound.parentEl.children = lGrpFound.parentEl.children.filter(c => c !== lGrpFound.groupEl);
              rbGrp.children.push(lGrpFound.groupEl);
              continue;
            }
          }
        }
        syncRemoteTrashWalk(rSub);
      }
    }
    for (const rSub of childEls(remoteRoot, 'Group')) {
      if (isTrashGroupEl(rSub, remoteRb)) syncRemoteTrashWalk(rSub);
    }

    // 2. Preserve CustomIcons from remote Meta if added in KeePassXC / KeePass 2
    const remoteIcons = childEl(childEl(remoteDoc.tree, 'Meta'), 'CustomIcons');
    if (remoteIcons) {
      const localMeta = ensureChildEl(localDoc.tree, 'Meta');
      const localIcons = ensureChildEl(localMeta, 'CustomIcons');
      const existingIconUuids = new Set(childEls(localIcons, 'Icon').map(ic => getElText(childEl(ic, 'UUID')).trim()));
      for (const rIcon of childEls(remoteIcons, 'Icon')) {
        const icUuid = getElText(childEl(rIcon, 'UUID')).trim();
        if (icUuid && !existingIconUuids.has(icUuid)) {
          localIcons.children.push(cloneAstNode(rIcon, remoteDoc.session, localDoc.session));
          existingIconUuids.add(icUuid);
        }
      }
    }

    // 3. Build active email / account index when deduplicateByEmail is enabled (for external .kdbx/.xml import)
    const localEmailIndex = new Map();
    if (deduplicateByEmail) {
      function indexLocalEmails(gEl) {
        if (isTrashGroupEl(gEl, localRb)) return;
        const gName = getElText(childEl(gEl, 'Name')).trim();
        for (const eEl of childEls(gEl, 'Entry')) {
          const { raw } = readEntryStringsMap(eEl, localDoc.session);
          if (String(raw.bam_entry_kind || '').toLowerCase() === 'api') continue;
          const dk = entryDedupKey(raw.username, gName);
          if (dk && !localEmailIndex.has(dk)) {
            const uuid = getElText(childEl(eEl, 'UUID')).trim();
            localEmailIndex.set(dk, { entryEl: eEl, groupEl: gEl, uuid });
          }
        }
        for (const sub of childEls(gEl, 'Group')) indexLocalEmails(sub);
      }
      indexLocalEmails(localRoot);
    }

    function backfillMissingEntryFields(lEntryEl, lMapInfo, rMapInfo) {
      const lMap = lMapInfo.raw;
      const rMap = rMapInfo.raw;
      const lHasCont = Boolean(lMap.bam_container || lMap.bam_containerid || lMap.bam_containerno || lMap.bam_containeruid);
      const lHasOtp = Boolean(C.pickOtpFromFields(lMap));
      const rHasOtp = Boolean(C.pickOtpFromFields(rMap));
      let filled = false;
      for (const [kl, val] of Object.entries(rMap)) {
        const sVal = String(val || '');
        if (!sVal.trim()) continue;
        if (CONTAINER_KEYS_LOWER.has(kl) && lHasCont) continue;
        if (OTP_KEYS_LOWER.has(kl)) {
          if (!lHasOtp && rHasOtp) {
            const origKey = rMapInfo.exactKey[kl] || kl;
            setEntryString(lEntryEl, localDoc.session, origKey, sVal, Boolean(rMapInfo.protFlags[kl] || true));
            filled = true;
          }
          continue;
        }
        const curVal = String(lMap[kl] || '');
        if (!(kl in lMap) || !curVal.trim()) {
          const origKey = rMapInfo.exactKey[kl] || kl;
          const isProt = kl === 'password' ? true : Boolean(rMapInfo.protFlags[kl]);
          setEntryString(lEntryEl, localDoc.session, origKey, sVal, isProt);
          filled = true;
        }
      }
      return filled;
    }

    // 4. Walk remote nested groups & entries and merge by UUID + LastModificationTime (with email dedup/backfill on import)
    function mergeGroupWalk(rGroup, lParentGrp, isParentRoot) {
      if (!isParentRoot && isTrashGroupEl(rGroup, remoteRb)) return;
      const rGrpUuid = getElText(childEl(rGroup, 'UUID')).trim();
      const rGrpName = getElText(childEl(rGroup, 'Name')).trim() || '未命名分组';
      let lTargetGrp = isParentRoot ? localRoot : findGroupByUuid(localRoot, rGrpUuid);
      if (lTargetGrp && !isParentRoot && isGroupInsideTrash(localRoot, lTargetGrp, localRb)) {
        const rActiveMs = Math.max(getElLocTimeMs(rGroup), getElModTimeMs(rGroup));
        const lTrashMs = Math.max(getElLocTimeMs(lTargetGrp), getElModTimeMs(lTargetGrp));
        if (rActiveMs <= lTrashMs) return;
        const gWithParent = findGroupWithParent(localRoot, rGrpUuid);
        if (gWithParent?.parentEl) {
          gWithParent.parentEl.children = gWithParent.parentEl.children.filter(c => c !== lTargetGrp);
          insertGroupIntoParent(lParentGrp || localRoot, lTargetGrp, localRb);
        }
      }
      if (!lTargetGrp) {
        lTargetGrp = ensureGroupByNameOrUuid(localDoc, rGrpUuid, rGrpName, lParentGrp || localRoot);
      } else if (!isParentRoot) {
        const rGrpMod = getElModTimeMs(rGroup);
        const lGrpMod = getElModTimeMs(lTargetGrp);
        if (rGrpMod > lGrpMod && rGrpName) {
          setElText(ensureChildEl(lTargetGrp, 'Name'), rGrpName);
          touchEntryTimes(lTargetGrp, rGrpMod, false);
        }
      }

      for (const rEntry of childEls(rGroup, 'Entry')) {
        const eUuid = getElText(childEl(rEntry, 'UUID')).trim();
        if (!eUuid) continue;
        const rMod = getElModTimeMs(rEntry);
        if ((localDel.get(eUuid) || 0) > rMod) continue;

        const lFound = findEntryWithParent(localRoot, eUuid);
        if (!lFound) {
          const rMapInfo = deduplicateByEmail ? readEntryStringsMap(rEntry, remoteDoc.session) : null;
          const rIsApi = rMapInfo && String(rMapInfo.raw.bam_entry_kind || '').toLowerCase() === 'api';
          const lTargetGrpName = getElText(childEl(lTargetGrp, 'Name')).trim() || rGrpName;
          const rDedupKey = (!rIsApi && rMapInfo) ? entryDedupKey(rMapInfo.raw.username, lTargetGrpName) : '';
          const emailHit = (deduplicateByEmail && rDedupKey) ? localEmailIndex.get(rDedupKey) : null;
          if (emailHit) {
            const lMapInfo = readEntryStringsMap(emailHit.entryEl, localDoc.session);
            const filled = backfillMissingEntryFields(emailHit.entryEl, lMapInfo, rMapInfo);
            if (filled) {
              touchEntryTimes(emailHit.entryEl, Math.max(Date.now(), rMod + 1000), false);
              if (backfilledUuids && emailHit.uuid) backfilledUuids.add(emailHit.uuid);
            }
            if (mergedUuids && emailHit.uuid) mergedUuids.add(emailHit.uuid);
          } else {
            const cloned = cloneRemoteNode(rEntry);
            insertEntryIntoGroup(lTargetGrp, cloned);
            if (deduplicateByEmail && rDedupKey && !localEmailIndex.has(rDedupKey)) {
              localEmailIndex.set(rDedupKey, { entryEl: cloned, groupEl: lTargetGrp, uuid: eUuid });
            }
          }
        } else {
          const lInTrash = isGroupInsideTrash(localRoot, lFound.groupEl, localRb);
          const lMod = getElModTimeMs(lFound.entryEl);
          const lLocMs = getElLocTimeMs(lFound.entryEl);
          const rLocMs = getElLocTimeMs(rEntry);
          if (lInTrash && Math.max(rMod, rLocMs) <= Math.max(lMod, lLocMs)) continue;

          const lMapInfo = readEntryStringsMap(lFound.entryEl, localDoc.session);
          const rMapInfo = readEntryStringsMap(rEntry, remoteDoc.session);
          const lMap = lMapInfo.raw;
          const rMap = rMapInfo.raw;
          if (rMod > lMod || (lInTrash && rLocMs > lLocMs)) {
            const cloned = cloneRemoteNode(rEntry);
            const rHasCont = Boolean(rMap.bam_container || rMap.bam_containerid || rMap.bam_containerno || rMap.bam_containeruid);
            const lHasCont = Boolean(lMap.bam_container || lMap.bam_containerid || lMap.bam_containerno || lMap.bam_containeruid);
            if (!rHasCont && lHasCont) {
              if (lMap.bam_container) setEntryString(cloned, localDoc.session, 'BAM_Container', lMap.bam_container, false);
              if (lMap.bam_containerid) setEntryString(cloned, localDoc.session, 'BAM_ContainerId', lMap.bam_containerid, false);
              if (lMap.bam_containerno) setEntryString(cloned, localDoc.session, 'BAM_ContainerNo', lMap.bam_containerno, false);
              if (lMap.bam_containeruid) setEntryString(cloned, localDoc.session, 'BAM_ContainerUid', lMap.bam_containeruid, false);
            }
            // Preserve local password/OTP if remote newer entry happened to have them blank
            const cMapInfo = readEntryStringsMap(cloned, localDoc.session);
            backfillMissingEntryFields(cloned, cMapInfo, lMapInfo);
            if (lFound.groupEl !== lTargetGrp && rLocMs >= lLocMs) {
              lFound.groupEl.children = lFound.groupEl.children.filter(c => c !== lFound.entryEl);
              insertEntryIntoGroup(lTargetGrp, cloned);
            } else {
              const idx = lFound.groupEl.children.indexOf(lFound.entryEl);
              if (idx >= 0) lFound.groupEl.children[idx] = cloned;
            }
          } else {
            const filled = backfillMissingEntryFields(lFound.entryEl, lMapInfo, rMapInfo);
            if (filled) {
              touchEntryTimes(lFound.entryEl, Math.max(Date.now(), lMod + 1000), false);
              if (backfilledUuids) backfilledUuids.add(eUuid);
            }
          }
        }
      }

      for (const rSub of childEls(rGroup, 'Group')) {
        if (isTrashGroupEl(rSub, localRb) || isTrashGroupEl(rSub, remoteRb)) continue;
        mergeGroupWalk(rSub, lTargetGrp, false);
      }
    }

    mergeGroupWalk(remoteRoot, null, true);
    return localDoc;
  }

  // ---- Full-Fidelity Import & Export (KeePass 2.x & KeePassXC KDBX / XML / Plain Text · CSV Disabled) ----
  async function importExternalIntoDoc(doc, {
    fileName = '',
    bytes = null,
    text = '',
    password = '',
    keyfileBuffer = null,
    defaultGroupUuid = '',
    defaultGroupName = '默认分组'
  } = {}) {
    const cleanFileName = String(fileName || '').trim();
    if (/\.csv$/i.test(cleanFileName)) {
      throw Error('已停用 CSV 格式，请使用 .kdbx、KeePass XML 或纯文本格式');
    }
    const ext = cleanFileName.toLowerCase().split('.').pop();
    const u8 = bytes ? (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) : null;
    const isKdbxMagic = u8 && u8.length >= 8 && C.readU32LE(u8, 0) === 0x9aa2d903 && C.readU32LE(u8, 4) === 0xb54bfb67;

    // 1. Native .kdbx merge: preserves 100% of groups, sub-groups, custom attributes, OTP, icons, tags & history
    //    + deduplicates by email and auto-backfills missing password/2FA onto existing entries
    if (isKdbxMagic || (u8 && ext === 'kdbx')) {
      const beforeMap = new Map(inspectDatabase(doc).entries.map(e => [e.uuid, e.modifiedAt]));
      const remoteDoc = await openKdbxDocument(u8, password, keyfileBuffer);
      let incomingUuids;
      const mergedUuids = new Set();
      const backfilledUuids = new Set();
      try {
        incomingUuids = new Set(inspectDatabase(remoteDoc).entries.map(e => e.uuid));
        mergeKdbxDocuments(doc, remoteDoc, { deduplicateByEmail: true, mergedUuids, backfilledUuids });
      } finally {
        destroyKdbxDocument(remoteDoc);
      }
      const afterEntries = inspectDatabase(doc).entries;
      const addedList = afterEntries.filter(e => !beforeMap.has(e.uuid));
      const updatedList = afterEntries.filter(e => beforeMap.has(e.uuid) && (backfilledUuids.has(e.uuid) || ((incomingUuids.has(e.uuid) || mergedUuids.has(e.uuid)) && e.modifiedAt > beforeMap.get(e.uuid))));
      const touched = afterEntries.filter(e => !beforeMap.has(e.uuid) || incomingUuids.has(e.uuid) || mergedUuids.has(e.uuid)).map(e => e.uuid);
      return {
        format: 'kdbx',
        added: addedList.length,
        updated: updatedList.length,
        deduped: mergedUuids.size,
        backfilled: backfilledUuids.size,
        totalImported: touched.length,
        touchedUuids: touched
      };
    }

    const rawText = text || (u8 ? C.utf8Dec.decode(u8) : '');
    if (!rawText.trim()) throw Error('导入内容为空');

    // 2. KeePass 2.x / KeePassXC XML (<KeePassFile>) full tree merge + email dedup/backfill
    if (ext === 'xml' || /<KeePassFile[\s>]/i.test(rawText)) {
      const beforeMap = new Map(inspectDatabase(doc).entries.map(e => [e.uuid, e.modifiedAt]));
      const session = createSessionMask();
      let incomingUuids = new Set();
      const mergedUuids = new Set();
      const backfilledUuids = new Set();
      try {
        const tree = parseXmlTree(rawText);
        unmaskProtectedValuesInTree(tree, null, session, true);
        protectSensitivePlainStringsInTree(tree, session);
        const xmlDoc = { tree, session, major: 4, minor: 0 };
        incomingUuids = new Set(inspectDatabase(xmlDoc).entries.map(e => e.uuid));
        mergeKdbxDocuments(doc, xmlDoc, { deduplicateByEmail: true, mergedUuids, backfilledUuids });
      } finally {
        session.destroy();
      }
      const afterEntries = inspectDatabase(doc).entries;
      const addedList = afterEntries.filter(e => !beforeMap.has(e.uuid));
      const updatedList = afterEntries.filter(e => beforeMap.has(e.uuid) && (backfilledUuids.has(e.uuid) || ((incomingUuids.has(e.uuid) || mergedUuids.has(e.uuid)) && e.modifiedAt > beforeMap.get(e.uuid))));
      const touched = afterEntries.filter(e => !beforeMap.has(e.uuid) || incomingUuids.has(e.uuid) || mergedUuids.has(e.uuid)).map(e => e.uuid);
      return {
        format: 'xml',
        added: addedList.length,
        updated: updatedList.length,
        deduped: mergedUuids.size,
        backfilled: backfilledUuids.size,
        totalImported: touched.length,
        touchedUuids: touched
      };
    }

    // 3. Plain text lines (supports v1.5.0 parseAccountLines: email----password----2fa / email:pass:2fa / Excel tabs / Gemini API keys)
    const GEMINI_KEY_RE = /\b(AIza[0-9A-Za-z_-]{30,45}|AQ\.[0-9A-Za-z_-]{20,120})\b/g;
    const snap = inspectDatabase(doc);
    const byUser = new Map();
    for (const e of snap.entries) {
      if (e.entryKind === 'api' || e.isTrash || e.inTrash || !e.username) continue;
      const k = emailKey(e.username) || e.username.trim().toLowerCase();
      if (k && !byUser.has(k)) byUser.set(k, e);
    }
    const existingApiSecrets = new Map();
    for (const e of snap.entries) {
      if (e.entryKind === 'api') {
        try {
          const det = readEntrySecretDetail(doc, e.uuid);
          if (det.password) existingApiSecrets.set(det.password.trim(), e);
        } catch (_) {}
      }
    }
    const touchedUuids = [];
    let added = 0, updated = 0;

    // First handle any standalone Gemini API Key lines (without @ email)
    const remainingAcctLines = [];
    let apiSeq = snap.entries.filter(e => e.entryKind === 'api' && e.apiService === 'gemini').length;
    for (const rawLine of rawText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      const gKeys = !/@/.test(line) ? line.match(GEMINI_KEY_RE) : null;
      if (gKeys && gKeys.length) {
        const cleanLabel = line.replace(GEMINI_KEY_RE, '').replace(/[,\t;|:：，]+/g, ' ').trim().slice(0, 40);
        for (const gk of gKeys) {
          const exApi = existingApiSecrets.get(gk);
          if (exApi) {
            if (cleanLabel && cleanLabel !== exApi.title) {
              upsertEntry(doc, { uuid: exApi.uuid, title: cleanLabel, entryKind: 'api', apiService: 'gemini' });
              updated++;
            }
            touchedUuids.push(exApi.uuid);
          } else {
            apiSeq++;
            const uuid = upsertEntry(doc, {
              groupName: 'API 密钥 / Gemini',
              entryKind: 'api',
              apiService: 'gemini',
              apiEnabled: true,
              title: (gKeys.length === 1 && cleanLabel) ? cleanLabel : `Google ${apiSeq}`,
              username: maskSecretPreview(gk),
              password: gk,
              url: 'https://aistudio.google.com/apikey'
            });
            existingApiSecrets.set(gk, { uuid });
            touchedUuids.push(uuid);
            added++;
          }
        }
      } else {
        remainingAcctLines.push(rawLine);
      }
    }

    const acctRawBlock = remainingAcctLines.join('\n');
    const parsedAccts = (acctRawBlock && root.BAMFlowLogin?.parseAccountLines)
      ? root.BAMFlowLogin.parseAccountLines(acctRawBlock)
      : [];

    if (parsedAccts.length > 0) {
      for (const item of parsedAccts) {
        const uKey = emailKey(item.email) || item.email.trim().toLowerCase();
        const ex = byUser.get(uKey);
        if (ex) {
          upsertEntry(doc, {
            uuid: ex.uuid,
            entryKind: 'account',
            ...(item.password ? { password: item.password } : {}),
            ...(item.twoFactorCode ? { otpSecret: item.twoFactorCode } : {})
          });
          touchedUuids.push(ex.uuid);
          updated++;
        } else {
          const uuid = upsertEntry(doc, {
            groupUuid: defaultGroupUuid,
            groupName: defaultGroupName,
            entryKind: 'account',
            title: defaultGroupName || item.email,
            username: item.email,
            password: item.password,
            otpSecret: item.twoFactorCode || undefined,
            url: 'https://accounts.google.com',
            notes: ''
          });
          byUser.set(uKey, { uuid });
          touchedUuids.push(uuid);
          added++;
        }
      }
    } else if (remainingAcctLines.length > 0) {
      for (const rawLine of remainingAcctLines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        let parts = line.includes('----')
          ? line.split('----')
          : line.includes('---')
            ? line.split('---')
            : line.includes('\t')
              ? line.split('\t')
              : line.includes(':') && !/^otpauth:/i.test(line)
                ? line.split(':')
                : line.split(/[,;|]+/);
        parts = parts.map(s => s.trim());
        if (parts.length < 2 || !parts[0]) continue;
        const username = parts[0];
        const pwd = parts[1] ?? '';
        let otp = '';
        let noteRest = '';
        for (let i = 2; i < parts.length; i++) {
          if (!otp && KP.cleanOtpSecret(parts[i])) otp = parts[i];
          else if (parts[i]) noteRest = noteRest ? `${noteRest} | ${parts[i]}` : parts[i];
        }

        const uKey = emailKey(username) || username.trim().toLowerCase();
        const ex = byUser.get(uKey);
        if (ex) {
          upsertEntry(doc, {
            uuid: ex.uuid,
            entryKind: 'account',
            password: pwd,
            ...(otp ? { otpSecret: otp } : {}),
            ...(noteRest && !ex.notes ? { notes: noteRest } : {})
          });
          touchedUuids.push(ex.uuid);
          updated++;
        } else {
          const uuid = upsertEntry(doc, {
            groupUuid: defaultGroupUuid,
            groupName: defaultGroupName,
            entryKind: 'account',
            title: defaultGroupName || username,
            username,
            password: pwd,
            otpSecret: otp || undefined,
            url: /@gmail\.com$/i.test(username) ? 'https://accounts.google.com' : '',
            notes: noteRest
          });
          byUser.set(uKey, { uuid });
          touchedUuids.push(uuid);
          added++;
        }
      }
    }
    if (!added && !updated) {
      throw Error('没有解析到可导入的账号或 API 密钥（支持 .kdbx / KeePass .xml，或每行 账号----密码----2FA密钥 / Gemini Key）');
    }
    return { format: 'plain', added, updated, totalImported: added + updated, touchedUuids };
  }

  function exportToKeePassXcCsv() {
    throw Error('已停用 CSV 格式导出，请导出加密 .kdbx 文件');
  }

  function exportToKeePass2Xml(doc) {
    // Standard KeePass 2.x XML (2.x) export: ISO-8601 UTC timestamps + plaintext ProtectInMemory="True" values
    function renderNode(node) {
      if (node.type === 'text') return encodeXmlText(node.value);
      if (isProtectedValueEl(node)) {
        const plain = node._secret ? doc.session.unmaskString(node._secret) : getElText(node);
        return plain
          ? `<Value ProtectInMemory="True">${encodeXmlText(plain)}</Value>`
          : '<Value ProtectInMemory="True"/>';
      }
      if (TIME_TAG_NAMES.has(node.name)) {
        const ms = parseKdbxTimeMs(getElText(node));
        const iso = ms ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') : '2026-01-01T00:00:00Z';
        return `<${node.name}>${iso}</${node.name}>`;
      }
      const attrStr = (node.attrs || []).map(a => ` ${a.k}="${encodeXmlAttr(a.v)}"`).join('');
      if (!node.children || !node.children.length) return `<${node.name}${attrStr}/>`;
      let inner = '';
      for (const ch of node.children) inner += renderNode(ch);
      return `<${node.name}${attrStr}>${inner}</${node.name}>`;
    }
    return '<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n' + renderNode(doc.tree);
  }

  root.BAMKeePassKdbx = {
    bytesToB64,
    newKeePassUuid,
    msToKdbx4Time,
    parseKdbxTimeMs,
    createSessionMask,
    parseXmlTree,
    serializeXmlTree,
    openKdbxDocument,
    createNewKdbxDocument,
    clearDocKdfCache,
    destroyKdbxDocument,
    saveKdbxDocumentToBytes,
    getDocCompositeKeyBytes,
    inspectDatabase,
    readEntrySecretDetail,
    upsertEntry,
    batchPatchEntryFields,
    deleteEntries,
    readRecycleBin,
    restoreEntries,
    restoreGroup,
    emptyRecycleBin,
    createGroup,
    ensureGroupByNameOrUuid,
    renameGroup,
    deleteGroup,
    moveEntries,
    moveGroup,
    reorderTopGroups,
    mergeKdbxDocuments,
    importExternalIntoDoc,
    exportToKeePassXcCsv,
    exportToKeePass2Xml
  };
})(typeof globalThis === 'object' ? globalThis : this);
