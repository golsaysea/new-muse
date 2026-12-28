/* Gemini API Key 池（生成词优化、文字配音用）。
 * Key 加密保存（BAMVault），控制台只拿到遮挡后的样子；完整 Key 只在后台发请求时解密，不写进日志。
 * 导入：旧软件导出的账号文件（rh-runner-accounts，取 gemini.keys），或者每行一个 Key（前面可以写名称）。
 * 检测：用 Key 读一次模型信息（不消耗额度）；被限流或 503 的 Key 冷却后再用，轮流使用。 */
(root => {
  'use strict';
  const STORE = 'bam_gemini';
  const API = 'https://generativelanguage.googleapis.com/v1beta';
  const MODEL = 'gemini-3.5-flash-lite';
  const MODELS = [
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemma-4-31b-it'
  ]; // 8 个免费模型轮换尝试（含 Gemini 4 Hydrogen 高优与 Gemma 4 31B 超高配额兜底）
  const KEY_RE = /\b(AIza[0-9A-Za-z_-]{30,45}|AQ\.[0-9A-Za-z_-]{20,120})\b/g;
  const maskOf = k => (k ? k.slice(0, 6) + '…' + k.slice(-4) : '');

  function createGemini(api, opts = {}) {
    let data = { keys: {}, model: MODEL, rrSeq: 0 };
    const loaded = api.storage.local.get(STORE).then(x => {
      if (x && x[STORE] && x[STORE].keys) {
        data = Object.assign({ rrSeq: 0 }, x[STORE], { model: MODEL });
      }
    }).catch(() => {});
    const save = () => api.storage.local.set({ [STORE]: data }).catch(() => {});
    const V = root.BAMVault || { ready: Promise.resolve(), enc: async v => v || '', dec: async v => v || '', isSealed: () => false, onRekey() {}, isLocked: () => false };
    // 主密码开启 / 更换时，跟着重新加密
    V.onRekey(async t => { await loaded; for (const r of Object.values(data.keys)) if (r.key) r.key = await t(r.key); await save(); });
    const vaultKeyMap = new Map();
    let vaultHooks = { isConfigured: () => false, isUnlocked: () => false, onMutate: null };
    let disconnected = false, testingBatch = false;
    const canReadKeyRecord = (id, r) => vaultKeyMap.has(id) || (!!r?.key && !V.isLocked());
    const isKeyLocked = (id, r) => !canReadKeyRecord(id, r) && (V.isLocked() || Boolean(r?.inVault) || (vaultHooks.isConfigured() && !vaultHooks.isUnlocked()));
    const hasReadableKeys = () => Object.entries(data.keys).some(([id, r]) => r && canReadKeyRecord(id, r));
    const isVaultLocked = () => V.isLocked() || (Object.keys(data.keys).length > 0 && !hasReadableKeys() && vaultHooks.isConfigured() && !vaultHooks.isUnlocked());
    const readKey = async (id, r) => {
      if (vaultKeyMap.has(id)) return vaultKeyMap.get(id);
      await V.ready;
      if (r?.key && !V.isLocked()) {
        const plain = await V.dec(r.key);
        if (plain) {
          vaultKeyMap.set(id, plain);
          return plain;
        }
      }
      if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
      if (r?.inVault) {
        if (!vaultHooks.isUnlocked()) throw Error('密码库已锁定且该 Gemini Key 尚未同步到本地缓存：请先在控制台解锁密码库一次完成同步');
        throw Error('密码库中未找到对应的 Gemini API Key');
      }
      return V.dec(r?.key);
    };
    const currentVaultItems = async () => {
      const out = [];
      for (const [id, r] of Object.entries(data.keys)) {
        const raw = vaultKeyMap.get(id) || (r?.key && !V.isLocked() ? await V.dec(r.key).catch(() => '') : '');
        if (raw) out.push({ id, label: r.label || '', key: raw, enabled: r.enabled !== false });
      }
      return out;
    };
    let notifyTimer = null, recheckTimer = null, rechecking = false;
    const checkingIds = new Set();
    const notify = () => {
      clearTimeout(notifyTimer);
      notifyTimer = setTimeout(() => api.runtime.sendMessage({ event: 'bam.gemini.changed' }).catch(() => {}), 150);
      notifyTimer?.unref?.();
    };
    const uid = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const isPermanentBad = r => !!(r && r.state === 'bad' && (r.permanentBad === true || (r.permanentBad === undefined && /无效|过期/.test(r.note || ''))));

    // 只认结构化的错误码，不把 Google 返回的原文（可能带输入内容）显示出来
    function extractRetrySeconds(body, retryAfter) {
      const h = Number(retryAfter);
      if (isFinite(h) && h > 0) return h;
      const details = Array.isArray(body?.error?.details) ? body.error.details : [];
      for (const d of details) {
        if (d && typeof d.retryDelay === 'string') {
          const m = d.retryDelay.match(/^(\d+(?:\.\d+)?)s$/i);
          if (m && Number(m[1]) > 0) return Math.ceil(Number(m[1]));
        }
      }
      return 0;
    }
    function failure(status, body, retryAfter) {
      const reasons = (Array.isArray(body?.error?.details) ? body.error.details : []).map(d => d && d.reason).filter(Boolean);
      if (status === 401 || reasons.some(r => /API_KEY_(INVALID|EXPIRED)/.test(r)) || (status === 400 && /API key/i.test(body?.error?.message || ''))) {
        return { state: 'bad', note: 'Key 无效或已过期', permanent: true };
      }
      if (status === 403) return { state: 'error', note: '没有权限（项目、API 限制或当前地区受限），稍后自动重检', wait: 120000 };
      if (status === 429) { const s = extractRetrySeconds(body, retryAfter); return { state: 'cooldown', note: '限流或额度不足，冷却后自动恢复', wait: (s > 0 ? s : 60) * 1000 }; }
      if (status === 503 || status === 500 || status === 502 || status === 504 || status === 408) return { state: 'cooldown', note: `Google 模型繁忙（${status}），稍后自动恢复`, wait: 20000, transient: true };
      if (status === 404) return { state: 'error', note: '接口或模型暂时不可用（404），稍后自动重检', wait: 60000 };
      return { state: 'error', note: `Google 暂时出错（${status}），稍后自动重检`, wait: 60000 };
    }
    async function check(id, checkOpts = {}) {
      await loaded;
      await V.ready;
      const r = data.keys[id];
      if (!r || checkingIds.has(id)) return;
      if (isKeyLocked(id, r)) return;
      checkingIds.add(id);
      const prevState = r.state, prevNote = r.note || '';
      if (!checkOpts.silent) {
        Object.assign(r, { state: 'checking', note: '' });
        notify();
      }
      try {
        const key = await readKey(id, r);
        const reqInit = { headers: { 'x-goog-api-key': key }, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(20000) };
        let res = await fetch(`${API}/models?pageSize=5`, reqInit);
        if (res.status === 404) {
          res = await fetch(`${API}/models/${encodeURIComponent(data.model)}`, reqInit);
        }
        if (res.ok) {
          Object.assign(r, { state: 'ok', note: '', checkedAt: Date.now(), retryAt: 0, permanentBad: false });
        } else {
          const f = failure(res.status, await res.json().catch(() => ({})), res.headers?.get?.('retry-after'));
          const streak = (r.failStreak || 0) + 1;
          const wait = f.permanent ? 0 : (f.wait || Math.min(300000, 30000 * Math.pow(2, Math.min(3, streak - 1))));
          Object.assign(r, { state: f.state, note: f.note, permanentBad: !!f.permanent, failStreak: streak, checkedAt: Date.now(), retryAt: wait ? Date.now() + wait : 0 });
        }
      } catch (e) {
        const streak = (r.failStreak || 0) + 1;
        const wait = Math.min(180000, 30000 * Math.min(6, streak));
        Object.assign(r, {
          state: 'error',
          note: /timeout|abort/i.test(String(e && e.name || e)) ? '连接超时，稍后自动重检' : '连不上 Google，稍后自动重检',
          permanentBad: false,
          failStreak: streak,
          checkedAt: Date.now(),
          retryAt: Date.now() + wait
        });
      } finally {
        checkingIds.delete(id);
      }
      await save();
      if (!checkOpts.silent || r.state !== prevState || (r.note || '') !== prevNote) notify();
    }
    async function recheckDueKeys() {
      if (rechecking) return 0;
      rechecking = true;
      let checked = 0;
      try {
        await loaded;
        await V.ready;
        if (isVaultLocked()) return 0;
        const now = Date.now();
        const due = [];
        for (const [id, r] of Object.entries(data.keys)) {
          if (!r || !r.enabled || checkingIds.has(id) || isPermanentBad(r) || isKeyLocked(id, r)) continue;
          if (r.state === 'cooldown' || r.state === 'error' || r.state === 'bad') {
            const nextAt = r.retryAt || ((r.checkedAt || 0) + 45000);
            if (now >= nextAt) due.push(id);
          } else if (r.state === 'unchecked' && due.length < 2) {
            due.push(id);
          }
        }
        for (const id of due.slice(0, 8)) {
          if (disconnected || isVaultLocked()) break;
          await check(id, { silent: true });
          checked++;
        }
      } finally {
        rechecking = false;
      }
      return checked;
    }
    function connect() {
      disconnected = false;
      if (recheckTimer) return;
      const every = Math.max(5000, Number(opts.recheckMs) || 30000);
      recheckTimer = setInterval(() => { recheckDueKeys().catch(() => {}); }, every);
      recheckTimer?.unref?.();
    }
    function disconnect() {
      disconnected = true;
      clearInterval(recheckTimer);
      recheckTimer = null;
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    if (opts.autoRecheck !== false) connect();
    // 解析导入内容：账号文件（JSON）或每行一个 Key
    function parse(text) {
      const out = [];
      const t = String(text || '').replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim();
      if (/^[\[{]/.test(t)) {
        try {
          const j = JSON.parse(t);
          const list = Array.isArray(j) ? j : Array.isArray(j?.gemini?.keys) ? j.gemini.keys : Array.isArray(j?.keys) ? j.keys : [];
          for (const x of list) {
            const raw = String(x?.apiKey || x?.key || x || '').replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim();
            const m = raw.match(KEY_RE);
            if (m && m[0]) out.push({ label: String(x?.label || '').replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').slice(0, 40), key: m[0], enabled: x?.enabled !== false });
          }
          return out;
        } catch (_) { /* 不是 JSON，就按文字找 Key */ }
      }
      for (const line of t.split(/\r?\n/)) {
        const keys = line.match(KEY_RE); if (!keys) continue;
        const label = line.replace(KEY_RE, '').replace(/[,\t;|:：，]+/g, ' ').trim().slice(0, 40);
        keys.forEach(k => out.push({ label: keys.length > 1 ? '' : label, key: k, enabled: true }));
      }
      return out;
    }

    async function dispatch(msg) {
      await loaded;
      switch (msg.op) {
        case 'state': {
          const keys = {};
          for (const [id, r] of Object.entries(data.keys)) { const { key, ...rest } = r; keys[id] = rest; }
          return { keys, model: data.model || MODEL, models: MODELS };
        }
        case 'setModel': return { model: MODEL }; // 固定模型，不再可选
        case 'tts': return speak(msg);
        case 'import': {
          await V.ready;
          if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
          const list = parse(msg.text);
          if (!list.length) throw Error('没有找到 Gemini API Key');
          const have = new Map();
          for (const [id, r] of Object.entries(data.keys)) {
            const rk = await readKey(id, r).catch(() => '');
            if (rk) have.set(rk, id);
          }
          const useVault = vaultHooks.isConfigured() && vaultHooks.isUnlocked();
          let added = 0, dup = 0; const ids = [];
          let n = Object.keys(data.keys).length;
          for (const x of list) {
            if (have.has(x.key)) { dup++; continue; }
            const id = uid(); n++;
            vaultKeyMap.set(id, x.key);
            data.keys[id] = {
              label: x.label || `Google ${n}`,
              key: await V.enc(x.key),
              inVault: false,
              vaultSynced: useVault,
              mask: maskOf(x.key),
              enabled: x.enabled,
              state: 'unchecked',
              note: '',
              addedAt: Date.now()
            };
            have.set(x.key, id); ids.push(id); added++;
          }
          await save();
          if (useVault && added > 0) await vaultHooks.onMutate?.(await currentVaultItems());
          notify();
          return { added, dup, ids };
        }
        case 'export': { // 账号配置备份
          await V.ready;
          if (isVaultLocked()) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
          const out = [];
          for (const [id, r] of Object.entries(data.keys)) out.push({ label: r.label, key: await readKey(id, r), enabled: r.enabled !== false });
          return out;
        }
        case 'importList': {
          await V.ready;
          if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
          const have = new Set();
          for (const [id, r] of Object.entries(data.keys)) {
            const rk = await readKey(id, r).catch(() => '');
            if (rk) have.add(rk);
          }
          const useVault = vaultHooks.isConfigured() && vaultHooks.isUnlocked();
          let added = 0, dup = 0, n = Object.keys(data.keys).length;
          for (const x of msg.list || []) {
            const k = String(x && x.key || '').replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim(); if (!k) continue;
            if (have.has(k)) { dup++; continue; }
            const id = uid();
            n++;
            vaultKeyMap.set(id, k);
            data.keys[id] = {
              label: String(x.label || `Google ${n}`).replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').slice(0, 40),
              key: await V.enc(k),
              inVault: false,
              vaultSynced: useVault,
              mask: maskOf(k),
              enabled: x.enabled !== false,
              state: 'unchecked',
              note: '',
              addedAt: Date.now()
            };
            have.add(k); added++;
          }
          await save();
          if (useVault && added > 0) await vaultHooks.onMutate?.(await currentVaultItems());
          notify(); return { added, dup };
        }
        case 'test': {
          await V.ready;
          if (isVaultLocked()) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
          if (testingBatch) return true;
          const ids = (msg.ids && msg.ids.length ? msg.ids : Object.keys(data.keys)).filter(id => data.keys[id] && !isKeyLocked(id, data.keys[id]));
          testingBatch = true;
          (async () => {
            try {
              for (const id of ids) {
                if (disconnected || isVaultLocked() || !data.keys[id]) break;
                await check(id);
                await new Promise(r => setTimeout(r, 400));
              }
            } finally {
              testingBatch = false;
            }
          })().catch(() => {});
          return true;
        }
        case 'toggle': {
          await V.ready;
          if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
          const r = data.keys[msg.id];
          if (r) {
            r.enabled = !!msg.enabled;
            await save();
            if (vaultHooks.isUnlocked()) await vaultHooks.onMutate?.(await currentVaultItems());
            notify();
          }
          return true;
        }
        case 'rename': {
          await V.ready;
          if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
          const r = data.keys[msg.id];
          if (r) {
            r.label = String(msg.label || '').trim().slice(0, 40) || r.label;
            await save();
            if (vaultHooks.isUnlocked()) await vaultHooks.onMutate?.(await currentVaultItems());
            notify();
          }
          return true;
        }
        case 'remove': {
          await V.ready;
          if (V.isLocked()) throw Error('已锁定：请先在控制台输入主密码');
          for (const id of msg.ids || []) {
            delete data.keys[id];
            vaultKeyMap.delete(id);
          }
          await save();
          if (vaultHooks.isUnlocked()) await vaultHooks.onMutate?.(await currentVaultItems());
          notify();
          return true;
        }
        default: throw Error('未知操作：' + msg.op);
      }
    }
    function poolSummary() {
      const now = Date.now();
      const entries = Object.entries(data.keys);
      const enabled = entries.filter(([, r]) => r && r.enabled && !isPermanentBad(r));
      const ready = enabled.filter(([, r]) => r.state !== 'bad' && !(r.retryAt > now));
      const cooling = enabled.filter(([, r]) => r.state !== 'bad' && (r.retryAt > now));
      const bad = entries.filter(([, r]) => r && r.state === 'bad');
      const coolingTimes = cooling.map(([, r]) => r.retryAt).filter(t => t > now);
      const minRetryAt = coolingTimes.length ? Math.min(...coolingTimes) : 0;
      return {
        totalKeys: entries.length,
        enabledKeys: enabled.length,
        readyKeys: ready.length,
        coolingKeys: cooling.length,
        badKeys: bad.length,
        minRetryAt
      };
    }

    // 给生成词优化 / 配音用：严格按单调序号轮询挑选可用 Key（冷却中的跳过；冷却或网络恢复后自动重检归队）
    async function pick(opts = {}) {
      await loaded;
      await V.ready;
      const now = Date.now();
      const exclude = new Set(opts.exclude || []);
      const entries = Object.entries(data.keys);
      const allEnabled = entries.filter(([, r]) => r && r.enabled && !isPermanentBad(r));
      if (!allEnabled.length) throw Error('没有可用的 Gemini Key，请先在账号池 → Gemini 中添加并启用 Key');
      const byRoundRobin = (a, b) =>
        ((a[1].quotaStreak || 0) - (b[1].quotaStreak || 0)) ||
        ((a[1].useSeq || 0) - (b[1].useSeq || 0)) ||
        ((a[1].addedAt || 0) - (b[1].addedAt || 0));
      const readyPool = allEnabled.filter(([, r]) => {
        if (r.state === 'bad') return false;
        if (r.retryAt && r.retryAt > now) return false;
        if (opts.model && r.modelRetryAt?.[opts.model] && r.modelRetryAt[opts.model] > now) return false;
        return true;
      });
      let list = readyPool.filter(([id]) => !exclude.has(id)).toSorted(byRoundRobin);
      if (!list.length) list = readyPool.toSorted(byRoundRobin);
      if (!list.length) {
        if (opts.allowCooling === true) {
          const byRecovery = (a, b) => ((a[1].retryAt || 0) - (b[1].retryAt || 0)) || byRoundRobin(a, b);
          list = allEnabled.filter(([id]) => !exclude.has(id)).toSorted(byRecovery);
          if (!list.length) list = allEnabled.toSorted(byRecovery);
        } else {
          const coolingTimes = allEnabled.map(([, r]) => Math.max(0, (r.retryAt || (now + 60000)) - now));
          const minWaitMs = Math.max(1000, coolingTimes.length ? Math.min(...coolingTimes) : 60000);
          const err = Error(`所有 Gemini Key 均处于限流冷却中（最快 ${Math.ceil(minWaitMs / 1000)} 秒后恢复）`);
          err.code = 'GEMINI_ALL_COOLING';
          err.retryAfterMs = minWaitMs;
          throw err;
        }
      }
      const readableList = list.filter(([id, r]) => canReadKeyRecord(id, r));
      const [id, r] = readableList.length ? readableList[0] : list[0];
      if (isKeyLocked(id, r)) throw Error('密码库已锁定且本地尚未缓存 Gemini Key：请先在控制台解锁密码库一次完成同步');
      const rawKey = await readKey(id, r);
      data.rrSeq = (Number(data.rrSeq) || 0) + 1;
      r.useSeq = data.rrSeq;
      r.lastUsedAt = now;
      save();
      return { id, key: rawKey, model: opts.model || MODEL, models: MODELS, count: allEnabled.length };
    }
    async function reportFailure(id, status, retryAfter, model, body) {
      await loaded; const r = data.keys[id]; if (!r) return;
      const now = Date.now();
      if (status === 429) {
        r.quotaStreak = (r.quotaStreak || 0) + 1;
        const steppedMs = r.quotaStreak === 1 ? 60000 : r.quotaStreak === 2 ? 180000 : 600000;
        const s = extractRetrySeconds(body, retryAfter);
        const wait = s > 0 ? s * 1000 : steppedMs;
        if (model) {
          r.modelRetryAt = r.modelRetryAt || {};
          r.modelRetryAt[model] = now + wait;
        }
        r.state = 'cooldown';
        r.note = `限流或额度不足（连续 ${r.quotaStreak} 次），冷却 ${Math.round(wait / 1000)} 秒后自动恢复`;
        r.retryAt = now + wait;
        r.failStreak = (r.failStreak || 0) + 1;
      } else {
        const f = failure(status, body || {}, retryAfter);
        const streak = (r.failStreak || 0) + 1;
        const wait = f.permanent ? 0 : (f.wait || Math.min(300000, 30000 * Math.pow(2, Math.min(3, streak - 1))));
        if (model && (status === 503 || status === 504 || status === 408)) {
          r.modelRetryAt = r.modelRetryAt || {};
          r.modelRetryAt[model] = now + (wait || 20000);
          r.note = `${f.note}（${model}）`;
        } else {
          Object.assign(r, { state: f.state, note: f.note, permanentBad: !!f.permanent, failStreak: streak, retryAt: wait ? now + wait : 0 });
        }
      }
      await save(); notify();
    }
    async function reportSuccess(id) {
      await loaded; const r = data.keys[id]; if (!r) return;
      r.quotaStreak = 0;
      r.failStreak = 0;
      r.retryAt = 0;
      r.modelRetryAt = {};
      if (r.state !== 'ok' || r.note) {
        Object.assign(r, { state: 'ok', note: '', permanentBad: false, checkedAt: Date.now() });
      }
      await save(); notify();
    }
    // ---- 文字配音（固定 gemini-3.8-flash-tts，Interactions 接口，24kHz WAV，双声道，支持超长文案自动分段与多段音频无损拼接） ----
    const TTS_MAX_CHARS = 50000;
    const TTS_MAX_STYLE_CHARS = 2500;
    const TTS_CHUNK_TARGET_CHARS = 650;

    function extractPcm16Stereo(bytes, mimeHint = '') {
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const tag = o => String.fromCharCode(...bytes.subarray(o, o + 4));
      if (bytes.length >= 44 && tag(0) === 'RIFF' && tag(8) === 'WAVE') {
        let fmt = null, pcm = null;
        for (let o = 12; o + 8 <= bytes.length;) {
          const id = tag(o);
          const rawSize = v.getUint32(o + 4, true);
          const avail = bytes.length - (o + 8);
          if (id === 'fmt ') {
            if (rawSize > avail || rawSize < 16) throw Error('音频格式头不完整');
            fmt = [o + 8, rawSize];
            o += 8 + rawSize + (rawSize % 2);
            continue;
          }
          if (id === 'data') {
            // Google 流式 WAV 有时在 data chunk size 写入 0xFFFFFFFF / 0x7FFFFFFF 或略大于实际字节数，按实际可用字节截断对齐
            const actualLen = rawSize > avail ? avail : rawSize;
            pcm = bytes.subarray(o + 8, o + 8 + actualLen);
            if (rawSize > avail) break;
            o += 8 + rawSize + (rawSize % 2);
            continue;
          }
          if (rawSize > avail) break;
          o += 8 + rawSize + (rawSize % 2);
        }
        if (!fmt || !pcm || v.getUint16(fmt[0], true) !== 1 || v.getUint16(fmt[0] + 14, true) !== 16) {
          throw Error('只支持 16 位 PCM 音频');
        }
        const ch = v.getUint16(fmt[0] + 2, true);
        const rate = v.getUint32(fmt[0] + 4, true);
        if ((ch !== 1 && ch !== 2) || !rate) throw Error('音频声道无效');
        const frameBytes = ch * 2;
        const alignedLen = pcm.length - (pcm.length % frameBytes);
        if (alignedLen <= 0) throw Error('Google 没有返回有效音频');
        if (ch === 2) {
          const copy = new Uint8Array(alignedLen);
          copy.set(pcm.subarray(0, alignedLen));
          return { pcmStereo: copy, rate };
        }
        const stereoPcm = new Uint8Array(alignedLen * 2);
        const src = new DataView(pcm.buffer, pcm.byteOffset, alignedLen);
        const dst = new DataView(stereoPcm.buffer);
        for (let i = 0; i < alignedLen; i += 2) {
          const s = src.getInt16(i, true);
          dst.setInt16(i * 2, s, true);
          dst.setInt16(i * 2 + 2, s, true);
        }
        return { pcmStereo: stereoPcm, rate };
      }
      if (/audio\/(?:l16|pcm)/i.test(String(mimeHint || '')) && bytes.length >= 2) {
        const rateMatch = String(mimeHint).match(/rate\s*=\s*(\d+)/i);
        const rate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
        const alignedLen = bytes.length - (bytes.length % 2);
        if (alignedLen <= 0) throw Error('Google 没有返回有效音频');
        const stereoPcm = new Uint8Array(alignedLen * 2);
        const src = new DataView(bytes.buffer, bytes.byteOffset, alignedLen);
        const dst = new DataView(stereoPcm.buffer);
        for (let i = 0; i < alignedLen; i += 2) {
          const s = src.getInt16(i, true);
          dst.setInt16(i * 2, s, true);
          dst.setInt16(i * 2 + 2, s, true);
        }
        return { pcmStereo: stereoPcm, rate };
      }
      throw Error('Google 返回的不是有效的 WAV 音频');
    }

    function applyEdgeDeClick(pcmStereo, rate, fadeIn, fadeOut) {
      if ((!fadeIn && !fadeOut) || pcmStereo.length < 16) return pcmStereo;
      const totalFrames = Math.floor(pcmStereo.length / 4);
      const fadeFrames = Math.min(Math.floor(totalFrames / 4), Math.max(8, Math.round((rate || 24000) * 0.004)));
      if (fadeFrames <= 0) return pcmStereo;
      const dv = new DataView(pcmStereo.buffer, pcmStereo.byteOffset, pcmStereo.byteLength);
      if (fadeIn) {
        for (let f = 0; f < fadeFrames; f++) {
          const gain = f / fadeFrames;
          const off = f * 4;
          dv.setInt16(off, Math.round(dv.getInt16(off, true) * gain), true);
          dv.setInt16(off + 2, Math.round(dv.getInt16(off + 2, true) * gain), true);
        }
      }
      if (fadeOut) {
        for (let f = 0; f < fadeFrames; f++) {
          const gain = f / fadeFrames;
          const off = (totalFrames - 1 - f) * 4;
          dv.setInt16(off, Math.round(dv.getInt16(off, true) * gain), true);
          dv.setInt16(off + 2, Math.round(dv.getInt16(off + 2, true) * gain), true);
        }
      }
      return pcmStereo;
    }

    function buildStereoWav(pcmChunks, rate = 24000) {
      let totalPcm = 0;
      for (const c of pcmChunks) totalPcm += c.length;
      const out = new Uint8Array(44 + totalPcm);
      const w = new DataView(out.buffer);
      const put = (o, t) => { for (let i = 0; i < 4; i++) out[o + i] = t.charCodeAt(i); };
      put(0, 'RIFF');
      w.setUint32(4, 36 + totalPcm, true);
      put(8, 'WAVE');
      put(12, 'fmt ');
      w.setUint32(16, 16, true);
      w.setUint16(20, 1, true);
      w.setUint16(22, 2, true);
      w.setUint32(24, rate, true);
      w.setUint32(28, rate * 4, true);
      w.setUint16(32, 4, true);
      w.setUint16(34, 16, true);
      put(36, 'data');
      w.setUint32(40, totalPcm, true);
      let offset = 44;
      for (const c of pcmChunks) {
        out.set(c, offset);
        offset += c.length;
      }
      return out;
    }

    function splitOverlongPiece(piece, maxChars) {
      const out = [];
      let rem = String(piece || '').trim();
      while (rem.length > maxChars) {
        // Prefer clause punctuation first, then whitespace word boundary, then codepoint-safe cut
        let cut = -1;
        const windowStr = rem.slice(0, maxChars + 1);
        const clauseRe = /[,，、:：;；—–]+\s*/g;
        let m;
        while ((m = clauseRe.exec(windowStr)) !== null) {
          const pos = m.index + m[0].length;
          if (pos >= Math.floor(maxChars * 0.35) && pos <= maxChars) cut = pos;
        }
        if (cut <= 0) {
          const lastSpace = windowStr.lastIndexOf(' ');
          if (lastSpace >= Math.floor(maxChars * 0.35)) cut = lastSpace + 1;
        }
        if (cut <= 0) {
          cut = maxChars;
          const code = rem.charCodeAt(cut - 1);
          if (code >= 0xD800 && code <= 0xDBFF && cut < rem.length) cut++;
        }
        const head = rem.slice(0, cut).trim();
        if (head) out.push(head);
        rem = rem.slice(cut).trim();
      }
      if (rem) out.push(rem);
      return out;
    }

    function splitTtsTextIntoChunks(rawText, maxChars = TTS_CHUNK_TARGET_CHARS) {
      const cleanText = String(rawText || '').replace(/\r\n?/g, '\n').trim();
      if (!cleanText) return [];
      if (cleanText.length <= maxChars) return [{ text: cleanText, pauseMs: 0 }];

      const paragraphs = cleanText.split(/\n+/).map(p => p.trim()).filter(Boolean);
      const units = [];
      const sentRe = /[^.!?。！？；;\n]+(?:[.!?。！？；;…]+["'”’）)\]]*\s*|$)/g;
      for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
        const para = paragraphs[pIdx];
        const isLastPara = pIdx === paragraphs.length - 1;
        if (para.length <= maxChars) {
          units.push({ text: para, paraEnd: !isLastPara });
          continue;
        }
        const sents = (para.match(sentRe) || [para]).map(s => s.trim()).filter(Boolean);
        for (let sIdx = 0; sIdx < sents.length; sIdx++) {
          const sent = sents[sIdx];
          const isParaEnd = !isLastPara && sIdx === sents.length - 1;
          if (sent.length <= maxChars) {
            units.push({ text: sent, paraEnd: isParaEnd });
          } else {
            const sub = splitOverlongPiece(sent, maxChars);
            for (let k = 0; k < sub.length; k++) {
              units.push({ text: sub[k], paraEnd: isParaEnd && k === sub.length - 1 });
            }
          }
        }
      }

      const chunks = [];
      let curText = '';
      let curParaEnd = false;
      for (const u of units) {
        if (!curText) {
          curText = u.text;
          curParaEnd = u.paraEnd;
          continue;
        }
        const sep = curParaEnd ? '\n' : ' ';
        if (curText.length + sep.length + u.text.length <= maxChars) {
          curText += sep + u.text;
          curParaEnd = u.paraEnd;
        } else {
          chunks.push({ text: curText, pauseMs: curParaEnd ? 65 : 25 });
          curText = u.text;
          curParaEnd = u.paraEnd;
        }
      }
      if (curText) chunks.push({ text: curText, pauseMs: 0 });
      return chunks;
    }

    function decodeBase64AudioBytes(b64Raw) {
      const b64 = String(b64Raw || '').replace(/\s+/g, '');
      if (!b64 || b64.length > 120000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
        throw Error('Google 没有返回有效音频');
      }
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    }

    async function speak(msg) {
      const TTS = root.BAMTts;
      if (!TTS || !Array.isArray(TTS.LANGUAGES) || !Array.isArray(TTS.VOICES)) throw Error('配音音色配置未加载');
      const text = String(msg.text || ''), style = String(msg.style || '');
      const lang = TTS.LANGUAGES.find(l => l.id === msg.language), voice = TTS.VOICES.find(x => x[0] === msg.voice);
      if (!text.trim() || text.length > TTS_MAX_CHARS) throw Error(`请填写配音文字，最多 ${TTS_MAX_CHARS} 字`);
      if (!lang || !voice) throw Error('请选择语言和音色');
      if (style.length > TTS_MAX_STYLE_CHARS) throw Error(`风格最多 ${TTS_MAX_STYLE_CHARS} 字`);

      const targetChunkChars = Math.max(120, Math.min(2000, Number(msg.chunkChars) || TTS_CHUNK_TARGET_CHARS));
      const chunks = splitTtsTextIntoChunks(text, targetChunkChars);
      if (!chunks.length) throw Error(`请填写配音文字，最多 ${TTS_MAX_CHARS} 字`);

      const styleMeta = [lang.direction, style.trim()].filter(Boolean).join('\n');
      const perChunkTimeoutMs = Math.max(5000, Math.min(300000, Number(msg.timeoutMs) || 120000));

      const requestSingleChunk = async chunkText => {
        const body = JSON.stringify({
          model: TTS.MODEL,
          store: false,
          stream: false,
          input: [{ type: 'user_input', content: [{ type: 'text', text: chunkText, annotations: [{ type: 'speech_metadata', style: styleMeta }] }] }],
          response_format: { type: 'audio', mime_type: 'audio/wav', sample_rate: 24000 },
          generation_config: { speech_config: [{ voice: voice[0] }] }
        });
        const tried = [];
        let last = null;
        let cooldownWaits = 0;
        const allEnabled = Object.values(data.keys).filter(r => r && r.enabled && !isPermanentBad(r));
        const maxAttempts = Math.max(4, Math.min(allEnabled.length || 4, 40));

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          let k;
          try {
            k = await pick({ exclude: tried, allowCooling: false });
          } catch (e) {
            if (e?.code === 'GEMINI_ALL_COOLING' && chunks.length > 1 && cooldownWaits < 2 && (Number(e.retryAfterMs) || 0) <= 65000) {
              cooldownWaits++;
              await new Promise(r => setTimeout(r, Math.min(35000, (Number(e.retryAfterMs) || 5000) + 300)));
              tried.length = 0;
              attempt--;
              continue;
            }
            last = e;
            break;
          }
          tried.push(k.id);
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(new Error('TTS_TIMEOUT')), perChunkTimeoutMs);
          timer?.unref?.();
          let res, j;
          try {
            res = await fetch(`${API}/interactions`, {
              method: 'POST',
              redirect: 'error',
              credentials: 'omit',
              signal: ac.signal,
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k.key },
              body
            });
            const rawText = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
            try { j = rawText ? JSON.parse(rawText) : {}; } catch (_) { j = {}; }
          } catch (e) {
            clearTimeout(timer);
            const timedOut = ac.signal.aborted || /timeout|abort/i.test(String(e && (e.name || e.message) || e));
            await reportFailure(k.id, timedOut ? 504 : 503);
            last = Object.assign(Error(timedOut ? '配音生成超时，请重试' : '连不上 Google 语音服务，请检查网络'), { canBisect: timedOut });
            continue;
          } finally {
            clearTimeout(timer);
          }

          if (!res.ok) {
            const parsedErr = failure(res.status, j, res.headers?.get?.('retry-after'));
            await reportFailure(k.id, res.status, res.headers?.get?.('retry-after'), null, j);
            const errMsg = String(j?.error?.message || '');
            const isLength400 = res.status === 400 && !parsedErr.permanent && /token|length|long|size|limit|exceed/i.test(errMsg);
            last = Object.assign(Error(parsedErr.note), { canBisect: isLength400 });
            const isKeyScopedErr = res.status === 401 || res.status === 403 || parsedErr.permanent;
            if (isKeyScopedErr || [408, 429, 500, 502, 503, 504].includes(res.status)) {
              if (!isKeyScopedErr) await new Promise(r => setTimeout(r, Math.min(5000, 600 * (attempt + 1))));
              continue;
            }
            throw last;
          }

          if (j.status && j.status !== 'completed') {
            last = Object.assign(Error('配音没有生成完，请重试'), { canBisect: true });
            if (attempt < maxAttempts - 1) {
              await new Promise(r => setTimeout(r, 400));
              continue;
            }
            throw last;
          }

          const steps = Array.isArray(j.steps) ? j.steps : [];
          const modelAudioParts = [];
          for (const st of steps) {
            if (st && st.type === 'model_output' && Array.isArray(st.content)) {
              for (const c of st.content) {
                if (c && c.type === 'audio' && typeof c.data === 'string' && c.data.trim()) {
                  modelAudioParts.push(c);
                }
              }
            }
          }
          const audioItems = modelAudioParts.length > 0
            ? modelAudioParts
            : (j.output_audio && typeof j.output_audio.data === 'string' && j.output_audio.data.trim() ? [j.output_audio] : []);

          if (!audioItems.length) {
            last = Object.assign(Error('Google 没有返回有效音频'), { canBisect: true });
            if (attempt < maxAttempts - 1) {
              await new Promise(r => setTimeout(r, 400));
              continue;
            }
            throw last;
          }

          try {
            const partPcms = [];
            let sampleRate = 24000;
            for (let pIdx = 0; pIdx < audioItems.length; pIdx++) {
              const item = audioItems[pIdx];
              const rawBytes = decodeBase64AudioBytes(item.data);
              const decoded = extractPcm16Stereo(rawBytes, item.mime_type || item.mimeType || '');
              sampleRate = decoded.rate || sampleRate;
              if (audioItems.length > 1) {
                applyEdgeDeClick(decoded.pcmStereo, sampleRate, pIdx > 0, pIdx < audioItems.length - 1);
              }
              partPcms.push(decoded.pcmStereo);
            }
            let mergedPcm;
            if (partPcms.length === 1) {
              mergedPcm = partPcms[0];
            } else {
              const totalLen = partPcms.reduce((s, p) => s + p.length, 0);
              mergedPcm = new Uint8Array(totalLen);
              let pos = 0;
              for (const p of partPcms) {
                mergedPcm.set(p, pos);
                pos += p.length;
              }
            }
            await reportSuccess(k.id);
            return { pcmStereo: mergedPcm, rate: sampleRate };
          } catch (decodeErr) {
            last = decodeErr;
            if (attempt < maxAttempts - 1) {
              await new Promise(r => setTimeout(r, 400));
              continue;
            }
            throw last;
          }
        }
        throw last || Error('配音生成失败，请重试');
      };

      const synthesizeWithAutoBisect = async (chunkText, depth = 0) => {
        try {
          return await requestSingleChunk(chunkText);
        } catch (err) {
          if (depth < 2 && err?.canBisect && chunkText.length > 180) {
            const subChunks = splitTtsTextIntoChunks(chunkText, Math.max(100, Math.ceil(chunkText.length / 2)));
            if (subChunks.length > 1) {
              const subResults = [];
              let subRate = 24000;
              for (let i = 0; i < subChunks.length; i++) {
                const subOut = await synthesizeWithAutoBisect(subChunks[i].text, depth + 1);
                subRate = subOut.rate || subRate;
                applyEdgeDeClick(subOut.pcmStereo, subRate, i > 0, i < subChunks.length - 1);
                subResults.push(subOut.pcmStereo);
                if (i < subChunks.length - 1 && subChunks[i].pauseMs > 0) {
                  const silenceFrames = Math.round(subRate * (subChunks[i].pauseMs / 1000));
                  if (silenceFrames > 0) subResults.push(new Uint8Array(silenceFrames * 4));
                }
              }
              const totalLen = subResults.reduce((s, p) => s + p.length, 0);
              const joined = new Uint8Array(totalLen);
              let pos = 0;
              for (const p of subResults) {
                joined.set(p, pos);
                pos += p.length;
              }
              return { pcmStereo: joined, rate: subRate };
            }
          }
          throw err;
        }
      };

      if (chunks.length === 1) {
        const single = await synthesizeWithAutoBisect(chunks[0].text, 0);
        return new Blob([buildStereoWav([single.pcmStereo], single.rate)], { type: 'audio/wav' });
      }

      const enabledCount = Object.values(data.keys).filter(r => r && r.enabled && !isPermanentBad(r)).length;
      const concurrency = Math.max(1, Math.min(3, chunks.length, enabledCount || 1));
      const chunkOutputs = new Array(chunks.length);
      let nextIdx = 0;
      let fatalErr = null;
      const worker = async () => {
        while (!fatalErr) {
          const i = nextIdx++;
          if (i >= chunks.length) break;
          try {
            chunkOutputs[i] = await synthesizeWithAutoBisect(chunks[i].text, 0);
          } catch (e) {
            fatalErr = fatalErr || e;
            break;
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (fatalErr) throw fatalErr;

      const sampleRate = chunkOutputs[0]?.rate || 24000;
      const finalPcmList = [];
      for (let i = 0; i < chunkOutputs.length; i++) {
        const curPcm = chunkOutputs[i].pcmStereo;
        applyEdgeDeClick(curPcm, sampleRate, i > 0, i < chunkOutputs.length - 1);
        finalPcmList.push(curPcm);
        if (i < chunkOutputs.length - 1 && chunks[i].pauseMs > 0) {
          const silenceFrames = Math.round(sampleRate * (chunks[i].pauseMs / 1000));
          if (silenceFrames > 0) finalPcmList.push(new Uint8Array(silenceFrames * 4));
        }
      }
      return new Blob([buildStereoWav(finalPcmList, sampleRate)], { type: 'audio/wav' });
    }
    function setVaultHooks(hooks = {}) {
      vaultHooks = { ...vaultHooks, ...hooks };
    }
    async function getLegacyCount() {
      await loaded;
      return Object.values(data.keys).filter(r => r && r.key && !r.inVault && !r.vaultSynced).length;
    }
    async function exportLegacyKeys() {
      await loaded;
      if (V.isLocked()) return [];
      const out = [];
      for (const [id, r] of Object.entries(data.keys)) {
        if (!r || !r.key) continue;
        const plain = await V.dec(r.key).catch(() => '');
        if (plain) out.push({ id, label: r.label || '', key: plain, enabled: r.enabled !== false });
      }
      return out;
    }
    async function syncFromVault(items = []) {
      await loaded;
      await V.ready;
      const prevByKey = new Map();
      for (const [id, r] of Object.entries(data.keys)) {
        const curRaw = vaultKeyMap.get(id) || (r.key && !V.isLocked() ? await V.dec(r.key).catch(() => '') : '');
        if (curRaw) prevByKey.set(curRaw, [id, r]);
      }
      const nextKeys = {};
      vaultKeyMap.clear();
      const assignedIds = [];
      let seqIdx = 0;
      const canSealLocally = !V.isLocked();
      for (const it of items) {
        const cleanKey = String(it?.key || '').trim();
        if (!cleanKey) continue;
        seqIdx++;
        let id = (it.id && data.keys[it.id]) ? it.id : '';
        let prev = id ? data.keys[id] : null;
        if (!prev && prevByKey.has(cleanKey)) {
          [id, prev] = prevByKey.get(cleanKey);
        }
        if (!id) id = it.id || uid();
        const rest = prev ? { ...prev } : { state: 'unchecked', note: '', addedAt: Date.now() };
        const sealedKey = canSealLocally ? await V.enc(cleanKey).catch(() => '') : '';
        delete rest.key;
        nextKeys[id] = {
          ...rest,
          ...(sealedKey ? { key: sealedKey } : {}),
          label: String(it.label || rest.label || `Google ${seqIdx}`).slice(0, 40),
          mask: maskOf(cleanKey),
          enabled: it.enabled !== false,
          inVault: !sealedKey,
          vaultSynced: true
        };
        vaultKeyMap.set(id, cleanKey);
        assignedIds.push({ uuid: it.uuid, id });
      }
      data.keys = nextKeys;
      await save();
      notify();
      return { assignedIds };
    }
    function lockVault() {
      // Gemini API Key（TTS 配音 / 提示词优化）独立于密码库锁定状态，锁定密码库后保持可用，不清空密钥
      return;
    }
    return { dispatch, pick, reportFailure, reportSuccess, check, recheckDueKeys, poolSummary, connect, disconnect, setVaultHooks, getLegacyCount, exportLegacyKeys, syncFromVault, lockVault, splitTtsTextIntoChunks };
  }
  root.BAMGemini = { createGemini };
})(typeof window !== 'undefined' ? window : globalThis);
