/* 火狐多账户管理 · Meta Muse 官方 Noise_XX_25519_AESGCM_SHA256 零标签页加密隧道引擎 */
(root => {
  'use strict';

  const PROTOCOL_NAME = 'Noise_XX_25519_AESGCM_SHA256';
  const NOISE_HOST = 'hatch.metaaivm.com';
  const NOISE_PATH = '/v1/noise';
  const API_BASE = 'https://api.muse.ai';
  const MUSE_WEB_URL = 'https://muse.ai/';
  const MAX_CHUNK_PAYLOAD = 65489;
  const MAX_TOTAL_CHUNKS = 256;
  const MAX_PENDING_ASSEMBLIES = 16;
  const ASSEMBLY_TTL_MS = 60000;
  const MAX_INLINE_BODY = 65536;
  const STREAM_CHUNK_SIZE = 16384;
  const CRED_TTL_MS = 30 * 60 * 1000;
  const MAX_SAFE_NONCE = Number.MAX_SAFE_INTEGER;

  const te = new TextEncoder();
  const td = new TextDecoder('utf-8', { fatal: false });

  function getCrypto() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
      return globalThis.crypto;
    }
    throw Error('WebCrypto API 不可用');
  }

  function randomBytes(len) {
    const out = new Uint8Array(len);
    getCrypto().getRandomValues(out);
    return out;
  }

  function randomUuid() {
    const c = getCrypto();
    if (typeof c.randomUUID === 'function') return c.randomUUID();
    const b = randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function concatBytes(...parts) {
    let total = 0;
    for (const p of parts) total += p ? p.length : 0;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      if (!p || !p.length) continue;
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  function toU8(data) {
    if (!data) return new Uint8Array(0);
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof data === 'string') return te.encode(data);
    return new Uint8Array(0);
  }

  function isAllZero(bytes) {
    let acc = 0;
    for (let i = 0; i < bytes.length; i++) acc |= bytes[i];
    return acc === 0;
  }

  // ---------------------------------------------------------------------------
  // Pure-JS RFC 7748 X25519 (BigInt Montgomery Ladder, zero dependencies)
  // ---------------------------------------------------------------------------
  const P25519 = (1n << 255n) - 19n;
  const A24 = 121665n;
  const X25519_BASEPOINT = (() => {
    const b = new Uint8Array(32);
    b[0] = 9;
    return b;
  })();

  function modP(a) {
    const r = a % P25519;
    return r >= 0n ? r : r + P25519;
  }

  function modPowP(base, exp) {
    let res = 1n;
    let b = modP(base);
    let e = exp;
    while (e > 0n) {
      if (e & 1n) res = (res * b) % P25519;
      b = (b * b) % P25519;
      e >>= 1n;
    }
    return res;
  }

  function decodeLE256(bytes) {
    let acc = 0n;
    for (let i = 31; i >= 0; i--) {
      acc = (acc << 8n) | BigInt(bytes[i]);
    }
    return acc;
  }

  function encodeLE256(val) {
    const out = new Uint8Array(32);
    let v = modP(val);
    for (let i = 0; i < 32; i++) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    return out;
  }

  function x25519(scalarBytes, uBytes) {
    if (!scalarBytes || scalarBytes.length !== 32 || !uBytes || uBytes.length !== 32) {
      throw Error('X25519 输入必须为 32 字节');
    }
    const clamped = new Uint8Array(scalarBytes);
    clamped[0] &= 248;
    clamped[31] &= 127;
    clamped[31] |= 64;
    const k = decodeLE256(clamped);

    const uCopy = new Uint8Array(uBytes);
    uCopy[31] &= 127;
    const x1 = decodeLE256(uCopy) % P25519;

    let x2 = 1n;
    let z2 = 0n;
    let x3 = x1;
    let z3 = 1n;
    let swap = 0n;

    for (let t = 254; t >= 0; t--) {
      const kt = (k >> BigInt(t)) & 1n;
      swap ^= kt;
      if (swap) {
        let tmp = x2; x2 = x3; x3 = tmp;
        tmp = z2; z2 = z3; z3 = tmp;
      }
      swap = kt;

      const A = modP(x2 + z2);
      const AA = (A * A) % P25519;
      const B = modP(x2 - z2);
      const BB = (B * B) % P25519;
      const E = modP(AA - BB);
      const C = modP(x3 + z3);
      const D = modP(x3 - z3);
      const DA = (D * A) % P25519;
      const CB = (C * B) % P25519;
      const sum = modP(DA + CB);
      const diff = modP(DA - CB);
      x3 = (sum * sum) % P25519;
      z3 = (x1 * ((diff * diff) % P25519)) % P25519;
      x2 = (AA * BB) % P25519;
      z2 = (E * modP(AA + ((A24 * E) % P25519))) % P25519;
    }

    if (swap) {
      let tmp = x2; x2 = x3; x3 = tmp;
      tmp = z2; z2 = z3; z3 = tmp;
    }
    return encodeLE256((x2 * modPowP(z2, P25519 - 2n)) % P25519);
  }

  function x25519Base(scalarBytes) {
    return x25519(scalarBytes, X25519_BASEPOINT);
  }

  function generateX25519Keypair() {
    const priv = randomBytes(32);
    const pub = x25519Base(priv);
    return { priv, pub };
  }

  function x25519Shared(priv, remotePub) {
    const ss = x25519(priv, remotePub);
    if (isAllZero(ss)) throw Error('X25519 共享密钥为全零低阶点');
    return ss;
  }

  // ---------------------------------------------------------------------------
  // WebCrypto Primitives: SHA-256, HMAC-SHA256, HKDF2, AES-256-GCM CipherState
  // ---------------------------------------------------------------------------
  async function sha256(data) {
    const buf = await getCrypto().subtle.digest('SHA-256', toU8(data));
    return new Uint8Array(buf);
  }

  async function hmacSha256(keyBytes, dataBytes) {
    const subtle = getCrypto().subtle;
    const key = await subtle.importKey(
      'raw',
      toU8(keyBytes),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await subtle.sign('HMAC', key, toU8(dataBytes));
    return new Uint8Array(sig);
  }

  async function hkdf2(ck, ikm) {
    const tempKey = await hmacSha256(ck, ikm);
    const out1 = await hmacSha256(tempKey, new Uint8Array([1]));
    const out2 = await hmacSha256(tempKey, concatBytes(out1, new Uint8Array([2])));
    return [out1, out2];
  }

  function makeNoiseIv(nonce) {
    if (!Number.isSafeInteger(nonce) || nonce < 0 || nonce > MAX_SAFE_NONCE) {
      throw Error('Noise nonce 超出安全范围');
    }
    const iv = new Uint8Array(12);
    const dv = new DataView(iv.buffer);
    const hi = Math.floor(nonce / 0x100000000);
    const lo = nonce >>> 0;
    dv.setUint32(4, hi, false);
    dv.setUint32(8, lo, false);
    return iv;
  }

  class CipherState {
    constructor(keyBytes = null) {
      this._keyBytes = keyBytes ? new Uint8Array(keyBytes) : null;
      this._cryptoKey = null;
      this._nonce = 0;
      this._poisoned = false;
    }

    async _ensureKey() {
      if (this._poisoned) throw Error('Noise CipherState 已失效');
      if (!this._keyBytes) return null;
      if (!this._cryptoKey) {
        this._cryptoKey = await getCrypto().subtle.importKey(
          'raw',
          this._keyBytes,
          { name: 'AES-GCM' },
          false,
          ['encrypt', 'decrypt']
        );
      }
      return this._cryptoKey;
    }

    async encryptWithAd(ad, plaintext) {
      const pt = toU8(plaintext);
      if (!this._keyBytes) return pt;
      const key = await this._ensureKey();
      if (this._nonce >= MAX_SAFE_NONCE) {
        this._poisoned = true;
        throw Error('Noise 发送 nonce 耗尽');
      }
      const iv = makeNoiseIv(this._nonce);
      this._nonce += 1;
      try {
        const ct = await getCrypto().subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: toU8(ad), tagLength: 128 },
          key,
          pt
        );
        return new Uint8Array(ct);
      } catch (err) {
        this._poisoned = true;
        throw err;
      }
    }

    async decryptWithAd(ad, ciphertext) {
      const ct = toU8(ciphertext);
      if (!this._keyBytes) return ct;
      const key = await this._ensureKey();
      if (this._nonce >= MAX_SAFE_NONCE) {
        this._poisoned = true;
        throw Error('Noise 接收 nonce 耗尽');
      }
      const iv = makeNoiseIv(this._nonce);
      this._nonce += 1;
      try {
        const pt = await getCrypto().subtle.decrypt(
          { name: 'AES-GCM', iv, additionalData: toU8(ad), tagLength: 128 },
          key,
          ct
        );
        return new Uint8Array(pt);
      } catch (err) {
        this._poisoned = true;
        throw err;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Noise_XX_25519_AESGCM_SHA256 Handshake (Initiator & Responder for tests)
  // ---------------------------------------------------------------------------
  class NoiseXXState {
    constructor(staticKeypair = null) {
      const nameBytes = te.encode(PROTOCOL_NAME);
      const padded = new Uint8Array(32);
      padded.set(nameBytes.subarray(0, 32));
      this._h = padded;
      this._ck = new Uint8Array(padded);
      this._cipher = new CipherState(null);
      this._inited = false;
      this._s = staticKeypair || null;
      this._e = null;
      this._re = null;
      this._rs = null;
    }

    async _initPrologue() {
      if (this._inited) return;
      this._inited = true;
      await this._mixHash(new Uint8Array(0));
    }

    async _mixHash(data) {
      this._h = await sha256(concatBytes(this._h, toU8(data)));
    }

    async _mixKey(ikm) {
      const [ck, tempK] = await hkdf2(this._ck, ikm);
      this._ck = ck;
      this._cipher = new CipherState(tempK);
    }

    async _encryptAndHash(pt) {
      const ct = await this._cipher.encryptWithAd(this._h, pt);
      await this._mixHash(ct);
      return ct;
    }

    async _decryptAndHash(ct) {
      const pt = await this._cipher.decryptWithAd(this._h, ct);
      await this._mixHash(ct);
      return pt;
    }

    async split() {
      const [k1, k2] = await hkdf2(this._ck, new Uint8Array(0));
      return [new CipherState(k1), new CipherState(k2)];
    }
  }

  class NoiseXXInitiator extends NoiseXXState {
    async writeMessage1(ephemeralKeypair = null) {
      await this._initPrologue();
      this._e = ephemeralKeypair || generateX25519Keypair();
      await this._mixHash(this._e.pub);
      await this._encryptAndHash(new Uint8Array(0));
      return new Uint8Array(this._e.pub);
    }

    async readMessage2(msg2Raw) {
      const msg2 = toU8(msg2Raw);
      if (msg2.length < 96 || msg2.length > 65535) {
        throw Error(`Noise msg2 长度非法: ${msg2.length}`);
      }
      if (!this._e) throw Error('Noise 握手状态异常：未生成 e');
      this._re = msg2.subarray(0, 32);
      await this._mixHash(this._re);
      await this._mixKey(x25519Shared(this._e.priv, this._re));
      this._rs = await this._decryptAndHash(msg2.subarray(32, 80));
      await this._mixKey(x25519Shared(this._e.priv, this._rs));
      return await this._decryptAndHash(msg2.subarray(80));
    }

    async writeMessage3(staticKeypair = null) {
      if (!this._re) throw Error('Noise 握手状态异常：未收到 re');
      this._s = staticKeypair || this._s || generateX25519Keypair();
      const encS = await this._encryptAndHash(this._s.pub);
      await this._mixKey(x25519Shared(this._s.priv, this._re));
      const encPayload = await this._encryptAndHash(new Uint8Array(0));
      return concatBytes(encS, encPayload);
    }
  }

  class NoiseXXResponder extends NoiseXXState {
    async readMessage1(msg1Raw) {
      await this._initPrologue();
      const msg1 = toU8(msg1Raw);
      if (msg1.length < 32) throw Error(`Noise msg1 长度非法: ${msg1.length}`);
      this._re = msg1.subarray(0, 32);
      await this._mixHash(this._re);
      return await this._decryptAndHash(msg1.subarray(32));
    }

    async writeMessage2(payload = new Uint8Array(0), ephemeralKeypair = null, staticKeypair = null) {
      this._e = ephemeralKeypair || generateX25519Keypair();
      this._s = staticKeypair || this._s || generateX25519Keypair();
      await this._mixHash(this._e.pub);
      await this._mixKey(x25519Shared(this._e.priv, this._re));
      const encS = await this._encryptAndHash(this._s.pub);
      await this._mixKey(x25519Shared(this._s.priv, this._re));
      const encPayload = await this._encryptAndHash(payload);
      return concatBytes(this._e.pub, encS, encPayload);
    }

    async readMessage3(msg3Raw) {
      const msg3 = toU8(msg3Raw);
      if (msg3.length < 64) throw Error(`Noise msg3 长度非法: ${msg3.length}`);
      this._rs = await this._decryptAndHash(msg3.subarray(0, 48));
      await this._mixKey(x25519Shared(this._e.priv, this._rs));
      return await this._decryptAndHash(msg3.subarray(48));
    }
  }

  // ---------------------------------------------------------------------------
  // Minimal Protobuf Wire Codec + Transport Framing
  // ---------------------------------------------------------------------------
  function encodeVarint(val) {
    let v = typeof val === 'bigint' ? val : BigInt(Math.trunc(Number(val) || 0));
    if (v < 0n) v = BigInt.asUintN(64, v);
    const out = [];
    while (true) {
      const b = Number(v & 0x7fn);
      v >>= 7n;
      if (v > 0n) out.push(b | 0x80);
      else {
        out.push(b);
        break;
      }
    }
    return new Uint8Array(out);
  }

  function decodeVarint(data, offset) {
    let result = 0n;
    let shift = 0n;
    let pos = offset;
    while (pos < data.length) {
      const b = data[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return { value: result, offset: pos };
      }
      shift += 7n;
      if (shift > 70n) throw Error('Protobuf varint 溢出');
    }
    throw Error('Protobuf varint 截断');
  }

  function pbVarint(fieldNum, val) {
    return concatBytes(encodeVarint((BigInt(fieldNum) << 3n) | 0n), encodeVarint(val));
  }

  function pbBytes(fieldNum, bytes) {
    const b = toU8(bytes);
    return concatBytes(encodeVarint((BigInt(fieldNum) << 3n) | 2n), encodeVarint(b.length), b);
  }

  function pbStr(fieldNum, str) {
    return pbBytes(fieldNum, te.encode(String(str || '')));
  }

  function pbParse(data) {
    const buf = toU8(data);
    const fields = [];
    let offset = 0;
    while (offset < buf.length) {
      const keyRes = decodeVarint(buf, offset);
      offset = keyRes.offset;
      const fnum = Number(keyRes.value >> 3n);
      const wtype = Number(keyRes.value & 7n);
      if (wtype === 0) {
        const valRes = decodeVarint(buf, offset);
        offset = valRes.offset;
        fields.push({ field: fnum, wireType: 0, value: valRes.value });
      } else if (wtype === 2) {
        const lenRes = decodeVarint(buf, offset);
        offset = lenRes.offset;
        const ln = Number(lenRes.value);
        if (offset + ln > buf.length) throw Error('Protobuf length-delimited 越界');
        fields.push({ field: fnum, wireType: 2, value: buf.subarray(offset, offset + ln) });
        offset += ln;
      } else if (wtype === 1) {
        if (offset + 8 > buf.length) throw Error('Protobuf fixed64 越界');
        fields.push({ field: fnum, wireType: 1, value: buf.subarray(offset, offset + 8) });
        offset += 8;
      } else if (wtype === 5) {
        if (offset + 4 > buf.length) throw Error('Protobuf fixed32 越界');
        fields.push({ field: fnum, wireType: 5, value: buf.subarray(offset, offset + 4) });
        offset += 4;
      } else {
        throw Error(`不支持的 Protobuf wire type: ${wtype}`);
      }
    }
    return fields;
  }

  function randomChunkId() {
    const b = randomBytes(8);
    b[0] &= 0x7f; // positive int64
    let v = 0n;
    for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(b[i]);
    return v === 0n ? 1n : v;
  }

  function encodeNoiseFrames(payloadRaw, maxChunkPayload = MAX_CHUNK_PAYLOAD) {
    const payload = toU8(payloadRaw);
    const total = Math.max(1, Math.ceil(payload.length / maxChunkPayload));
    if (total > MAX_TOTAL_CHUNKS) {
      throw Error(`Noise 分片数量超出上限 (${total} > ${MAX_TOTAL_CHUNKS})`);
    }
    const chunkId = randomChunkId();
    const frames = [];
    for (let i = 0; i < total; i++) {
      const part = payload.subarray(i * maxChunkPayload, (i + 1) * maxChunkPayload);
      const chunks = [];
      chunks.push(pbVarint(1, chunkId));
      if (i > 0) chunks.push(pbVarint(2, i));
      chunks.push(pbVarint(3, total));
      if (part.length > 0) chunks.push(pbBytes(4, part));
      frames.push(concatBytes(...chunks));
    }
    return frames;
  }

  class FrameReassembler {
    constructor() {
      this._pending = new Map();
    }

    _prune(now) {
      for (const [key, entry] of this._pending.entries()) {
        if (now - entry.createdAt > ASSEMBLY_TTL_MS) {
          this._pending.delete(key);
        }
      }
    }

    push(plaintextRaw) {
      const fields = pbParse(plaintextRaw);
      let chunkId = 0n;
      let chunkIndex = 0;
      let totalChunks = 1;
      let part = new Uint8Array(0);

      for (const f of fields) {
        if (f.field === 1 && f.wireType === 0) chunkId = f.value;
        else if (f.field === 2 && f.wireType === 0) chunkIndex = Number(f.value);
        else if (f.field === 3 && f.wireType === 0) totalChunks = Number(f.value);
        else if (f.field === 4 && f.wireType === 2) part = f.value;
      }

      if (totalChunks < 1 || totalChunks > MAX_TOTAL_CHUNKS) {
        throw Error(`Noise 分片总数非法: ${totalChunks}`);
      }
      if (chunkIndex < 0 || chunkIndex >= totalChunks) {
        throw Error(`Noise 分片索引越界: ${chunkIndex}/${totalChunks}`);
      }
      if (totalChunks === 1) return part;

      const now = Date.now();
      this._prune(now);
      const key = chunkId.toString();
      let entry = this._pending.get(key);
      if (!entry) {
        if (this._pending.size >= MAX_PENDING_ASSEMBLIES) {
          const oldestKey = this._pending.keys().next().value;
          if (oldestKey !== undefined) this._pending.delete(oldestKey);
        }
        entry = { totalChunks, parts: new Array(totalChunks), received: 0, createdAt: now };
        this._pending.set(key, entry);
      }
      if (!entry.parts[chunkIndex]) {
        entry.parts[chunkIndex] = part;
        entry.received += 1;
      }
      if (entry.received < entry.totalChunks) return null;
      this._pending.delete(key);
      return concatBytes(...entry.parts);
    }
  }

  function buildHttpRequestEnvelope(streamId, method, path, headers = [], body = null, endBody = true, service = 0) {
    const reqParts = [];
    if (method) reqParts.push(pbStr(1, method));
    if (path) reqParts.push(pbStr(2, path));
    for (const [k, v] of headers) {
      reqParts.push(pbBytes(3, concatBytes(pbStr(1, k), pbStr(2, v))));
    }
    const bodyBytes = toU8(body);
    if (bodyBytes.length > 0) reqParts.push(pbBytes(4, bodyBytes));
    if (endBody) reqParts.push(pbVarint(5, 1));

    const sframe = concatBytes(pbVarint(1, streamId), pbBytes(2, concatBytes(...reqParts)));
    const sreqParts = [];
    if (service !== 0) sreqParts.push(pbVarint(1, service));
    sreqParts.push(pbBytes(2, sframe));
    return concatBytes(...sreqParts);
  }

  function buildBodyChunkEnvelope(streamId, data, endBody = false, service = 0) {
    const bcParts = [];
    const dataBytes = toU8(data);
    if (dataBytes.length > 0) bcParts.push(pbBytes(1, dataBytes));
    if (endBody) bcParts.push(pbVarint(2, 1));

    const sframe = concatBytes(pbVarint(1, streamId), pbBytes(4, concatBytes(...bcParts)));
    const sreqParts = [];
    if (service !== 0) sreqParts.push(pbVarint(1, service));
    sreqParts.push(pbBytes(2, sframe));
    return concatBytes(...sreqParts);
  }

  function buildResetEnvelope(streamId, code = 1, reason = '', service = 0) {
    const rstParts = [];
    if (code) rstParts.push(pbVarint(1, code));
    if (reason) rstParts.push(pbStr(2, reason));

    const sframe = concatBytes(pbVarint(1, streamId), pbBytes(5, concatBytes(...rstParts)));
    const sreqParts = [];
    if (service !== 0) sreqParts.push(pbVarint(1, service));
    sreqParts.push(pbBytes(2, sframe));
    return concatBytes(...sreqParts);
  }

  function decodeServiceResponseFrame(raw) {
    let sfBytes = new Uint8Array(0);
    for (const f of pbParse(raw)) {
      if (f.field === 1 && f.wireType === 2) sfBytes = f.value;
    }
    const out = { streamId: 0, kind: null };
    for (const f of pbParse(sfBytes)) {
      if (f.field === 1 && f.wireType === 0) {
        out.streamId = Number(f.value);
      } else if (f.field === 3 && f.wireType === 2) {
        out.kind = 'response';
        out.status = 0;
        out.headers = [];
        out.body = new Uint8Array(0);
        out.endBody = false;
        for (const rf of pbParse(f.value)) {
          if (rf.field === 1 && rf.wireType === 0) out.status = Number(rf.value);
          else if (rf.field === 2 && rf.wireType === 2) {
            let hk = '';
            let hv = '';
            for (const hf of pbParse(rf.value)) {
              if (hf.field === 1 && hf.wireType === 2) hk = td.decode(hf.value);
              else if (hf.field === 2 && hf.wireType === 2) hv = td.decode(hf.value);
            }
            out.headers.push([hk, hv]);
          } else if (rf.field === 3 && rf.wireType === 2) out.body = rf.value;
          else if (rf.field === 4 && rf.wireType === 0) out.endBody = rf.value !== 0n;
        }
      } else if (f.field === 4 && f.wireType === 2) {
        out.kind = 'body_chunk';
        out.body = new Uint8Array(0);
        out.endBody = false;
        for (const bf of pbParse(f.value)) {
          if (bf.field === 1 && bf.wireType === 2) out.body = bf.value;
          else if (bf.field === 2 && bf.wireType === 0) out.endBody = bf.value !== 0n;
        }
      } else if (f.field === 5 && f.wireType === 2) {
        out.kind = 'reset';
        out.code = 0;
        out.reason = '';
        for (const xf of pbParse(f.value)) {
          if (xf.field === 1 && xf.wireType === 0) out.code = Number(xf.value);
          else if (xf.field === 2 && xf.wireType === 2) out.reason = td.decode(xf.value);
        }
      }
    }
    return out;
  }

  function parseGatewayInitHtml(html) {
    const src = String(html || '');
    const m = /window\.__HATCH_GATEWAY_INIT__\s*=\s*(\{"version"[\s\S]*?\});/.exec(src);
    if (!m) return null;
    try {
      const init = JSON.parse(m[1]);
      let vmId = String(init.vmName || '').trim();
      const gatewayUrl = String(init.gatewayUrl || '').trim();
      if (!vmId && gatewayUrl) {
        try {
          const host = new URL(gatewayUrl).hostname || '';
          vmId = host.split('.')[0] || '';
        } catch (_) {}
      }
      const authToken = String(init.authToken || '').trim();
      if (!vmId || !authToken) return null;
      return { vmId, gatewayUrl, authToken, source: 'web_bootstrap' };
    } catch (_) {
      return null;
    }
  }

  function isValidUuid(str) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || '').trim());
  }

  // ---------------------------------------------------------------------------
  // Muse Noise Tunnel Client Pool
  // ---------------------------------------------------------------------------
  function createMuseNoiseClient(api, deps = {}) {
    const fetchImpl = deps.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const WebSocketCtor = deps.WebSocketCtor || (typeof WebSocket === 'function' ? WebSocket : null);
    const log = (lvl, msg, extra) => {
      try { deps.log?.(lvl, 'MuseNoise | ' + msg, extra); } catch (_) {}
    };

    const credCache = new Map(); // accountId -> { vmId, gatewayUrl, authToken, exp, source }
    const connections = new Map(); // accountId -> connObj
    const pendingNoiseAuth = new Map(); // vmId -> { authToken, exp }
    const pendingBootCookies = new Map(); // bootTag -> { cookieHeader, exp }
    const pendingWakes = new Map(); // accountId -> Promise<boolean>
    const wakeWaitMs = Math.max(0, Number.isFinite(Number(deps.wakeWaitMs)) ? Number(deps.wakeWaitMs) : 3500);
    const wakeApiDelayMs = Math.max(0, Number.isFinite(Number(deps.wakeApiDelayMs)) ? Number(deps.wakeApiDelayMs) : 2000);
    const enableKeepalive = deps.enableKeepalive !== false;
    const keepaliveIntervalMs = Math.max(0, Number.isFinite(Number(deps.keepaliveIntervalMs)) ? Number(deps.keepaliveIntervalMs) : 8 * 60 * 1000);
    let keepaliveTimer = null;
    let headerHookInstalled = false;

    function ensureHeaderHook() {
      if (headerHookInstalled) return;
      if (!api?.webRequest?.onBeforeSendHeaders?.addListener) return;
      headerHookInstalled = true;
      try {
        api.webRequest.onBeforeSendHeaders.addListener(
          details => {
            // Strictly isolate background extension requests (tabId === -1); NEVER touch real browser tabs (tabId >= 0)!
            if (typeof details?.tabId === 'number' && details.tabId !== -1) {
              return {};
            }
            const urlStr = String(details.url || '');
            const headers = Array.isArray(details.requestHeaders) ? details.requestHeaders.slice() : [];
            let modified = false;

            if (urlStr.includes(`://${NOISE_HOST}${NOISE_PATH}`)) {
              try {
                const u = new URL(urlStr);
                const vmId = u.searchParams.get('vm_id') || '';
                const rec = pendingNoiseAuth.get(vmId);
                if (rec && rec.authToken && rec.exp > Date.now()) {
                  let foundAuth = false;
                  let foundOrigin = false;
                  for (const h of headers) {
                    const low = String(h.name || '').toLowerCase();
                    if (low === 'authorization') {
                      h.value = `Bearer ${rec.authToken}`;
                      foundAuth = true;
                    } else if (low === 'origin') {
                      h.value = 'https://muse.ai';
                      foundOrigin = true;
                    }
                  }
                  if (!foundAuth) headers.push({ name: 'Authorization', value: `Bearer ${rec.authToken}` });
                  if (!foundOrigin) headers.push({ name: 'Origin', value: 'https://muse.ai' });
                  modified = true;
                }
              } catch (_) {}
            } else if (urlStr.includes('__bam_nb=')) {
              try {
                const u = new URL(urlStr);
                const tag = u.searchParams.get('__bam_nb') || '';
                const rec = pendingBootCookies.get(tag);
                if (rec && rec.cookieHeader && rec.exp > Date.now()) {
                  let found = false;
                  for (const h of headers) {
                    if (String(h.name || '').toLowerCase() === 'cookie') {
                      h.value = rec.cookieHeader;
                      found = true;
                      break;
                    }
                  }
                  if (!found) headers.push({ name: 'Cookie', value: rec.cookieHeader });
                  modified = true;
                }
              } catch (_) {}
            }

            return modified ? { requestHeaders: headers } : {};
          },
          {
            urls: [
              `https://${NOISE_HOST}/*`,
              `wss://${NOISE_HOST}/*`,
              'https://muse.ai/*'
            ]
          },
          ['blocking', 'requestHeaders']
        );
      } catch (err) {
        log('warn', `注册 webRequest 头注入钩子失败: ${err?.message || err}`);
      }
    }

    async function fetchVmsWithAccessToken(accessToken) {
      if (!fetchImpl || !accessToken) return null;
      const res = await fetchImpl(`${API_BASE}/fetch_vms`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-API-Version': '1.0.0',
          Accept: 'application/json'
        },
        credentials: 'omit',
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data || data.error_title || data.backend_error_code) return null;
      const list = Array.isArray(data.vm_list) ? data.vm_list.slice() : [];
      list.sort((a, b) => Number(Boolean(b?.default)) - Number(Boolean(a?.default)));
      for (const item of list) {
        const wsUrl = String(item?.vm_ws_url || item?.vm_url || '').trim();
        const authToken = String(item?.vm_auth_token || '').trim();
        if (!wsUrl || !authToken) continue;
        let vmId = String(item?.vm_id || '').trim();
        if (!vmId) {
          try {
            vmId = (new URL(wsUrl).hostname || '').split('.')[0] || '';
          } catch (_) {}
        }
        if (vmId && authToken) {
          return { vmId, gatewayUrl: wsUrl, authToken, source: 'fetch_vms' };
        }
      }
      return null;
    }

    async function bootstrapFromContainerCookies(accountId) {
      if (!fetchImpl || !api?.cookies?.getAll) return null;
      const cookies = await api.cookies.getAll({ domain: 'muse.ai', storeId: accountId }).catch(() => []);
      if (!Array.isArray(cookies) || !cookies.length) return null;
      const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ');
      if (!/hatch_sess=/i.test(cookieHeader)) return null;

      ensureHeaderHook();
      const tag = randomUuid().slice(0, 12);
      pendingBootCookies.set(tag, { cookieHeader, exp: Date.now() + 20000 });
      try {
        const res = await fetchImpl(`${MUSE_WEB_URL}?__bam_nb=${encodeURIComponent(tag)}`, {
          method: 'GET',
          headers: {
            Accept: 'text/html',
            ...(deps.allowDirectHeaders ? { Cookie: cookieHeader } : {})
          },
          credentials: 'omit',
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
        });
        if (!res.ok) return null;
        const html = await res.text();
        return parseGatewayInitHtml(html);
      } finally {
        pendingBootCookies.delete(tag);
      }
    }

    async function resolveCredentials(accountId, token = '', forceRefresh = false) {
      const cid = String(accountId || '').trim();
      if (!cid) throw Error('缺少 accountId');
      if (!forceRefresh) {
        const cached = credCache.get(cid);
        if (cached && cached.exp > Date.now()) return cached;
      }

      let resolved = null;
      const tok = String(token || '').trim();
      if (/^mga_/i.test(tok)) {
        resolved = await fetchVmsWithAccessToken(tok).catch(() => null);
      }
      if (!resolved) {
        resolved = await bootstrapFromContainerCookies(cid).catch(() => null);
      }
      if (!resolved && typeof deps.resolveCredentials === 'function') {
        resolved = await deps.resolveCredentials(cid, tok, forceRefresh);
      }
      if (!resolved || !resolved.vmId || !resolved.authToken) {
        throw Error(`无法解析容器 ${cid} 的 Muse VM 凭证（请确认已登录 muse.ai）`);
      }
      const entry = {
        vmId: resolved.vmId,
        gatewayUrl: resolved.gatewayUrl || `wss://${resolved.vmId}.metaaivm.com/`,
        authToken: resolved.authToken,
        source: resolved.source || 'unknown',
        exp: Date.now() + CRED_TTL_MS
      };
      credCache.set(cid, entry);
      return entry;
    }

    async function wakeVmViaHiddenTab(accountId) {
      const cid = String(accountId || '').trim();
      if (!cid || !api?.tabs?.create) return false;
      if (pendingWakes.has(cid)) return await pendingWakes.get(cid);

      const wakePromise = (async () => {
        let tab = null;
        try {
          log('info', `容器 ${cid} VM 休眠，后台静默唤醒 (${wakeWaitMs}ms，零 DOM 操作)...`);
          tab = await api.tabs.create({ url: MUSE_WEB_URL, cookieStoreId: cid, active: false });
          if (tab?.id != null) {
            api.sessions?.setTabValue?.(tab.id, 'bamWorker', '1')?.catch?.(() => {});
          }
          if (tab?.id && api?.tabs?.hide) {
            try { await api.tabs.hide([tab.id]); } catch (_) {}
          }
          if (wakeWaitMs > 0) {
            await new Promise(resolve => setTimeout(resolve, wakeWaitMs));
          }
          return true;
        } catch (err) {
          log('warn', `容器 ${cid} 后台静默唤醒失败: ${err?.message || err}`);
          return false;
        } finally {
          if (tab?.id && api?.tabs?.remove) {
            try { await api.tabs.remove(tab.id); } catch (_) {}
          }
        }
      })();

      pendingWakes.set(cid, wakePromise);
      try {
        return await wakePromise;
      } finally {
        pendingWakes.delete(cid);
      }
    }

    async function wakeVm(vmId, accessToken = '', accountId = '') {
      const tok = String(accessToken || '').trim();
      if (fetchImpl && vmId && /^mga_/i.test(tok)) {
        try {
          const res = await fetchImpl(`${API_BASE}/vm/wake`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tok}`,
              'X-API-Version': '1.0.0',
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ vm_id: vmId }),
            credentials: 'omit',
            signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined
          });
          if (res.ok) {
            if (wakeApiDelayMs > 0) {
              await new Promise(resolve => setTimeout(resolve, wakeApiDelayMs));
            }
            return true;
          }
        } catch (_) {}
      }
      if (accountId && api?.tabs?.create) {
        return await wakeVmViaHiddenTab(accountId);
      }
      return false;
    }

    async function ping(accountId) {
      const cid = String(accountId || '').trim();
      const conn = connections.get(cid);
      if (!conn || !conn.connected) return false;
      const pingStreamId = conn.nextStreamId++;
      return await new Promise(resolve => {
        let done = false;
        const finish = ok => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          conn.streamHandlers.delete(pingStreamId);
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), 5000);
        if (typeof timer?.unref === 'function') timer.unref();
        conn.streamHandlers.set(pingStreamId, {
          onFrame() { finish(true); },
          onError() { finish(false); }
        });
        (async () => {
          try {
            const headers = [
              ['Accept', 'application/json'],
              ['x-request-id', randomUuid()],
              ['x-app-id', 'musegadget']
            ];
            await conn.sendEnvelope(buildHttpRequestEnvelope(pingStreamId, 'GET', '/health', headers, new Uint8Array(0), true, 0));
          } catch (_) {
            finish(false);
          }
        })();
      });
    }

    function stopKeepalive() {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    }

    function startKeepalive() {
      if (!enableKeepalive || keepaliveIntervalMs <= 0 || keepaliveTimer) return;
      keepaliveTimer = setInterval(() => {
        if (!connections.size) {
          stopKeepalive();
          return;
        }
        const now = Date.now();
        const idleThreshold = Math.floor(keepaliveIntervalMs * 0.8);
        for (const [cid, conn] of [...connections.entries()]) {
          if (!conn || !conn.connected) continue;
          if (now - Number(conn.lastActiveAt || 0) < idleThreshold) continue;
          (async () => {
            try {
              const alive = await ping(cid);
              if (!alive && connections.get(cid) === conn) {
                log('warn', `容器 ${cid} Noise 隧道保活检测失败，关闭等待按需重连`);
                close(cid);
              }
            } catch (_) {}
          })();
        }
      }, keepaliveIntervalMs);
      if (typeof keepaliveTimer?.unref === 'function') keepaliveTimer.unref();
    }

    function close(accountId) {
      const cid = String(accountId || '').trim();
      const conn = connections.get(cid);
      if (!conn) return;
      connections.delete(cid);
      conn.connected = false;
      try {
        for (const waiter of conn.streamHandlers.values()) {
          try { waiter.onError?.(Error('Noise 隧道已关闭')); } catch (_) {}
        }
        conn.streamHandlers.clear();
      } catch (_) {}
      try { conn.ws?.close?.(); } catch (_) {}
      if (!connections.size) stopKeepalive();
    }

    function closeAll() {
      stopKeepalive();
      pendingNoiseAuth.clear();
      for (const cid of [...connections.keys()]) close(cid);
    }

    function getStatus(accountId) {
      const cid = String(accountId || '').trim();
      const conn = connections.get(cid);
      const cred = credCache.get(cid);
      return {
        connected: Boolean(conn && conn.connected),
        vmId: conn?.vmId || cred?.vmId || '',
        source: cred?.source || '',
        lastActiveAt: Number(conn?.lastActiveAt || 0),
        lastError: String(conn?.lastError || '')
      };
    }

    async function openRawConnection(accountId, creds) {
      if (!WebSocketCtor) throw Error('WebSocket API 不可用');
      ensureHeaderHook();

      const wsUrl = `wss://${NOISE_HOST}${NOISE_PATH}?vm_id=${encodeURIComponent(creds.vmId)}`;
      pendingNoiseAuth.set(creds.vmId, { authToken: creds.authToken, exp: Date.now() + 30000 });

      let ws;
      if (deps.wsPassHeaders || (typeof process !== 'undefined' && process.versions && process.versions.node && deps.WebSocketCtor)) {
        ws = new WebSocketCtor(wsUrl, {
          headers: {
            Authorization: `Bearer ${creds.authToken}`,
            'User-Agent': 'musegadget/0.1.0'
          }
        });
      } else {
        ws = new WebSocketCtor(wsUrl);
      }
      ws.binaryType = 'arraybuffer';

      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            cleanup();
            try { ws.close(); } catch (_) {}
            reject(Error('Noise WebSocket 建连超时'));
          }, 15000);
          const onOpen = () => { cleanup(); resolve(); };
          const onErr = ev => { cleanup(); reject(Error(`Noise WebSocket 建连失败: ${ev?.message || 'error'}`)); };
          const onClose = ev => { cleanup(); reject(Error(`Noise WebSocket 握手前关闭 (code=${ev?.code || 0})`)); };
          const cleanup = () => {
            clearTimeout(timer);
            ws.removeEventListener?.('open', onOpen);
            ws.removeEventListener?.('error', onErr);
            ws.removeEventListener?.('close', onClose);
          };
          if (typeof ws.addEventListener === 'function') {
            ws.addEventListener('open', onOpen);
            ws.addEventListener('error', onErr);
            ws.addEventListener('close', onClose);
          } else {
            ws.onopen = onOpen;
            ws.onerror = onErr;
            ws.onclose = onClose;
          }
        });
      } finally {
        pendingNoiseAuth.delete(creds.vmId);
      }

      // Perform Noise_XX_25519_AESGCM_SHA256 3-message handshake
      const initiator = new NoiseXXInitiator();
      const msg1 = await initiator.writeMessage1();

      const msg2Promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(Error('Noise XX msg2 响应超时'));
        }, 15000);
        const onMsg = async ev => {
          cleanup();
          try {
            let raw = ev?.data ?? ev;
            if (typeof Blob !== 'undefined' && raw instanceof Blob) {
              raw = new Uint8Array(await raw.arrayBuffer());
            }
            resolve(toU8(raw));
          } catch (err) {
            reject(err);
          }
        };
        const onClose = ev => { cleanup(); reject(Error(`Noise 握手期间连接断开 (code=${ev?.code || 0})`)); };
        const onErr = ev => { cleanup(); reject(Error(`Noise 握手异常: ${ev?.message || 'error'}`)); };
        const cleanup = () => {
          clearTimeout(timer);
          ws.removeEventListener?.('message', onMsg);
          ws.removeEventListener?.('close', onClose);
          ws.removeEventListener?.('error', onErr);
        };
        if (typeof ws.addEventListener === 'function') {
          ws.addEventListener('message', onMsg);
          ws.addEventListener('close', onClose);
          ws.addEventListener('error', onErr);
        } else {
          ws.onmessage = onMsg;
          ws.onclose = onClose;
          ws.onerror = onErr;
        }
      });

      ws.send(msg1);
      const msg2 = await msg2Promise;
      await initiator.readMessage2(msg2);
      const msg3 = await initiator.writeMessage3();
      ws.send(msg3);

      const [sendCipher, recvCipher] = await initiator.split();
      const reassembler = new FrameReassembler();

      const sendQueue = [];
      let sendDraining = false;
      const drainSendQueue = async () => {
        if (sendDraining) return;
        sendDraining = true;
        try {
          while (sendQueue.length > 0) {
            const job = sendQueue.shift();
            try {
              if (!conn.connected) throw Error('Noise 隧道未连接');
              const frames = encodeNoiseFrames(job.envBytes);
              for (const pf of frames) {
                const ct = await conn.sendCipher.encryptWithAd(new Uint8Array(0), pf);
                conn.ws.send(ct);
              }
              conn.lastActiveAt = Date.now();
              job.resolve();
            } catch (err) {
              job.reject(err);
            }
          }
        } finally {
          sendDraining = false;
        }
      };

      const recvQueue = [];
      let recvDraining = false;
      const drainRecvQueue = async () => {
        if (recvDraining) return;
        recvDraining = true;
        try {
          while (recvQueue.length > 0) {
            const rawData = recvQueue.shift();
            try {
              let buf = rawData;
              if (typeof Blob !== 'undefined' && buf instanceof Blob) {
                buf = new Uint8Array(await buf.arrayBuffer());
              }
              const pt = await conn.recvCipher.decryptWithAd(new Uint8Array(0), toU8(buf));
              const assembled = conn.reassembler.push(pt);
              if (!assembled) continue;
              conn.lastActiveAt = Date.now();
              const frame = decodeServiceResponseFrame(assembled);
              const handler = conn.streamHandlers.get(frame.streamId);
              if (handler) handler.onFrame(frame);
            } catch (err) {
              conn.lastError = String(err?.message || err);
              log('warn', `容器 ${accountId} Noise 帧解密/解析失败，关闭重连: ${conn.lastError}`);
              close(accountId);
              break;
            }
          }
        } finally {
          recvDraining = false;
        }
      };

      const conn = {
        accountId,
        vmId: creds.vmId,
        ws,
        sendCipher,
        recvCipher,
        reassembler,
        connected: true,
        nextStreamId: 1,
        streamHandlers: new Map(),
        lastActiveAt: Date.now(),
        lastError: '',
        sendEnvelope(envBytes) {
          return new Promise((resolve, reject) => {
            sendQueue.push({ envBytes, resolve, reject });
            drainSendQueue();
          });
        }
      };

      const onMessage = ev => {
        recvQueue.push(ev?.data ?? ev);
        drainRecvQueue();
      };
      const onClosed = () => {
        if (connections.get(accountId) === conn) {
          close(accountId);
        }
      };
      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('message', onMessage);
        ws.addEventListener('close', onClosed);
        ws.addEventListener('error', onClosed);
      } else {
        ws.onmessage = onMessage;
        ws.onclose = onClosed;
        ws.onerror = onClosed;
      }

      connections.set(accountId, conn);
      startKeepalive();
      log('info', `容器 ${accountId} Noise XX 官方隧道已连通 (vm=${creds.vmId})`);
      return conn;
    }

    async function connect(accountId, token = '', forceRefresh = false) {
      const cid = String(accountId || '').trim();
      const existing = connections.get(cid);
      if (!forceRefresh && existing && existing.connected) {
        return existing;
      }
      if (existing) close(cid);

      let creds = await resolveCredentials(cid, token, forceRefresh);
      try {
        return await openRawConnection(cid, creds);
      } catch (err) {
        // Retry once with silent VM wake + refreshed credentials (handles 401/expired JWT or 502 sleeping VM)
        if (!forceRefresh) {
          try { await wakeVm(creds.vmId, token, cid); } catch (_) {}
          creds = await resolveCredentials(cid, token, true);
          return await openRawConnection(cid, creds);
        }
        throw err;
      }
    }

    async function sendHttpEnvelope(conn, streamId, method, path, headers, bodyBytes) {
      if (bodyBytes.length <= MAX_INLINE_BODY) {
        await conn.sendEnvelope(buildHttpRequestEnvelope(streamId, method, path, headers, bodyBytes, true, 0));
        return;
      }
      await conn.sendEnvelope(buildHttpRequestEnvelope(streamId, method, path, headers, new Uint8Array(0), false, 0));
      for (let off = 0; off < bodyBytes.length; off += STREAM_CHUNK_SIZE) {
        const end = Math.min(bodyBytes.length, off + STREAM_CHUNK_SIZE);
        const isLast = end >= bodyBytes.length;
        await conn.sendEnvelope(buildBodyChunkEnvelope(streamId, bodyBytes.subarray(off, end), isLast, 0));
      }
    }

    async function sendMessageOnce(opts = {}) {
      const cid = String(opts.accountId || '').trim();
      const text = String(opts.text || '').trim();
      const token = String(opts.token || '').trim();
      const sessionId = isValidUuid(opts.sessionId) ? String(opts.sessionId).trim() : '';
      const timeoutMs = Math.max(5000, Number(opts.timeoutMs) || 90000);
      const onChunk = typeof opts.onChunk === 'function' ? opts.onChunk : null;
      const onAck = typeof opts.onAck === 'function' ? opts.onAck : null;
      if (!cid) throw Error('缺少 accountId');
      if (!text) throw Error('发送消息不能为空');

      const conn = await connect(cid, token, false);
      const subStreamId = conn.nextStreamId++;
      let activeSubStream = null;
      const postStreamId = conn.nextStreamId++;
      let resubStreamId = null;

      const subPayload = te.encode(JSON.stringify(sessionId ? { session_id: sessionId } : {}));
      const makeSubHeaders = () => [
        ['Content-Type', 'application/json'],
        ['Accept', 'application/x-ndjson'],
        ['x-request-id', randomUuid()],
        ['x-app-id', 'musegadget']
      ];

      const replyDeltas = [];
      let finalText = '';
      let subTextBuf = '';
      let settled = false;

      return await new Promise((resolve, reject) => {
        const releaseIfTabOpen = () => {
          if (conn.streamHandlers.size > 0 || !api?.tabs?.query) return;
          void (async () => {
            try {
              const tabs = await api.tabs.query({ cookieStoreId: cid });
              if (!Array.isArray(tabs) || conn.streamHandlers.size > 0) return;
              const hasNativeMuseTab = tabs.some(t => t && !t.discarded && /^https:\/\/(?:[a-z0-9-]+\.)?muse\.ai\//i.test(String(t.url || '')));
              if (hasNativeMuseTab && connections.get(cid) === conn) {
                close(cid);
              }
            } catch (_) {}
          })();
        };

        const cleanupStreams = () => {
          conn.streamHandlers.delete(subStreamId);
          conn.streamHandlers.delete(postStreamId);
          if (resubStreamId !== null) conn.streamHandlers.delete(resubStreamId);
          if (activeSubStream !== null && conn.connected) {
            conn.sendEnvelope(buildResetEnvelope(activeSubStream, 1, 'consumer closed')).catch(() => {});
          }
          releaseIfTabOpen();
        };

        const finishOk = replyStr => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanupStreams();
          resolve({
            ok: true,
            text: String(replyStr || '').trim(),
            accountId: cid,
            sessionId: sessionId || undefined,
            via: 'noise_tunnel'
          });
        };

        const finishErr = err => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanupStreams();
          reject(err instanceof Error ? err : Error(String(err || 'Noise 隧道调用失败')));
        };

        const timer = setTimeout(() => {
          if (finalText || replyDeltas.length) {
            finishOk(finalText || replyDeltas.join(''));
          } else {
            finishErr(Error(`Muse Noise 隧道回复超时 (${timeoutMs}ms)`));
          }
        }, timeoutMs);

        const extractEventText = val => {
          if (typeof val === 'string') return val.trim();
          if (Array.isArray(val)) {
            return val.map(item => extractEventText(item)).filter(Boolean).join('').trim();
          }
          if (val && typeof val === 'object') {
            return extractEventText(val.display_text ?? val.text ?? val.transcript ?? val.content ?? val.value ?? '');
          }
          return '';
        };

        const processSubChunk = chunkBytes => {
          if (!chunkBytes || !chunkBytes.length) return;
          subTextBuf += td.decode(chunkBytes, { stream: true });
          let idx;
          while ((idx = subTextBuf.indexOf('\n')) >= 0) {
            const line = subTextBuf.slice(0, idx).trim();
            subTextBuf = subTextBuf.slice(idx + 1);
            if (!line) continue;
            let ev;
            try { ev = JSON.parse(line); } catch (_) { continue; }
            const evName = String(ev?.event || ev?.type || '');
            const payload = ev?.payload && typeof ev.payload === 'object' ? ev.payload : {};
            if (sessionId) {
              const evSessionId = String(ev?.session_id || payload?.session_id || '').trim();
              if (evSessionId && evSessionId !== sessionId) continue;
            }

            if (evName === 'delta.text_append') {
              const delta = typeof payload.text === 'string' ? payload.text : extractEventText(payload.text);
              if (delta) {
                replyDeltas.push(delta);
                try { onChunk?.(replyDeltas.join(''), delta); } catch (_) {}
              }
            } else if (evName === 'delta.message_done' || evName === 'message.assistant') {
              if (evName === 'message.assistant' && payload.display_text_ready === false) continue;
              const cand = extractEventText(payload.display_text)
                || extractEventText(payload.transcript)
                || extractEventText(payload.content)
                || replyDeltas.join('').trim();
              if (cand) {
                finalText = cand;
                finishOk(finalText);
                return;
              }
            } else if (evName === 'task.status') {
              const st = String(payload.status || '');
              if ((st === 'completed' || st === 'failed' || st === 'errored' || st === 'cancelled' || st === 'canceled') && (finalText || replyDeltas.length)) {
                finishOk(finalText || replyDeltas.join(''));
                return;
              }
            }
          }
        };

        const attachSubHandler = sid => {
          conn.streamHandlers.set(sid, {
            onFrame(fr) {
              if (fr.kind === 'response') {
                if (fr.status >= 200 && fr.status < 300) {
                  activeSubStream = sid;
                  subTextBuf = '';
                  if (fr.body && fr.body.length) processSubChunk(fr.body);
                }
              } else if (fr.kind === 'body_chunk' && sid === activeSubStream) {
                if (fr.body && fr.body.length) processSubChunk(fr.body);
              } else if (fr.kind === 'reset' && sid === activeSubStream) {
                if (finalText || replyDeltas.length) finishOk(finalText || replyDeltas.join(''));
              }
            },
            onError: finishErr
          });
        };

        let postStatus = 0;
        let postDone = false;
        let postAcked = false;
        let resubscribed = false;

        conn.streamHandlers.set(postStreamId, {
          onFrame(fr) {
            if (fr.kind === 'response') {
              postStatus = fr.status;
              if (fr.endBody) postDone = true;
            } else if (fr.kind === 'body_chunk' && fr.endBody) {
              postDone = true;
            } else if (fr.kind === 'reset') {
              finishErr(Error(`POST /chat/stream 被重置: ${fr.reason || fr.code}`));
              return;
            }
            if (postDone) {
              if (postStatus && (postStatus < 200 || postStatus >= 300)) {
                const httpErr = Error(`POST /chat/stream 返回 HTTP ${postStatus}`);
                httpErr.httpStatus = postStatus;
                finishErr(httpErr);
                return;
              }
              if (!postAcked) {
                postAcked = true;
                try { onAck?.({ status: postStatus || 200, accountId: cid, sessionId: sessionId || undefined }); } catch (_) {}
              }
              if (activeSubStream === null && !resubscribed) {
                resubscribed = true;
                resubStreamId = conn.nextStreamId++;
                attachSubHandler(resubStreamId);
                sendHttpEnvelope(conn, resubStreamId, 'POST', '/chat/subscribe', makeSubHeaders(), subPayload).catch(finishErr);
              }
            }
          },
          onError: finishErr
        });

        attachSubHandler(subStreamId);

        (async () => {
          try {
            // 1) Open subscription stream first (main chat returns 200; brand-new side chat returns 404 and re-subscribes after /chat/stream)
            await sendHttpEnvelope(conn, subStreamId, 'POST', '/chat/subscribe', makeSubHeaders(), subPayload);

            // 2) Send user message via POST /chat/stream
            const chatReqObj = {
              message: text,
              output_modality: 'text',
              device_id: `huohu-${cid.replace(/[^a-zA-Z0-9_-]/g, '').slice(-12) || 'node'}`
            };
            if (sessionId) chatReqObj.session_id = sessionId;
            if (Array.isArray(opts.items) && opts.items.length) chatReqObj.items = opts.items;

            const chatBody = te.encode(JSON.stringify(chatReqObj));
            const chatHeaders = [
              ['Content-Type', 'application/json'],
              ['x-request-id', randomUuid()],
              ['x-app-id', 'musegadget']
            ];
            await sendHttpEnvelope(conn, postStreamId, 'POST', '/chat/stream', chatHeaders, chatBody);
          } catch (err) {
            finishErr(err);
          }
        })();
      });
    }

    async function sendMessage(opts = {}) {
      try {
        return await sendMessageOnce(opts);
      } catch (err) {
        const status = Number(err?.httpStatus || 0);
        if (status === 502 || status === 503) {
          const cid = String(opts.accountId || '').trim();
          const token = String(opts.token || '').trim();
          const cachedCred = credCache.get(cid);
          log('warn', `容器 ${cid} /chat/stream 返回 HTTP ${status}，触发后台静默唤醒并重连 Noise 隧道`);
          close(cid);
          try { await wakeVm(cachedCred?.vmId || '', token, cid); } catch (_) {}
          await resolveCredentials(cid, token, true);
          return await sendMessageOnce(opts);
        }
        throw err;
      }
    }

    return {
      connect,
      sendMessage,
      getStatus,
      close,
      closeAll,
      resolveCredentials,
      wakeVm,
      ping,
      startKeepalive,
      stopKeepalive
    };
  }

  const exportsObj = {
    PROTOCOL_NAME,
    NOISE_HOST,
    NOISE_PATH,
    MAX_CHUNK_PAYLOAD,
    x25519,
    x25519Base,
    generateX25519Keypair,
    sha256,
    hmacSha256,
    hkdf2,
    CipherState,
    NoiseXXInitiator,
    NoiseXXResponder,
    encodeVarint,
    decodeVarint,
    pbParse,
    encodeNoiseFrames,
    FrameReassembler,
    buildHttpRequestEnvelope,
    buildBodyChunkEnvelope,
    buildResetEnvelope,
    decodeServiceResponseFrame,
    parseGatewayInitHtml,
    createMuseNoiseClient
  };

  root.BAMMuseNoiseClient = exportsObj;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
})(typeof globalThis === 'object' ? globalThis : this);
