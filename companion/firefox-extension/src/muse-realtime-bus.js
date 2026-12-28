/* 火狐多账户管理 · Muse 多账户全双工实时对话总线与防截断调度引擎 v2.1 (v1.8.8 零死锁与零轮询)
 *
 * 核心能力（0 信箱拉取，一步全文直推，0ms 组长忙碌感知合并）：
 * 1. talkToAgent:
 *    - sync_chat: 全文直推目标容器聊天框，按目标账号维护 FIFO 串行队列防并发撞车与双向环路死锁，同步原路返回完整回复与提取回执。
 *    - async_task: 立即生成确定性 dispatchId，走 submitOnly 快速投递（<1.5s 必返 dispatchId），后台异步跟踪回复。
 * 2. MCP 在途防截断锁:
 *    - markMcpCallStart / markMcpCallEnd / isAccountBusyInMcp（支持引用计数、别名同步匹配与 60s 自动过期防泄漏），
 *      供 muse-web.js 在多步工具调用间隙防止 Stop 按钮短暂消失导致 0.6s 假结单。
 * 3. 回执核销与智能组长忙碌感知直推:
 *    - onReceipt 联动 deps.onDispatchResolved 更新 dispatchLog；
 *    - 默认 DEFAULT_BATCH_AGGREGATE_MS = 0（彻底移除 3000ms 人为憋单定时器）；
 *    - 组长空闲时 0ms 立即直推回执；组长正忙（网页忙碌/MCP在途/队列有活跃任务）时非阻塞入缓冲区秒返 { ok:true, queuedForBusyLeader:true }，
 *      组长一空闲（notifyAccountIdle / 队列释放 / 轻量微检）立即将缓冲回执合并为 1 条汇总消息 0ms 一次性送入组长聊天框；
 *    - 若组员完成输出后静止 8s 仍未调用回执工具，自动以最终文本作为 text_reply 兜底直推组长。
 */
(root => {
  'use strict';

  const DEFAULT_SYNC_CHAT_TIMEOUT_MS = 45000;
  const DEFAULT_ASYNC_SUBMIT_TIMEOUT_MS = 1400;
  const DEFAULT_MCP_LOCK_TTL_MS = 60000;
  const DEFAULT_BATCH_AGGREGATE_MS = 0;
  const DEFAULT_BUSY_LEADER_CHECK_MS = 60;
  const DEFAULT_TEXT_FALLBACK_IDLE_MS = 8000;
  const MAX_TRACKED_DISPATCHES = 200;

  const LEADER_KEYWORDS = new Set([
    '组长', '总控组长', '小组长', '主组长', 'leader', 'teamleader', 'mainleader'
  ]);
  const BACKUP_LEADER_KEYWORDS = new Set([
    '副组长', '备用组长', '热备组长', 'backup', 'backupleader'
  ]);

  function normKey(s) {
    return String(s || '').replace(/\s+/g, '').toLowerCase();
  }

  function cleanTargetRef(rawRef) {
    let s = String(rawRef || '').trim();
    s = s.replace(/^[`"'\u201c\u2018]+|[`"'\u201d\u2019]+$/g, '').trim();
    s = s.replace(/^@+/, '').trim();
    s = s.replace(/^[★☆⭐]+\s*/u, '').trim();
    s = s.replace(/^[`"'\u201c\u2018]+|[`"'\u201d\u2019]+$/g, '').trim();
    return s;
  }

  function unrefTimer(tm) {
    if (tm && typeof tm.unref === 'function') {
      try { tm.unref(); } catch (_) {}
    }
    return tm;
  }

  function normalizeFileUrls(rawFiles) {
    if (!rawFiles) return [];
    const list = Array.isArray(rawFiles) ? rawFiles : [rawFiles];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (!item) continue;
      if (typeof item === 'string') {
        const u = item.trim();
        if (u && !seen.has(u)) {
          seen.add(u);
          out.push({ url: u, name: '', mimeType: '' });
        }
      } else if (typeof item === 'object') {
        const u = String(item.url || item.downloadUrl || item.href || '').trim();
        if (u && !seen.has(u)) {
          seen.add(u);
          out.push({
            url: u,
            name: String(item.name || item.filename || '').trim(),
            mimeType: String(item.mimeType || item.type || '').trim()
          });
        }
      }
    }
    return out;
  }

  function extractBamReceiptFromText(text) {
    const s = String(text || '');
    const fenced = /```bam-receipt\s*([\s\S]*?)```/i.exec(s)
      || /```json\s*(\{[\s\S]*?"(?:revisionId|dispatchId)"[\s\S]*?"status"[\s\S]*?\})\s*```/i.exec(s);
    if (!fenced) return null;
    try {
      const obj = JSON.parse(fenced[1].trim());
      if (!obj || typeof obj !== 'object' || !obj.status) return null;
      return obj;
    } catch (_) {
      return null;
    }
  }

  function statusBadge(status) {
    const st = String(status || '').toLowerCase();
    if (st === 'done') return '✅ done';
    if (st === 'partial') return '🟡 partial';
    if (st === 'blocked') return '⛔ blocked';
    if (st === 'failed') return '❌ failed';
    if (st === 'text_reply') return '💬 text_reply';
    return st || 'done';
  }

  function formatDeliveryLine(delivery) {
    if (!delivery || typeof delivery !== 'object') return '';
    const parts = [];
    if (delivery.newVersion || delivery.version) parts.push(String(delivery.newVersion || delivery.version));
    if (delivery.resolution) parts.push(String(delivery.resolution));
    if (delivery.durationSec != null && Number.isFinite(Number(delivery.durationSec))) {
      parts.push(`${Number(delivery.durationSec)}s`);
    }
    const url = String(delivery.artifactUrl || delivery.downloadUrl || delivery.videoUrl || delivery.url || '').trim();
    if (url) parts.push(url);
    if (Array.isArray(delivery.fileUrls) && delivery.fileUrls.length) {
      for (const u of delivery.fileUrls.slice(0, 5)) {
        const s = typeof u === 'string' ? u.trim() : String(u?.downloadUrl || u?.url || '').trim();
        if (s && s !== url) parts.push(s);
      }
    }
    return parts.join(' | ');
  }

  function formatItemsCompact(items) {
    if (!Array.isArray(items) || !items.length) return '';
    return items.slice(0, 8).map((it, i) => {
      if (!it || typeof it !== 'object') return `#${i + 1} ${String(it || '')}`;
      const idx = it.index != null ? `#${it.index}` : (it.slotId || `#${i + 1}`);
      const st = String(it.status || 'done');
      const note = String(it.note || '').replace(/\s+/g, ' ').trim();
      return note ? `${idx} ${st}（${note.slice(0, 60)}）` : `${idx} ${st}`;
    }).join('；');
  }

  function formatReceiptForLeader(records, meta = {}) {
    const list = Array.isArray(records) ? records.filter(Boolean) : (records ? [records] : []);
    if (!list.length) return '';

    if (list.length === 1 && !meta.forceBatchHeader) {
      const r = list[0];
      const idTag = r.dispatchId || r.revisionId || r.taskId || 'unknown';
      const who = r.executor || r.targetLabel || r.targetAccountId || '组员';
      const isFallback = r.receiptStatus === 'text_reply' || r.status === 'text_reply';
      const progressNote = (meta.totalInBatch > 1)
        ? `（批次进度 ${meta.resolvedInBatch || 1}/${meta.totalInBatch}）`
        : '';

      if (isFallback) {
        const cleanReply = String(r.replyText || r.summary || '').trim();
        const body = cleanReply
          ? (cleanReply.length > 800 ? `${cleanReply.slice(0, 800)}…` : cleanReply)
          : '（组员已完成回复，但未调用回执工具且无有效文本）';
        return [
          `【组员文本回复 #${idTag}】${progressNote}执行人：${who} | 状态：${statusBadge('text_reply')}（未调回执工具，系统自动兜底）`,
          `回复：${body}`
        ].join('\n');
      }

      const lines = [
        `【组员回执 #${idTag}】${progressNote}执行人：${who} | 状态：${statusBadge(r.status)}（${r.receiptStatus || 'structured'}）`
      ];
      const sum = String(r.summary || '').replace(/\s+/g, ' ').trim();
      if (sum) lines.push(`摘要：${sum.slice(0, 400)}`);
      const delLine = formatDeliveryLine(r.delivery);
      if (delLine) lines.push(`交付：${delLine}`);
      const itemsLine = formatItemsCompact(r.items);
      if (itemsLine) lines.push(`明细：${itemsLine}`);
      if (!sum && !delLine && !itemsLine && r.replyText) {
        lines.push(`回复：${String(r.replyText).trim().slice(0, 400)}`);
      }
      return lines.join('\n');
    }

    const batchTitle = meta.batchKey ? ` · ${meta.batchKey}` : '';
    const progress = meta.totalInBatch > 0
      ? `（${meta.resolvedInBatch || list.length}/${meta.totalInBatch} 已完成）`
      : `（共 ${list.length} 条）`;
    const lines = [`【批次组员回执汇总${batchTitle}${progress}】`];
    list.forEach((r, idx) => {
      const idTag = r.dispatchId || r.revisionId || r.taskId || `item_${idx + 1}`;
      const who = r.executor || r.targetLabel || r.targetAccountId || '组员';
      const modeTag = r.receiptStatus === 'text_reply' ? 'text_reply 兜底' : (r.receiptStatus || 'structured');
      const parts = [`${idx + 1}. [${who} · #${idTag}] ${statusBadge(r.status)}（${modeTag}）`];
      const sum = String(r.summary || r.replyText || '').replace(/\s+/g, ' ').trim();
      if (sum) parts.push(`摘要：${sum.slice(0, 180)}`);
      const delLine = formatDeliveryLine(r.delivery);
      if (delLine) parts.push(`交付：${delLine}`);
      const itemsLine = formatItemsCompact(r.items);
      if (itemsLine) parts.push(`明细：${itemsLine}`);
      lines.push(parts.join('｜'));
    });
    return lines.join('\n');
  }

  function createRealtimeBus(initialDeps = {}) {
    const deps = { ...initialDeps };
    const now = () => (typeof deps.now === 'function' ? Number(deps.now()) : Date.now());
    const log = (lvl, msg, extra) => {
      try { deps.log?.(lvl, '实时对话总线 | ' + msg, extra); } catch (_) {}
    };

    let dispatchSeq = 0;
    let mcpCallSeq = 0;
    const accountQueues = new Map(); // accountId -> tail Promise (FIFO serial per container)
    const activeSyncEdges = new Map(); // fromAccountId -> Map<targetAccountId, count>
    const dispatches = new Map(); // dispatchId -> dispatch record
    const pendingFallbackTimers = new Map(); // dispatchId -> timeout handle
    const pendingLeaderBatches = new Map(); // bucketKey -> { leaderAccountId, batchKey, records: [], timer }
    const leaderReceiptInbox = new Map(); // leaderAccountId -> { leaderAccountId, records: [], timer }
    const activeMcpCalls = []; // [{ token, rawRef, accountId, keys: Set<string>, startedAt, expiresAt }]
    let mcpSweepTimer = null;

    // Sync cache for alias <-> accountId lookups (keeps markMcpCallStart / isAccountBusyInMcp 100% synchronous)
    const aliasToAccountId = new Map(); // normKey -> accountId
    const accountAliases = new Map(); // accountId -> Set<string> (raw + normKeys)

    function updateDeps(partial = {}) {
      if (partial && typeof partial === 'object') {
        Object.assign(deps, partial);
      }
    }

    function nextDispatchId() {
      dispatchSeq += 1;
      const ts = now().toString(36);
      const seq = dispatchSeq.toString(36).padStart(2, '0');
      return `dp_${ts}_${seq}`;
    }

    function recordAliasMapping(accountId, ...labels) {
      const aid = String(accountId || '').trim();
      if (!aid) return;
      let set = accountAliases.get(aid);
      if (!set) {
        set = new Set();
        accountAliases.set(aid, set);
      }
      set.add(aid);
      set.add(normKey(aid));
      for (const lbl of labels) {
        const clean = cleanTargetRef(lbl);
        if (!clean) continue;
        set.add(clean);
        const nk = normKey(clean);
        if (nk) {
          set.add(nk);
          aliasToAccountId.set(nk, aid);
        }
      }
    }

    function warmAliasCacheFromCatalog(accounts = [], cfg = null) {
      if (Array.isArray(accounts)) {
        for (const a of accounts) {
          if (!a || !a.id) continue;
          recordAliasMapping(a.id, a.label, a.name, a.alias, a.memberId, a.slotCode);
        }
      }
      if (cfg && typeof cfg === 'object') {
        if (Array.isArray(cfg.members)) {
          cfg.members.forEach((m, idx) => {
            if (!m || !m.id) return;
            recordAliasMapping(m.id, m.alias, m.memberId, m.slotCode, `muse_slot_${idx + 1}`);
          });
        }
      }
    }

    function resolveAccountIdSync(rawRef) {
      const ref = cleanTargetRef(rawRef);
      if (!ref) return '';
      if (typeof deps.resolveAccountIdSync === 'function') {
        try {
          const hit = deps.resolveAccountIdSync(ref);
          if (hit && typeof hit === 'string') return hit.trim();
        } catch (_) {}
      }
      if (typeof deps.resolveAccountId === 'function') {
        try {
          const maybe = deps.resolveAccountId(ref);
          if (maybe && typeof maybe === 'string') return maybe.trim();
        } catch (_) {}
      }
      if (accountAliases.has(ref)) return ref;
      const nk = normKey(ref);
      if (aliasToAccountId.has(nk)) return aliasToAccountId.get(nk);
      if (/^firefox-container-\d+$/i.test(ref)) return ref;
      return '';
    }

    async function getAccountsAndCfg() {
      let accounts = [];
      let cfg = null;
      try {
        if (typeof deps.getAccounts === 'function') {
          const res = await deps.getAccounts();
          accounts = Array.isArray(res) ? res : (Array.isArray(res?.accounts) ? res.accounts : []);
        } else if (deps.museWeb && typeof deps.museWeb.listAllContainers === 'function') {
          const res = await deps.museWeb.listAllContainers();
          accounts = Array.isArray(res?.accounts) ? res.accounts : [];
        }
      } catch (_) {}
      try {
        if (typeof deps.getConfig === 'function') {
          cfg = await deps.getConfig();
        }
      } catch (_) {}
      warmAliasCacheFromCatalog(accounts, cfg);
      return { accounts, cfg };
    }

    function lookupLabelFromCatalog(accountId, accounts = [], cfg = null) {
      const aid = String(accountId || '').trim();
      if (!aid) return '';
      if (typeof deps.getLabel === 'function') {
        try {
          const l = deps.getLabel(aid);
          if (l && typeof l === 'string' && l.trim()) return l.trim();
        } catch (_) {}
      }
      const m = Array.isArray(cfg?.members) ? cfg.members.find(x => x && x.id === aid) : null;
      if (m?.alias) return String(m.alias).trim();
      const a = Array.isArray(accounts) ? accounts.find(x => x && x.id === aid) : null;
      if (a?.label || a?.name) return String(a.label || a.name).trim();
      if (cfg && (aid === cfg.leaderId || (Array.isArray(cfg.workGroups) && cfg.workGroups.some(g => g?.leaderId === aid)))) {
        return '★ 组长';
      }
      if (cfg && aid === cfg.backupLeaderId) return '副组长';
      return aid;
    }

    async function resolveLeaderAccountId({ accountId = '', fromAgent = '', groupId = '', groupName = '', dispatchId = '' } = {}) {
      if (typeof deps.resolveLeader === 'function') {
        try {
          const res = await deps.resolveLeader({ accountId, fromAgent, groupId, groupName, dispatchId });
          if (res && typeof res === 'string' && res.trim()) return res.trim();
          if (res && typeof res === 'object' && res.accountId) return String(res.accountId).trim();
        } catch (_) {}
      }
      const { cfg } = await getAccountsAndCfg();
      if (!cfg || typeof cfg !== 'object') return '';
      const wgs = Array.isArray(cfg.workGroups) ? cfg.workGroups : [];
      if (groupId || groupName) {
        const nkId = normKey(groupId);
        const nkName = normKey(groupName);
        const hit = wgs.find(g => g && ((groupId && g.id === groupId) || (nkId && normKey(g.id) === nkId) || (nkName && normKey(g.name) === nkName)));
        if (hit?.leaderId) return String(hit.leaderId).trim();
      }
      if (accountId) {
        const hit = wgs.find(g => g && (g.leaderId === accountId || (Array.isArray(g.memberIds) && g.memberIds.includes(accountId))));
        if (hit?.leaderId) return String(hit.leaderId).trim();
      }
      const firstWgLeader = wgs.find(g => g && g.leaderId);
      if (firstWgLeader?.leaderId) return String(firstWgLeader.leaderId).trim();
      return String(cfg.leaderId || cfg.backupLeaderId || '').trim();
    }

    async function resolveAgentTarget(rawRef, opts = {}) {
      const original = String(rawRef || '').trim();
      const ref = cleanTargetRef(original);
      if (!ref) return { accountId: '', label: '', isLeader: false };

      const nk = normKey(ref);
      const fromAccountId = String(opts.fromAccountId || '').trim();

      // 1. Leader / backup leader keywords
      if (LEADER_KEYWORDS.has(nk)) {
        const lid = await resolveLeaderAccountId({ accountId: fromAccountId, fromAgent: opts.fromAgent || '' });
        if (lid) {
          const { accounts, cfg } = await getAccountsAndCfg();
          const label = lookupLabelFromCatalog(lid, accounts, cfg);
          recordAliasMapping(lid, label, '组长');
          return { accountId: lid, label, isLeader: true };
        }
      }
      if (BACKUP_LEADER_KEYWORDS.has(nk)) {
        const { accounts, cfg } = await getAccountsAndCfg();
        const bid = String(cfg?.backupLeaderId || cfg?.leaderId || '').trim();
        if (bid) {
          const label = lookupLabelFromCatalog(bid, accounts, cfg);
          recordAliasMapping(bid, label, '副组长');
          return { accountId: bid, label, isLeader: true };
        }
      }

      // 2. Explicit custom resolver in deps
      if (typeof deps.resolveTarget === 'function') {
        try {
          const custom = await deps.resolveTarget(ref, opts);
          if (custom) {
            if (typeof custom === 'string' && custom.trim()) {
              const aid = custom.trim();
              const { accounts, cfg } = await getAccountsAndCfg();
              const label = lookupLabelFromCatalog(aid, accounts, cfg);
              recordAliasMapping(aid, ref, label);
              return { accountId: aid, label, isLeader: Boolean(cfg && (aid === cfg.leaderId || aid === cfg.backupLeaderId)) };
            }
            if (typeof custom === 'object' && custom.accountId) {
              const aid = String(custom.accountId).trim();
              const label = String(custom.label || '').trim() || aid;
              recordAliasMapping(aid, ref, label);
              return { accountId: aid, label, isLeader: Boolean(custom.isLeader) };
            }
          }
        } catch (_) {}
      }

      // 3. Account ID resolver + built-in 4-in-1 catalog matching
      const { accounts, cfg } = await getAccountsAndCfg();
      let resolvedId = '';
      if (typeof deps.resolveAccountId === 'function') {
        try {
          const r = await deps.resolveAccountId(ref, accounts);
          if (r && typeof r === 'string') resolvedId = r.trim();
        } catch (_) {}
      }
      if (!resolvedId) {
        const refLower = ref.toLowerCase();
        const members = Array.isArray(cfg?.members) ? cfg.members : [];
        const workGroups = Array.isArray(cfg?.workGroups) ? cfg.workGroups : [];
        const exactAcct = accounts.find(a => a && a.id === ref);
        if (exactAcct) {
          resolvedId = exactAcct.id;
        } else {
          const knownIds = [
            cfg?.leaderId,
            cfg?.backupLeaderId,
            ...members.map(m => m && m.id),
            ...workGroups.flatMap(g => [g && g.leaderId, ...(Array.isArray(g?.memberIds) ? g.memberIds : [])])
          ].filter(Boolean);
          if (knownIds.includes(ref)) resolvedId = ref;
        }
        if (!resolvedId) {
          const byCode = accounts.find(a => a && (
            (a.memberId && String(a.memberId).trim().toLowerCase() === refLower)
            || (a.slotCode && String(a.slotCode).trim().toLowerCase() === refLower)
          )) || members.find(m => m && (
            (m.memberId && String(m.memberId).trim().toLowerCase() === refLower)
            || (m.slotCode && String(m.slotCode).trim().toLowerCase() === refLower)
          ));
          if (byCode?.id) resolvedId = byCode.id;
        }
        if (!resolvedId) {
          const slotMatch = /^muse_slot_(\d+)$/i.exec(ref);
          if (slotMatch) {
            const idx = Math.max(0, Number(slotMatch[1]) - 1);
            if (members[idx]?.id) resolvedId = members[idx].id;
            else {
              const nonLeaders = accounts.filter(a => a && a.id && a.id !== cfg?.leaderId && a.id !== cfg?.backupLeaderId);
              if (nonLeaders[idx]?.id) resolvedId = nonLeaders[idx].id;
              else if (accounts[idx]?.id) resolvedId = accounts[idx].id;
            }
          }
        }
        if (!resolvedId) {
          const exactMember = members.find(m => m && String(m.alias || '').trim().toLowerCase() === refLower);
          if (exactMember?.id) resolvedId = exactMember.id;
        }
        if (!resolvedId) {
          const exactAcctLbl = accounts.find(a => a && (
            String(a.label || '').trim().toLowerCase() === refLower
            || String(a.name || '').trim().toLowerCase() === refLower
          ));
          if (exactAcctLbl?.id) resolvedId = exactAcctLbl.id;
        }
        if (!resolvedId && nk) {
          const nkMember = members.find(m => m && normKey(m.alias) === nk);
          if (nkMember?.id) resolvedId = nkMember.id;
        }
        if (!resolvedId && nk) {
          const nkAcct = accounts.find(a => a && (normKey(a.label) === nk || normKey(a.name) === nk));
          if (nkAcct?.id) resolvedId = nkAcct.id;
        }
        if (!resolvedId && nk) {
          const partialMembers = members.filter(m => m && normKey(m.alias).includes(nk));
          if (partialMembers.length === 1) resolvedId = partialMembers[0].id;
          else {
            const partialAccts = accounts.filter(a => a && (normKey(a.label).includes(nk) || normKey(a.name).includes(nk)));
            if (partialAccts.length === 1) resolvedId = partialAccts[0].id;
          }
        }
      }

      if (!resolvedId) return { accountId: '', label: '', isLeader: false };
      const label = lookupLabelFromCatalog(resolvedId, accounts, cfg);
      recordAliasMapping(resolvedId, ref, label);
      const isLeader = Boolean(cfg && (
        resolvedId === cfg.leaderId
        || resolvedId === cfg.backupLeaderId
        || (Array.isArray(cfg.workGroups) && cfg.workGroups.some(g => g?.leaderId === resolvedId))
      ));
      return { accountId: resolvedId, label, isLeader };
    }

    // -------------------------------------------------------------------------
    // 1. Per-Account FIFO Turn Queue & Sync Deadlock Cycle Detection
    // -------------------------------------------------------------------------
    function enqueueAccountTurn(accountId, taskFn) {
      const key = String(accountId || '').trim();
      if (!key) return Promise.resolve().then(taskFn);
      const prev = accountQueues.get(key) || Promise.resolve();
      const run = prev.catch(() => {}).then(() => taskFn());
      const tail = run.then(() => {}, () => {});
      accountQueues.set(key, tail);
      tail.then(() => {
        if (accountQueues.get(key) === tail) {
          accountQueues.delete(key);
          scheduleIdleFlushCheck(key);
        }
      });
      return run;
    }

    function wouldCreateSyncCycle(fromId, targetId) {
      if (!fromId || !targetId) return false;
      if (fromId === targetId) return true;
      const visited = new Set();
      const stack = [targetId];
      while (stack.length) {
        const cur = stack.pop();
        if (cur === fromId) return true;
        if (visited.has(cur)) continue;
        visited.add(cur);
        const nextMap = activeSyncEdges.get(cur);
        if (nextMap) {
          for (const [nxt, cnt] of nextMap.entries()) {
            if (cnt > 0 && !visited.has(nxt)) stack.push(nxt);
          }
        }
      }
      return false;
    }

    function addSyncEdge(fromId, targetId) {
      if (!fromId || !targetId) return;
      let m = activeSyncEdges.get(fromId);
      if (!m) {
        m = new Map();
        activeSyncEdges.set(fromId, m);
      }
      m.set(targetId, (m.get(targetId) || 0) + 1);
    }

    function removeSyncEdge(fromId, targetId) {
      if (!fromId || !targetId) return;
      const m = activeSyncEdges.get(fromId);
      if (!m) return;
      const next = (m.get(targetId) || 0) - 1;
      if (next <= 0) m.delete(targetId);
      else m.set(targetId, next);
      if (m.size === 0) activeSyncEdges.delete(fromId);
    }

    // -------------------------------------------------------------------------
    // 2. Transport Helpers (Direct Full-Text Push -> Target Container Chatbox)
    // -------------------------------------------------------------------------
    function buildDirectPrompt({ mode, fromLabel, message, fileUrls, dispatchId, taskId, title, requireReceipt }) {
      const files = normalizeFileUrls(fileUrls);
      const msg = String(message || '').trim();
      const alreadyHasFiles = files.length > 0 && files.every(f => msg.includes(f.url));
      const filesBlock = (files.length && !alreadyHasFiles)
        ? ('附件直链（直接读取）：\n' + files.map(f => (f.name ? `- ${f.name}: ${f.url}` : `- ${f.url}`)).join('\n'))
        : '';

      if (mode === 'async_task') {
        const hasStructuredHeader = /^(?:【(?:协同派单|任务派单)|\[组长指令\])/.test(msg);
        const parts = [];
        if (!hasStructuredHeader) {
          const head = `【任务派单 #${dispatchId}${fromLabel ? ` · 来自 ${fromLabel}` : ''}】${title ? ` ${title}` : ''}`;
          parts.push(head);
          if (taskId && taskId !== dispatchId) parts.push(`任务编号：${taskId}`);
        }
        if (msg) parts.push(msg);
        if (filesBlock) parts.push(filesBlock);
        if (requireReceipt !== false && !/bam_report_revision_result/i.test(msg)) {
          const refId = taskId || dispatchId;
          parts.push(`完成后请调 bam_report_revision_result(revisionId="${refId}", status="done", summary="...") 回执。`);
        }
        return parts.join('\n');
      }

      // sync_chat: direct real-time conversation prompt (zero mailbox / zero pull)
      const parts = [];
      const tag = dispatchId ? ` #${dispatchId}` : '';
      parts.push(`【实时对话 · 来自 ${fromLabel || '团队成员'}${tag}】`);
      if (msg) parts.push(msg);
      if (filesBlock) parts.push(filesBlock);
      return parts.join('\n');
    }

    async function invokeDirectTransport(targetAccountId, promptText, opts = {}) {
      if (opts.submitOnly && typeof deps.submitDirect === 'function') {
        return await deps.submitDirect(targetAccountId, promptText, opts);
      }
      if (typeof deps.sendDirect === 'function') {
        return await deps.sendDirect(targetAccountId, promptText, opts);
      }
      if (deps.museWeb && typeof deps.museWeb.ask === 'function') {
        return await deps.museWeb.ask({
          accountId: targetAccountId,
          strictAccount: true,
          cleanPrompt: true,
          prompt: promptText,
          images: Array.isArray(opts.images) ? opts.images : [],
          timeoutMs: opts.timeoutMs,
          submitOnly: Boolean(opts.submitOnly),
          onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : undefined,
          onStream: typeof opts.onStream === 'function' ? opts.onStream : undefined
        });
      }
      throw Error('实时对话传输层未初始化（缺少 deps.sendDirect 或 deps.museWeb.ask）');
    }

    // -------------------------------------------------------------------------
    // 3. MCP In-Flight Anti-Truncation Lock (60s auto-TTL leak prevention)
    // -------------------------------------------------------------------------
    function pruneExpiredMcpCalls() {
      const ts = now();
      let changed = false;
      for (let i = activeMcpCalls.length - 1; i >= 0; i--) {
        if (ts >= activeMcpCalls[i].expiresAt) {
          activeMcpCalls.splice(i, 1);
          changed = true;
        }
      }
      if (activeMcpCalls.length === 0 && mcpSweepTimer) {
        clearInterval(mcpSweepTimer);
        mcpSweepTimer = null;
      }
      return changed;
    }

    function ensureMcpSweepTimer() {
      if (mcpSweepTimer || activeMcpCalls.length === 0) return;
      const ttl = Math.max(1000, Number(deps.mcpLockTtlMs || DEFAULT_MCP_LOCK_TTL_MS));
      const intervalMs = Math.max(1000, Math.min(10000, Math.floor(ttl / 3)));
      mcpSweepTimer = unrefTimer(setInterval(() => {
        pruneExpiredMcpCalls();
      }, intervalMs));
    }

    function countBusyForAccount(accountId) {
      const aid = String(accountId || '').trim();
      if (!aid) return 0;
      const nkAid = normKey(aid);
      const cached = accountAliases.get(aid);
      let extraAliases = null;
      if (typeof deps.getAccountAliasesSync === 'function') {
        try { extraAliases = deps.getAccountAliasesSync(aid); } catch (_) {}
      }
      let count = 0;
      for (const entry of activeMcpCalls) {
        if (entry.accountId === aid || entry.keys.has(aid) || (nkAid && entry.keys.has(nkAid))) {
          count += 1;
          continue;
        }
        let matched = false;
        if (cached) {
          for (const k of cached) {
            if (entry.keys.has(k)) { matched = true; break; }
          }
        }
        if (!matched && Array.isArray(extraAliases)) {
          for (const a of extraAliases) {
            const c = cleanTargetRef(a);
            if (c && (entry.keys.has(c) || entry.keys.has(normKey(c)))) {
              matched = true;
              break;
            }
          }
        }
        if (matched) count += 1;
      }
      return count;
    }

    function markMcpCallStart(agentRef, opts = {}) {
      pruneExpiredMcpCalls();
      const rawRef = String(opts.accountId || agentRef || '').trim();
      const cleaned = cleanTargetRef(rawRef);
      if (!cleaned) return '';

      const ttlMs = Math.max(500, Number(opts.ttlMs || deps.mcpLockTtlMs || DEFAULT_MCP_LOCK_TTL_MS));
      const startedAt = now();
      const accountId = String(opts.accountId || resolveAccountIdSync(cleaned) || '').trim();
      const keys = new Set();
      keys.add(rawRef);
      keys.add(cleaned);
      const nk = normKey(cleaned);
      if (nk) keys.add(nk);
      if (accountId) {
        keys.add(accountId);
        keys.add(normKey(accountId));
        const known = accountAliases.get(accountId);
        if (known) {
          for (const k of known) keys.add(k);
        }
      }

      mcpCallSeq += 1;
      const token = `mcp_${startedAt.toString(36)}_${mcpCallSeq.toString(36)}`;
      const entry = {
        token,
        rawRef,
        accountId,
        keys,
        startedAt,
        expiresAt: startedAt + ttlMs
      };
      activeMcpCalls.push(entry);
      ensureMcpSweepTimer();

      // Best-effort async resolution if alias was not yet in sync cache
      if (!accountId && (typeof deps.resolveTarget === 'function' || typeof deps.getAccounts === 'function' || deps.museWeb)) {
        void resolveAgentTarget(cleaned).then(res => {
          if (!res?.accountId) return;
          if (!activeMcpCalls.includes(entry)) return;
          entry.accountId = res.accountId;
          entry.keys.add(res.accountId);
          entry.keys.add(normKey(res.accountId));
          if (res.label) {
            entry.keys.add(res.label);
            entry.keys.add(normKey(res.label));
          }
        }).catch(() => {});
      }

      try {
        deps.onMcpLockChange?.({
          accountId: accountId || cleaned,
          token,
          busy: true,
          count: countBusyForAccount(accountId || cleaned)
        });
      } catch (_) {}

      return token;
    }

    function markMcpCallEnd(agentRefOrToken, maybeToken = '') {
      pruneExpiredMcpCalls();
      const tok = String(maybeToken || '').trim();
      const refRaw = String(agentRefOrToken || '').trim();
      if (!tok && !refRaw) return false;

      let idx = -1;
      if (tok) {
        idx = activeMcpCalls.findIndex(e => e.token === tok);
      }
      if (idx < 0 && refRaw) {
        idx = activeMcpCalls.findIndex(e => e.token === refRaw);
      }
      if (idx < 0 && refRaw) {
        const cleaned = cleanTargetRef(refRaw);
        const nk = normKey(cleaned);
        const resolved = resolveAccountIdSync(cleaned);
        idx = activeMcpCalls.findIndex(e => (
          (resolved && e.accountId === resolved)
          || e.rawRef === refRaw
          || e.keys.has(refRaw)
          || (cleaned && e.keys.has(cleaned))
          || (nk && e.keys.has(nk))
        ));
      }
      if (idx < 0) return false;

      const [removed] = activeMcpCalls.splice(idx, 1);
      if (activeMcpCalls.length === 0 && mcpSweepTimer) {
        clearInterval(mcpSweepTimer);
        mcpSweepTimer = null;
      }

      const keyId = removed.accountId || cleanTargetRef(removed.rawRef);
      const remaining = countBusyForAccount(keyId);
      try {
        deps.onMcpLockChange?.({
          accountId: keyId,
          token: removed.token,
          busy: remaining > 0,
          count: remaining
        });
      } catch (_) {}

      if (remaining === 0) {
        scheduleIdleFlushCheck(removed.accountId || keyId);
      }

      return true;
    }

    function isAccountBusyInMcp(accountId) {
      pruneExpiredMcpCalls();
      return countBusyForAccount(accountId) > 0;
    }

    function getActiveMcpCalls() {
      pruneExpiredMcpCalls();
      return activeMcpCalls.map(e => ({
        token: e.token,
        rawRef: e.rawRef,
        accountId: e.accountId,
        startedAt: e.startedAt,
        expiresAt: e.expiresAt
      }));
    }

    // -------------------------------------------------------------------------
    // 4. Dispatch Tracking, 3s Micro-Batching & 8s Quiet Text Fallback
    // -------------------------------------------------------------------------
    function pruneDispatches() {
      if (dispatches.size <= MAX_TRACKED_DISPATCHES) return;
      const keys = [...dispatches.keys()];
      const overflow = dispatches.size - MAX_TRACKED_DISPATCHES;
      for (let i = 0; i < overflow; i++) {
        const k = keys[i];
        const rec = dispatches.get(k);
        if (rec && rec.status === 'running') continue;
        cancelTextFallback(k);
        dispatches.delete(k);
      }
    }

    function snapshotRecord(rec) {
      if (!rec) return null;
      return {
        dispatchId: rec.dispatchId,
        revisionId: rec.revisionId || '',
        taskId: rec.taskId || '',
        title: rec.title || '',
        batchKey: rec.batchKey || '',
        expectedCount: rec.expectedCount || 1,
        fromAgent: rec.fromAgent || '',
        fromAccountId: rec.fromAccountId || '',
        leaderAccountId: rec.leaderAccountId || '',
        targetAccountId: rec.targetAccountId || '',
        targetLabel: rec.targetLabel || '',
        executor: rec.executor || rec.targetLabel || '',
        mode: rec.mode || 'async_task',
        status: rec.status,
        receiptStatus: rec.receiptStatus,
        receipt: rec.receipt || null,
        delivery: rec.delivery || null,
        items: Array.isArray(rec.items) ? rec.items : [],
        summary: rec.summary || '',
        replyText: rec.replyText || '',
        error: rec.error || '',
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        resolvedAt: rec.resolvedAt || 0,
        leaderPushedAt: rec.leaderPushedAt || 0
      };
    }

    function cancelTextFallback(dispatchId) {
      const tm = pendingFallbackTimers.get(dispatchId);
      if (tm) {
        clearTimeout(tm);
        pendingFallbackTimers.delete(dispatchId);
      }
    }

    function registerDispatch(info = {}) {
      const did = String(info.dispatchId || nextDispatchId()).trim();
      const ts = now();
      const rec = {
        dispatchId: did,
        revisionId: String(info.revisionId || '').replace(/^#+/, '').trim(),
        taskId: String(info.taskId || '').trim(),
        title: String(info.title || '').trim(),
        batchKey: String(info.batchKey || info.batchId || '').trim(),
        expectedCount: Math.max(1, Number(info.expectedCount || 1)),
        fromAgent: String(info.fromAgent || '').trim(),
        fromAccountId: String(info.fromAccountId || '').trim(),
        leaderAccountId: String(info.leaderAccountId || info.fromAccountId || '').trim(),
        targetAccountId: String(info.targetAccountId || '').trim(),
        targetLabel: String(info.targetLabel || info.targetAccountId || '').trim(),
        executor: String(info.executor || info.targetLabel || '').trim(),
        mode: String(info.mode || 'async_task'),
        status: String(info.status || 'running'),
        receiptStatus: String(info.receiptStatus || 'pending'),
        receipt: info.receipt || null,
        delivery: info.delivery || null,
        items: Array.isArray(info.items) ? info.items : [],
        summary: String(info.summary || '').trim(),
        replyText: String(info.replyText || '').trim(),
        error: String(info.error || '').trim(),
        createdAt: Number(info.createdAt || ts),
        updatedAt: ts,
        resolvedAt: 0,
        leaderPushedAt: 0,
        _fallbackDeferrals: 0
      };
      if (rec.targetAccountId && rec.targetLabel) {
        recordAliasMapping(rec.targetAccountId, rec.targetLabel);
      }
      dispatches.set(did, rec);
      pruneDispatches();
      return rec;
    }

    function findMatchingDispatch({ dispatchId = '', revisionId = '', taskId = '', executorAccountId = '', executor = '' } = {}) {
      const ids = [dispatchId, revisionId, taskId]
        .map(x => String(x || '').replace(/^#+/, '').trim())
        .filter(Boolean);

      for (const id of ids) {
        if (dispatches.has(id)) return dispatches.get(id);
      }
      if (ids.length) {
        const list = [...dispatches.values()].reverse();
        for (const id of ids) {
          const hit = list.find(d => d.dispatchId === id || d.taskId === id || d.revisionId === id);
          if (hit) return hit;
        }
      }

      const execAid = String(executorAccountId || '').trim() || resolveAccountIdSync(executor);
      const execNk = normKey(cleanTargetRef(executor));
      if (execAid || execNk) {
        const list = [...dispatches.values()].reverse();
        const runningHit = list.find(d => d.status === 'running' && (
          (execAid && d.targetAccountId === execAid)
          || (execNk && (normKey(d.targetLabel) === execNk || normKey(d.executor) === execNk))
        ));
        if (runningHit) return runningHit;
      }
      return null;
    }

    async function pushTextToLeader(leaderAccountId, text, records, meta = {}) {
      if (!leaderAccountId || !text) return { ok: false, skipped: true };
      const isFallback = records.every(r => r.receiptStatus === 'text_reply' || r.status === 'text_reply');
      const snapReceipts = records.map(snapshotRecord);

      return await enqueueAccountTurn(leaderAccountId, async () => {
        try {
          if (typeof deps.pushToLeader === 'function') {
            await deps.pushToLeader({
              leaderAccountId,
              text,
              receipts: snapReceipts,
              batchKey: meta.batchKey || '',
              isFallback
            });
          } else {
            await invokeDirectTransport(leaderAccountId, text, {
              submitOnly: true,
              isReceiptPush: true,
              displayText: text,
              timeoutMs: Math.max(10000, Number(deps.defaultSyncTimeoutMs || DEFAULT_SYNC_CHAT_TIMEOUT_MS))
            });
          }
          const pushedAt = now();
          for (const r of records) {
            r.leaderPushedAt = pushedAt;
            r.updatedAt = pushedAt;
          }
          if (typeof deps.onLeaderPush === 'function') {
            try {
              await deps.onLeaderPush({
                leaderAccountId,
                text,
                receipts: snapReceipts,
                batchKey: meta.batchKey || '',
                isFallback
              });
            } catch (_) {}
          }
          return { ok: true, leaderAccountId, pushedCount: records.length, text };
        } catch (err) {
          log('warn', `回执直推组长(${leaderAccountId})失败: ${err?.message || err}`);
          return { ok: false, leaderAccountId, error: String(err?.message || err) };
        }
      });
    }

    function getBatchStats(leaderAccountId, batchKey) {
      if (!batchKey) return { totalInBatch: 1, resolvedInBatch: 1, siblings: [] };
      const siblings = [...dispatches.values()].filter(d => (
        d.batchKey === batchKey
        && (!leaderAccountId || !d.leaderAccountId || d.leaderAccountId === leaderAccountId)
      ));
      const maxExpected = siblings.reduce((mx, d) => Math.max(mx, Number(d.expectedCount || 1)), 1);
      const totalInBatch = Math.max(siblings.length, maxExpected);
      const resolvedInBatch = siblings.filter(d => d.status !== 'running').length;
      return { totalInBatch, resolvedInBatch, siblings };
    }

    function isAccountBusy(accountId) {
      const aid = String(accountId || '').trim();
      if (!aid) return false;
      if (typeof deps.isAccountBusy === 'function') {
        try { if (deps.isAccountBusy(aid)) return true; } catch (_) {}
      } else if (deps.museWeb && typeof deps.museWeb.isAccountBusy === 'function') {
        try { if (deps.museWeb.isAccountBusy(aid)) return true; } catch (_) {}
      }
      if (isAccountBusyInMcp(aid)) return true;
      if (accountQueues.has(aid)) return true;
      return false;
    }

    function scheduleIdleFlushCheck(accountId = '') {
      if (!leaderReceiptInbox.size) return;
      const targetId = String(accountId || '').trim();
      const candidates = targetId && leaderReceiptInbox.has(targetId)
        ? [targetId]
        : [...leaderReceiptInbox.keys()];
      for (const lid of candidates) {
        if (!leaderReceiptInbox.has(lid)) continue;
        if (!isAccountBusy(lid)) {
          queueMicrotask(() => {
            void flushBusyLeaderInbox(lid).catch(() => {});
          });
        }
      }
    }

    function ensureBusyLeaderWatcher(leaderAccountId) {
      const inbox = leaderReceiptInbox.get(leaderAccountId);
      if (!inbox || inbox.timer) return;
      const checkMs = Math.max(15, Number(deps.busyLeaderCheckMs ?? DEFAULT_BUSY_LEADER_CHECK_MS));
      inbox.timer = unrefTimer(setInterval(() => {
        if (!leaderReceiptInbox.has(leaderAccountId)) {
          clearInterval(inbox.timer);
          inbox.timer = null;
          return;
        }
        if (!isAccountBusy(leaderAccountId)) {
          void flushBusyLeaderInbox(leaderAccountId).catch(() => {});
        }
      }, checkMs));
    }

    function enqueueBusyLeaderReceipt(leaderAccountId, record) {
      let inbox = leaderReceiptInbox.get(leaderAccountId);
      if (!inbox) {
        inbox = { leaderAccountId, records: [], timer: null };
        leaderReceiptInbox.set(leaderAccountId, inbox);
      }
      const existingIdx = inbox.records.findIndex(r => r.dispatchId === record.dispatchId);
      if (existingIdx >= 0) inbox.records[existingIdx] = record;
      else inbox.records.push(record);
      ensureBusyLeaderWatcher(leaderAccountId);
      return inbox.records.length;
    }

    function mergeInboxRecordsForFlush(leaderAccountId, extraRecords = []) {
      const inbox = leaderReceiptInbox.get(leaderAccountId);
      const merged = [];
      const idxById = new Map();
      const addRec = r => {
        if (!r) return;
        const key = r.dispatchId || '';
        if (key && idxById.has(key)) {
          merged[idxById.get(key)] = r;
        } else {
          if (key) idxById.set(key, merged.length);
          merged.push(r);
        }
      };
      if (inbox) {
        if (inbox.timer) {
          clearInterval(inbox.timer);
          inbox.timer = null;
        }
        leaderReceiptInbox.delete(leaderAccountId);
        for (const r of inbox.records) addRec(r);
      }
      for (const r of extraRecords) addRec(r);
      return merged;
    }

    function computeMergedMeta(leaderAccountId, records) {
      const batchKeys = [...new Set(records.map(r => String(r?.batchKey || '').trim()).filter(Boolean))];
      if (batchKeys.length === 1) {
        const bk = batchKeys[0];
        const stats = getBatchStats(leaderAccountId, bk);
        return {
          batchKey: bk,
          totalInBatch: stats.totalInBatch,
          resolvedInBatch: stats.resolvedInBatch
        };
      }
      return {
        batchKey: '',
        totalInBatch: records.length > 1 ? 0 : 1,
        resolvedInBatch: records.length
      };
    }

    async function flushBusyLeaderInbox(leaderAccountId, opts = {}) {
      const lid = String(leaderAccountId || '').trim();
      if (!lid || !leaderReceiptInbox.has(lid)) {
        return { ok: true, flushed: false, count: 0 };
      }
      if (!opts.force && isAccountBusy(lid)) {
        ensureBusyLeaderWatcher(lid);
        return { ok: true, flushed: false, stillBusy: true, count: leaderReceiptInbox.get(lid)?.records?.length || 0 };
      }
      const records = mergeInboxRecordsForFlush(lid);
      if (!records.length) return { ok: true, flushed: false, count: 0 };

      const meta = computeMergedMeta(lid, records);
      const text = formatReceiptForLeader(records, meta);
      const pushRes = await pushTextToLeader(lid, text, records, meta);
      return {
        ok: Boolean(pushRes.ok),
        flushed: true,
        count: records.length,
        merged: records.length > 1,
        leaderAccountId: lid,
        text,
        error: pushRes.error
      };
    }

    async function notifyAccountIdle(accountId, opts = {}) {
      const raw = String(accountId || '').trim();
      if (!raw) return { ok: true, flushed: false, count: 0 };
      const lid = leaderReceiptInbox.has(raw) ? raw : (resolveAccountIdSync(raw) || raw);
      return await flushBusyLeaderInbox(lid, opts);
    }

    async function flushLeaderBucket(bucketKey) {
      const bucket = pendingLeaderBatches.get(bucketKey);
      if (!bucket) return { ok: true, flushed: false, count: 0 };
      if (bucket.timer) {
        clearTimeout(bucket.timer);
        bucket.timer = null;
      }
      pendingLeaderBatches.delete(bucketKey);

      const records = bucket.records.filter(Boolean);
      if (!records.length) return { ok: true, flushed: false, count: 0 };

      if (isAccountBusy(bucket.leaderAccountId)) {
        for (const r of records) enqueueBusyLeaderReceipt(bucket.leaderAccountId, r);
        return {
          ok: true,
          flushed: false,
          queuedForBusyLeader: true,
          count: records.length,
          leaderAccountId: bucket.leaderAccountId
        };
      }

      const merged = mergeInboxRecordsForFlush(bucket.leaderAccountId, records);
      const stats = getBatchStats(bucket.leaderAccountId, bucket.batchKey);
      const text = formatReceiptForLeader(merged, {
        batchKey: bucket.batchKey,
        totalInBatch: stats.totalInBatch,
        resolvedInBatch: stats.resolvedInBatch
      });
      const pushRes = await pushTextToLeader(bucket.leaderAccountId, text, merged, {
        batchKey: bucket.batchKey,
        totalInBatch: stats.totalInBatch,
        resolvedInBatch: stats.resolvedInBatch
      });
      return { ok: pushRes.ok, flushed: true, count: merged.length, text, leaderAccountId: bucket.leaderAccountId, error: pushRes.error };
    }

    async function scheduleLeaderReceiptPush(record, leaderAccountId) {
      // 1. Busy-leader awareness: NEVER block member receipt ACK waiting for a busy leader!
      if (isAccountBusy(leaderAccountId)) {
        const pendingCount = enqueueBusyLeaderReceipt(leaderAccountId, record);
        return {
          pushedToLeader: false,
          queuedForBusyLeader: true,
          queuedForBatch: false,
          pendingCount
        };
      }

      // 2. Idle leader: default DEFAULT_BATCH_AGGREGATE_MS = 0 -> push at 0ms immediately!
      //    Only buffer into micro-batch window if caller explicitly configured a positive batch window (>0ms).
      const rawWindow = deps.receiptBatchWindowMs ?? deps.batchAggregateMs ?? DEFAULT_BATCH_AGGREGATE_MS;
      const windowMs = (Number.isFinite(Number(rawWindow)) && Number(rawWindow) > 0) ? Number(rawWindow) : 0;
      const batchKey = String(record.batchKey || '').trim();
      const stats = getBatchStats(leaderAccountId, batchKey);
      const useExplicitBatchWindow = Boolean(windowMs > 0 && batchKey && stats.totalInBatch > 1);

      if (!useExplicitBatchWindow) {
        const merged = mergeInboxRecordsForFlush(leaderAccountId, [record]);
        const meta = merged.length > 1
          ? computeMergedMeta(leaderAccountId, merged)
          : { batchKey, totalInBatch: stats.totalInBatch, resolvedInBatch: stats.resolvedInBatch };
        const text = formatReceiptForLeader(merged, meta);
        const pushRes = await pushTextToLeader(leaderAccountId, text, merged, meta);
        return {
          pushedToLeader: Boolean(pushRes.ok),
          queuedForBusyLeader: false,
          queuedForBatch: false,
          batched: merged.length > 1,
          text,
          error: pushRes.error
        };
      }

      const bucketKey = `${leaderAccountId}::${batchKey}`;
      let bucket = pendingLeaderBatches.get(bucketKey);
      if (!bucket) {
        bucket = { leaderAccountId, batchKey, records: [], timer: null };
        pendingLeaderBatches.set(bucketKey, bucket);
      }
      const existingIdx = bucket.records.findIndex(r => r.dispatchId === record.dispatchId);
      if (existingIdx >= 0) bucket.records[existingIdx] = record;
      else bucket.records.push(record);

      // All expected members in this batch have finished -> flush immediately!
      if (stats.resolvedInBatch >= stats.totalInBatch) {
        const flushed = await flushLeaderBucket(bucketKey);
        return {
          pushedToLeader: Boolean(flushed.ok && flushed.flushed),
          queuedForBusyLeader: Boolean(flushed.queuedForBusyLeader),
          queuedForBatch: false,
          batched: flushed.count > 1,
          text: flushed.text || '',
          error: flushed.error
        };
      }

      if (!bucket.timer) {
        bucket.timer = unrefTimer(setTimeout(() => {
          void flushLeaderBucket(bucketKey).catch(() => {});
        }, Math.max(20, windowMs)));
      }
      return { pushedToLeader: false, queuedForBusyLeader: false, queuedForBatch: true, batchKey };
    }

    async function flushLeaderBatches(filterBatchKey = '') {
      const results = [];
      for (const [bucketKey, bucket] of [...pendingLeaderBatches.entries()]) {
        if (filterBatchKey && bucket.batchKey !== filterBatchKey) continue;
        results.push(await flushLeaderBucket(bucketKey));
      }
      if (!filterBatchKey) {
        for (const lid of [...leaderReceiptInbox.keys()]) {
          results.push(await flushBusyLeaderInbox(lid, { force: true }));
        }
      }
      return { ok: true, flushed: results };
    }

    function scheduleTextFallback(record, replyText) {
      if (!record || !record.dispatchId) return;
      if (record.receiptStatus === 'structured') return;
      cancelTextFallback(record.dispatchId);

      const idleMs = Math.max(20, Number(deps.textFallbackIdleMs ?? DEFAULT_TEXT_FALLBACK_IDLE_MS));
      const tm = unrefTimer(setTimeout(() => {
        pendingFallbackTimers.delete(record.dispatchId);
        // Abort if structured receipt arrived during the quiet window
        if (record.receiptStatus === 'structured' || record.status !== 'running') return;
        // If member is currently in the middle of an MCP call (e.g. calling bam_report_revision_result), defer once
        if (record.targetAccountId && isAccountBusyInMcp(record.targetAccountId) && (record._fallbackDeferrals || 0) < 3) {
          record._fallbackDeferrals = (record._fallbackDeferrals || 0) + 1;
          scheduleTextFallback(record, replyText);
          return;
        }
        const finalText = String(replyText || record.replyText || '').trim();
        void onReceipt({
          dispatchId: record.dispatchId,
          revisionId: record.revisionId || record.taskId || record.dispatchId,
          status: 'text_reply',
          receiptStatus: 'text_reply',
          executor: record.targetLabel || record.targetAccountId,
          executorAccountId: record.targetAccountId,
          summary: finalText ? finalText.replace(/\s+/g, ' ').slice(0, 300) : '组员已完成回复（未调用回执工具）',
          replyText: finalText,
          leaderAccountId: record.leaderAccountId
        }).catch(err => {
          log('warn', `8s 静止文本兜底回推异常: ${err?.message || err}`);
        });
      }, idleMs));
      pendingFallbackTimers.set(record.dispatchId, tm);
    }

    function notifyTaskComplete(dispatchIdOrAccountId, payload = {}) {
      const key = String(dispatchIdOrAccountId || '').trim();
      let record = dispatches.get(key) || findMatchingDispatch({ dispatchId: key, executorAccountId: key });
      if (!record) return { ok: false, matched: false };

      const errMsg = String(payload?.error || '').trim();
      const replyText = String(payload?.text ?? payload?.replyText ?? '').trim();
      if (replyText) {
        record.replyText = replyText;
        record.updatedAt = now();
      }

      if (record.receiptStatus === 'structured') {
        return { ok: true, matched: true, alreadyStructured: true, dispatchId: record.dispatchId };
      }

      if (errMsg && !replyText) {
        cancelTextFallback(record.dispatchId);
        void onReceipt({
          dispatchId: record.dispatchId,
          revisionId: record.revisionId || record.taskId || record.dispatchId,
          status: 'failed',
          receiptStatus: 'structured',
          executor: record.targetLabel || record.targetAccountId,
          executorAccountId: record.targetAccountId,
          summary: `执行异常：${errMsg}`,
          replyText: '',
          leaderAccountId: record.leaderAccountId
        }).catch(() => {});
        return { ok: true, matched: true, status: 'failed', dispatchId: record.dispatchId };
      }

      const parsed = extractBamReceiptFromText(replyText);
      if (parsed) {
        cancelTextFallback(record.dispatchId);
        void onReceipt({
          ...parsed,
          dispatchId: record.dispatchId,
          revisionId: parsed.revisionId || record.revisionId || record.taskId || record.dispatchId,
          executor: parsed.executor || record.targetLabel || record.targetAccountId,
          executorAccountId: record.targetAccountId,
          replyText,
          leaderAccountId: record.leaderAccountId
        }).catch(() => {});
        return { ok: true, matched: true, structuredFromFence: true, dispatchId: record.dispatchId };
      }

      // Member completed without calling receipt tool or including bam-receipt fence -> 8s quiet text fallback
      scheduleTextFallback(record, replyText);
      return { ok: true, matched: true, fallbackScheduled: true, dispatchId: record.dispatchId };
    }

    // -------------------------------------------------------------------------
    // 5. Public API: onReceipt
    // -------------------------------------------------------------------------
    async function onReceipt(input = {}) {
      if (!input || typeof input !== 'object') {
        return { ok: false, error: '无效的回执参数对象' };
      }
      const rawDispatchId = String(input.dispatchId || '').replace(/^#+/, '').trim();
      const rawRevisionId = String(input.revisionId || '').replace(/^#+/, '').trim();
      const rawTaskId = String(input.taskId || '').replace(/^#+/, '').trim();
      const rawExecutor = String(input.executor || '').trim();
      let executorAccountId = String(input.executorAccountId || '').trim();
      if (!executorAccountId && rawExecutor) {
        const resolvedExec = await resolveAgentTarget(rawExecutor).catch(() => null);
        if (resolvedExec?.accountId) executorAccountId = resolvedExec.accountId;
      }

      const isTextFallback = input.receiptStatus === 'text_reply' || String(input.status || '').toLowerCase() === 'text_reply';
      const rawStatus = String(input.status || (isTextFallback ? 'text_reply' : 'done')).trim().toLowerCase();
      const status = ['done', 'partial', 'blocked', 'failed', 'text_reply'].includes(rawStatus) ? rawStatus : 'done';
      const receiptStatus = isTextFallback ? 'text_reply' : 'structured';

      let record = findMatchingDispatch({
        dispatchId: rawDispatchId,
        revisionId: rawRevisionId,
        taskId: rawTaskId,
        executorAccountId,
        executor: rawExecutor
      });
      const matched = Boolean(record);

      // Avoid duplicate leader push if exact structured receipt already pushed
      if (record && record.receiptStatus === 'structured' && record.leaderPushedAt > 0 && receiptStatus === 'text_reply') {
        return {
          ok: true,
          matched: true,
          duplicate: true,
          dispatchId: record.dispatchId,
          status: record.status,
          receiptStatus: record.receiptStatus,
          pushedToLeader: false,
          record: snapshotRecord(record)
        };
      }

      const ts = now();
      if (!record) {
        const fallbackId = rawDispatchId || rawRevisionId || rawTaskId || nextDispatchId();
        record = registerDispatch({
          dispatchId: fallbackId,
          revisionId: rawRevisionId || fallbackId,
          taskId: rawTaskId,
          batchKey: String(input.batchKey || '').trim(),
          leaderAccountId: String(input.leaderAccountId || '').trim(),
          targetAccountId: executorAccountId,
          targetLabel: rawExecutor || executorAccountId || '组员',
          executor: rawExecutor || executorAccountId || '组员',
          status,
          receiptStatus
        });
      }

      cancelTextFallback(record.dispatchId);

      const alreadyStructuredSameStatus = Boolean(
        matched
        && record.receiptStatus === 'structured'
        && record.leaderPushedAt > 0
        && receiptStatus === 'structured'
        && record.status === status
        && String(record.summary || '') === String(input.summary || '').trim()
      );

      const items = Array.isArray(input.items) ? input.items : [];
      const delivery = input.delivery || null;
      const summary = String(input.summary || '').trim();
      const replyText = String(input.replyText ?? record.replyText ?? '').trim();
      const executorLabel = rawExecutor || record.executor || record.targetLabel || executorAccountId || '组员';

      record.revisionId = rawRevisionId || record.revisionId || record.dispatchId;
      if (rawTaskId) record.taskId = rawTaskId;
      record.status = status;
      record.receiptStatus = receiptStatus;
      record.executor = executorLabel;
      if (executorAccountId && !record.targetAccountId) record.targetAccountId = executorAccountId;
      record.delivery = delivery;
      record.items = items;
      record.summary = summary || (isTextFallback ? replyText.replace(/\s+/g, ' ').slice(0, 300) : record.summary);
      record.replyText = replyText;
      record.receipt = {
        dispatchId: record.dispatchId,
        revisionId: record.revisionId,
        taskId: record.taskId,
        status,
        receiptStatus,
        executor: executorLabel,
        delivery,
        items,
        metrics: input.metrics || null,
        summary: record.summary,
        replyText,
        receivedAt: ts
      };
      record.resolvedAt = ts;
      record.updatedAt = ts;

      if (!record.leaderAccountId) {
        record.leaderAccountId = String(input.leaderAccountId || '').trim()
          || await resolveLeaderAccountId({
            accountId: record.targetAccountId || executorAccountId,
            dispatchId: record.dispatchId
          });
      }

      const snap = snapshotRecord(record);
      if (typeof deps.onDispatchResolved === 'function') {
        try {
          await deps.onDispatchResolved(snap);
        } catch (err) {
          log('warn', `onDispatchResolved 回调异常: ${err?.message || err}`);
        }
      }

      if (input.skipLeaderPush === true || alreadyStructuredSameStatus || !record.leaderAccountId) {
        return {
          ok: true,
          matched,
          duplicate: alreadyStructuredSameStatus,
          dispatchId: record.dispatchId,
          revisionId: record.revisionId,
          status: record.status,
          receiptStatus: record.receiptStatus,
          pushedToLeader: false,
          queuedForBatch: false,
          record: snap
        };
      }

      const pushInfo = await scheduleLeaderReceiptPush(record, record.leaderAccountId);
      return {
        ok: true,
        matched,
        dispatchId: record.dispatchId,
        revisionId: record.revisionId,
        status: record.status,
        receiptStatus: record.receiptStatus,
        leaderAccountId: record.leaderAccountId,
        pushedToLeader: Boolean(pushInfo.pushedToLeader),
        queuedForBusyLeader: Boolean(pushInfo.queuedForBusyLeader),
        queuedForBatch: Boolean(pushInfo.queuedForBatch),
        batchKey: pushInfo.batchKey || record.batchKey || '',
        pushedText: pushInfo.text || '',
        record: snapshotRecord(record)
      };
    }

    // -------------------------------------------------------------------------
    // 6. Public API: talkToAgent (sync_chat & async_task)
    // -------------------------------------------------------------------------
    async function talkToAgent(params = {}) {
      const startAt = now();
      const rawMode = String(params.mode || 'sync_chat').trim().toLowerCase();
      const mode = (rawMode === 'async_task' || rawMode === 'async') ? 'async_task' : 'sync_chat';
      const rawFrom = String(params.fromAgent || params.from || '').trim();
      const rawTarget = String(params.target || params.targetAccountId || params.to || '').trim();
      const message = String(params.message ?? params.payload ?? params.text ?? '').trim();
      const fileUrls = normalizeFileUrls(params.fileUrls || params.files);
      const timeoutMs = Math.max(200, Math.min(600000, Number(params.timeoutMs || deps.defaultSyncTimeoutMs || DEFAULT_SYNC_CHAT_TIMEOUT_MS)));

      if (!rawTarget) {
        return { ok: false, code: 'missing_target', error: '缺少对话目标 target', elapsedMs: now() - startAt };
      }
      if (!message && fileUrls.length === 0) {
        return { ok: false, code: 'missing_message', error: '消息内容 message 不能为空', elapsedMs: now() - startAt };
      }

      // Resolve sender first (best-effort) so "组长" resolves to sender's own group leader
      let fromAccountId = String(params.fromAccountId || '').trim();
      let fromLabel = rawFrom;
      if (rawFrom && !fromAccountId) {
        const resolvedFrom = await resolveAgentTarget(rawFrom).catch(() => null);
        if (resolvedFrom?.accountId) {
          fromAccountId = resolvedFrom.accountId;
          fromLabel = resolvedFrom.label || rawFrom;
        }
      } else if (fromAccountId && !fromLabel) {
        const { accounts, cfg } = await getAccountsAndCfg();
        fromLabel = lookupLabelFromCatalog(fromAccountId, accounts, cfg);
      }
      if (!fromLabel) fromLabel = '团队成员';

      const targetInfo = await resolveAgentTarget(rawTarget, { fromAgent: fromLabel, fromAccountId });
      if (!targetInfo.accountId) {
        return {
          ok: false,
          code: 'target_not_found',
          error: `未找到目标容器「${rawTarget}」`,
          from: fromLabel,
          to: rawTarget,
          elapsedMs: now() - startAt
        };
      }

      const targetAccountId = targetInfo.accountId;
      const targetLabel = targetInfo.label || targetAccountId;

      if (fromAccountId && fromAccountId === targetAccountId) {
        return {
          ok: false,
          code: 'self_talk_forbidden',
          error: `不可向自身容器「${targetLabel}」发起实时对话（防自锁死锁）`,
          from: fromLabel,
          to: targetLabel,
          targetAccountId,
          targetLabel,
          elapsedMs: now() - startAt
        };
      }

      // -----------------------------------------------------------------------
      // Mode A: async_task (<1.5s deterministic dispatchId + background track)
      // -----------------------------------------------------------------------
      if (mode === 'async_task') {
        const did = String(params.dispatchId || '').trim() || nextDispatchId();
        const leaderAccountId = String(params.leaderAccountId || params.replyToAccountId || '').trim()
          || (fromAccountId || await resolveLeaderAccountId({ accountId: targetAccountId, dispatchId: did }));

        const record = registerDispatch({
          dispatchId: did,
          revisionId: String(params.revisionId || params.taskId || did).trim(),
          taskId: String(params.taskId || '').trim(),
          title: String(params.title || '').trim(),
          batchKey: String(params.batchKey || params.batchId || '').trim(),
          expectedCount: Number(params.expectedCount || 1),
          fromAgent: fromLabel,
          fromAccountId,
          leaderAccountId,
          targetAccountId,
          targetLabel,
          mode: 'async_task',
          status: 'running',
          receiptStatus: params.requireReceipt === false ? 'not_required' : 'pending',
          createdAt: startAt
        });

        if (typeof deps.onDispatchCreated === 'function') {
          try { await deps.onDispatchCreated(snapshotRecord(record)); } catch (_) {}
        }

        const wirePrompt = buildDirectPrompt({
          mode: 'async_task',
          fromLabel,
          message,
          fileUrls,
          dispatchId: did,
          taskId: record.taskId,
          title: record.title,
          requireReceipt: params.requireReceipt
        });

        let completionTriggered = false;
        const onComplete = job => {
          if (completionTriggered && record.receiptStatus === 'structured') return;
          completionTriggered = true;
          notifyTaskComplete(did, {
            text: job?.text ?? job?.replyText ?? '',
            error: job?.error || (job?.status === 'error' ? '任务执行异常' : '')
          });
        };

        const submitPromise = enqueueAccountTurn(targetAccountId, async () => {
          return await invokeDirectTransport(targetAccountId, wirePrompt, {
            submitOnly: true,
            timeoutMs,
            dispatchId: did,
            fromAgent: fromLabel,
            displayText: params.displayText || message,
            images: Array.isArray(params.images) ? params.images : [],
            skipIdentitySync: params.skipIdentitySync,
            onComplete
          });
        });

        const submitWaitMs = Math.max(100, Math.min(1450, Number(params.submitWaitMs || deps.asyncSubmitTimeoutMs || DEFAULT_ASYNC_SUBMIT_TIMEOUT_MS)));
        let submitTimer = null;
        const raceOutcome = await new Promise(resolve => {
          submitTimer = unrefTimer(setTimeout(() => {
            resolve({ timedOut: true });
          }, submitWaitMs));

          submitPromise.then(
            res => {
              clearTimeout(submitTimer);
              resolve({ ok: true, res });
            },
            err => {
              clearTimeout(submitTimer);
              resolve({ ok: false, err });
            }
          );
        });

        if (raceOutcome.timedOut) {
          // Still keep tracking the background promise so completion/error is never lost
          submitPromise.then(
            res => {
              if (res?.completionPromise && typeof res.completionPromise.then === 'function') {
                res.completionPromise.then(onComplete, err => onComplete({ error: err?.message || String(err) }));
              } else if (!res?.submitted && (typeof res?.text === 'string' || typeof res?.replyText === 'string')) {
                onComplete(res);
              }
            },
            err => onComplete({ error: err?.message || String(err) })
          );
          return {
            ok: true,
            dispatchId: did,
            from: fromLabel,
            to: targetLabel,
            targetAccountId,
            targetLabel,
            status: 'running',
            submitted: false,
            pendingSubmit: true,
            elapsedMs: now() - startAt
          };
        }

        if (!raceOutcome.ok) {
          const errMsg = String(raceOutcome.err?.message || raceOutcome.err || '派单投递失败');
          record.status = 'failed';
          record.error = errMsg;
          record.updatedAt = now();
          if (typeof deps.onDispatchResolved === 'function') {
            try { await deps.onDispatchResolved(snapshotRecord(record)); } catch (_) {}
          }
          return {
            ok: false,
            dispatchId: did,
            from: fromLabel,
            to: targetLabel,
            targetAccountId,
            targetLabel,
            status: 'failed',
            error: errMsg,
            elapsedMs: now() - startAt
          };
        }

        const res = raceOutcome.res || {};
        if (res.completionPromise && typeof res.completionPromise.then === 'function') {
          res.completionPromise.then(onComplete, err => onComplete({ error: err?.message || String(err) }));
        } else if (!res.submitted && (typeof res.text === 'string' || typeof res.replyText === 'string')) {
          // Sync-style mock transport returned full reply right away -> process completion asynchronously
          queueMicrotask(() => onComplete(res));
        }

        return {
          ok: true,
          dispatchId: did,
          from: fromLabel,
          to: targetLabel,
          targetAccountId,
          targetLabel,
          status: 'running',
          submitted: res.submitted !== false,
          jobId: res.jobId || '',
          elapsedMs: now() - startAt
        };
      }

      // -----------------------------------------------------------------------
      // Mode B: sync_chat (direct full-text RPC with FIFO queue + cycle guard)
      // -----------------------------------------------------------------------
      if (fromAccountId && wouldCreateSyncCycle(fromAccountId, targetAccountId)) {
        return {
          ok: false,
          code: 'deadlock_cycle',
          error: `检测到双向同步对话环路（${targetLabel} 正在等待你的当前回复），请先完成回复或改用 async_task`,
          from: fromLabel,
          to: targetLabel,
          targetAccountId,
          targetLabel,
          elapsedMs: now() - startAt
        };
      }

      // If caller also marked this sync_chat as a structured receipt, record it without double-pushing
      if (params.kind === 'receipt' && (params.dispatchId || params.revisionId || params.receipt)) {
        const recPayload = (params.receipt && typeof params.receipt === 'object') ? params.receipt : params;
        await onReceipt({
          ...recPayload,
          executor: recPayload.executor || fromLabel,
          executorAccountId: fromAccountId,
          summary: recPayload.summary || message,
          skipLeaderPush: true
        }).catch(() => {});
      }

      const wirePrompt = buildDirectPrompt({
        mode: 'sync_chat',
        fromLabel,
        message,
        fileUrls,
        dispatchId: String(params.dispatchId || '').trim()
      });

      const turnGuard = { timedOut: false };
      addSyncEdge(fromAccountId, targetAccountId);
      let timeoutHandle = null;
      try {
        const queuedPromise = enqueueAccountTurn(targetAccountId, async () => {
          if (turnGuard.timedOut) {
            return { skipped: true };
          }
          const remainingMs = Math.max(200, timeoutMs - (now() - startAt));
          return await invokeDirectTransport(targetAccountId, wirePrompt, {
            submitOnly: false,
            timeoutMs: remainingMs,
            dispatchId: String(params.dispatchId || '').trim(),
            fromAgent: fromLabel,
            displayText: params.displayText || message,
            images: Array.isArray(params.images) ? params.images : [],
            skipIdentitySync: params.skipIdentitySync
          });
        });

        const raceRes = await new Promise((resolve, reject) => {
          timeoutHandle = unrefTimer(setTimeout(() => {
            turnGuard.timedOut = true;
            resolve({ __timedOut: true });
          }, timeoutMs));

          queuedPromise.then(
            res => {
              clearTimeout(timeoutHandle);
              resolve({ __ok: true, res });
            },
            err => {
              clearTimeout(timeoutHandle);
              reject(err);
            }
          );
        });

        if (raceRes.__timedOut) {
          return {
            ok: false,
            timeout: true,
            code: 'sync_chat_timeout',
            error: `等待「${targetLabel}」实时回复超时（${timeoutMs}ms）`,
            from: fromLabel,
            to: targetLabel,
            targetAccountId,
            targetLabel,
            replyText: '',
            receipt: null,
            elapsedMs: now() - startAt
          };
        }

        const rawRes = raceRes.res || {};
        const replyText = String(rawRes.text ?? rawRes.replyText ?? '').trim();
        const receipt = extractBamReceiptFromText(replyText);

        // If the reply itself carries a bam-receipt block for a tracked dispatch, update status without duplicate push
        if (receipt) {
          const refDid = String(receipt.dispatchId || receipt.revisionId || params.dispatchId || '').trim();
          if (refDid) {
            void onReceipt({
              ...receipt,
              dispatchId: refDid,
              executor: receipt.executor || targetLabel,
              executorAccountId: targetAccountId,
              replyText,
              skipLeaderPush: true
            }).catch(() => {});
          }
        }

        return {
          ok: true,
          from: fromLabel,
          to: targetLabel,
          targetAccountId,
          targetLabel,
          replyText,
          receipt,
          elapsedMs: now() - startAt
        };
      } catch (err) {
        return {
          ok: false,
          code: err?.code || 'sync_chat_failed',
          error: String(err?.message || err || '实时对话发送失败'),
          from: fromLabel,
          to: targetLabel,
          targetAccountId,
          targetLabel,
          replyText: '',
          receipt: null,
          elapsedMs: now() - startAt
        };
      } finally {
        clearTimeout(timeoutHandle);
        removeSyncEdge(fromAccountId, targetAccountId);
      }
    }

    function getDispatch(dispatchId) {
      const rec = dispatches.get(String(dispatchId || '').trim());
      return rec ? snapshotRecord(rec) : null;
    }

    function listDispatches(filter = {}) {
      let list = [...dispatches.values()].reverse();
      if (filter.batchKey) list = list.filter(d => d.batchKey === filter.batchKey);
      if (filter.status) list = list.filter(d => d.status === filter.status);
      if (filter.targetAccountId) list = list.filter(d => d.targetAccountId === filter.targetAccountId);
      const limit = Math.max(1, Math.min(200, Number(filter.limit) || 50));
      return list.slice(0, limit).map(snapshotRecord);
    }

    function getPendingLeaderReceipts(leaderAccountId = '') {
      const lid = String(leaderAccountId || '').trim();
      if (lid) {
        const inbox = leaderReceiptInbox.get(lid);
        return inbox ? inbox.records.map(snapshotRecord) : [];
      }
      const out = {};
      for (const [k, inbox] of leaderReceiptInbox.entries()) {
        out[k] = inbox.records.map(snapshotRecord);
      }
      return out;
    }

    function dispose() {
      if (mcpSweepTimer) {
        clearInterval(mcpSweepTimer);
        mcpSweepTimer = null;
      }
      for (const tm of pendingFallbackTimers.values()) clearTimeout(tm);
      pendingFallbackTimers.clear();
      for (const bucket of pendingLeaderBatches.values()) {
        if (bucket.timer) clearTimeout(bucket.timer);
      }
      pendingLeaderBatches.clear();
      for (const inbox of leaderReceiptInbox.values()) {
        if (inbox.timer) clearInterval(inbox.timer);
      }
      leaderReceiptInbox.clear();
      activeMcpCalls.length = 0;
    }

    return {
      talkToAgent,
      markMcpCallStart,
      markMcpCallEnd,
      isAccountBusyInMcp,
      isAccountBusy,
      getActiveMcpCalls,
      onReceipt,
      notifyAccountIdle,
      getPendingLeaderReceipts,
      registerDispatch,
      notifyTaskComplete,
      flushLeaderBatches,
      resolveAgentTarget,
      getDispatch,
      listDispatches,
      updateDeps,
      dispose
    };
  }

  root.BAMMuseRealtimeBus = {
    createRealtimeBus,
    extractBamReceiptFromText,
    formatReceiptForLeader,
    cleanTargetRef,
    DEFAULT_SYNC_CHAT_TIMEOUT_MS,
    DEFAULT_ASYNC_SUBMIT_TIMEOUT_MS,
    DEFAULT_MCP_LOCK_TTL_MS,
    DEFAULT_BATCH_AGGREGATE_MS,
    DEFAULT_BUSY_LEADER_CHECK_MS,
    DEFAULT_TEXT_FALLBACK_IDLE_MS
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = root.BAMMuseRealtimeBus;
  }
})(typeof globalThis === 'object' ? globalThis : this);
