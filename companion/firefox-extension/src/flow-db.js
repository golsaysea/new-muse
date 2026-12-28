/* Flow task storage (IndexedDB, extension origin). Shared by the background
 * scheduler and the task page. Images are stored as Blobs so tasks survive
 * restarts without depending on temporary File objects. */
(function (root) {
'use strict';
// 版本只能升不能降：用户电脑上的库曾被升到 4，再按 3 打开会报 VersionError，读写全部失败。
const NAME = 'bam-flow', VERSION = 4;
let dbPromise = null;
function open() {
  if (dbPromise) return dbPromise;
  dbPromise = openWith(VERSION).catch(e => {
    // 库比代码新（以后别的版本又升过）：不指定版本按现有版本打开，表都在就照常用。
    if (e && e.name === 'VersionError') { dbPromise = null; return (dbPromise = openWith(undefined)); }
    throw e;
  });
  return dbPromise;
}
function openWith(version) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(NAME, version) : indexedDB.open(NAME);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('rhTasks')) db.createObjectStore('rhTasks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('tasks')) db.createObjectStore('tasks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('logs')) db.createObjectStore('logs', { keyPath: 'n', autoIncrement: true });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { try { db.close(); } catch (_) {} dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => { /* 旧连接收到 onversionchange 会自己关掉，之后继续 */ };
  });
}
const isBrowserRuntime = typeof window !== 'undefined'
  && typeof indexedDB !== 'undefined'
  && !(typeof process !== 'undefined' && process.versions && process.versions.node);

const REALM_ID = Math.random().toString(36).slice(2, 10);
let crossRealmBc = null;
if (isBrowserRuntime && typeof root.BroadcastChannel === 'function') {
  try {
    crossRealmBc = new root.BroadcastChannel('bam-flow-db-sync');
    crossRealmBc.onmessage = ev => {
      const msg = ev && ev.data ? ev.data : null;
      if (!msg || msg.sender === REALM_ID || !dbPromise) return;
      dbPromise.then(db => {
        if (!db) return;
        if (msg.kind === 'store' && db.__bamStoreCaches && db.__bamStoreCaches[msg.store]) {
          const st = db.__bamStoreCaches[msg.store];
          st.epoch = (st.epoch || 0) + 1;
          st.map = null;
          st.loadJob = null;
          st.pendingOps = [];
        } else if (msg.kind === 'kv' && db.__bamKvMaps && db.__bamKvMaps[msg.key]) {
          const st = db.__bamKvMaps[msg.key];
          if (!st.dirty && !st.flushJob) {
            st.epoch = (st.epoch || 0) + 1;
            st.map = null;
            st.loadJob = null;
          }
        }
      }).catch(() => {});
    };
  } catch (_) {
    crossRealmBc = null;
  }
}

function notifyCrossRealm(kind, target) {
  if (!crossRealmBc) return;
  try {
    crossRealmBc.postMessage(
      kind === 'store'
        ? { sender: REALM_ID, kind: 'store', store: target }
        : { sender: REALM_ID, kind: 'kv', key: target }
    );
  } catch (_) {}
}

// Fast deep-safe cloner that isolates nested objects/arrays while preserving Blob/File references without copying MBs.
function cloneVal(v) {
  if (!v || typeof v !== 'object') return v;
  if (typeof Blob !== 'undefined' && v instanceof Blob) return v;
  if (ArrayBuffer.isView(v)) return v.slice();
  if (v instanceof ArrayBuffer) return v.slice(0);
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = cloneVal(v[i]);
    return out;
  }
  const out = {};
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    out[k] = cloneVal(v[k]);
  }
  return out;
}

async function tx(store, mode, fn, maxRetries = 3, onCommit = null) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const db = await open();
      return await new Promise((resolve, reject) => {
        let t;
        try {
          t = db.transaction(store, mode);
        } catch (openErr) {
          if (/InvalidStateError/i.test(`${openErr?.name || ''} ${openErr?.message || ''}`)) {
            dbPromise = null;
          }
          reject(openErr);
          return;
        }
        const s = t.objectStore(store);
        let result, fnDone = false, txDone = false, failed = false;
        const finishIfReady = () => {
          if (failed || !fnDone || !txDone) return;
          if (onCommit) {
            try { onCommit(db, result); } catch (_) {}
          }
          resolve(result);
        };
        const failOnce = err => {
          if (failed) return;
          failed = true;
          reject(err);
        };
        Promise.resolve(fn(s)).then(
          r => { result = r; fnDone = true; finishIfReady(); },
          err => { try { t.abort?.(); } catch (_) {} failOnce(err); }
        );
        t.oncomplete = () => { txDone = true; finishIfReady(); };
        t.onerror = () => failOnce(t.error);
        t.onabort = () => failOnce(t.error || Error('transaction aborted'));
      });
    } catch (err) {
      if (attempt < maxRetries - 1 && /transaction aborted|AbortError|TransactionInactiveError|InvalidStateError/i.test(`${err?.name || ''} ${err?.message || ''}`)) {
        await new Promise(r => setTimeout(r, 60 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const COLAB_KV_KEY = 'colabTasksMap';
const DOLA_KV_KEY = 'dolaTasksMap';
const NB_KV_KEY = 'nbTasksMap';
const GPT_KV_KEY = 'gptTasksMap';
const HF_KV_KEY = 'higgsfieldTasksMap';
const DREAMINA_KV_KEY = 'dreaminaTasksMap';
const FLOW_PAID_KV_KEY = 'flowPaidTasksMap';
const VIDS_KV_KEY = 'vidsTasksMap';
const isKvMapKey = key => key === COLAB_KV_KEY || key === DOLA_KV_KEY || key === NB_KV_KEY || key === GPT_KV_KEY || key === HF_KV_KEY || key === DREAMINA_KV_KEY || key === FLOW_PAID_KV_KEY || key === VIDS_KV_KEY;
function stripLargeBinaryFields(val, depth = 0) {
  if (!val || typeof val !== 'object' || depth > 8) return val;
  if (typeof Blob !== 'undefined' && val instanceof Blob) return undefined;
  if (ArrayBuffer.isView(val) || val instanceof ArrayBuffer) return undefined;
  if (Array.isArray(val)) return val.map(x => stripLargeBinaryFields(x, depth + 1));
  const out = {};
  const keys = Object.keys(val);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === 'blob' || k === 'dataBase64') continue;
    const v = val[k];
    if (v && typeof v === 'object') {
      if (typeof Blob !== 'undefined' && v instanceof Blob) continue;
      if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) continue;
      out[k] = stripLargeBinaryFields(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}
const inFlightImageIds = new Set();

// Write-through in-memory map cache + single-flight coalesced IndexedDB flush for monolithic kv maps.
// Eliminates O(W * N) full-map Snappy deserialization across multi-account ticks/state polls and collapses
// concurrent task updates into at most 1 in-flight + 1 trailing IndexedDB write.
function getKvState(db, kvKey) {
  if (!db.__bamKvMaps) db.__bamKvMaps = {};
  if (!db.__bamKvMaps[kvKey]) {
    db.__bamKvMaps[kvKey] = { map: null, loadJob: null, dirty: false, deleted: false, flushJob: null, lazyTimer: null, epoch: 0 };
  }
  return db.__bamKvMaps[kvKey];
}
async function ensureKvMap(kvKey) {
  const db = await open();
  const st = getKvState(db, kvKey);
  if (st.map) return { db, st, map: st.map };
  if (!st.loadJob) {
    const startEpoch = st.epoch;
    const job = tx('kv', 'readonly', async s => {
      const raw = await req(s.get(kvKey));
      return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? cloneVal(raw) : {};
    }).then(loaded => {
      if (!st.map && st.epoch === startEpoch) st.map = loaded;
      return st.map || loaded;
    }).finally(() => {
      if (st.loadJob === job) st.loadJob = null;
    });
    st.loadJob = job;
  }
  await st.loadJob;
  if (!st.map) st.map = {};
  return { db, st, map: st.map };
}
function flushKvMap(db, kvKey, st) {
  if (st.lazyTimer) { clearTimeout(st.lazyTimer); st.lazyTimer = null; }
  st.dirty = true;
  if (st.flushJob) return st.flushJob;
  st.flushJob = (async () => {
    while (st.dirty) {
      st.dirty = false;
      const shouldDel = st.deleted && (!st.map || Object.keys(st.map).length === 0);
      const snap = shouldDel ? null : cloneVal(st.map || {});
      try {
        await tx('kv', 'readwrite', s => req(shouldDel ? s.delete(kvKey) : s.put(snap, kvKey)), 3, () => {
          notifyCrossRealm('kv', kvKey);
        });
      } catch (err) {
        st.dirty = true;
        throw err;
      }
    }
  })().finally(() => { st.flushJob = null; });
  return st.flushJob;
}
function scheduleLazyKvFlush(db, kvKey, st, delayMs = 800) {
  st.dirty = true;
  if (st.flushJob || st.lazyTimer) return;
  st.lazyTimer = setTimeout(() => {
    st.lazyTimer = null;
    if (st.dirty) flushKvMap(db, kvKey, st).catch(() => {});
  }, delayMs);
  st.lazyTimer?.unref?.();
}

// Linearizable write-through in-memory objectStore cache for record stores ('tasks', 'rhTasks')
function getStoreCache(db, storeName) {
  if (!db.__bamStoreCaches) db.__bamStoreCaches = {};
  if (!db.__bamStoreCaches[storeName]) {
    db.__bamStoreCaches[storeName] = { map: null, loadJob: null, pendingOps: [], epoch: 0 };
  }
  return db.__bamStoreCaches[storeName];
}
async function ensureStoreCache(storeName) {
  const db = await open();
  const st = getStoreCache(db, storeName);
  if (st.map) return { db, st, map: st.map };
  if (!st.loadJob) {
    const startEpoch = st.epoch;
    const job = tx(storeName, 'readonly', s => (typeof s.getAll === 'function' ? req(s.getAll()) : [])).then(rows => {
      if (!st.map && st.epoch === startEpoch) {
        const m = new Map();
        for (const r of (rows || [])) {
          if (r && r.id) m.set(r.id, cloneVal(r));
        }
        const ops = st.pendingOps.splice(0);
        for (let i = 0; i < ops.length; i++) ops[i](m);
        st.map = m;
      }
      return st.map;
    }).finally(() => {
      if (st.loadJob === job) st.loadJob = null;
    });
    st.loadJob = job;
  }
  await st.loadJob;
  if (!st.map) return ensureStoreCache(storeName);
  return { db, st, map: st.map };
}
function applyStoreCommit(db, storeName, applyFn) {
  if (!db) return;
  const st = getStoreCache(db, storeName);
  if (st.map) {
    applyFn(st.map);
  } else if (st.loadJob) {
    st.pendingOps.push(applyFn);
  }
  notifyCrossRealm('store', storeName);
}

const FlowDB = {
  putRhTasks: async list => {
    const clean = (list || []).filter(t => t && t.id).map(cloneVal);
    if (!clean.length) return [];
    return tx('rhTasks', 'readwrite', s => Promise.all(clean.map(t => req(s.put(t)))), 3, db => {
      applyStoreCommit(db, 'rhTasks', map => {
        for (const t of clean) map.set(t.id, cloneVal(t));
      });
    });
  },
  putRhTask: async t => {
    const copy = (t && t.id) ? cloneVal(t) : t;
    return tx('rhTasks', 'readwrite', s => req(s.put(copy)), 3, db => {
      if (copy && copy.id) {
        applyStoreCommit(db, 'rhTasks', map => { map.set(copy.id, cloneVal(copy)); });
      }
    });
  },
  getRhTask: async id => {
    const { map } = await ensureStoreCache('rhTasks');
    const v = map.get(id);
    return v ? cloneVal(v) : undefined;
  },
  allRhTasks: async () => {
    const { map } = await ensureStoreCache('rhTasks');
    return Array.from(map.values(), cloneVal);
  },
  allRhTasksView: async () => {
    const { map } = await ensureStoreCache('rhTasks');
    return Array.from(map.values());
  },
  deleteRhTask: async id => {
    return tx('rhTasks', 'readwrite', s => req(s.delete(id)), 3, db => {
      applyStoreCommit(db, 'rhTasks', map => { map.delete(id); });
    });
  },
  deleteRhTasks: async ids => {
    const cleanIds = (ids || []).filter(Boolean);
    if (!cleanIds.length) return 0;
    await tx('rhTasks', 'readwrite', s => Promise.all(cleanIds.map(id => req(s.delete(id)))), 3, db => {
      applyStoreCommit(db, 'rhTasks', map => {
        for (const id of cleanIds) map.delete(id);
      });
    });
    return cleanIds.length;
  },
  clearRhTasks: async () => {
    return tx('rhTasks', 'readwrite', async s => {
      const cnt = typeof s.count === 'function' ? await req(s.count()) : 0;
      await req(s.clear());
      return cnt;
    }, 3, db => {
      applyStoreCommit(db, 'rhTasks', map => { map.clear(); });
    });
  },
  putDolaTasks: async list => {
    const { db, st, map } = await ensureKvMap(DOLA_KV_KEY);
    st.deleted = false;
    for (const t of (list || [])) if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, DOLA_KV_KEY, st);
  },
  putDolaTask: async t => {
    const { db, st, map } = await ensureKvMap(DOLA_KV_KEY);
    st.deleted = false;
    if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, DOLA_KV_KEY, st);
  },
  getDolaTask: async id => {
    const { map } = await ensureKvMap(DOLA_KV_KEY);
    return map[id] ? cloneVal(map[id]) : undefined;
  },
  allDolaTasks: async () => {
    const { map } = await ensureKvMap(DOLA_KV_KEY);
    return Object.values(map).map(cloneVal);
  },
  allDolaTasksView: async () => {
    const { map } = await ensureKvMap(DOLA_KV_KEY);
    return Object.values(map);
  },
  deleteDolaTask: async id => {
    const { db, st, map } = await ensureKvMap(DOLA_KV_KEY);
    delete map[id];
    return flushKvMap(db, DOLA_KV_KEY, st);
  },
  deleteDolaTasks: async ids => {
    const clean = (ids || []).filter(Boolean);
    if (!clean.length) return 0;
    const { db, st, map } = await ensureKvMap(DOLA_KV_KEY);
    for (const id of clean) delete map[id];
    await flushKvMap(db, DOLA_KV_KEY, st);
    return clean.length;
  },
  clearDolaTasks: async () => {
    const { db, st, map } = await ensureKvMap(DOLA_KV_KEY);
    const n = Object.keys(map).length;
    st.map = {};
    st.deleted = false;
    await flushKvMap(db, DOLA_KV_KEY, st);
    return n;
  },
  putNbTasks: async list => {
    const { db, st, map } = await ensureKvMap(NB_KV_KEY);
    st.deleted = false;
    for (const t of (list || [])) if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, NB_KV_KEY, st);
  },
  putNbTask: async t => {
    const { db, st, map } = await ensureKvMap(NB_KV_KEY);
    st.deleted = false;
    if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, NB_KV_KEY, st);
  },
  getNbTask: async id => {
    const { map } = await ensureKvMap(NB_KV_KEY);
    return map[id] ? cloneVal(map[id]) : undefined;
  },
  allNbTasks: async () => {
    const { map } = await ensureKvMap(NB_KV_KEY);
    return Object.values(map).map(cloneVal);
  },
  allNbTasksView: async () => {
    const { map } = await ensureKvMap(NB_KV_KEY);
    return Object.values(map);
  },
  deleteNbTask: async id => {
    const { db, st, map } = await ensureKvMap(NB_KV_KEY);
    delete map[id];
    return flushKvMap(db, NB_KV_KEY, st);
  },
  deleteNbTasks: async ids => {
    const clean = (ids || []).filter(Boolean);
    if (!clean.length) return 0;
    const { db, st, map } = await ensureKvMap(NB_KV_KEY);
    for (const id of clean) delete map[id];
    await flushKvMap(db, NB_KV_KEY, st);
    return clean.length;
  },
  clearNbTasks: async () => {
    const { db, st, map } = await ensureKvMap(NB_KV_KEY);
    const n = Object.keys(map).length;
    st.map = {};
    st.deleted = false;
    await flushKvMap(db, NB_KV_KEY, st);
    return n;
  },
  putGptTasks: async list => {
    const { db, st, map } = await ensureKvMap(GPT_KV_KEY);
    st.deleted = false;
    for (const t of (list || [])) if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, GPT_KV_KEY, st);
  },
  putGptTask: async t => {
    const { db, st, map } = await ensureKvMap(GPT_KV_KEY);
    st.deleted = false;
    if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, GPT_KV_KEY, st);
  },
  getGptTask: async id => {
    const { map } = await ensureKvMap(GPT_KV_KEY);
    return map[id] ? cloneVal(map[id]) : undefined;
  },
  allGptTasks: async () => {
    const { map } = await ensureKvMap(GPT_KV_KEY);
    return Object.values(map).map(cloneVal);
  },
  allGptTasksView: async () => {
    const { map } = await ensureKvMap(GPT_KV_KEY);
    return Object.values(map);
  },
  delGptTask: async id => {
    const { db, st, map } = await ensureKvMap(GPT_KV_KEY);
    delete map[id];
    return flushKvMap(db, GPT_KV_KEY, st);
  },
  deleteGptTask: async id => {
    const { db, st, map } = await ensureKvMap(GPT_KV_KEY);
    delete map[id];
    return flushKvMap(db, GPT_KV_KEY, st);
  },
  deleteGptTasks: async ids => {
    const clean = (ids || []).filter(Boolean);
    if (!clean.length) return 0;
    const { db, st, map } = await ensureKvMap(GPT_KV_KEY);
    for (const id of clean) delete map[id];
    await flushKvMap(db, GPT_KV_KEY, st);
    return clean.length;
  },
  clearGptTasks: async () => {
    const { db, st, map } = await ensureKvMap(GPT_KV_KEY);
    const n = Object.keys(map).length;
    st.map = {};
    st.deleted = false;
    await flushKvMap(db, GPT_KV_KEY, st);
    return n;
  },
  putHiggsfieldTasks: async list => {
    const { db, st, map } = await ensureKvMap(HF_KV_KEY);
    st.deleted = false;
    for (const t of (list || [])) if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, HF_KV_KEY, st);
  },
  putHiggsfieldTask: async t => {
    const { db, st, map } = await ensureKvMap(HF_KV_KEY);
    st.deleted = false;
    if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, HF_KV_KEY, st);
  },
  getHiggsfieldTask: async id => {
    const { map } = await ensureKvMap(HF_KV_KEY);
    return map[id] ? cloneVal(map[id]) : undefined;
  },
  allHiggsfieldTasks: async () => {
    const { map } = await ensureKvMap(HF_KV_KEY);
    return Object.values(map).map(cloneVal);
  },
  allHiggsfieldTasksView: async () => {
    const { map } = await ensureKvMap(HF_KV_KEY);
    return Object.values(map);
  },
  deleteHiggsfieldTask: async id => {
    const { db, st, map } = await ensureKvMap(HF_KV_KEY);
    delete map[id];
    return flushKvMap(db, HF_KV_KEY, st);
  },
  deleteHiggsfieldTasks: async ids => {
    const clean = (ids || []).filter(Boolean);
    if (!clean.length) return 0;
    const { db, st, map } = await ensureKvMap(HF_KV_KEY);
    for (const id of clean) delete map[id];
    await flushKvMap(db, HF_KV_KEY, st);
    return clean.length;
  },
  clearHiggsfieldTasks: async () => {
    const { db, st, map } = await ensureKvMap(HF_KV_KEY);
    const n = Object.keys(map).length;
    st.map = {};
    st.deleted = false;
    await flushKvMap(db, HF_KV_KEY, st);
    return n;
  },
  putDreaminaTasks: async list => {
    const { db, st, map } = await ensureKvMap(DREAMINA_KV_KEY);
    st.deleted = false;
    for (const t of (list || [])) if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, DREAMINA_KV_KEY, st);
  },
  putDreaminaTask: async t => {
    const { db, st, map } = await ensureKvMap(DREAMINA_KV_KEY);
    st.deleted = false;
    if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, DREAMINA_KV_KEY, st);
  },
  getDreaminaTask: async id => {
    const { map } = await ensureKvMap(DREAMINA_KV_KEY);
    return map[id] ? cloneVal(map[id]) : undefined;
  },
  allDreaminaTasks: async () => {
    const { map } = await ensureKvMap(DREAMINA_KV_KEY);
    return Object.values(map).map(cloneVal);
  },
  allDreaminaTasksView: async () => {
    const { map } = await ensureKvMap(DREAMINA_KV_KEY);
    return Object.values(map).map(t => stripLargeBinaryFields(t));
  },
  deleteDreaminaTask: async id => {
    const { db, st, map } = await ensureKvMap(DREAMINA_KV_KEY);
    delete map[id];
    return flushKvMap(db, DREAMINA_KV_KEY, st);
  },
  deleteDreaminaTasks: async ids => {
    const clean = (ids || []).filter(Boolean);
    if (!clean.length) return 0;
    const { db, st, map } = await ensureKvMap(DREAMINA_KV_KEY);
    for (const id of clean) delete map[id];
    await flushKvMap(db, DREAMINA_KV_KEY, st);
    return clean.length;
  },
  clearDreaminaTasks: async () => {
    const { db, st, map } = await ensureKvMap(DREAMINA_KV_KEY);
    const n = Object.keys(map).length;
    st.map = {};
    st.deleted = false;
    await flushKvMap(db, DREAMINA_KV_KEY, st);
    return n;
  },
  // Colab 任务：内存直写缓存 + 单飞合并落盘，消除多容器并发下的全量反序列化风暴
  putColabTask: async t => {
    const { db, st, map } = await ensureKvMap(COLAB_KV_KEY);
    st.deleted = false;
    if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, COLAB_KV_KEY, st);
  },
  putColabTaskProgress: async (id, stage) => {
    const { db, st, map } = await ensureKvMap(COLAB_KV_KEY);
    const cur = map[id];
    if (!cur || cur.status === 'done' || cur.status === 'failed') return;
    st.deleted = false;
    map[id] = { ...cur, stage, updatedAt: Date.now() };
    scheduleLazyKvFlush(db, COLAB_KV_KEY, st, 800);
  },
  putColabTasks: async list => {
    const { db, st, map } = await ensureKvMap(COLAB_KV_KEY);
    st.deleted = false;
    for (const t of (list || [])) if (t && t.id) map[t.id] = cloneVal(t);
    return flushKvMap(db, COLAB_KV_KEY, st);
  },
  allColabTasks: async () => {
    const { map } = await ensureKvMap(COLAB_KV_KEY);
    return Object.values(map).map(cloneVal);
  },
  allColabTasksView: async () => {
    const { map } = await ensureKvMap(COLAB_KV_KEY);
    return Object.values(map);
  },
  getColabTask: async id => {
    const { map } = await ensureKvMap(COLAB_KV_KEY);
    return map[id] ? cloneVal(map[id]) : undefined;
  },
  deleteColabTask: async id => {
    const { db, st, map } = await ensureKvMap(COLAB_KV_KEY);
    delete map[id];
    return flushKvMap(db, COLAB_KV_KEY, st);
  },
  deleteColabTasks: async ids => {
    const clean = (ids || []).filter(Boolean);
    if (!clean.length) return 0;
    const { db, st, map } = await ensureKvMap(COLAB_KV_KEY);
    for (const id of clean) delete map[id];
    await flushKvMap(db, COLAB_KV_KEY, st);
    return clean.length;
  },
  clearColabTasks: async () => {
    const { db, st, map } = await ensureKvMap(COLAB_KV_KEY);
    const n = Object.keys(map).length;
    st.map = {};
    st.deleted = false;
    await flushKvMap(db, COLAB_KV_KEY, st);
    return n;
  },
  async commitOmniDraft(draft, images) {
    const imgList = Array.isArray(images) ? images : [];
    const tracked = [];
    for (const im of imgList) {
      if (im && typeof im.id === 'string' && im.id) {
        inFlightImageIds.add(im.id);
        tracked.push(im.id);
      }
    }
    try {
      let db = await open();
      return await new Promise((resolve, reject) => {
        let settled = false;
        const fail = err => { if (!settled) { settled = true; reject(err); } };
        let t;
        try {
          t = db.transaction(['images', 'kv'], 'readwrite');
        } catch (openErr) {
          dbPromise = null;
          open().then(freshDb => {
            try {
              const t2 = freshDb.transaction(['images', 'kv'], 'readwrite');
              t2.oncomplete = () => { if (!settled) { settled = true; notifyCrossRealm('kv', 'draft'); resolve(); } };
              t2.onerror = () => fail(t2.error || Error('导入事务已回滚'));
              t2.onabort = () => fail(t2.error || Error('导入事务已回滚'));
              for (const image of imgList) t2.objectStore('images').add(image);
              t2.objectStore('kv').put(draft, 'draft');
            } catch (e2) { fail(e2); }
          }, fail);
          return;
        }
        t.oncomplete = () => { if (!settled) { settled = true; notifyCrossRealm('kv', 'draft'); resolve(); } };
        t.onerror = () => fail(t.error || Error('导入事务已回滚'));
        t.onabort = () => fail(t.error || Error('导入事务已回滚'));
        try {
          const imgStore = t.objectStore('images');
          for (const image of imgList) imgStore.add(image);
          t.objectStore('kv').put(draft, 'draft');
        } catch (e) {
          try { t.abort(); } catch (_) {}
          fail(e);
        }
      });
    } finally {
      for (const id of tracked) inFlightImageIds.delete(id);
    }
  },
  putImage: rec => tx('images', 'readwrite', s => req(s.put(rec))),
  getImage: id => tx('images', 'readonly', s => req(s.get(id))),
  deleteImage: id => tx('images', 'readwrite', s => req(s.delete(id))),
  deleteImages: async ids => {
    const cleanIds = [...new Set((ids || []).filter(Boolean))];
    if (!cleanIds.length) return 0;
    await tx('images', 'readwrite', s => Promise.all(cleanIds.map(id => req(s.delete(id)))));
    return cleanIds.length;
  },
  putTasks: async list => {
    const clean = (list || []).filter(t => t && t.id).map(cloneVal);
    if (!clean.length) return [];
    return tx('tasks', 'readwrite', s => Promise.all(clean.map(t => req(s.put(t)))), 3, db => {
      applyStoreCommit(db, 'tasks', map => {
        for (const t of clean) map.set(t.id, cloneVal(t));
      });
    });
  },
  putTask: async t => {
    const copy = (t && t.id) ? cloneVal(t) : t;
    return tx('tasks', 'readwrite', s => req(s.put(copy)), 3, db => {
      if (copy && copy.id) {
        applyStoreCommit(db, 'tasks', map => { map.set(copy.id, cloneVal(copy)); });
      }
    });
  },
  getTask: async id => {
    const { map } = await ensureStoreCache('tasks');
    const v = map.get(id);
    return v ? cloneVal(v) : undefined;
  },
  allTasks: async () => {
    const { map } = await ensureStoreCache('tasks');
    return Array.from(map.values(), cloneVal);
  },
  allTasksView: async () => {
    const { map } = await ensureStoreCache('tasks');
    return Array.from(map.values());
  },
  deleteTask: async id => {
    return tx('tasks', 'readwrite', s => req(s.delete(id)), 3, db => {
      applyStoreCommit(db, 'tasks', map => { map.delete(id); });
    });
  },
  deleteTasks: async ids => {
    const cleanIds = (ids || []).filter(Boolean);
    if (!cleanIds.length) return 0;
    await tx('tasks', 'readwrite', s => Promise.all(cleanIds.map(id => req(s.delete(id)))), 3, db => {
      applyStoreCommit(db, 'tasks', map => {
        for (const id of cleanIds) map.delete(id);
      });
    });
    return cleanIds.length;
  },
  clearTasks: async () => {
    return tx('tasks', 'readwrite', async s => {
      const cnt = typeof s.count === 'function' ? await req(s.count()) : 0;
      await req(s.clear());
      return cnt;
    }, 3, db => {
      applyStoreCommit(db, 'tasks', map => { map.clear(); });
    });
  },
  addLog: rec => tx('logs', 'readwrite', s => req(s.add(rec))),
  allLogs: () => tx('logs', 'readonly', s => req(s.getAll())),
  clearLogs: () => tx('logs', 'readwrite', s => req(s.clear())),
  // Keep only the newest `keep` entries.
  trimLogs: keep => tx('logs', 'readwrite', async s => {
    const n = await req(s.count()); if (n <= keep) return 0;
    const keys = await req(s.getAllKeys());
    const cutIdx = n - keep;
    if (typeof IDBKeyRange !== 'undefined' && IDBKeyRange?.upperBound && cutIdx > 0 && keys[cutIdx - 1] !== undefined) {
      await req(s.delete(IDBKeyRange.upperBound(keys[cutIdx - 1])));
    } else {
      for (const k of keys.slice(0, cutIdx)) s.delete(k);
    }
    return cutIdx;
  }),
  get: async key => {
    if (isKvMapKey(key)) {
      const { map } = await ensureKvMap(key);
      return cloneVal(map);
    }
    return tx('kv', 'readonly', s => req(s.get(key)));
  },
  set: async (key, value) => {
    if (isKvMapKey(key)) {
      const db = await open();
      const st = getKvState(db, key);
      st.epoch = (st.epoch || 0) + 1;
      st.deleted = false;
      st.map = (value && typeof value === 'object' && !Array.isArray(value)) ? cloneVal(value) : {};
      return flushKvMap(db, key, st);
    }
    return tx('kv', 'readwrite', s => req(s.put(value, key)), 3, () => {
      notifyCrossRealm('kv', key);
    });
  },
  del: async key => {
    if (isKvMapKey(key)) {
      const db = await open();
      const st = getKvState(db, key);
      st.epoch = (st.epoch || 0) + 1;
      st.deleted = true;
      st.map = {};
      return flushKvMap(db, key, st);
    }
    return tx('kv', 'readwrite', s => req(s.delete(key)), 3, () => {
      notifyCrossRealm('kv', key);
    });
  },
  async sweepOrphanImages(opts = {}) {
    const keepLogs = opts.keepLogs !== undefined ? Number(opts.keepLogs) : 4000;
    const aiGraceMs = opts.aiGraceMs !== undefined ? Number(opts.aiGraceMs) : 5 * 60 * 1000;
    let trimmedLogs = 0;
    if (opts.trimLogs !== false && keepLogs >= 0) {
      trimmedLogs = await FlowDB.trimLogs(keepLogs).catch(() => 0);
    }
    // Snapshot candidates before reading references: a concurrent import may commit
    // new images after the draft read, especially in a different extension page.
    const candidates = await tx('images', 'readonly', s => req(s.getAllKeys()));
    const referenced = new Set(inFlightImageIds);
    const addId = v => { if (typeof v === 'string' && v && !v.startsWith('rh-media:')) referenced.add(v); };
    const scanObj = (val, depth = 0) => {
      if (!val || typeof val !== 'object' || depth > 10) return;
      if (typeof Blob !== 'undefined' && val instanceof Blob) return;
      if (Array.isArray(val)) { for (const x of val) scanObj(x, depth + 1); return; }
      for (const k of ['imageId', 'startImageId', 'endImageId', 'image3Id', 'image4Id', 'audioImageId', 'audioId', 'avatarImageId', 'photoId', 'idbRef']) addId(val[k]);
      if (Array.isArray(val.imageIds)) val.imageIds.forEach(addId);
      if (Array.isArray(val.audioIds)) val.audioIds.forEach(addId);
      if (Array.isArray(val.audios)) for (const a of val.audios) { if (typeof a === 'string') addId(a); else if (a) { addId(a.id); addId(a.audioId); } }
      if (val.audio && typeof val.audio === 'object') { addId(val.audio.id); addId(val.audio.imageId); }
      if (val.audioAsset && typeof val.audioAsset === 'object') { addId(val.audioAsset.id); addId(val.audioAsset.imageId); }
      if (Array.isArray(val.assets)) for (const a of val.assets) if (a) { addId(a.imageId); addId(a.id); }
      if (Array.isArray(val.images)) for (const im of val.images) { if (typeof im === 'string') addId(im); else if (im) { addId(im.id); addId(im.imageId); } }
      if (val.lib && typeof val.lib === 'object') Object.values(val.lib).forEach(addId);
      if (val.sigs && typeof val.sigs === 'object') Object.values(val.sigs).forEach(addId);
      for (const sub of ['tasks', 'draft', 'drafts', 'segs', 'segments', 'products', 'redo', 'batch', 'batches', 'item', 'items', 'rows', 'jobs', 'pendingChunks', 'pendingBatches']) {
        if (val[sub] && typeof val[sub] === 'object') {
          scanObj(val[sub], depth + 1);
          if (!Array.isArray(val[sub])) {
            Object.values(val[sub]).forEach(x => {
              if (x && typeof x === 'object') scanObj(x, depth + 1);
            });
          }
        }
      }
    };
    // Never interpret a failed read as an empty queue. Retry at the next scheduled sweep.
    const [flowList, rhList, colabList, dolaList, nbList, gptList, hfList, dreaminaList, kvAll] = await Promise.all([
      FlowDB.allTasks(),
      FlowDB.allRhTasks(),
      FlowDB.allColabTasks(),
      FlowDB.allDolaTasks(),
      FlowDB.allNbTasks(),
      FlowDB.allGptTasks(),
      FlowDB.allHiggsfieldTasks(),
      FlowDB.allDreaminaTasks(),
      tx('kv', 'readonly', async s => {
        const keys = await req(s.getAllKeys());
        const out = [];
        for (const k of keys) {
          const ks = String(k || '');
          if (isKvMapKey(ks) || ks === 'bamLongTasks' || /draft/i.test(ks)) {
            out.push([ks, await req(s.get(k))]);
          }
        }
        return out;
      })
    ]);
    flowList.forEach(t => scanObj(t, 0));
    rhList.forEach(t => { if (t && t.id) referenced.add('rh-thumb:' + t.id); scanObj(t, 0); });
    colabList.forEach(t => scanObj(t, 0));
    dolaList.forEach(t => scanObj(t, 0));
    nbList.forEach(t => scanObj(t, 0));
    gptList.forEach(t => scanObj(t, 0));
    hfList.forEach(t => scanObj(t, 0));
    dreaminaList.forEach(t => scanObj(t, 0));
    for (const [ks, v] of kvAll) {
      if (isKvMapKey(ks) && v && typeof v === 'object') {
        Object.values(v).forEach(t => scanObj(t, 0));
      } else {
        scanObj(v, 0);
      }
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        for (let i = 0; i < localStorage.length; i++) {
          const lk = localStorage.key(i) || '';
          if (/^bam_.*(Create|Draft|Keep|Immediate)/i.test(lk)) {
            const raw = localStorage.getItem(lk);
            if (!raw || !/^\s*[\[{]/.test(raw)) continue;
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) parsed.forEach(x => { if (typeof x === 'string') addId(x); else scanObj(x, 0); });
            else scanObj(parsed, 0);
          }
        }
      }
    } catch (err) { throw Error('读取草稿失败，已跳过图片清理：' + err.message); }
    try {
      const storageLocal = (typeof browser !== 'undefined' && browser?.storage?.local)
        || (typeof globalThis !== 'undefined' && globalThis.browser?.storage?.local)
        || root.browser?.storage?.local;
      if (storageLocal && typeof storageLocal.get === 'function') {
        const storageTaskKeys = [
          'bam_muses_tasks_v1',
          'bam_muses_image_tasks_v1',
          'bam_heygen_tasks_v1',
          'bam_vids_tasks_v1',
          'bam_flow_paid_tasks_v1',
          'bam_flow_paid_draft_v1',
          'bam_muses_draft_v1',
          'bam_heygen_draft_v1',
          'bam_workbench_threads_v2'
        ];
        const storedAll = await storageLocal.get(storageTaskKeys);
        if (storedAll && typeof storedAll === 'object') {
          for (const rawVal of Object.values(storedAll)) {
            let data = rawVal;
            if (typeof data === 'string' && /^\s*[\[{]/.test(data)) {
              data = JSON.parse(data);
            }
            if (Array.isArray(data)) {
              data.forEach(t => scanObj(t, 0));
            } else if (data && typeof data === 'object') {
              scanObj(data, 0);
              Object.values(data).forEach(v => {
                if (v && typeof v === 'object') scanObj(v, 0);
              });
            }
          }
        }
      }
    } catch (err) { throw Error('读取本地存储任务失败，已跳过图片清理：' + (err?.message || err)); }
    for (const id of inFlightImageIds) referenced.add(id);

    const now = Date.now();
    const orphanIds = await tx('images', 'readwrite', async s => {
      const deleted = [];
      for (const key of candidates) {
        const id = String(key || '');
        if (!id || referenced.has(id) || inFlightImageIds.has(id)) continue;
        if (aiGraceMs > 0 && id.startsWith('ai_')) {
          const rec = await req(s.get(key));
          const ts = Number(rec?.createdAt) || Number((/^ai_[a-z]+_(\d+)/i.exec(id) || [])[1]) || 0;
          if (ts > 0 && (now - ts) < aiGraceMs) continue;
        }
        await req(s.delete(key));
        deleted.push(id);
      }
      return deleted;
    });
    return { trimmedLogs, deletedImages: orphanIds.length, orphanIds };
  },
  async clearMemoryCaches() {
    try {
      if (root._imgBlobCache && typeof root._imgBlobCache.clear === 'function') {
        root._imgBlobCache.clear();
      }
    } catch (_) {}
    if (!dbPromise) return;
    try {
      const db = await dbPromise;
      if (db && db.__bamStoreCaches) {
        for (const st of Object.values(db.__bamStoreCaches)) {
          if (!st) continue;
          st.epoch = (st.epoch || 0) + 1;
          st.map = null;
          st.loadJob = null;
          st.pendingOps = [];
        }
      }
      if (db && db.__bamKvMaps) {
        for (const st of Object.values(db.__bamKvMaps)) {
          if (!st || st.dirty || st.flushJob || st.lazyTimer) continue;
          st.epoch = (st.epoch || 0) + 1;
          st.map = null;
          st.loadJob = null;
        }
      }
    } catch (_) {}
  },
  async slimCompletedTaskMedia(opts = {}) {
    const now = Number(opts.now) || Date.now();
    const minAgeMs = opts.minAgeMs !== undefined ? Number(opts.minAgeMs) : (2 * 60 * 60 * 1000);
    const keepLatestCompleted = opts.keepLatestCompleted !== undefined ? Number(opts.keepLatestCompleted) : 10;
    const maxThumbDim = Math.max(32, Number(opts.maxThumbDim) || 112);
    const jpegQuality = Number(opts.jpegQuality) || 0.68;

    const defaultDownsampleBlob = async (blob, maxDim, quality) => {
      if (!blob || typeof Blob === 'undefined' || !(blob instanceof Blob)) return null;
      const mime = String(blob.type || '').toLowerCase();
      if (mime && !mime.startsWith('image/')) return null;
      if (typeof createImageBitmap !== 'function') return null;
      let bmp = null;
      try {
        bmp = await createImageBitmap(blob);
        const w = bmp.width || 0;
        const h = bmp.height || 0;
        if (!w || !h) return null;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        if (typeof OffscreenCanvas === 'function') {
          const canvas = new OffscreenCanvas(tw, th);
          const ctx2d = canvas.getContext('2d');
          ctx2d.drawImage(bmp, 0, 0, tw, th);
          if (typeof canvas.convertToBlob === 'function') {
            return await canvas.convertToBlob({ type: 'image/jpeg', quality });
          }
        }
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
          const canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          const ctx2d = canvas.getContext('2d');
          ctx2d.drawImage(bmp, 0, 0, tw, th);
          return await new Promise(resolve => {
            if (typeof canvas.toBlob === 'function') {
              canvas.toBlob(b => resolve(b || null), 'image/jpeg', quality);
            } else {
              resolve(null);
            }
          });
        }
        return null;
      } catch (_) {
        return null;
      } finally {
        try { bmp?.close?.(); } catch (_) {}
      }
    };
    const downsampleFn = typeof opts.downsampleBlob === 'function' ? opts.downsampleBlob : defaultDownsampleBlob;

    const protectedIds = new Set(inFlightImageIds);
    const addToSet = (set, v) => { if (typeof v === 'string' && v && !v.startsWith('rh-media:')) set.add(v); };
    const collectAllRefs = (val, targetSet, depth = 0) => {
      if (!val || typeof val !== 'object' || depth > 10) return;
      if (typeof Blob !== 'undefined' && val instanceof Blob) return;
      if (Array.isArray(val)) { for (const x of val) collectAllRefs(x, targetSet, depth + 1); return; }
      for (const k of ['imageId', 'startImageId', 'endImageId', 'image3Id', 'image4Id', 'audioImageId', 'audioId', 'avatarImageId', 'photoId', 'idbRef']) addToSet(targetSet, val[k]);
      if (Array.isArray(val.imageIds)) val.imageIds.forEach(x => addToSet(targetSet, x));
      if (Array.isArray(val.audioIds)) val.audioIds.forEach(x => addToSet(targetSet, x));
      if (Array.isArray(val.audios)) for (const a of val.audios) { if (typeof a === 'string') addToSet(targetSet, a); else if (a) { addToSet(targetSet, a.id); addToSet(targetSet, a.audioId); } }
      if (val.audio && typeof val.audio === 'object') { addToSet(targetSet, val.audio.id); addToSet(targetSet, val.audio.imageId); }
      if (val.audioAsset && typeof val.audioAsset === 'object') { addToSet(targetSet, val.audioAsset.id); addToSet(targetSet, val.audioAsset.imageId); }
      if (Array.isArray(val.assets)) for (const a of val.assets) if (a) { addToSet(targetSet, a.imageId); addToSet(targetSet, a.id); }
      if (Array.isArray(val.images)) for (const im of val.images) { if (typeof im === 'string') addToSet(targetSet, im); else if (im) { addToSet(targetSet, im.id); addToSet(targetSet, im.imageId); addToSet(targetSet, im.idbRef); } }
      if (val.lib && typeof val.lib === 'object') Object.values(val.lib).forEach(x => addToSet(targetSet, x));
      if (val.sigs && typeof val.sigs === 'object') Object.values(val.sigs).forEach(x => addToSet(targetSet, x));
      for (const sub of ['tasks', 'draft', 'drafts', 'segs', 'segments', 'products', 'redo', 'batch', 'batches', 'item', 'items', 'rows', 'jobs', 'pendingChunks', 'pendingBatches']) {
        if (val[sub] && typeof val[sub] === 'object') {
          collectAllRefs(val[sub], targetSet, depth + 1);
          if (!Array.isArray(val[sub])) {
            Object.values(val[sub]).forEach(x => { if (x && typeof x === 'object') collectAllRefs(x, targetSet, depth + 1); });
          }
        }
      }
    };

    const [flowList, rhList, colabList, dolaList, nbList, gptList, hfList, dreaminaList, kvAll] = await Promise.all([
      FlowDB.allTasks().catch(() => []),
      FlowDB.allRhTasks().catch(() => []),
      FlowDB.allColabTasks().catch(() => []),
      FlowDB.allDolaTasks().catch(() => []),
      FlowDB.allNbTasks().catch(() => []),
      FlowDB.allGptTasks().catch(() => []),
      FlowDB.allHiggsfieldTasks().catch(() => []),
      FlowDB.allDreaminaTasks().catch(() => []),
      tx('kv', 'readonly', async s => {
        const keys = await req(s.getAllKeys());
        const out = [];
        for (const k of keys) {
          const ks = String(k || '');
          if (isKvMapKey(ks) || ks === 'bamLongTasks' || /draft/i.test(ks)) {
            out.push([ks, await req(s.get(k))]);
          }
        }
        return out;
      }).catch(() => [])
    ]);

    const allTasks = [
      ...flowList,
      ...rhList,
      ...colabList,
      ...dolaList,
      ...nbList,
      ...gptList,
      ...hfList,
      ...dreaminaList,
      ...(Array.isArray(opts.extraTasks) ? opts.extraTasks : [])
    ];
    for (const [ks, v] of kvAll) {
      if ((ks === FLOW_PAID_KV_KEY || ks === VIDS_KV_KEY) && v && typeof v === 'object') {
        allTasks.push(...Object.values(v));
      } else if (!isKvMapKey(ks)) {
        // Drafts and bamLongTasks are always protected
        collectAllRefs(v, protectedIds, 0);
      }
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        for (let i = 0; i < localStorage.length; i++) {
          const lk = localStorage.key(i) || '';
          if (/^bam_.*(Create|Draft|Keep|Immediate)/i.test(lk)) {
            const raw = localStorage.getItem(lk);
            if (!raw || !/^\s*[\[{]/.test(raw)) continue;
            collectAllRefs(JSON.parse(raw), protectedIds, 0);
          }
        }
      }
    } catch (_) {}
    try {
      const storageLocal = (typeof browser !== 'undefined' && browser?.storage?.local)
        || (typeof globalThis !== 'undefined' && globalThis.browser?.storage?.local)
        || root.browser?.storage?.local;
      if (storageLocal && typeof storageLocal.get === 'function') {
        const storedAll = await storageLocal.get([
          'bam_muses_tasks_v1',
          'bam_muses_image_tasks_v1',
          'bam_heygen_tasks_v1',
          'bam_vids_tasks_v1',
          'bam_flow_paid_tasks_v1',
          'bam_flow_paid_draft_v1',
          'bam_muses_draft_v1',
          'bam_heygen_draft_v1',
          'bam_workbench_threads_v2'
        ]).catch(() => null);
        if (storedAll && typeof storedAll === 'object') {
          for (const [sk, rawVal] of Object.entries(storedAll)) {
            let data = rawVal;
            if (typeof data === 'string' && /^\s*[\[{]/.test(data)) {
              try { data = JSON.parse(data); } catch (_) { continue; }
            }
            if (/draft|threads/i.test(sk)) {
              collectAllRefs(data, protectedIds, 0);
            } else if (Array.isArray(data)) {
              allTasks.push(...data);
            } else if (data && typeof data === 'object') {
              if (Array.isArray(data.tasks)) allTasks.push(...data.tasks);
              else collectAllRefs(data, protectedIds, 0);
            }
          }
        }
      }
    } catch (_) {}

    const completedTasks = [];
    for (const t of allTasks) {
      if (!t || typeof t !== 'object') continue;
      const st = String(t.status || '').toLowerCase();
      if (st === 'done' || st === 'completed') {
        completedTasks.push(t);
      } else {
        // NEVER touch queued / running / crash_uncertain / failed / paused / draft tasks!
        if (t.id && String(t.id).startsWith('rh-')) protectedIds.add('rh-thumb:' + t.id);
        collectAllRefs(t, protectedIds, 0);
      }
    }

    const doneTimeOf = t => Number(t.doneAt || t.completedAt || t.updatedAt || t.createdAt || 0);
    completedTasks.sort((a, b) => doneTimeOf(b) - doneTimeOf(a));

    const primaryCandidates = new Set();
    const stripCandidates = new Set();
    let eligibleTasks = 0;

    completedTasks.forEach((t, idx) => {
      const doneTs = doneTimeOf(t);
      const isRecent = idx < keepLatestCompleted || !(doneTs > 0 && (now - doneTs) > minAgeMs);
      if (isRecent) {
        if (t.id && String(t.id).startsWith('rh-')) protectedIds.add('rh-thumb:' + t.id);
        collectAllRefs(t, protectedIds, 0);
        return;
      }
      eligibleTasks += 1;
      const primaryId = [
        t.imageId,
        t.startImageId,
        t.avatarImageId,
        t.photoId,
        Array.isArray(t.imageIds) ? t.imageIds[0] : '',
        Array.isArray(t.assets) && t.assets[0] ? (t.assets[0].imageId || t.assets[0].id) : '',
        Array.isArray(t.images) && t.images[0] ? (typeof t.images[0] === 'string' ? t.images[0] : (t.images[0].id || t.images[0].imageId)) : '',
        (t.id && String(t.id).startsWith('rh-')) ? ('rh-thumb:' + t.id) : ''
      ].find(v => typeof v === 'string' && v && !v.startsWith('rh-media:')) || '';

      if (primaryId) primaryCandidates.add(primaryId);

      const allTaskRefs = new Set();
      collectAllRefs(t, allTaskRefs, 0);
      for (const refId of allTaskRefs) {
        if (refId !== primaryId) stripCandidates.add(refId);
      }
    });

    for (const id of protectedIds) {
      primaryCandidates.delete(id);
      stripCandidates.delete(id);
    }
    for (const id of primaryCandidates) {
      stripCandidates.delete(id);
    }

    let downsampledCount = 0;
    let strippedCount = 0;
    let savedBytes = 0;

    for (const id of primaryCandidates) {
      const rec = await FlowDB.getImage(id).catch(() => null);
      if (!rec || rec.slimmed === true) continue;
      let srcBlob = rec.blob;
      if ((!srcBlob || typeof Blob === 'undefined' || !(srcBlob instanceof Blob)) && typeof rec.dataBase64 === 'string' && rec.dataBase64.length > 8192) {
        try {
          const rawB64 = rec.dataBase64.replace(/^data:[^;]+;base64,/i, '');
          const bin = typeof Buffer === 'function' ? Buffer.from(rawB64, 'base64') : Uint8Array.from(atob(rawB64), c => c.charCodeAt(0));
          srcBlob = new Blob([bin], { type: rec.type || 'image/jpeg' });
        } catch (_) { srcBlob = null; }
      }
      if (!srcBlob || !(srcBlob.size > 6144)) continue;
      const mime = String(srcBlob.type || rec.type || '').toLowerCase();
      if (mime.startsWith('audio/') || mime.startsWith('video/')) continue;
      const thumbBlob = await downsampleFn(srcBlob, maxThumbDim, jpegQuality).catch(() => null);
      if (!thumbBlob || !(thumbBlob.size > 0)) continue;
      const origSize = srcBlob.size;
      const nextRec = { ...rec, blob: thumbBlob, type: thumbBlob.type || 'image/jpeg', slimmed: true, slimmedAt: now, origBytes: origSize };
      delete nextRec.dataBase64;
      await FlowDB.putImage(nextRec).catch(() => {});
      downsampledCount += 1;
      savedBytes += Math.max(0, origSize - thumbBlob.size);
    }

    const toDelete = [];
    for (const id of stripCandidates) {
      const rec = await FlowDB.getImage(id).catch(() => null);
      if (!rec) continue;
      const sz = Number(rec.blob?.size || 0) + (typeof rec.dataBase64 === 'string' ? rec.dataBase64.length : 0);
      savedBytes += sz;
      toDelete.push(id);
    }
    if (toDelete.length) {
      await FlowDB.deleteImages(toDelete).catch(() => 0);
      strippedCount = toDelete.length;
    }

    await FlowDB.clearMemoryCaches();
    return {
      ok: true,
      eligibleTasks,
      downsampledCount,
      strippedCount,
      savedBytes,
      protectedCount: protectedIds.size
    };
  }
};
const isUiPageRealm = typeof root.location?.href === 'string' && /\/(?:tasks|sidebar|diagnose|workbench)\.html(?:[?#]|$)/i.test(root.location.href);
let scheduledSweepTimer = null;
FlowDB.scheduleSweep = (delayMs = 30000) => {
  if (!isBrowserRuntime || isUiPageRealm || scheduledSweepTimer) return;
  scheduledSweepTimer = setTimeout(async () => {
    scheduledSweepTimer = null;
    try { await FlowDB.sweepOrphanImages(); }
    catch (err) { console.warn('图片清理未完成，将在下轮重试', err.name); }
  }, Math.max(1000, Number(delayMs) || 30000));
  scheduledSweepTimer?.unref?.();
};
if (isBrowserRuntime && !isUiPageRealm) {
  let sweeping = false;
  const runSweep = async () => {
    if (sweeping) return;
    sweeping = true;
    try { await FlowDB.sweepOrphanImages(); }
    catch (err) { console.warn('图片清理未完成，将在下轮重试', err.name); }
    finally { sweeping = false; }
  };
  // One-shot startup orphan sweep only (zero idle setInterval)
  const gcTimer = setTimeout(runSweep, 8000);
  gcTimer?.unref?.();
}
root.BAMFlowDB = FlowDB;
})(typeof globalThis === 'object' ? globalThis : this);
