/* 火狐多账户管理 · 多 Muse 组长/组员协同与审片台后台总控 v2（Zero-MCP + Frame.io 双面板） */
(root => {
  'use strict';

  const K_CFG = 'bam_workbench_team_cfg_v2';
  const K_THREADS = 'bam_workbench_threads_v2';
  const K_COMMENTS = 'bam_workbench_comments_v2';
  const K_FIELDS = 'bam_workbench_fields_v2';
  const K_CLOUD = 'bam_workbench_cloud_videos_v2';
  const K_GROUP_RULES = 'bam_workbench_group_rules_v1';
  const K_REV_QUEUE = 'bam_workbench_rev_queue_v1';
  const K_DISPATCH_LOG = 'bam_workbench_dispatch_log_v1';
  const K_PROTOCOL_SENT = 'bam_workbench_protocol_sent_v1';
  const K_SCOPED_TOKENS = 'bam_workbench_scoped_tokens_v1';
  const K_GROUP_SESSIONS = 'bam_workbench_group_sessions_v1';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function generateSessionUuid() {
    try {
      const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
      if (c && typeof c.randomUUID === 'function') return c.randomUUID();
      if (c && typeof c.getRandomValues === 'function') {
        const b = new Uint8Array(16);
        c.getRandomValues(b);
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      }
    } catch (_) {}
    const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
    return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${((8 + Math.floor(Math.random() * 4)).toString(16))}${hex().slice(1)}-${hex()}${hex()}${hex()}`;
  }
  const DEFAULT_LEADER_PROTOCOL = [
    '【组长协作协议】',
    '1. 你是「火狐多账户管理」工作台总控组长，负责读取团队分组名册、分发任务并汇总成员汇报。',
    '2. 团队与规则工具：可调用 `bam_list_team_groups` 查看全部分组、成员空闲状态与规则摘要；调用 `bam_set_group_rules` 为任意分组写入/更新最新职责与规则文档（组内新成员零配置自动继承）；调用 `bam_get_group_rules`、`bam_dispatch_to_group`、`bam_get_dispatch_status` 或 `bam_get_review_revisions` 进行分派与回溯。',
    '3. 交付与回执契约：提醒组员交付产物至审片台时必须调用 `bam_get_review_upload_url`（或 `PUT /api/v1/review/upload`）并携带 `batch`、`slot` 与 `originAccountId`（用于审片台血缘自动绑定）；修改任务完成后必须调用 `bam_report_revision_result` 回传真实结构化参数。',
    '4. 派单格式：在独立行首使用 `@称呼: 任务内容`、`@分组名: 任务内容` 或 `@全部: 任务内容`（避免写在句子括号内）。回复简洁直接。'
  ].join('\n');
  const DEFAULT_MEMBER_PROTOCOL = [
    '【组员协作协议】',
    '1. 你是「火狐多账户管理」工作台执行成员，收到指令或修改任务单后按所属分组的最新规则执行。',
    '2. 规则与任务读取：可随时调用 `bam_get_group_rules` 读取当前所属分组的完整规则；收到修改单编号时调用 `bam_get_review_revisions` 获取结构化批注与坐标信息。',
    '3. 交付物发到审片台：调用 `bam_get_review_upload_url`（或 `PUT /api/v1/review/upload`）上传产物，必填 `batch`（批次名）、`slot`（条目/槽位编号如 `#01`）与 `originAccountId`（自身容器 ID/称呼，用于审片台血缘自动绑定）。',
    '4. 修改完成回传真实参数：必须调用 `bam_report_revision_result` 回传真实回执参数，或在回复末尾附带标准 ```bam-receipt {"revisionId":"...","status":"done","delivery":{"newVersion":"v2","artifactUrl":"...","durationSec":0,"resolution":"..."},"items":[{"index":1,"status":"done","note":"..."}],"summary":"..."} ``` JSON 块，严禁只回空泛文字。',
    '5. 完成后用 1-3 句话简短汇报编号与结果。'
  ].join('\n');
  const normKey = s => String(s || '').replace(/\s+/g, '').toLowerCase();
  const uid = (p = 'wb') => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  function cleanTargetRef(rawRef) {
    let s = String(rawRef || '').trim();
    s = s.replace(/^[`"'\u201c\u2018]+|[`"'\u201d\u2019]+$/g, '').trim();
    s = s.replace(/^@+/, '').trim();
    s = s.replace(/^[★☆⭐]+\s*/u, '').trim();
    s = s.replace(/^[`"'\u201c\u2018]+|[`"'\u201d\u2019]+$/g, '').trim();
    return s;
  }

  const NON_TEAM_POOL_RE = /^(?:00|dreamina|muses|colab|_ungrouped|未分组)$/i;

  function resolveTargetAccountId(rawRef, accounts = [], currentCfg = {}) {
    const ref = cleanTargetRef(rawRef);
    if (!ref) return '';
    const accts = Array.isArray(accounts) ? accounts : [];
    const members = Array.isArray(currentCfg?.members) ? currentCfg.members : [];
    const workGroups = Array.isArray(currentCfg?.workGroups) ? currentCfg.workGroups : [];

    // (a) Exact container ID match
    const exactAcct = accts.find(a => a && a.id === ref);
    if (exactAcct) return exactAcct.id;
    const knownCfgIds = [
      currentCfg?.leaderId,
      currentCfg?.backupLeaderId,
      ...members.map(m => m && m.id),
      ...workGroups.flatMap(g => [g && g.leaderId, ...(Array.isArray(g?.memberIds) ? g.memberIds : [])])
    ].filter(Boolean);
    if (knownCfgIds.includes(ref)) return ref;

    // (b) Stable slot code muse_slot_<N> or explicit memberId
    const refLower = ref.toLowerCase();
    const byMemberIdAcct = accts.find(a => a && (
      (a.memberId && String(a.memberId).trim().toLowerCase() === refLower)
      || (a.slotCode && String(a.slotCode).trim().toLowerCase() === refLower)
    ));
    if (byMemberIdAcct) return byMemberIdAcct.id;
    const byMemberIdCfg = members.find(m => m && (
      (m.memberId && String(m.memberId).trim().toLowerCase() === refLower)
      || (m.slotCode && String(m.slotCode).trim().toLowerCase() === refLower)
    ));
    if (byMemberIdCfg) return byMemberIdCfg.id;
    const slotMatch = /^muse_slot_(\d+)$/i.exec(ref);
    if (slotMatch) {
      const slotNum = Number(slotMatch[1]);
      const idx = slotNum > 0 ? slotNum - 1 : 0;
      if (members[idx]?.id) return members[idx].id;
      const nonLeaderAccts = accts.filter(a => a && a.id && a.id !== currentCfg?.leaderId && a.id !== currentCfg?.backupLeaderId);
      if (nonLeaderAccts[idx]?.id) return nonLeaderAccts[idx].id;
      if (accts[idx]?.id) return accts[idx].id;
    }

    // (c) Exact cfg.members[].alias or container label/name (case-insensitive)
    const exactMember = members.find(m => m && String(m.alias || '').trim().toLowerCase() === refLower);
    if (exactMember) return exactMember.id;
    const exactLabelAcct = accts.find(a => a && (
      String(a.label || '').trim().toLowerCase() === refLower
      || String(a.name || '').trim().toLowerCase() === refLower
    ));
    if (exactLabelAcct) return exactLabelAcct.id;

    // (d) Whitespace-collapsed normKey match against cfg.members[].alias, accounts[].label, accounts[].name
    const nk = normKey(ref);
    if (!nk) return '';
    const nkMember = members.find(m => m && normKey(m.alias) === nk);
    if (nkMember) return nkMember.id;
    const nkLabelAcct = accts.find(a => a && (normKey(a.label) === nk || normKey(a.name) === nk));
    if (nkLabelAcct) return nkLabelAcct.id;

    // (e) Generic leader / backup leader keywords ("组长", "总控组长", "leader", "副组长")
    if (['组长', '总控组长', '小组长', '主组长', 'leader', 'teamleader', 'mainleader'].includes(nk)) {
      const firstWgLeader = workGroups.find(g => g && g.leaderId)?.leaderId || '';
      return String(currentCfg?.leaderId || firstWgLeader || currentCfg?.backupLeaderId || '').trim();
    }
    if (['副组长', '备用组长', '热备组长', 'backup', 'backupleader'].includes(nk)) {
      return String(currentCfg?.backupLeaderId || currentCfg?.leaderId || '').trim();
    }

    return '';
  }

  function extractDriveFolderId(raw) {
    const s = String(raw || '').trim();
    const m = /\/folders\/([a-zA-Z0-9_-]{10,})/i.exec(s) || /[?&]id=([a-zA-Z0-9_-]{10,})/i.exec(s) || /^([a-zA-Z0-9_-]{15,})$/.exec(s);
    return m ? m[1] : '';
  }

  function normalizeDriveSourcesList(rawList) {
    return (Array.isArray(rawList) ? rawList : [])
      .filter(x => x && (x.url || x.folderId))
      .map((x, i) => {
        const fid = extractDriveFolderId(x.folderId || x.url);
        return {
          id: String(x.id || `drv_${i + 1}`),
          name: String(x.name || '').trim() || `网盘目录 ${i + 1}`,
          url: String(x.url || (fid ? `https://drive.google.com/drive/folders/${fid}` : '')).trim(),
          folderId: fid,
          structure: ['dated', 'flat', 'single'].includes(x.structure) ? x.structure : 'dated',
          mode: x.mode === 'sync' ? 'sync' : 'read',
          isDefaultTarget: Boolean(x.isDefaultTarget)
        };
      });
  }

  function normalizeSecurityMode(raw) {
    return raw === 'scoped_transfer' ? 'scoped_transfer' : 'token_only';
  }

  function normalizeWorkGroups(rawGroups) {
    return (Array.isArray(rawGroups) ? rawGroups : [])
      .filter(g => g && (g.id || g.name))
      .map((g, i) => ({
        id: String(g.id || g.name || `wg_${i + 1}`).trim(),
        name: String(g.name || g.id || `分组${i + 1}`).trim(),
        leaderId: String(g.leaderId || '').trim(),
        memberIds: [...new Set((Array.isArray(g.memberIds) ? g.memberIds : []).map(x => String(x || '').trim()).filter(Boolean))],
        dispatchPolicy: ['least_busy', 'round_robin', 'broadcast'].includes(g.dispatchPolicy) ? g.dispatchPolicy : 'least_busy',
        autoFailover: g.autoFailover !== false,
        securityMode: normalizeSecurityMode(g.securityMode),
        rulesMarkdown: String(g.rulesMarkdown || ''),
        driveSources: normalizeDriveSourcesList(g.driveSources)
      }));
  }

  function maskScopedToken(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.length <= 16) return s.slice(0, 8) + '...';
    return s.slice(0, 12) + '...' + s.slice(-4);
  }

  function sanitizeScopedTokenEntry(entry, fallbackAccountId = '') {
    if (!entry || typeof entry !== 'object') return null;
    const accountId = String(entry.accountId || fallbackAccountId || '').trim();
    const active = Boolean(entry.active && !entry.revoked);
    return {
      accountId,
      groupId: String(entry.groupId || '').trim(),
      jti: String(entry.jti || '').trim(),
      maskedToken: String(entry.maskedToken || '').trim(),
      role: String(entry.role || '').trim(),
      label: String(entry.label || '').trim(),
      allowCrossGroup: Boolean(entry.allowCrossGroup),
      active,
      bound: Boolean(entry.bound ?? active),
      revoked: Boolean(entry.revoked),
      issuedAt: Number(entry.issuedAt || 0),
      expiresAt: Number(entry.expiresAt || 0),
      revokedAt: Number(entry.revokedAt || 0),
      updatedAt: Number(entry.updatedAt || 0)
    };
  }

  function normalizeConfig(raw) {
    const d = raw && typeof raw === 'object' ? raw : {};
    const seen = new Set();
    const members = (Array.isArray(d.members) ? d.members : [])
      .filter(m => m && typeof m.id === 'string' && m.id.trim() && !seen.has(m.id.trim()) && seen.add(m.id.trim()))
      .map((m, i) => ({ id: m.id.trim(), alias: String(m.alias || '').trim() || `组员${i + 1}`, groupTag: String(m.groupTag || '').trim() }));
    const driveSources = normalizeDriveSourcesList(d.driveSources);
    const workGroups = normalizeWorkGroups(d.workGroups);
    const stripLegacyDefaultProtocol = rawText => {
      const s = String(rawText || '').trim();
      if (!s || s.startsWith('【组长协作协议】') || s.startsWith('【组员协作协议】')) return '';
      return s;
    };
    return {
      leaderId: String(d.leaderId || '').trim(), backupLeaderId: String(d.backupLeaderId || '').trim(),
      members, workGroups,
      autoApprove: d.autoApprove !== false, autoDispatchLeader: d.autoDispatchLeader !== false,
      defaultCollapseDrawer: d.defaultCollapseDrawer !== false,
      enableShortcuts: d.enableShortcuts !== false,
      staggerMs: Math.max(0, Math.min(8000, Number.isFinite(Number(d.staggerMs)) ? Number(d.staggerMs) : 0)),
      leaderProtocol: stripLegacyDefaultProtocol(d.leaderProtocol),
      memberProtocol: stripLegacyDefaultProtocol(d.memberProtocol),
      customPrompt: String(d.customPrompt || ''), workerUrl: String(d.workerUrl || '').trim().replace(/\/+$/, ''),
      driveSources
    };
  }

  function parseLeaderCommands(text, roster = []) {
    const re = /^\s*(?:>\s*)?(?:[-*•]\s*|\d+[.)]\s*)?[`*]{0,2}@([^:\n：`*]+?)[`*]{0,2}\s*[:：][`*]{0,2}\s*(.+)$/;
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      if (/^\s*```/.test(line)) continue;
      const m = re.exec(line);
      if (m) {
        const target = m[1].trim(), content = m[2].trim();
        if (target && content) out.push({ target, content });
      } else if (out.length && line.trim()) {
        out[out.length - 1].content += '\n' + line.trim();
      }
    }
    if (!roster.length) return out;
    return out.map(cmd => {
      const tk = normKey(cmd.target);
      const hit = roster.find(r => normKey(r.alias) === tk || normKey(r.label) === tk || normKey(r.groupTag) === tk);
      return hit ? { ...cmd, matchedId: hit.id } : cmd;
    });
  }

  function createMuseTeam(api, deps = {}) {
    const museWeb = deps.museWeb;
    const museBridge = deps.museBridge;
    const fetchImpl = deps.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const museKnock = deps.museKnock || (root.BAMMuseKnock ? root.BAMMuseKnock.createMuseKnock(api, { museWeb, fetchImpl, noiseClient: deps.noiseClient, log: deps.log }) : null);
    const log = (lvl, msg, extra) => { try { deps.log?.(lvl, '审片台v2 | ' + msg, extra); } catch (_) {} };
    let cfg = normalizeConfig({}), threads = {}, comments = {}, fields = {}, cloudVideos = [], groupRules = {}, revisionQueue = [], dispatchLog = [], tabState = {}, alerts = [];
    let loaded = false, saveTimer = null, cloudCache = { ts: 0, list: [] }, pendingGroup = null;
    let cloudSyncState = { authLocked: false, lastError: '', lastSyncedAt: 0 };
    const revisionPayloads = new Map();
    const groupRrCursor = new Map();
    let protocolSent = {};
    let scopedTokens = {};
    let groupSessions = {};
    const lastDispatchedText = {};

    function invalidateCloudCache() {
      cloudCache.ts = 0;
      cloudSyncState.authLocked = false;
      cloudSyncState.lastError = '';
    }

    const notify = (event, payload = {}) => { try { api.runtime.sendMessage({ event, ...payload }).catch(() => {}); } catch (_) {} };

    const inFlightSends = new Set();
    const lastTabBubbleSig = new Map();

    function applyDispatchResolution(snap) {
      if (!snap || typeof snap !== 'object') return null;
      const did = String(snap.dispatchId || '').trim();
      const rev = String(snap.revisionId || '').trim();
      const tid = String(snap.taskId || '').trim();
      const execAid = String(snap.targetAccountId || '').trim();
      const execNk = normKey(cleanTargetRef(snap.executor || snap.targetLabel || ''));
      let entry = dispatchLog.find(d => d && (
        (did && (d.dispatchId === did || d.taskId === did || d.revisionId === did))
        || (rev && (d.dispatchId === rev || d.taskId === rev || d.revisionId === rev))
        || (tid && (d.taskId === tid || d.dispatchId === tid))
      )) || null;
      if (!entry && (execAid || execNk)) {
        entry = dispatchLog.find(d => d && (d.status === 'running' || d.status === 'dispatching') && (
          (execAid && d.targetAccountId === execAid)
          || (execNk && (normKey(d.targetLabel) === execNk || normKey(d.executor) === execNk))
        )) || null;
      }
      if (!entry) return null;

      const rawStatus = String(snap.status || '').toLowerCase();
      const isTextReply = snap.receiptStatus === 'text_reply' || rawStatus === 'text_reply';
      const mappedStatus = isTextReply
        ? 'text_reply'
        : ((rawStatus === 'blocked' || rawStatus === 'failed') ? 'blocked' : 'done');
      entry.status = mappedStatus;
      entry.receiptStatus = isTextReply ? 'text_reply' : (snap.receiptStatus || 'structured');
      if (snap.receipt) entry.receipt = snap.receipt;
      if (snap.delivery) entry.delivery = snap.delivery;
      if (snap.replyText) entry.replyText = String(snap.replyText).trim();
      const sum = String(snap.summary || snap.replyText || '').replace(/\s+/g, ' ').trim();
      if (sum) entry.replySummary = sum.slice(0, 200);
      entry.resolvedAt = Number(snap.resolvedAt || Date.now());
      entry.updatedAt = Date.now();

      if (pendingGroup && entry.targetAccountId && pendingGroup.targets?.has(entry.targetAccountId)) {
        const pgEntry = pendingGroup.targets.get(entry.targetAccountId);
        if (pgEntry) {
          pgEntry.reply = sum || entry.replyText || pgEntry.reply;
          pgEntry.done = true;
          if (pendingGroup.batchKey && entry.batchKey && pendingGroup.batchKey === entry.batchKey) {
            pendingGroup.handledByBus = true;
          }
        }
      }
      saveSoon();
      notify('bam.workbench.changed', {
        reason: 'dispatch_resolved',
        dispatchId: entry.dispatchId,
        status: entry.status,
        receiptStatus: entry.receiptStatus,
        accountId: entry.targetAccountId
      });
      return entry;
    }

    const realtimeBus = deps.realtimeBus || (root.BAMMuseRealtimeBus && typeof root.BAMMuseRealtimeBus.createRealtimeBus === 'function'
      ? root.BAMMuseRealtimeBus.createRealtimeBus({
        museWeb,
        getAccounts: () => getAccounts(),
        getConfig: () => cfg,
        resolveTarget: async (ref, opts = {}) => {
          const { accounts } = await getContainerCatalog();
          const aid = resolveScopedTargetAccountId(ref, accounts, cfg, { preferAccountId: opts?.fromAccountId || '' });
          if (!aid) return null;
          const r = resolveAccountRole(aid);
          const a = accounts.find(x => x && x.id === aid);
          return {
            accountId: aid,
            label: r.alias || a?.label || a?.name || aid,
            isLeader: isAnyLeader(aid)
          };
        },
        resolveAccountId: (ref, accts) => resolveTargetAccountId(ref, Array.isArray(accts) ? accts : [], cfg),
        resolveLeader: info => resolveGroupLeader(info || {}),
        getLabel: id => {
          const r = resolveAccountRole(id);
          return r.alias || '';
        },
        sendDirect: (accountId, promptText, opts = {}) => sendToAccount(
          accountId,
          promptText,
          Array.isArray(opts.images) ? opts.images : [],
          {
            displayText: opts.displayText,
            skipIdentitySync: opts.skipIdentitySync,
            submitOnly: Boolean(opts.submitOnly),
            timeoutMs: opts.timeoutMs,
            onComplete: opts.onComplete,
            onStream: opts.onStream
          }
        ),
        pushToLeader: async ({ leaderAccountId, text }) => {
          if (!leaderAccountId || !text) return;
          await sendToAccount(leaderAccountId, text, [], {
            displayText: text,
            submitOnly: true
          });
        },
        onDispatchResolved: snap => {
          applyDispatchResolution(snap);
        },
        isAccountBusy: id => Boolean(tabState[id]?.generating || inFlightSends.has(id) || museWeb?.isAccountBusy?.(id)),
        log: deps.log
      })
      : null);

    if (realtimeBus && museWeb) {
      if (typeof museWeb.setRealtimeBus === 'function') {
        museWeb.setRealtimeBus(realtimeBus);
      } else {
        const busyFn = id => realtimeBus.isAccountBusyInMcp(id);
        if (typeof museWeb.setIsAccountBusyInMcp === 'function') museWeb.setIsAccountBusyInMcp(busyFn);
        else if (typeof museWeb.setBusyInMcpChecker === 'function') museWeb.setBusyInMcpChecker(busyFn);
        if (typeof museWeb.setOnAccountIdle === 'function' && typeof realtimeBus.notifyAccountIdle === 'function') {
          museWeb.setOnAccountIdle(id => {
            try { void Promise.resolve(realtimeBus.notifyAccountIdle(id)).catch(() => {}); } catch (_) {}
          });
        }
      }
    }

    function normBubbleText(s) {
      return String(s || '').replace(/\s+/g, ' ').trim();
    }

    function canonBubbleText(s) {
      return String(s || '').replace(/：/g, ':').replace(/\s+/g, ' ').trim();
    }

    function sanitizeThreadList(rawList) {
      if (!Array.isArray(rawList)) return { list: [], healed: false };
      // Pre-collect clean user messages & clean AI message prefixes so any glued [user + ai] duplicate created by earlier sync gets pruned cleanly on load
      const cleanUserCanons = [];
      const cleanAiHeads = [];
      const feedbackSlots = new Set();
      for (const it of rawList) {
        if (!it || typeof it !== 'object') continue;
        const r = it.role === 'user' ? 'user' : (it.role === 'error' ? 'error' : 'ai');
        const c = canonBubbleText(it.text);
        if (!c) continue;
        if (r === 'ai' && c.length >= 16) cleanAiHeads.push(c.slice(0, Math.min(28, c.length)));
        if (r === 'user' && c.length >= 2 && c.length <= 120 && !c.includes('\n')) cleanUserCanons.push(c);
        const fbMatch = /^【审片反馈】批次[:：]\s*([^\s·]+)\s*·\s*条目[:：]\s*([^\s(（]+)/.exec(String(it.text || '').trim());
        if (fbMatch) feedbackSlots.add(`${fbMatch[1]}::${fbMatch[2]}`);
      }

      const out = [];
      const seenLong = new Set();
      const seenAny = new Set();
      let healed = false;
      for (const item of rawList) {
        if (!item || typeof item !== 'object') { healed = true; continue; }
        let role = item.role === 'user' ? 'user' : (item.role === 'error' ? 'error' : 'ai');
        let text = String(item.text || '').trim();
        const userPrefix = /^(?:你|You|用户消息|用戶訊息)\s*[:：]\s*\n+/i.exec(text);
        let wasMisclassified = false;
        if (userPrefix && role === 'ai') {
          role = 'user';
          text = text.slice(userPrefix[0].length).trim();
          wasMisclassified = true;
          healed = true;
        }
        const norm = normBubbleText(text);
        const canon = canonBubbleText(text);
        const hasImgs = Boolean(Array.isArray(item.images) && item.images.length);
        if (!norm && !hasImgs) { healed = true; continue; }
        // Prune polluted glued [user + ai] duplicate when the clean user turn & clean AI reply already exist in the thread
        if (role === 'user' && !hasImgs && text.includes('\n') && cleanUserCanons.length && cleanAiHeads.length) {
          const isGluedDup = cleanUserCanons.some(u => canon.length > u.length + 12 && canon.startsWith(u))
            && cleanAiHeads.some(ah => canon.includes(ah));
          if (isGluedDup) {
            healed = true;
            continue;
          }
        }
        // Prune duplicate raw wirePrompt 【四维修改单】 re-appended by earlier sync when 【审片反馈】 for same slot already exists
        if (role === 'user' && !hasImgs && text.startsWith('【四维修改单】')) {
          const m4 = /批次[:：]\s*([^\s|]+)\s*\|\s*槽位[:：]\s*([^\s|]+)/.exec(text);
          if (m4 && feedbackSlots.has(`${m4[1]}::${m4[2]}`)) {
            healed = true;
            continue;
          }
        }
        const prev = out[out.length - 1];
        if (prev && prev.role === role && canonBubbleText(prev.text) === canon && !hasImgs) {
          healed = true;
          continue;
        }
        const key = `${role}::${canon}`;
        if (!hasImgs && wasMisclassified && seenAny.has(key)) {
          healed = true;
          continue;
        }
        if (canon.length >= 10 && !hasImgs) {
          if (seenLong.has(key)) {
            healed = true;
            continue;
          }
          seenLong.add(key);
        }
        seenAny.add(key);
        out.push(role === item.role && text === item.text ? item : { ...item, role, text });
      }
      return { list: out.slice(-80), healed };
    }

    async function ensureLoaded() {
      if (loaded) return;
      loaded = true;
      try {
        const s = await api.storage.local.get([K_CFG, K_THREADS, K_COMMENTS, K_FIELDS, K_CLOUD, K_GROUP_RULES, K_REV_QUEUE, K_DISPATCH_LOG, K_PROTOCOL_SENT, K_SCOPED_TOKENS, K_GROUP_SESSIONS]);
        if (s[K_CFG]) cfg = normalizeConfig(s[K_CFG]);
        if (s[K_THREADS] && typeof s[K_THREADS] === 'object') {
          threads = {};
          let anyHealed = false;
          for (const [k, v] of Object.entries(s[K_THREADS])) {
            const { list, healed } = sanitizeThreadList(v);
            threads[k] = list;
            if (healed) anyHealed = true;
          }
          if (anyHealed) saveSoon();
        }
        if (s[K_COMMENTS] && typeof s[K_COMMENTS] === 'object') comments = s[K_COMMENTS];
        if (s[K_FIELDS] && typeof s[K_FIELDS] === 'object') fields = s[K_FIELDS];
        if (Array.isArray(s[K_CLOUD])) cloudVideos = s[K_CLOUD];
        if (s[K_GROUP_RULES] && typeof s[K_GROUP_RULES] === 'object') groupRules = s[K_GROUP_RULES];
        if (Array.isArray(s[K_REV_QUEUE])) revisionQueue = s[K_REV_QUEUE].slice(0, 30);
        if (Array.isArray(s[K_DISPATCH_LOG])) dispatchLog = s[K_DISPATCH_LOG].slice(0, 50);
        if (s[K_PROTOCOL_SENT] && typeof s[K_PROTOCOL_SENT] === 'object') protocolSent = { ...s[K_PROTOCOL_SENT] };
        if (s[K_SCOPED_TOKENS] && typeof s[K_SCOPED_TOKENS] === 'object') {
          const loadedScoped = {};
          for (const [acctId, rec] of Object.entries(s[K_SCOPED_TOKENS])) {
            const clean = sanitizeScopedTokenEntry(rec, acctId);
            if (clean && clean.accountId) loadedScoped[clean.accountId] = clean;
          }
          scopedTokens = loadedScoped;
        }
        if (s[K_GROUP_SESSIONS] && typeof s[K_GROUP_SESSIONS] === 'object') {
          const loadedSessions = {};
          for (const [k, v] of Object.entries(s[K_GROUP_SESSIONS])) {
            const sid = String(v || '').trim();
            if (k && UUID_RE.test(sid)) loadedSessions[k] = sid;
          }
          groupSessions = loadedSessions;
        }
      } catch (_) {}
    }

    function offloadChatImageToIdb(rawImg) {
      if (!rawImg) return null;
      if (typeof rawImg === 'object' && rawImg.idbRef) return rawImg;
      const isStr = typeof rawImg === 'string';
      const dataUrl = isStr ? rawImg.trim() : String(rawImg.dataUrl || rawImg.previewDataUrl || '').trim();
      const name = isStr ? '' : String(rawImg.name || '');
      const type = isStr ? '' : String(rawImg.type || '');
      const DB = root.BAMFlowDB;
      if (dataUrl && /^data:image\//i.test(dataUrl) && dataUrl.length > 4096 && DB && typeof DB.putImage === 'function') {
        const refId = `wb_chat_img_${uid('im')}`;
        DB.putImage({ id: refId, dataUrl, name, type: type || 'image/png', createdAt: Date.now() }).catch(() => {});
        return { idbRef: refId, name, type: type || 'image/png' };
      }
      return rawImg;
    }

    function compactChatImagesForStorage(images) {
      if (!Array.isArray(images) || !images.length) return [];
      return images.map(offloadChatImageToIdb).filter(Boolean);
    }

    function saveSoon() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const compact = {};
        for (const [k, list] of Object.entries(threads)) {
          if (!Array.isArray(list)) continue;
          compact[k] = list.slice(-60).map(item => {
            if (!item || !Array.isArray(item.images) || !item.images.length) return item;
            const nextImgs = compactChatImagesForStorage(item.images);
            item.images = nextImgs;
            return { ...item, images: nextImgs };
          });
        }
        api.storage.local.set({
          [K_CFG]: cfg,
          [K_THREADS]: compact,
          [K_COMMENTS]: comments,
          [K_FIELDS]: fields,
          [K_CLOUD]: cloudVideos.slice(-300),
          [K_GROUP_RULES]: groupRules,
          [K_REV_QUEUE]: revisionQueue.slice(0, 30),
          [K_DISPATCH_LOG]: dispatchLog.slice(0, 50),
          [K_PROTOCOL_SENT]: protocolSent,
          [K_SCOPED_TOKENS]: scopedTokens,
          [K_GROUP_SESSIONS]: groupSessions
        }).catch(() => {});
      }, 250);
    }

    async function getContainerCatalog() {
      const res = await (museWeb?.listAllContainers?.() || Promise.resolve({ groups: [], accounts: [] }));
      return {
        groups: Array.isArray(res?.groups) ? res.groups : [],
        accounts: Array.isArray(res?.accounts) ? res.accounts : []
      };
    }

    async function getAccounts() {
      const { accounts } = await getContainerCatalog();
      return accounts;
    }

    function summarizeRuleText(md) {
      const clean = String(md || '').replace(/\r/g, '').replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
      return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
    }

    function findStoredGroupRule(groupId, groupName) {
      const gid = String(groupId || '').trim();
      const gname = String(groupName || '').trim();
      if (gid && groupRules[gid]) return groupRules[gid];
      const nkId = gid ? normKey(gid) : '';
      const nkName = gname ? normKey(gname) : '';
      for (const r of Object.values(groupRules)) {
        if (!r || typeof r !== 'object') continue;
        if (gid && r.groupId === gid) return r;
        if (nkId && r.groupId && normKey(r.groupId) === nkId) return r;
      }
      // Only fall back to groupName matching when no explicit groupId was requested,
      // preventing cross-group leakage when two distinct groupIds share a groupName.
      if (!gid && nkName) {
        for (const r of Object.values(groupRules)) {
          if (!r || typeof r !== 'object') continue;
          if (normKey(r.groupName) === nkName) return r;
        }
      }
      return null;
    }

    async function resolveSessionGroupId(accountId, explicitGroupId = '') {
      const gid = String(explicitGroupId || '').trim();
      if (gid) return gid;
      const aid = String(accountId || '').trim();
      if (!aid) return 'default';
      const directWg = cfg.workGroups.find(g => g && (g.leaderId === aid || (Array.isArray(g.memberIds) && g.memberIds.includes(aid))));
      if (directWg?.id) return directWg.id;
      const accts = await getAccounts().catch(() => []);
      const wg = findWorkGroupForAccount(aid, accts);
      if (wg?.id) return wg.id;
      const acct = accts.find(a => a && a.id === aid);
      if (acct?.groupId && acct.groupId !== '_ungrouped') return String(acct.groupId).trim();
      return 'default';
    }

    async function getOrCreateGroupSessionId(accountId, explicitGroupId = '') {
      await ensureLoaded();
      const aid = String(accountId || '').trim();
      if (!aid) return { sessionId: '', groupId: '', key: '' };
      const gid = await resolveSessionGroupId(aid, explicitGroupId);
      const key = `${gid}::${aid}`;
      const existing = String(groupSessions[key] || '').trim();
      if (UUID_RE.test(existing)) {
        return { sessionId: existing, groupId: gid, key };
      }
      const nextId = generateSessionUuid();
      groupSessions[key] = nextId;
      saveSoon();
      return { sessionId: nextId, groupId: gid, key };
    }

    async function resetGroupSession(params = {}) {
      await ensureLoaded();
      const aid = String(params?.accountId || '').trim();
      const gid = String(params?.groupId || '').trim();
      let newSessionId = '';
      let resolvedGroupId = gid;
      const rotatedKeys = [];

      if (aid) {
        if (gid) {
          const key = `${gid}::${aid}`;
          newSessionId = generateSessionUuid();
          groupSessions[key] = newSessionId;
          rotatedKeys.push(key);
        } else {
          resolvedGroupId = await resolveSessionGroupId(aid, '');
          const primaryKey = `${resolvedGroupId}::${aid}`;
          const matchingKeys = Object.keys(groupSessions).filter(k => k.endsWith(`::${aid}`));
          if (!matchingKeys.includes(primaryKey)) matchingKeys.push(primaryKey);
          for (const k of matchingKeys) {
            const sid = generateSessionUuid();
            groupSessions[k] = sid;
            rotatedKeys.push(k);
            if (k === primaryKey) newSessionId = sid;
          }
        }
        delete protocolSent[aid];
      } else if (gid) {
        for (const k of Object.keys(groupSessions)) {
          if (k.startsWith(`${gid}::`)) {
            groupSessions[k] = generateSessionUuid();
            rotatedKeys.push(k);
          }
        }
      } else {
        throw Error('resetGroupSession 缺少 accountId 或 groupId');
      }

      saveSoon();
      notify('bam.workbench.changed', {
        reason: 'reset_group_session',
        accountId: aid,
        groupId: resolvedGroupId
      });
      return {
        ok: true,
        accountId: aid,
        groupId: resolvedGroupId,
        sessionId: newSessionId,
        rotatedKeys
      };
    }

    function isAnyLeader(accountId) {
      if (!accountId) return false;
      if (accountId === cfg.leaderId || accountId === cfg.backupLeaderId) return true;
      return cfg.workGroups.some(g => g.leaderId === accountId);
    }

    function findMatchingWorkGroup(targetGroup, sidebarGroup = null) {
      if (!cfg.workGroups.length) return null;
      const tg = String(targetGroup || '').trim();
      const nk = tg ? normKey(tg) : '';
      if (tg) {
        const exact = cfg.workGroups.find(g => g && (g.id === tg || normKey(g.id) === nk || normKey(g.name) === nk));
        if (exact) return exact;
      }
      const sgId = String(sidebarGroup?.groupId || '').trim();
      const sgName = String(sidebarGroup?.groupName || '').trim();
      const nkSgName = sgName ? normKey(sgName) : '';
      if (sgId || nkSgName) {
        const bySg = cfg.workGroups.find(g => g && (
          (sgId && (g.id === sgId || normKey(g.id) === normKey(sgId)))
          || (nkSgName && normKey(g.name) === nkSgName)
        ));
        if (bySg) return bySg;
      }

      const refIds = new Set();
      if (sidebarGroup && Array.isArray(sidebarGroup.members)) {
        for (const m of sidebarGroup.members) {
          if (m && m.id) refIds.add(m.id);
        }
      }
      if (nk || nkSgName) {
        for (const m of cfg.members) {
          if (!m || !m.id || !m.groupTag) continue;
          const mk = normKey(m.groupTag);
          if ((nk && mk === nk) || (nkSgName && mk === nkSgName)) refIds.add(m.id);
        }
      }
      if (!refIds.size) return null;

      const scored = [];
      for (const wg of cfg.workGroups) {
        if (!wg) continue;
        const wgExecIds = new Set((Array.isArray(wg.memberIds) ? wg.memberIds : []).filter(Boolean));
        const wgAllIds = new Set([...wgExecIds, ...(wg.leaderId ? [wg.leaderId] : [])]);
        let execOverlap = 0;
        for (const id of refIds) {
          if (wgExecIds.has(id)) execOverlap++;
        }
        let totalOverlap = execOverlap;
        if (wg.leaderId && !wgExecIds.has(wg.leaderId) && refIds.has(wg.leaderId)) {
          totalOverlap++;
        }
        // When a workGroup already defines execution members, avoid matching solely on leaderId
        if (wgExecIds.size > 0 && execOverlap === 0) continue;
        if (totalOverlap > 0) {
          scored.push({
            wg,
            overlap: totalOverlap,
            allWgCovered: wgAllIds.size > 0 && [...wgAllIds].every(id => refIds.has(id)),
            leaderMatched: Boolean(wg.leaderId && refIds.has(wg.leaderId))
          });
        }
      }
      if (scored.length === 1) return scored[0].wg;
      if (scored.length > 1) {
        scored.sort((a, b) => (b.overlap - a.overlap) || (Number(b.allWgCovered) - Number(a.allWgCovered)) || (Number(b.leaderMatched) - Number(a.leaderMatched)));
        if (scored[0].overlap > scored[1].overlap) return scored[0].wg;
        const exactCover = scored.filter(s => s.allWgCovered && s.leaderMatched);
        if (exactCover.length === 1) return exactCover[0].wg;
      }
      return null;
    }

    function findWorkGroupForAccount(accountId, accounts = []) {
      const aid = String(accountId || '').trim();
      if (!aid) return null;
      const direct = cfg.workGroups.find(g => g && (g.leaderId === aid || (Array.isArray(g.memberIds) && g.memberIds.includes(aid))));
      if (direct) return direct;
      const acct = (Array.isArray(accounts) ? accounts : []).find(a => a && a.id === aid);
      if (acct && (acct.groupId || acct.groupName)) {
        const sbGroup = {
          groupId: acct.groupId || '',
          groupName: acct.groupName || '',
          members: (Array.isArray(accounts) ? accounts : []).filter(a => a && acct.groupId && a.groupId === acct.groupId)
        };
        return findMatchingWorkGroup(acct.groupName || acct.groupId, sbGroup);
      }
      return null;
    }

    function resolveScopedTargetAccountId(rawRef, accounts = [], currentCfg = cfg, opts = {}) {
      const ref = cleanTargetRef(rawRef);
      if (!ref) return '';
      const accts = Array.isArray(accounts) ? accounts : [];
      const members = Array.isArray(currentCfg?.members) ? currentCfg.members : [];
      const workGroups = Array.isArray(currentCfg?.workGroups) ? currentCfg.workGroups : [];

      // 1. Exact container ID match always wins unambiguously
      const exactAcct = accts.find(a => a && a.id === ref);
      if (exactAcct) return exactAcct.id;
      const knownCfgIds = [
        currentCfg?.leaderId,
        currentCfg?.backupLeaderId,
        ...members.map(m => m && m.id),
        ...workGroups.flatMap(g => [g && g.leaderId, ...(Array.isArray(g?.memberIds) ? g.memberIds : [])])
      ].filter(Boolean);
      if (knownCfgIds.includes(ref)) return ref;

      const preferAccountId = String(opts?.preferAccountId || '').trim();
      const preferWorkGroup = opts?.preferWorkGroup || (preferAccountId ? findWorkGroupForAccount(preferAccountId, accts) : null);
      const nk = normKey(ref);

      // Leader keywords bind to caller's own group leader when caller is known
      if (['组长', '总控组长', '小组长', '主组长', 'leader', 'teamleader', 'mainleader'].includes(nk)) {
        if (preferWorkGroup?.leaderId) return String(preferWorkGroup.leaderId).trim();
        if (preferAccountId) {
          const ownLeader = resolveGroupLeader({ accountId: preferAccountId });
          if (ownLeader) return ownLeader;
        }
      }

      const scopeIds = new Set();
      if (preferWorkGroup) {
        if (preferWorkGroup.leaderId) scopeIds.add(preferWorkGroup.leaderId);
        for (const mid of (Array.isArray(preferWorkGroup.memberIds) ? preferWorkGroup.memberIds : [])) {
          if (mid) scopeIds.add(mid);
        }
        // Also include sidebar group members if a matching sidebar group exists
        const preferSb = accts.filter(a => a && a.groupName && normKey(a.groupName) === normKey(preferWorkGroup.name));
        for (const a of preferSb) scopeIds.add(a.id);
      } else if (preferAccountId) {
        const pa = accts.find(a => a && a.id === preferAccountId);
        if (pa && pa.groupId && pa.groupId !== '_ungrouped' && !NON_TEAM_POOL_RE.test(pa.groupName || '')) {
          for (const a of accts) {
            if (a && a.groupId === pa.groupId) scopeIds.add(a.id);
          }
        }
      }

      const scopedAccounts = scopeIds.size ? accts.filter(a => a && scopeIds.has(a.id)) : [];
      const scopedMembers = scopeIds.size ? members.filter(m => m && scopeIds.has(m.id)) : [];
      const scopedCfg = scopeIds.size
        ? {
          ...currentCfg,
          leaderId: preferWorkGroup?.leaderId || '',
          backupLeaderId: '',
          members: scopedMembers,
          workGroups: preferWorkGroup ? [preferWorkGroup] : []
        }
        : null;

      // 2. Scoped exact/normKey match inside caller's own workGroup first
      if (scopedCfg) {
        const scopedHit = resolveTargetAccountId(rawRef, scopedAccounts, scopedCfg);
        if (scopedHit) return scopedHit;
      }

      // 3. Global exact/normKey match (handles explicit cross-group full names like "3组 1号", "3组 组长")
      const globalHit = resolveTargetAccountId(rawRef, accts, currentCfg);
      if (globalHit) return globalHit;

      // 4. Scoped suffix/partial match (handles short aliases like "1号" -> "2组 1号" inside caller's group)
      if (nk && scopedAccounts.length + scopedMembers.length > 0) {
        const matchSuffixOrPartial = () => {
          const getCandidates = () => {
            const out = [];
            for (const m of scopedMembers) {
              if (m?.id && m.alias) out.push({ id: m.id, key: normKey(m.alias) });
            }
            for (const a of scopedAccounts) {
              if (!a?.id) continue;
              if (a.label) out.push({ id: a.id, key: normKey(a.label) });
              if (a.name && a.name !== a.label) out.push({ id: a.id, key: normKey(a.name) });
            }
            return out;
          };
          const cands = getCandidates();
          const suffixIds = [...new Set(cands.filter(c => c.key.endsWith(nk)).map(c => c.id))];
          if (suffixIds.length === 1) return suffixIds[0];
          const partialIds = [...new Set(cands.filter(c => c.key.includes(nk)).map(c => c.id))];
          if (partialIds.length === 1) return partialIds[0];
          return '';
        };
        const partialScoped = matchSuffixOrPartial();
        if (partialScoped) return partialScoped;
      }

      return '';
    }

    function resolveGroupLeader({ groupId = '', groupName = '', accountId = '' } = {}) {
      const gid = String(groupId || '').trim();
      const gname = String(groupName || '').trim();
      const aid = String(accountId || '').trim();
      if (gid || gname) {
        const nkId = gid ? normKey(gid) : '';
        const nkName = gname ? normKey(gname) : '';
        const wg = cfg.workGroups.find(g => (gid && g.id === gid) || (nkId && normKey(g.id) === nkId) || (nkName && normKey(g.name) === nkName))
          || findMatchingWorkGroup(gname || gid);
        if (wg && wg.leaderId) return wg.leaderId;
      }
      if (aid) {
        const wgByMember = cfg.workGroups.find(g => g.leaderId === aid || (Array.isArray(g.memberIds) && g.memberIds.includes(aid)));
        if (wgByMember && wgByMember.leaderId) return wgByMember.leaderId;
      }
      const firstGroupWithLeader = cfg.workGroups.find(g => g && g.leaderId);
      if (firstGroupWithLeader) return firstGroupWithLeader.leaderId;
      return String(cfg.leaderId || cfg.backupLeaderId || '').trim();
    }

    function resolveAccountRole(accountId) {
      if (!accountId) return { role: 'member', roleLabel: '组员', alias: '' };
      if (accountId === cfg.leaderId || cfg.workGroups.some(g => g.leaderId === accountId)) {
        return { role: 'leader', roleLabel: '★ 组长', alias: '' };
      }
      if (accountId === cfg.backupLeaderId) return { role: 'backup', roleLabel: '副组长', alias: '' };
      const m = cfg.members.find(x => x.id === accountId);
      return { role: 'member', roleLabel: '组员', alias: m?.alias || '' };
    }

    async function inferActiveMuseCallerId(accounts = []) {
      if (!api?.tabs?.query) return '';
      try {
        const validIds = new Set((Array.isArray(accounts) ? accounts : []).filter(a => a && a.id).map(a => a.id));
        const teamIds = new Set();
        const leaderIds = new Set();
        if (cfg.leaderId) { teamIds.add(cfg.leaderId); leaderIds.add(cfg.leaderId); }
        if (cfg.backupLeaderId) { teamIds.add(cfg.backupLeaderId); leaderIds.add(cfg.backupLeaderId); }
        for (const m of (Array.isArray(cfg.members) ? cfg.members : [])) {
          if (m?.id) teamIds.add(m.id);
        }
        for (const wg of (Array.isArray(cfg.workGroups) ? cfg.workGroups : [])) {
          if (!wg) continue;
          if (wg.leaderId) { teamIds.add(wg.leaderId); leaderIds.add(wg.leaderId); }
          for (const mid of (Array.isArray(wg.memberIds) ? wg.memberIds : [])) {
            if (mid) teamIds.add(mid);
          }
        }
        const isKnownContainer = cid => Boolean(
          cid && cid !== 'firefox-default' && (validIds.has(cid) || teamIds.has(cid))
        );
        const isMuseTab = t => Boolean(
          t && !t.discarded && t.cookieStoreId && /^https:\/\/(?:[^/]+\.)?muse\.ai\//i.test(String(t.url || ''))
        );

        const [focusedActive, allTabs] = await Promise.all([
          api.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []),
          api.tabs.query({}).catch(() => [])
        ]);
        const focusedTabIds = new Set((Array.isArray(focusedActive) ? focusedActive : []).map(t => t?.id).filter(id => id != null));
        const focusedWinIds = new Set((Array.isArray(focusedActive) ? focusedActive : []).map(t => t?.windowId).filter(id => id != null));

        const candidates = new Map();
        const allList = Array.isArray(allTabs) ? allTabs : (Array.isArray(focusedActive) ? focusedActive : []);
        for (const t of allList) {
          if (!isMuseTab(t)) continue;
          const cid = String(t.cookieStoreId || '').trim();
          if (!isKnownContainer(cid)) continue;
          const act = (typeof museWeb?.getLiveAccountActivity === 'function')
            ? museWeb.getLiveAccountActivity(cid)
            : null;
          const now = Date.now();
          const isGenerating = Boolean(
            act?.liveGenerating
            || tabState[cid]?.generating
            || (typeof museWeb?.isAccountBusy === 'function' && museWeb.isAccountBusy(cid))
          );
          const recentInputTs = (act?.lastUserActiveAt && (now - act.lastUserActiveAt < 10 * 60 * 1000))
            ? Number(act.lastUserActiveAt)
            : 0;
          const isFocusedActive = focusedTabIds.has(t.id);
          const inFocusedWin = focusedWinIds.has(t.windowId);
          const isAnyActive = Boolean(t.active);
          const lastAccessed = Math.max(Number(t.lastAccessed || 0), Number(act?.lastLiveEventAt || 0), recentInputTs);
          const isLeader = leaderIds.has(cid);
          const isTeam = teamIds.has(cid);

          const cand = {
            cid,
            isGenerating: isGenerating ? 1 : 0,
            recentInputTs,
            isFocusedActive: isFocusedActive ? 1 : 0,
            isAnyActive: isAnyActive ? 1 : 0,
            inFocusedWin: inFocusedWin ? 1 : 0,
            isLeader: isLeader ? 1 : 0,
            isTeam: isTeam ? 1 : 0,
            lastAccessed
          };
          const prev = candidates.get(cid);
          if (
            !prev
            || cand.isGenerating > prev.isGenerating
            || cand.recentInputTs > prev.recentInputTs
            || cand.isFocusedActive > prev.isFocusedActive
            || cand.lastAccessed > prev.lastAccessed
          ) {
            candidates.set(cid, cand);
          }
        }

        if (!candidates.size && Array.isArray(focusedActive)) {
          const hit = focusedActive.find(t => isMuseTab(t) && isKnownContainer(String(t.cookieStoreId || '').trim()));
          return hit ? String(hit.cookieStoreId).trim() : '';
        }
        if (!candidates.size) return '';

        const sorted = [...candidates.values()].sort((a, b) => (
          // 1) Container actively generating a reply right now (with team/leader tie-break)
          (b.isGenerating - a.isGenerating)
          // 2) Container where user most recently typed/clicked in muse.ai (survives switching to Console!)
          || (b.recentInputTs - a.recentInputTs)
          // 3) Currently visible muse.ai tab in lastFocusedWindow
          || (b.isFocusedActive - a.isFocusedActive)
          // 4) Active muse.ai tab in another window
          || (b.isAnyActive - a.isAnyActive)
          // 5) Configured team member/leader in lastFocusedWindow ordered by Firefox tab.lastAccessed
          || (b.isTeam - a.isTeam)
          || (b.inFocusedWin - a.inFocusedWin)
          || (b.isLeader - a.isLeader)
          || (b.lastAccessed - a.lastAccessed)
        ));
        return sorted[0]?.cid || '';
      } catch (_) {
        return '';
      }
    }

    function resolveCallerIdentity(params = {}, accounts = []) {
      const accts = Array.isArray(accounts) ? accounts : [];
      const acctById = new Map(accts.map(a => [a.id, a]));
      const rawCallerAccountId = String(
        params?.callerAccountId || params?.fromAccountId || params?.scope?.accountId || ''
      ).trim();
      const rawCallerRef = String(
        params?.callerAgent || params?.fromAgent || params?.from || params?.caller || ''
      ).trim();

      let accountId = '';
      if (rawCallerAccountId) {
        if (
          acctById.has(rawCallerAccountId)
          || cfg.workGroups.some(g => g && (g.leaderId === rawCallerAccountId || (Array.isArray(g.memberIds) && g.memberIds.includes(rawCallerAccountId))))
          || rawCallerAccountId === cfg.leaderId
          || rawCallerAccountId === cfg.backupLeaderId
          || cfg.members.some(m => m && m.id === rawCallerAccountId)
        ) {
          accountId = rawCallerAccountId;
        } else {
          accountId = resolveScopedTargetAccountId(rawCallerAccountId, accts, cfg) || rawCallerAccountId;
        }
      } else if (rawCallerRef) {
        accountId = resolveScopedTargetAccountId(rawCallerRef, accts, cfg) || '';
      }

      if (!accountId) return null;

      const acct = acctById.get(accountId) || null;
      const roleInfo = resolveAccountRole(accountId);
      const label = roleInfo.alias || acct?.label || acct?.name || rawCallerRef || accountId;

      // Option A authority: resolve strictly against cfg.workGroups first;
      // fall back to sidebar group ONLY when cfg.workGroups is empty.
      const wg = cfg.workGroups.find(
        g => g && (g.leaderId === accountId || (Array.isArray(g.memberIds) && g.memberIds.includes(accountId)))
      ) || null;

      let groupId = '';
      let groupName = '';
      let role = roleInfo.role;

      if (wg) {
        groupId = wg.id;
        groupName = wg.name;
        role = wg.leaderId === accountId ? 'leader' : (roleInfo.role === 'backup' ? 'backup' : 'member');
      } else if (cfg.workGroups.length === 0 && acct?.groupId && acct.groupId !== '_ungrouped' && !NON_TEAM_POOL_RE.test(acct.groupName || '')) {
        groupId = String(acct.groupId).trim();
        groupName = String(acct.groupName && acct.groupName !== '未分组' ? acct.groupName : acct.groupId).trim();
      }

      return {
        accountId,
        label,
        role,
        groupId,
        groupName,
        workGroup: wg
      };
    }

    function getConfiguredTeamMemberIds() {
      const ids = new Set();
      if (cfg.leaderId) ids.add(cfg.leaderId);
      if (cfg.backupLeaderId) ids.add(cfg.backupLeaderId);
      for (const m of (cfg.members || [])) {
        if (m && m.id) ids.add(m.id);
      }
      for (const wg of (cfg.workGroups || [])) {
        if (!wg) continue;
        if (wg.leaderId) ids.add(wg.leaderId);
        if (Array.isArray(wg.memberIds)) {
          for (const mid of wg.memberIds) {
            if (mid) ids.add(mid);
          }
        }
      }
      return ids;
    }

    async function listTeamGroups(opts = {}) {
      await ensureLoaded();
      const isStrictMcp = Boolean(opts?.remote || opts?.mcpMode || opts?.isMcpStrict);
      const includeAllGroups = isStrictMcp
        ? false
        : (opts?.includeAllGroups === true || opts?.includeAllGroups === '1' || opts?.includeAllGroups === 'true');
      const [{ groups: rawGroups, accounts }, tokenStatus] = await Promise.all([
        getContainerCatalog(),
        museKnock ? museKnock.getPublicStatus().catch(() => ({})) : Promise.resolve({})
      ]);
      const byGroupId = new Map();
      for (const g of rawGroups) {
        if (!g || !g.id) continue;
        byGroupId.set(g.id, { groupId: String(g.id), groupName: String(g.name || g.id), members: [] });
      }
      const acctById = new Map();
      const isRawContainerId = v => /^firefox-container-/i.test(String(v || '').trim());
      const safeDisplayName = (raw, fallback = '成员') => {
        const s = String(raw || '').trim();
        return (s && !isRawContainerId(s)) ? s : fallback;
      };
      const buildMemberItem = (a, gid, gname) => {
        const roleInfo = resolveAccountRole(a.id);
        const tok = tokenStatus?.[a.id] || {};
        const busy = Boolean(a.busy || tabState[a.id]?.generating);
        const cleanAlias = isStrictMcp
          ? safeDisplayName(roleInfo.alias || a.label || a.name, roleInfo.role === 'leader' ? '组长' : '成员')
          : (roleInfo.alias || a.label || a.name || a.id);
        const cleanLabel = isStrictMcp ? cleanAlias : (a.label || a.name || a.id);
        const publicId = (isStrictMcp && isRawContainerId(a.id)) ? cleanAlias : a.id;
        return {
          id: publicId,
          label: cleanLabel,
          alias: cleanAlias,
          memberId: cleanAlias,
          groupId: gid,
          groupName: gname,
          role: roleInfo.role,
          roleLabel: roleInfo.roleLabel,
          status: busy ? 'busy' : (a.status || 'idle'),
          busy,
          ...(isStrictMcp ? {} : {
            hasTab: Boolean(a.hasTab),
            tokenBound: Boolean(tok.bound),
            tokenStatus: String(tok.status || '')
          })
        };
      };
      for (const a of accounts) {
        if (!a || !a.id) continue;
        acctById.set(a.id, a);
        const gid = String(a.groupId || '_ungrouped');
        const gname = String(a.groupName || (gid === '_ungrouped' ? '未分组' : gid));
        if (!byGroupId.has(gid)) {
          byGroupId.set(gid, { groupId: gid, groupName: gname, members: [] });
        }
        byGroupId.get(gid).members.push(buildMemberItem(a, gid, gname));
      }
      // Include any custom saved groupRules not yet present in sidebar groups
      for (const r of Object.values(groupRules)) {
        if (!r || typeof r !== 'object') continue;
        const gid = String(r.groupId || r.groupName || '').trim();
        if (!gid) continue;
        const exists = [...byGroupId.values()].some(g => g.groupId === gid || (r.groupName && normKey(g.groupName) === normKey(r.groupName)));
        if (!exists) {
          byGroupId.set(gid, { groupId: gid, groupName: String(r.groupName || gid), members: [] });
        }
      }
      const memberObjById = new Map();
      for (const grp of byGroupId.values()) {
        for (const m of grp.members) {
          if (m && m.id && !memberObjById.has(m.id)) memberObjById.set(m.id, m);
        }
      }
      const buildGroupRecord = (g, explicitWg = null) => {
        const matchedWg = explicitWg || findMatchingWorkGroup(g.groupName || g.groupId, g);
        const rule = findStoredGroupRule(g.groupId, g.groupName)
          || (matchedWg ? findStoredGroupRule(matchedWg.id, matchedWg.name) : null);
        const rulesMarkdown = String(rule?.rulesMarkdown || matchedWg?.rulesMarkdown || '');
        const leader = g.members.find(m => m.role === 'leader' || (matchedWg && m.id === matchedWg.leaderId))
          || (matchedWg?.leaderId ? (memberObjById.get(matchedWg.leaderId) || null) : null);
        const execMembers = g.members.filter(m => m.role !== 'leader' && m.role !== 'backup' && (!matchedWg || m.id !== matchedWg.leaderId));
        return {
          groupId: g.groupId,
          groupName: g.groupName,
          workGroupId: matchedWg ? matchedWg.id : '',
          workGroupName: matchedWg ? matchedWg.name : '',
          securityMode: matchedWg ? normalizeSecurityMode(matchedWg.securityMode) : 'token_only',
          roleTitle: String(rule?.roleTitle || ''),
          rulesMarkdown,
          ruleSummary: summarizeRuleText(rulesMarkdown),
          hasRules: Boolean(rulesMarkdown.trim() || rule?.roleTitle),
          updatedBy: String(rule?.updatedBy || ''),
          updatedAt: Number(rule?.updatedAt || 0),
          memberCount: g.members.length,
          leader,
          execMembers,
          members: g.members
        };
      };

      const allGroups = [...byGroupId.values()].map(g => buildGroupRecord(g));

      // Materialize any configured workGroup that has members/leader but no matching sidebar group yet
      const coveredWgIds = new Set(allGroups.map(g => g.workGroupId).filter(Boolean));
      for (const wg of cfg.workGroups) {
        if (!wg || !wg.id || coveredWgIds.has(wg.id)) continue;
        const wgIds = [...new Set([wg.leaderId, ...(Array.isArray(wg.memberIds) ? wg.memberIds : [])].filter(Boolean))];
        if (!wgIds.length) continue;
        const wgMembers = wgIds
          .map(id => {
            if (memberObjById.has(id)) return memberObjById.get(id);
            const a = acctById.get(id);
            return a ? buildMemberItem(a, wg.id, wg.name) : null;
          })
          .filter(Boolean);
        if (wgMembers.length || wg.rulesMarkdown) {
          allGroups.push(buildGroupRecord({ groupId: wg.id, groupName: wg.name, members: wgMembers }, wg));
          coveredWgIds.add(wg.id);
        }
      }

      const configuredTeamIds = new Set([
        cfg.leaderId,
        cfg.backupLeaderId,
        ...cfg.members.map(m => m && m.id),
        ...cfg.workGroups.flatMap(g => [g && g.leaderId, ...(Array.isArray(g?.memberIds) ? g.memberIds : [])])
      ].filter(Boolean));

      let groups = allGroups;
      if (!includeAllGroups) {
        const hasWorkGroups = cfg.workGroups.length > 0;
        groups = allGroups.filter(g => {
          if (NON_TEAM_POOL_RE.test(String(g.groupName || '').trim()) || NON_TEAM_POOL_RE.test(String(g.groupId || '').trim())) {
            return false;
          }
          if (hasWorkGroups) {
            return Boolean(g.workGroupId);
          }
          if (g.memberCount === 0 && !g.hasRules) return false;
          if (g.hasRules) return true;
          if (configuredTeamIds.size > 0) {
            return g.members.some(m => configuredTeamIds.has(m.id));
          }
          return !isStrictMcp;
        });
      }

      let callerSelf = resolveCallerIdentity(opts, accounts);
      if (!callerSelf) {
        const inferredCid = await inferActiveMuseCallerId(accounts);
        if (inferredCid) callerSelf = resolveCallerIdentity({ callerAccountId: inferredCid }, accounts);
      }
      const callerId = callerSelf ? callerSelf.accountId : '';
      let myGroup = null;
      let myIdentity = null;
      let resolvedSelf = null;
      if (callerId) {
        myGroup = groups.find(g => (
          g.leader?.id === callerId
          || g.members.some(m => m.id === callerId)
          || (g.workGroupId && cfg.workGroups.some(wg => wg.id === g.workGroupId && (wg.leaderId === callerId || (Array.isArray(wg.memberIds) && wg.memberIds.includes(callerId)))))
        )) || null;
        if (myGroup) {
          groups = [myGroup, ...groups.filter(g => g !== myGroup)];
        }
        const callerMember = myGroup
          ? (myGroup.members.find(m => m.id === callerId || (isStrictMcp && isRawContainerId(callerId) && m.alias === safeDisplayName(callerSelf.label))) || (myGroup.leader?.id === callerId ? myGroup.leader : null))
          : null;
        const resolvedLabel = callerMember?.label || callerMember?.alias || (isStrictMcp ? safeDisplayName(callerSelf.label, callerSelf.role === 'leader' ? '组长' : '成员') : callerSelf.label);
        const resolvedRole = callerMember?.role || callerSelf.role;
        const resolvedGroupId = callerSelf.groupId || myGroup?.groupId || '';
        const resolvedGroupName = callerSelf.groupName || myGroup?.groupName || '';
        const publicCallerId = (isStrictMcp && isRawContainerId(callerId)) ? resolvedLabel : callerId;
        resolvedSelf = {
          accountId: publicCallerId,
          label: resolvedLabel,
          role: resolvedRole,
          groupId: resolvedGroupId,
          groupName: resolvedGroupName
        };
        if (myGroup) {
          myIdentity = {
            id: publicCallerId,
            label: resolvedLabel,
            role: resolvedRole,
            groupId: myGroup.groupId,
            groupName: myGroup.groupName
          };
        }
      }

      const otherTeamGroups = (myGroup ? groups.slice(1) : groups).map(g => ({
        groupId: g.groupId,
        groupName: g.groupName,
        workGroupId: g.workGroupId || '',
        leader: g.leader ? {
          id: g.leader.id,
          label: g.leader.label,
          alias: g.leader.alias,
          role: g.leader.role,
          status: g.leader.status,
          busy: Boolean(g.leader.busy)
        } : null,
        memberCount: g.memberCount,
        idleCount: g.execMembers.filter(m => !m.busy).length,
        members: g.execMembers.map(m => ({
          id: m.id,
          label: m.label,
          alias: m.alias,
          memberId: m.memberId,
          role: m.role,
          status: m.status,
          busy: Boolean(m.busy)
        }))
      }));

      return {
        ok: true,
        identityBound: Boolean(resolvedSelf || myIdentity),
        ...(resolvedSelf ? { _self: resolvedSelf } : {
          identityNotice: '当前连接尚未绑定专属容器身份（无 _self / myIdentity），严禁将 groups[0] 当作本组；请在当前容器的 Muse 连接器点一次「断开 → 连接」即可 0.2 秒自动免密绑定本容器身份。'
        }),
        ...(myIdentity ? { myIdentity, myGroup } : {}),
        groups,
        otherTeamGroups,
        totalGroups: groups.length,
        ...(isStrictMcp ? {} : { totalAccounts: includeAllGroups ? accounts.length : groups.reduce((n, g) => n + g.memberCount, 0) })
      };
    }

    async function getGroupRules(params = {}) {
      await ensureLoaded();
      let groupId = String(params?.groupId || '').trim();
      let groupName = String(params?.groupName || '').trim();
      const rawAccountId = String(params?.accountId || '').trim();
      const rawCaller = String(params?.callerAgent || params?.fromAgent || params?.callerAccountId || '').trim();
      const scope = params?.scope && typeof params.scope === 'object' ? params.scope : null;
      let accountId = rawAccountId;
      let catalog = null;
      const getCatalogOnce = async () => {
        if (!catalog) catalog = await getContainerCatalog();
        return catalog;
      };

      // Enforce scoped token group isolation when scope is present and cross-group is disallowed
      const scopeGroupId = scope && !scope.allowCrossGroup ? String(scope.groupId || '').trim() : '';
      if (scopeGroupId) {
        if (groupId && groupId !== scopeGroupId) {
          throw Error(`无权跨组读取分组「${groupId}」的规则（当前仅限本组 ${scopeGroupId}）`);
        }
        groupId = scopeGroupId;
        groupName = '';
      }

      // Verify callerAgent group scope when callerAgent is supplied
      if (rawCaller && !(scope && scope.allowCrossGroup)) {
        const { accounts } = await getCatalogOnce();
        const callerId = resolveScopedTargetAccountId(rawCaller, accounts, cfg) || '';
        if (callerId) {
          const callerWg = findWorkGroupForAccount(callerId, accounts);
          const callerAcct = accounts.find(a => a && a.id === callerId);
          const callerGroupIds = new Set([
            callerWg?.id || '',
            (callerAcct?.groupId && callerAcct.groupId !== '_ungrouped') ? callerAcct.groupId : ''
          ].filter(Boolean));
          if (callerGroupIds.size > 0) {
            if (!groupId && !groupName && !rawAccountId) {
              groupId = callerWg?.id || callerAcct?.groupId || '';
            } else if (groupId && !callerGroupIds.has(groupId)) {
              const targetWg = cfg.workGroups.find(g => g && g.id === groupId);
              const targetAllowed = targetWg && callerWg && targetWg.id === callerWg.id;
              if (!targetAllowed) {
                throw Error(`无权跨组读取分组「${groupId}」的规则（仅限本组读取）`);
              }
            }
          }
        }
      }

      if (rawAccountId) {
        const { accounts } = await getCatalogOnce();
        accountId = resolveTargetAccountId(rawAccountId, accounts, cfg) || rawAccountId;
        if (!groupId || !groupName) {
          const acct = accounts.find(a => a.id === accountId);
          if (acct) {
            if (!groupId) groupId = String(acct.groupId || '_ungrouped');
            if (!groupName) groupName = String(acct.groupName || '未分组');
          }
        }
      }
      if (!groupId && groupName) {
        const { groups } = await getCatalogOnce();
        const g = groups.find(x => normKey(x.name) === normKey(groupName));
        if (g) groupId = String(g.id);
      }
      if (groupId && !groupName) {
        const { groups } = await getCatalogOnce();
        const g = groups.find(x => x.id === groupId);
        if (g) groupName = String(g.name || groupId);
      }
      let sidebarGroup = null;
      if (groupId || groupName) {
        const { accounts } = await getCatalogOnce();
        const nkGname = groupName ? normKey(groupName) : '';
        const sbMembers = accounts.filter(a => a && ((groupId && a.groupId === groupId) || (!groupId && nkGname && normKey(a.groupName) === nkGname)));
        if (sbMembers.length || groupId || groupName) {
          sidebarGroup = { groupId, groupName, members: sbMembers };
        }
      }
      const directWgById = groupId ? cfg.workGroups.find(g => g && g.id === groupId) : null;
      const matchedWg = directWgById || findMatchingWorkGroup(groupId || groupName, sidebarGroup);
      const rule = findStoredGroupRule(groupId, groupName)
        || (matchedWg ? findStoredGroupRule(matchedWg.id, matchedWg.name) : null);
      const wgRulesMd = String(matchedWg?.rulesMarkdown || '');
      const hasRules = Boolean((rule && (rule.rulesMarkdown || rule.roleTitle)) || wgRulesMd.trim());
      const resolvedRule = rule
        ? {
          groupId: rule.groupId || groupId,
          groupName: groupName || rule.groupName || rule.groupId,
          roleTitle: String(rule.roleTitle || ''),
          rulesMarkdown: String(rule.rulesMarkdown || wgRulesMd),
          ruleSummary: summarizeRuleText(rule.rulesMarkdown || wgRulesMd),
          updatedBy: String(rule.updatedBy || ''),
          updatedAt: Number(rule.updatedAt || 0)
        }
        : {
          groupId: groupId || matchedWg?.id || '',
          groupName: groupName || matchedWg?.name || '',
          roleTitle: '',
          rulesMarkdown: wgRulesMd,
          ruleSummary: summarizeRuleText(wgRulesMd),
          updatedBy: '',
          updatedAt: 0
        };
      return {
        ok: true,
        found: hasRules,
        inherited: Boolean(accountId && hasRules),
        accountId,
        groupId: resolvedRule.groupId,
        groupName: resolvedRule.groupName,
        rule: resolvedRule
      };
    }

    async function setGroupRules(params = {}) {
      await ensureLoaded();
      const explicitGroupId = String(params?.groupId || '').trim();
      let groupId = explicitGroupId;
      let groupName = String(params?.groupName || '').trim();
      const scope = params?.scope && typeof params.scope === 'object' ? params.scope : null;
      const rawCaller = String(params?.callerAgent || params?.fromAgent || params?.callerAccountId || '').trim();

      if (scope) {
        if (scope.role === 'member' || scope.role === 'file_only') {
          throw Error('仅组长可修改本组规则文档');
        }
        if (scope.groupId && !scope.allowCrossGroup) {
          const scopeGid = String(scope.groupId).trim();
          if (groupId && groupId !== scopeGid) {
            throw Error(`无权跨组修改分组「${groupId}」的规则（当前仅限本组 ${scopeGid}）`);
          }
          groupId = scopeGid;
        }
      }

      if (!groupId && !groupName) throw Error('缺少 groupId 或 groupName');
      const { groups, accounts } = await getContainerCatalog();
      if (!groupId && groupName) {
        const matchedWg = cfg.workGroups.find(g => g && normKey(g.name) === normKey(groupName));
        const matched = groups.find(g => normKey(g.name) === normKey(groupName));
        groupId = matched ? String(matched.id) : (matchedWg ? String(matchedWg.id) : groupName);
      } else if (groupId && !groupName) {
        const matchedWg = cfg.workGroups.find(g => g && g.id === groupId);
        const matched = groups.find(g => g.id === groupId);
        groupName = matched ? String(matched.name || groupId) : (matchedWg ? String(matchedWg.name || groupId) : groupId);
      }

      if (rawCaller) {
        const callerId = resolveScopedTargetAccountId(rawCaller, accounts, cfg) || '';
        if (callerId) {
          if (!isAnyLeader(callerId)) {
            throw Error('仅组长可修改分组规则文档');
          }
          const allowCross = Boolean(scope?.allowCrossGroup) || (!scope && callerId === cfg.leaderId);
          if (!allowCross) {
            const callerWg = findWorkGroupForAccount(callerId, accounts);
            const callerAcct = accounts.find(a => a && a.id === callerId);
            const callerGroupIds = new Set([
              callerWg?.id || '',
              (callerAcct?.groupId && callerAcct.groupId !== '_ungrouped') ? callerAcct.groupId : ''
            ].filter(Boolean));
            if (callerGroupIds.size > 0 && !callerGroupIds.has(groupId)) {
              throw Error(`无权跨组修改分组「${groupName || groupId}」的规则（仅限本组组长修改）`);
            }
          }
        }
      }

      const rule = {
        groupId,
        groupName: groupName || groupId,
        roleTitle: String(params?.roleTitle || '').trim(),
        rulesMarkdown: String(params?.rulesMarkdown || ''),
        updatedBy: String(params?.updatedBy || 'workbench').trim(),
        updatedAt: Date.now()
      };
      // Strictly key by immutable groupId — never delete another groupId's rules on groupName collision!
      groupRules[groupId] = rule;
      let workGroupSynced = false;
      for (const wg of cfg.workGroups) {
        if (!wg) continue;
        if (wg.id === rule.groupId || normKey(wg.id) === normKey(rule.groupId)) {
          wg.rulesMarkdown = rule.rulesMarkdown;
          workGroupSynced = true;
        }
      }
      if (!workGroupSynced && !explicitGroupId) {
        for (const wg of cfg.workGroups) {
          if (!wg) continue;
          if (normKey(wg.name) === normKey(rule.groupName)) {
            wg.rulesMarkdown = rule.rulesMarkdown;
            workGroupSynced = true;
          }
        }
      }
      saveSoon();
      notify('bam.workbench.changed', { reason: 'group_rules', groupId: rule.groupId, groupName: rule.groupName });
      if (workGroupSynced) {
        void mirrorWorkGroupsToWorker(cfg.workGroups);
      }
      // Async mirror to configured unified cloud Worker
      void (async () => {
        try {
          const { workerUrl, token } = await resolveWorkerCredentials();
          if (!workerUrl || !fetchImpl) return;
          const headers = { 'Content-Type': 'application/json; charset=utf-8' };
          if (token) headers.Authorization = `Bearer ${token}`;
          await fetchImpl(`${workerUrl}/api/v1/workbench/group-rules`, {
            method: 'POST',
            headers,
            body: JSON.stringify(rule)
          });
        } catch (e) {
          log('warn', '同步分组规则至火云缓存失败: ' + (e?.message || e));
        }
      })();
      return {
        ok: true,
        rule: { ...rule, ruleSummary: summarizeRuleText(rule.rulesMarkdown) }
      };
    }

    async function buildGroupRuleHint(accountId) {
      if (!accountId) return '';
      const res = await getGroupRules({ accountId }).catch(() => null);
      if (!res?.found || !res.rule) return '';
      const r = res.rule;
      const summary = String(r.ruleSummary || '').trim();
      const hasRulesDoc = Boolean(String(r.rulesMarkdown || '').trim());
      if (!summary && !hasRulesDoc) return '';
      const titlePart = r.roleTitle ? `（${r.roleTitle}）` : '';
      return `【所属分组「${r.groupName || r.groupId}」最新规则${titlePart}】${summary || '已配置组规则'}（完整文档可调 bam_get_group_rules(accountId="${accountId}")）`;
    }

    async function getRoster() {
      const map = new Map((await getAccounts()).map(a => [a.id, a]));
      return cfg.members.map(m => ({ ...m, label: map.get(m.id)?.label || m.alias }));
    }

    async function resolveTargets(rawTarget) {
      const k = normKey(rawTarget), roster = await getRoster();
      if (k === '全部' || k === '所有人' || k === 'all') return roster;
      const byGroup = roster.filter(m => m.groupTag && normKey(m.groupTag) === k);
      if (byGroup.length) return byGroup;
      const exact = roster.filter(m => normKey(m.alias) === k || normKey(m.label) === k);
      return exact.length ? exact : roster.filter(m => normKey(m.alias).includes(k) || normKey(m.label).includes(k));
    }

    async function buildIdentitySyncHeader(accountId) {
      const hasTeamConfigured = Boolean(cfg.leaderId || cfg.backupLeaderId || cfg.members.length || cfg.workGroups.length);
      const custom = String(cfg.customPrompt || '').trim();
      if (!hasTeamConfigured) {
        if (!custom) return { header: '', identitySig: '' };
        const standaloneSig = JSON.stringify({ r: 'standalone', cp: custom });
        if (protocolSent[accountId] === standaloneSig) return { header: '', identitySig: standaloneSig };
        return { header: custom, identitySig: standaloneSig };
      }

      const { accounts } = await getContainerCatalog();
      const acctById = new Map(accounts.map(a => [a.id, a]));
      const acct = acctById.get(accountId) || null;
      const roleInfo = resolveAccountRole(accountId);
      const selfName = roleInfo.alias || acct?.label || acct?.name || accountId;
      const sidebarGroup = acct?.groupId
        ? { groupId: acct.groupId, groupName: acct.groupName || '', members: accounts.filter(a => a && a.groupId === acct.groupId) }
        : null;
      const wgByAccount = cfg.workGroups.find(g => g.leaderId === accountId || (Array.isArray(g.memberIds) && g.memberIds.includes(accountId)))
        || findMatchingWorkGroup(acct?.groupName || acct?.groupId || '', sidebarGroup);

      const rawSbName = (acct?.groupName && acct.groupName !== '未分组') ? String(acct.groupName).trim() : '';
      const memberTag = String(cfg.members.find(m => m.id === accountId)?.groupTag || '').trim();
      let groupName = '';
      if (rawSbName && rawSbName !== '00' && (!wgByAccount || /^新工作组/.test(wgByAccount.name) || normKey(wgByAccount.name) === normKey(rawSbName))) {
        groupName = rawSbName;
      } else {
        groupName = String(wgByAccount?.name || rawSbName || memberTag || '未分组').trim();
      }

      const leaderId = resolveGroupLeader({
        groupId: wgByAccount?.id || acct?.groupId || '',
        groupName,
        accountId
      });
      const leaderAcct = leaderId ? acctById.get(leaderId) : null;
      const leaderRole = leaderId ? resolveAccountRole(leaderId) : null;
      const leaderName = leaderId ? (leaderRole?.alias || leaderAcct?.label || leaderAcct?.name || leaderId) : '';

      let rawExecIds = [];
      if (wgByAccount && wgByAccount.memberIds.length) {
        rawExecIds = [...wgByAccount.memberIds];
      } else if (acct?.groupId && acct.groupId !== '_ungrouped') {
        rawExecIds = accounts.filter(a => a && a.groupId === acct.groupId).map(a => a.id);
      } else if (cfg.members.length) {
        const tagged = cfg.members.filter(m => !groupName || groupName === '未分组' || !m.groupTag || normKey(m.groupTag) === normKey(groupName)).map(m => m.id);
        rawExecIds = tagged.length ? tagged : cfg.members.map(m => m.id);
      }
      if (!rawExecIds.length && (roleInfo.role === 'leader' || roleInfo.role === 'backup')) {
        rawExecIds = cfg.members.length
          ? cfg.members.map(m => m.id)
          : accounts.filter(a => a && a.id && !isAnyLeader(a.id)).map(a => a.id);
      }
      const execMembers = [...new Set(rawExecIds)]
        .filter(id => id && !isAnyLeader(id) && (!wgByAccount || id !== wgByAccount.leaderId))
        .map(id => {
          const r = resolveAccountRole(id);
          const a = acctById.get(id);
          return r.alias || a?.label || a?.name || id;
        });

      const identitySig = JSON.stringify({
        r: roleInfo.role,
        s: selfName,
        g: groupName,
        l: leaderName,
        m: execMembers,
        lp: cfg.leaderProtocol,
        mp: cfg.memberProtocol,
        cp: cfg.customPrompt
      });
      if (protocolSent[accountId] === identitySig) {
        return { header: '', identitySig };
      }

      const blocks = [];
      if (roleInfo.role === 'leader' || roleInfo.role === 'backup') {
        const proto = String(cfg.leaderProtocol || '').trim();
        if (proto) blocks.push(proto);
      } else {
        const proto = String(cfg.memberProtocol || '').trim();
        if (proto) blocks.push(proto);
      }
      if (custom) blocks.push(custom);
      return {
        header: blocks.join('\n\n'),
        identitySig
      };
    }

    async function sendToAccount(accountId, text, images = [], opts = {}) {
      if (!accountId) throw Error('未指定目标 Muse 账号');
      if (!museWeb || typeof museWeb.ask !== 'function') throw Error('Muse 对话引擎未初始化');
      const cleanText = String(text || '').trim();
      const displayText = String(opts.displayText || cleanText || '').trim();
      const wireImages = Array.isArray(images) ? images : [];
      const uiImages = Array.isArray(opts.uiImages) ? opts.uiImages : wireImages;
      let wirePrompt = cleanText || (wireImages.length > 0 ? '请查看图片并回复' : '请回复');
      const syncInfo = opts.skipIdentitySync === true
        ? { header: '', identitySig: '' }
        : await buildIdentitySyncHeader(accountId);
      if (syncInfo.header) {
        wirePrompt = `${syncInfo.header}\n\n${wirePrompt}`;
      }
      if (!threads[accountId]) threads[accountId] = [];
      const shownMsg = displayText || '[图片]';
      const storedUiImages = compactChatImagesForStorage(uiImages);
      threads[accountId].push({ id: uid('u'), role: 'user', text: shownMsg, ...(wirePrompt && wirePrompt !== shownMsg ? { wireText: wirePrompt } : {}), images: storedUiImages, createdAt: Date.now() });
      if (threads[accountId].length > 80) threads[accountId] = threads[accountId].slice(-80);
      tabState[accountId] = { ...(tabState[accountId] || {}), generating: true, needLogin: false, pageError: false, updatedAt: Date.now() };
      saveSoon();
      notify('bam.workbench.changed', { reason: 'send', accountId });
      notify('bam.workbench.stream', { accountId, text: '', generating: true });

      // Direct user @member dispatch ONLY when the user's message itself begins with @target:
      const firstLine = cleanText.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
      if (isAnyLeader(accountId) && cfg.autoDispatchLeader && /^[@`*>-]/.test(firstLine)) {
        const firstCmd = parseLeaderCommands(firstLine, await getRoster());
        if (firstCmd.length) {
          void handleLeaderAutoDispatch(accountId, cleanText).catch(() => {});
        }
      }

      let streamTimer = null;
      let pendingStreamText = '';
      const emitStream = partialText => {
        pendingStreamText = String(partialText || '');
        if (typeof opts.onStream === 'function') {
          try { opts.onStream(pendingStreamText); } catch (_) {}
        }
        if (streamTimer) return;
        streamTimer = setTimeout(() => {
          streamTimer = null;
          notify('bam.workbench.stream', { accountId, text: pendingStreamText, generating: true });
        }, 150);
      };

      const wantSubmitOnly = opts.submitOnly === true;
      let finalized = false;
      const finalizeTurn = (finalRes, isError = false) => {
        if (finalized) return { replyText: '' };
        finalized = true;
        clearTimeout(streamTimer);
        streamTimer = null;
        inFlightSends.delete(accountId);

        if (isError || finalRes?.status === 'error' || (finalRes?.error && !finalRes?.text && !finalRes?.replyText)) {
          const errMsg = String(finalRes?.error || finalRes?.message || '消息未能送达 Muse，请点「看原窗」检查登录或刷新页面');
          tabState[accountId] = {
            ...(tabState[accountId] || {}),
            generating: false,
            needLogin: finalRes?.code === 'auth_required',
            pageError: finalRes?.code === 'page_error',
            updatedAt: Date.now()
          };
          threads[accountId].push({ id: uid('e'), role: 'error', text: errMsg, createdAt: Date.now() });
          if (threads[accountId].length > 80) threads[accountId] = threads[accountId].slice(-80);
          saveSoon();
          notify('bam.workbench.stream', { accountId, text: '', generating: false });
          notify('bam.workbench.changed', { reason: 'send_error', accountId });
          if (realtimeBus && typeof realtimeBus.notifyAccountIdle === 'function') {
            void Promise.resolve(realtimeBus.notifyAccountIdle(accountId)).catch(() => {});
          }
          if (typeof opts.onComplete === 'function') {
            try { opts.onComplete({ status: 'error', error: errMsg, accountId }); } catch (_) {}
          }
          return { replyText: '', error: errMsg };
        }

        if (syncInfo.identitySig) {
          protocolSent[accountId] = syncInfo.identitySig;
        }
        const replyText = String(finalRes?.text ?? finalRes?.replyText ?? '').trim();
        tabState[accountId] = {
          ...(tabState[accountId] || {}),
          generating: false,
          needLogin: false,
          pageError: false,
          url: finalRes?.conversationUrl || tabState[accountId]?.url || '',
          updatedAt: Date.now()
        };
        threads[accountId].push({ id: uid('a'), role: 'ai', text: replyText || '（Muse 已完成，无文本返回）', createdAt: Date.now() });
        if (threads[accountId].length > 80) threads[accountId] = threads[accountId].slice(-80);
        cloudCache.ts = 0;
        saveSoon();
        notify('bam.workbench.stream', { accountId, text: '', generating: false });
        notify('bam.workbench.changed', { reason: 'reply', accountId });
        if (realtimeBus && typeof realtimeBus.notifyAccountIdle === 'function') {
          void Promise.resolve(realtimeBus.notifyAccountIdle(accountId)).catch(() => {});
        }

        if (isAnyLeader(accountId) && replyText) {
          void handleLeaderAutoDispatch(accountId, replyText).catch(() => {});
        }
        if (pendingGroup?.targets.has(accountId) && replyText) {
          const entry = pendingGroup.targets.get(accountId);
          entry.reply = replyText;
          entry.done = true;
          void flushPendingGroup(false).catch(() => {});
        }
        if (typeof opts.onComplete === 'function') {
          try { opts.onComplete({ ...(finalRes && typeof finalRes === 'object' ? finalRes : {}), text: replyText, accountId }); } catch (_) {}
        }
        return { replyText };
      };

      const callTimeoutMs = Math.max(5000, Number(opts.timeoutMs) || 600000);
      const useMuseKnock = wireImages.length === 0
        && museKnock
        && typeof museKnock.knockSend === 'function';
      const resolvedSessionId = useMuseKnock
        ? (UUID_RE.test(String(opts.sessionId || '').trim())
          ? String(opts.sessionId).trim()
          : (await getOrCreateGroupSessionId(accountId, opts.groupId || '')).sessionId)
        : '';

      inFlightSends.add(accountId);
      let handedOffToBg = false;
      try {
        const res = useMuseKnock
          ? await museKnock.knockSend(accountId, wirePrompt, {
            sessionId: resolvedSessionId,
            timeoutMs: callTimeoutMs,
            onStream: emitStream,
            ...(wantSubmitOnly ? { submitOnly: true, onComplete: job => finalizeTurn(job, job?.status === 'error') } : {})
          })
          : await museWeb.ask({
            accountId,
            strictAccount: true,
            cleanPrompt: true,
            prompt: wirePrompt,
            images: wireImages,
            timeoutMs: callTimeoutMs,
            ...(wantSubmitOnly ? { submitOnly: true, onComplete: job => finalizeTurn(job, job?.status === 'error') } : {}),
            onStream: emitStream
          });

        if (wantSubmitOnly && res && res.submitted === true) {
          handedOffToBg = true;
          if (syncInfo.identitySig) {
            protocolSent[accountId] = syncInfo.identitySig;
            saveSoon();
          }
          return {
            ok: true,
            submitted: true,
            jobId: res.jobId || '',
            accountId,
            accountLabel: res.accountLabel || '',
            via: res.via || 'submit_only'
          };
        }

        const { replyText } = finalizeTurn(res, false);
        return { ok: true, text: replyText, accountId, via: res?.via || (wireImages.length > 0 ? 'dom_media' : 'plain_text') };
      } catch (err) {
        const errMsg = String(err?.message || err || '消息未能送达 Muse，请点「看原窗」检查登录或刷新页面');
        finalizeTurn({ error: errMsg, code: err?.code }, true);
        throw Object.assign(Error(errMsg), { submitted: Boolean(err?.submitted), code: err?.code });
      } finally {
        if (!handedOffToBg) inFlightSends.delete(accountId);
      }
    }

    async function flushPendingGroup(force = false) {
      if (!pendingGroup) return { ok: false, reason: 'no_pending' };
      const g = pendingGroup;
      if (!force && ![...g.targets.values()].every(t => t.done)) return { ok: false, reason: 'waiting' };
      clearTimeout(g.timer);
      pendingGroup = null;
      if (g.handledByBus) {
        return { ok: true, skipped: true, reason: 'handled_by_realtime_bus' };
      }
      const lines = ['【组员汇报汇总】'];
      for (const item of g.targets.values()) {
        lines.push(`- [${item.alias}]: ${item.reply ? item.reply.replace(/\s+/g, ' ').slice(0, 260) : '（暂未返回或等待超时）'}`);
      }
      const summary = lines.join('\n');
      if (g.leaderId) {
        try { await sendToAccount(g.leaderId, summary); } catch (e) { log('warn', '汇报汇总回传组长失败: ' + e.message); }
      }
      return { ok: true, summary };
    }

    async function handleLeaderAutoDispatch(leaderId, aiText) {
      if (!cfg.autoDispatchLeader || !aiText || lastDispatchedText[leaderId] === aiText) return;
      const cmds = parseLeaderCommands(aiText, await getRoster());
      if (!cmds.length) return;
      lastDispatchedText[leaderId] = aiText;
      const jobs = [];
      for (const c of cmds) {
        const tk = normKey(c.target);
        const matchedWg = cfg.workGroups.find(g => normKey(g.id) === tk || normKey(g.name) === tk);
        if (matchedWg) {
          jobs.push({ isGroup: true, groupKey: matchedWg.id || matchedWg.name, groupName: matchedWg.name || matchedWg.id, content: c.content });
        } else {
          for (const t of await resolveTargets(c.target)) jobs.push({ member: t, content: c.content });
        }
      }
      if (!jobs.length) return;
      if (pendingGroup?.timer) clearTimeout(pendingGroup.timer);
      const batchKey = uid('batch');
      const targetMap = new Map();
      jobs.forEach((j, idx) => {
        if (j.isGroup) {
          const placeholderKey = `group::${j.groupKey}::${idx}`;
          j._pendingKey = placeholderKey;
          targetMap.set(placeholderKey, { alias: j.groupName || j.groupKey, isGroup: true, baselineCount: 0, reply: '', done: false });
          return;
        }
        const aiCount = (threads[j.member.id] || []).filter(m => m.role === 'ai').length;
        targetMap.set(j.member.id, { alias: j.member.alias || j.member.label, baselineCount: aiCount, reply: '', done: false });
      });
      const pgTimer = setTimeout(() => { void flushPendingGroup(true).catch(() => {}); }, 120000);
      if (pgTimer && typeof pgTimer.unref === 'function') pgTimer.unref();
      pendingGroup = targetMap.size ? { leaderId, batchKey, targets: targetMap, handledByBus: false, timer: pgTimer } : null;
      await Promise.all(jobs.map(async job => {
        if (job.isGroup) {
          const placeholderKey = job._pendingKey;
          try {
            const dpRes = await dispatchToGroup({
              targetGroup: job.groupKey,
              fromAgent: leaderId,
              leaderAccountId: leaderId,
              batchKey,
              expectedCount: jobs.length,
              title: '组长自动派单',
              payload: `[组长指令] ${job.content}`,
              requireReceipt: true
            });
            if (pendingGroup && placeholderKey) {
              pendingGroup.targets.delete(placeholderKey);
              const list = Array.isArray(dpRes?.dispatches) && dpRes.dispatches.length
                ? dpRes.dispatches
                : (Array.isArray(dpRes?.results) && dpRes.results.length ? dpRes.results : []);
              if (list.length) {
                for (const r of list) {
                  const rid = r?.targetAccountId || r?.accountId;
                  if (!rid) continue;
                  pendingGroup.targets.set(rid, {
                    alias: r.targetLabel || r.label || rid,
                    reply: r.ok ? String(r.text || '') : `发送失败: ${r.error || '未知错误'}`,
                    done: Boolean(!r.ok || r.text)
                  });
                }
              } else if (dpRes?.targetAccountId) {
                pendingGroup.targets.set(dpRes.targetAccountId, {
                  alias: dpRes.targetLabel || dpRes.targetAccountId,
                  reply: String(dpRes.text || ''),
                  done: Boolean(dpRes.text)
                });
              }
              if (realtimeBus) pendingGroup.handledByBus = true;
              void flushPendingGroup(false).catch(() => {});
            }
          } catch (e) {
            log('warn', `按工作分组 ${job.groupKey} 派单失败: ${e.message}`);
            const entry = pendingGroup?.targets.get(placeholderKey);
            if (entry) {
              entry.reply = `派单失败: ${e.message}`;
              entry.done = true;
              void flushPendingGroup(false).catch(() => {});
            }
          }
          return;
        }
        try {
          const ruleHint = await buildGroupRuleHint(job.member.id);
          const payloadText = ruleHint
            ? `[组长指令] ${job.content}\n${ruleHint}`
            : `[组长指令] ${job.content}`;
          await sendToAccount(job.member.id, payloadText, [], { submitOnly: true });
        } catch (e) {
          const entry = pendingGroup?.targets.get(job.member.id);
          if (entry) { entry.reply = `发送失败: ${e.message}`; entry.done = true; void flushPendingGroup(false).catch(() => {}); }
        }
      }));
    }

    // Proactively load persisted config 2.5s after startup so live event push auto-approve works even before workbench.html is opened
    const bootLoadTimer = setTimeout(() => { void ensureLoaded().catch(() => {}); }, 2500);
    if (bootLoadTimer && typeof bootLoadTimer.unref === 'function') bootLoadTimer.unref();

    // Zero-polling event-driven auto-approve (2.2s cross-process setInterval removed; triggered on-demand by in-page MutationObserver / Port push)
    let autoApproveBusy = false;
    async function runAutoApproveOnce(targetAccountId = '') {
      if (autoApproveBusy || !loaded || !cfg.autoApprove) return [];
      const runner = museWeb?.autoApproveAllOpenTabs || museWeb?.autoApproveForAccounts;
      if (typeof runner !== 'function') return [];
      const allIds = [...new Set([cfg.leaderId, cfg.backupLeaderId, ...cfg.members.map(m => m.id)].filter(Boolean))];
      const ids = targetAccountId ? allIds.filter(id => id === targetAccountId) : allIds;
      if (!ids.length) return [];
      autoApproveBusy = true;
      try {
        const accts = await getAccounts();
        const byId = new Map(accts.map(a => [a.id, a]));
        const entries = ids.map(id => {
          const a = byId.get(id);
          const r = resolveAccountRole(id);
          return {
            id,
            role: r.role,
            roleLabel: r.roleLabel,
            alias: r.alias || a?.label || '',
            groupName: a?.groupName || ''
          };
        });
        const results = await runner(entries);
        for (const r of (results || [])) {
          if (r?.blocked) {
            alerts.push({ id: uid('al'), accountId: r.accountId, reason: r.reason || '高危操作已拦截', snippet: r.snippet || '', createdAt: Date.now() });
            if (alerts.length > 20) alerts = alerts.slice(-20);
            notify('bam.workbench.changed', { reason: 'alert', accountId: r.accountId });
          }
        }
        return results || [];
      } catch (_) {
        return [];
      } finally {
        autoApproveBusy = false;
      }
    }

    async function resolveWorkerCredentials() {
      let workerUrl = cfg.workerUrl, token = '';
      let pub = null;
      try {
        if (museBridge) {
          pub = typeof museBridge.publicState === 'function' ? museBridge.publicState() : null;
          if (!workerUrl && pub?.workerUrl) workerUrl = String(pub.workerUrl).trim().replace(/\/+$/, '');
          if (typeof museBridge.getCredentials === 'function') {
            const cred = await museBridge.getCredentials().catch(() => null);
            if (cred) {
              if (!workerUrl && cred.workerUrl) workerUrl = String(cred.workerUrl).trim().replace(/\/+$/, '');
              token = String(cred.apiKey || cred.bridgeSecret || cred.museToken || '').trim();
            }
          }
        }
        if (!workerUrl || !token) {
          const mb = (await api.storage.local.get('museBridgeConfig'))?.museBridgeConfig || {};
          if (!workerUrl && mb.workerUrl) workerUrl = String(mb.workerUrl).trim().replace(/\/+$/, '');
          if (!token) token = String(mb.bridgeSecret || mb.museToken || '').trim();
        }
      } catch (_) {}
      const pubMsg = String(pub?.lastError || pub?.statusText || '');
      const lockedByMaster = /等待解锁主密码|主密码.*锁/i.test(pubMsg) || Boolean(pub?.configured && !token && pub?.authLocked !== false && pub?.hasEncryptedSecrets);
      if (lockedByMaster) {
        cloudSyncState.authLocked = true;
        cloudSyncState.lastError = pubMsg || '主密码未解锁，暂显示本地缓存';
      } else if (token) {
        cloudSyncState.authLocked = false;
      }
      return { workerUrl, token };
    }

    async function fetchCloudVideos(force = false) {
      const now = Date.now();
      if (!force && cloudCache.ts && now - cloudCache.ts < 5000) return cloudCache.list;
      const { workerUrl, token } = await resolveWorkerCredentials();
      let remote = [];
      let remoteOk = false;
      if (workerUrl && fetchImpl) {
        try {
          const res = await fetchImpl(`${workerUrl}/api/v1/review/list`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
          if (res.status === 401 || res.status === 403) {
            cloudSyncState.authLocked = true;
            cloudSyncState.lastError = `云端同步已锁定（HTTP ${res.status}），请先解锁主密码`;
          } else if (res.ok) {
            const data = await res.json();
            remote = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : (Array.isArray(data?.videos) ? data.videos : []));
            remoteOk = true;
            cloudSyncState.authLocked = false;
            cloudSyncState.lastError = '';
            cloudSyncState.lastSyncedAt = now;
          } else {
            cloudSyncState.lastError = `拉取云端列表失败 (HTTP ${res.status})`;
          }
        } catch (e) {
          cloudSyncState.lastError = String(e?.message || e);
          log('warn', '拉取火云审片列表失败: ' + e.message);
        }
      }
      const byId = new Map();
      const baseLocal = remoteOk
        ? cloudVideos.filter(v => v && !v.cloudVideoUrl && !v.videoUrl && !v.url && v.localPath)
        : cloudVideos;
      for (const v of [...baseLocal, ...remote]) {
        if (!v || typeof v !== 'object') continue;
        const id = String(v.id || v.videoUrl || v.localPath || v.url || uid('rv'));
        const prev = byId.get(id);
        const expiresAt = Number(v.expiresAt || prev?.expiresAt || 0), expired = Boolean(expiresAt && expiresAt < now);
        const batchId = String(v.batchId || v.batch || prev?.batchId || '默认批次').trim();
        const stageType = (v.stageType || prev?.stageType) === 'raw' ? 'raw' : 'final';
        let rawSlot = String(v.slot || v.slotKey || prev?.slotKey || v.id || '01').trim();
        while (rawSlot.startsWith(`${batchId}::`)) rawSlot = rawSlot.slice(batchId.length + 2);
        while (rawSlot.endsWith(`::${stageType}`)) rawSlot = rawSlot.slice(0, -(stageType.length + 2));
        while (rawSlot.endsWith('::raw') || rawSlot.endsWith('::final')) rawSlot = rawSlot.replace(/::(?:raw|final)$/, '');
        const slotKey = rawSlot || '01';
        const compositeKey = `${batchId}::${slotKey}::${stageType}`;
        const cloudVideoUrl = String(v.cloudVideoUrl || v.videoUrl || v.url || prev?.cloudVideoUrl || '');
        byId.set(id, {
          ...(prev || {}),
          ...v,
          id,
          batchId,
          slotKey,
          stageType,
          compositeKey,
          localPath: String(v.localPath || prev?.localPath || '').trim(),
          cloudVideoUrl,
          videoUrl: cloudVideoUrl,
          consoleTaskId: String(v.consoleTaskId || prev?.consoleTaskId || '').trim(),
          platform: String(v.platform || prev?.platform || '').trim(),
          originAccountId: String(v.originAccountId || prev?.originAccountId || '').trim(),
          expiresAt,
          expired,
          expiredLabel: expired ? '3天云缓存已释放' : '',
          createdAt: Number(v.createdAt || prev?.createdAt || now)
        });
      }
      const mergedList = [...byId.values()];
      if (remoteOk) {
        cloudVideos = mergedList.slice(-300);
        saveSoon();
      }
      cloudCache = { ts: now, list: mergedList };
      return cloudCache.list;
    }

    async function buildBatches(force = false) {
      const list = await fetchCloudVideos(force), bMap = new Map();
      for (const v of list) {
        if (!bMap.has(v.batchId)) bMap.set(v.batchId, { id: v.batchId, name: v.batchId, updatedAt: 0, slotsMap: new Map() });
        const b = bMap.get(v.batchId);
        if (v.createdAt > b.updatedAt) b.updatedAt = v.createdAt;
        const stageType = v.stageType === 'raw' ? 'raw' : 'final';
        const slotId = `${v.batchId}::${v.slotKey}::${stageType}`;
        if (!b.slotsMap.has(slotId)) {
          b.slotsMap.set(slotId, {
            id: slotId,
            batchId: v.batchId,
            slotKey: v.slotKey,
            stageType,
            compositeKey: slotId,
            title: v.title || v.slotKey,
            versions: [],
            updatedAt: v.createdAt
          });
        }
        const s = b.slotsMap.get(slotId);
        s.versions.push(v);
        if (v.createdAt > s.updatedAt) s.updatedAt = v.createdAt;
      }
      return [...bMap.values()].map(b => ({
        id: b.id, name: b.name, updatedAt: b.updatedAt,
        slots: [...b.slotsMap.values()].sort((a, c) => c.updatedAt - a.updatedAt).map((s, idx) => {
          s.versions = s.versions.sort((a, c) => a.createdAt - c.createdAt).map((v, vi) => ({ ...v, versionLabel: `v${vi + 1}` }));
          const legacyId = `${s.batchId}::${s.slotKey}`;
          const f = fields[s.id] || (s.stageType === 'final' ? fields[legacyId] : null) || {};
          const sc = comments[s.id] || (s.stageType === 'final' ? comments[legacyId] : null) || [];
          const latest = s.versions[s.versions.length - 1];
          const originAccountId = String(latest?.originAccountId || f.originAccountId || '').trim();
          const originGroupId = String(latest?.originGroupId || f.originGroupId || '').trim();
          const originGroupName = String(latest?.originGroupName || f.originGroupName || '').trim();
          return {
            ...s,
            code: `#${String(idx + 1).padStart(2, '0')}`,
            stage: f.stage || 'review',
            localPath: String(latest?.localPath || '').trim(),
            cloudVideoUrl: String(latest?.cloudVideoUrl || latest?.videoUrl || '').trim(),
            platform: String(latest?.platform || '').trim(),
            consoleTaskId: String(latest?.consoleTaskId || '').trim(),
            originAccountId, originGroupId, originGroupName,
            fields: { stage: f.stage || 'review', driveUrl: f.driveUrl || '', prompt: f.prompt || latest?.prompt || '' },
            commentCount: sc.length, unresolvedCount: sc.filter(c => !c.resolved).length, latest
          };
        })
      })).sort((a, b) => b.updatedAt - a.updatedAt);
    }

    async function resolveLineageTarget(msg = {}) {
      const routeMode = msg.routeMode === 'leader' ? 'leader' : 'origin';
      const { accounts } = await getContainerCatalog();
      const acctById = new Map(accounts.map(a => [a.id, a]));
      const labelFor = id => {
        if (!id) return '';
        const r = resolveAccountRole(id);
        const a = acctById.get(id);
        return r.alias || a?.label || a?.name || id;
      };

      let originAccountId = String(msg.originAccountId || '').trim();
      let originGroupId = String(msg.originGroupId || '').trim();
      let originGroupName = String(msg.originGroupName || '').trim();
      const batchName = String(msg.batch || '默认批次').trim();
      const slotName = String(msg.slot || '01').trim();
      const slotId = String(msg.slotId || `${batchName}::${slotName}`).trim();
      if (!originAccountId && slotId) {
        const matched = [...cloudVideos, ...(cloudCache.list || [])].find(v => {
          if (!v || typeof v !== 'object') return false;
          const sid = `${String(v.batchId || v.batch || '默认批次').trim()}::${String(v.slotKey || v.slot || v.id || '01').trim()}`;
          return sid === slotId && (v.originAccountId || v.originGroupId || v.originGroupName);
        });
        if (matched) {
          if (!originAccountId && matched.originAccountId) originAccountId = String(matched.originAccountId).trim();
          if (!originGroupId && matched.originGroupId) originGroupId = String(matched.originGroupId).trim();
          if (!originGroupName && matched.originGroupName) originGroupName = String(matched.originGroupName).trim();
        }
      }
      if (originAccountId) {
        const resolvedOrigin = resolveTargetAccountId(originAccountId, accounts, cfg);
        if (resolvedOrigin) originAccountId = resolvedOrigin;
      }
      const msgAccountId = msg.accountId
        ? (resolveTargetAccountId(msg.accountId, accounts, cfg) || String(msg.accountId).trim())
        : '';

      if (routeMode === 'leader') {
        const leaderId = resolveGroupLeader({
          groupId: originGroupId,
          groupName: originGroupName,
          accountId: originAccountId || msgAccountId || ''
        }) || msgAccountId || '';
        if (!leaderId) throw Error('未指定所属分组组长账号');
        return { targetId: leaderId, targetLabel: labelFor(leaderId), lineageSource: 'leader', routeMode };
      }

      const knownIds = new Set([...acctById.keys(), cfg.leaderId, cfg.backupLeaderId, ...cfg.members.map(m => m.id)].filter(Boolean));
      if (originAccountId && (!knownIds.size || knownIds.has(originAccountId))) {
        return { targetId: originAccountId, targetLabel: labelFor(originAccountId), lineageSource: 'origin_account', routeMode };
      }

      if (originGroupId || originGroupName) {
        const candidates = accounts.filter(a => {
          if (!a || !a.id) return false;
          if (originGroupId && a.groupId === originGroupId) return true;
          if (originGroupName && normKey(a.groupName) === normKey(originGroupName)) return true;
          return false;
        });
        if (candidates.length) {
          candidates.sort((a, b) => {
            const aBusy = (a.busy || tabState[a.id]?.generating) ? 1 : 0;
            const bBusy = (b.busy || tabState[b.id]?.generating) ? 1 : 0;
            if (aBusy !== bBusy) return aBusy - bBusy;
            const aIsLeader = a.id === cfg.leaderId ? 1 : 0;
            const bIsLeader = b.id === cfg.leaderId ? 1 : 0;
            if (aIsLeader !== bIsLeader) return aIsLeader - bIsLeader;
            return Number(a.lastUsedAt || 0) - Number(b.lastUsedAt || 0);
          });
          const picked = candidates[0];
          return { targetId: picked.id, targetLabel: labelFor(picked.id), lineageSource: 'origin_group', routeMode };
        }
      }

      const fallbackId = String(msgAccountId || cfg.leaderId || cfg.backupLeaderId || '').trim();
      if (!fallbackId) throw Error('未指定接收返修单的 Muse 账号');
      return { targetId: fallbackId, targetLabel: labelFor(fallbackId), lineageSource: 'fallback', routeMode };
    }

    async function executeRevisionJob(queueItem, payload) {
      const targetId = queueItem.targetAccountId;
      const batchName = queueItem.batch;
      const slotName = queueItem.slot;
      const verLabel = queueItem.version;
      const routeMode = queueItem.routeMode;
      const originAccountId = String(payload.originAccountId || '').trim();
      const revComments = Array.isArray(payload.comments) ? payload.comments : [];
      const revAnnotations = Array.isArray(payload.annotations) ? payload.annotations : [];
      const revImages = Array.isArray(payload.images) ? payload.images : [];
      const tableText = String(payload.tableText || '').trim();

      try {
        queueItem.status = 'uploading';
        queueItem.error = '';
        queueItem.updatedAt = Date.now();
        notify('bam.workbench.changed', { reason: 'revision_progress', queueId: queueItem.queueId });

        const ruleHint = await buildGroupRuleHint(targetId);
        const { workerUrl, token } = await resolveWorkerCredentials();

        let mode = 'plain_text_fallback';
        let revId = '';
        let imageUrls = [];
        let expiresAt = 0;
        let triggerText = '';
        let needsGatewayUpgrade = false;

        if (workerUrl && fetchImpl) {
          try {
            const headers = { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' };
            if (token) headers.Authorization = `Bearer ${token}`;
            const upRes = await fetchImpl(`${workerUrl}/api/v1/review/revisions`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                batch: batchName,
                slot: slotName,
                version: verLabel,
                routeMode,
                originAccountId,
                comments: revComments,
                annotations: revAnnotations,
                images: revImages,
                tableText
              })
            });
            if (upRes.ok) {
              const data = await upRes.json().catch(() => null);
              if (data?.revisionId) {
                revId = String(data.revisionId).replace(/^#+/, '').trim();
                mode = 'cloud_mcp';
                imageUrls = Array.isArray(data.imageUrls) ? data.imageUrls : [];
                expiresAt = Number(data.expiresAt || 0);
                const coordPart = revAnnotations.length ? ` · ${revAnnotations.length} 处坐标标注` : '';
                const triggerLines = [
                  `【审片台修改单 #${revId}】批次：${batchName} · 条目：${slotName} (${verLabel}) · 共 ${revComments.length || 1} 条批注${coordPart}`,
                  `请调用火云 MCP bam_get_review_revisions(revisionId="${revId}") 读取对比标注图与精确坐标，逐项修改完成后调用 bam_report_revision_result 回传真实结构化参数（或在回复末尾附带 \`\`\`bam-receipt {"revisionId":"${revId}","status":"done","items":[...]} \`\`\` JSON 块）。`
                ];
                if (ruleHint) triggerLines.push(ruleHint);
                triggerText = triggerLines.join('\n');
              }
            } else {
              log('warn', `上传结构化返修单返回 HTTP ${upRes.status}，自动降级为纯文本摘要直发`);
            }
          } catch (err) {
            log('warn', `上传结构化返修单异常 (${err.message})，自动降级为纯文本摘要直发`);
          }
        }

        const directLines = [];
        if (tableText) {
          directLines.push(tableText);
        } else {
          directLines.push(`请按以下审片反馈修改【${batchName} · ${slotName} (${verLabel})】：`);
          revComments.forEach((c, idx) => {
            const tc = (c && (c.frameCode || c.timecode)) ? (c.frameCode || c.timecode) : '全局';
            directLines.push(`${idx + 1}. [${tc}] ${(c && c.text) || '请按标注修改'}`);
          });
        }
        if (revAnnotations.length) {
          directLines.push('标注坐标：' + revAnnotations.map(a => `${a.badge || `#${a.index || ''}`}[${a.timecode || '全局'} x:${a.xPct}% y:${a.yPct}% w:${a.wPct}% h:${a.hPct}%]`).join(' '));
        }
        if (ruleHint) directLines.push(ruleHint);
        const directText = directLines.join('\n');

        // Background archive to /api/v1/review/revisions (non-blocking, history only)
        if (workerUrl && token && fetchImpl) {
          void fetchImpl(`${workerUrl}/api/v1/review/revisions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              batch: batchName,
              slot: slotName,
              version: Number(payload.version || 1) || 1,
              comments: revComments,
              annotations: revAnnotations,
              images: revImages
            })
          }).catch(() => {});
        }

        queueItem.revisionId = revId;
        queueItem.mode = mode;
        queueItem.status = 'dispatching';
        queueItem.updatedAt = Date.now();
        notify('bam.workbench.changed', { reason: 'revision_progress', queueId: queueItem.queueId });

        const displayHeader = `【审片反馈】批次：${batchName} · 条目：${slotName} (${verLabel}) · 共 ${revComments.length || 1} 条批注`;
        const sendRes = await sendToAccount(targetId, directText, revImages, { uiImages: revImages, displayText: displayHeader });
        const sentTs = Date.now();
        if (revComments.length) {
          const sentIds = new Set(revComments.map(c => c.id).filter(Boolean));
          for (const list of Object.values(comments || {})) {
            if (!Array.isArray(list)) continue;
            for (const c of list) {
              if (c && sentIds.has(c.id)) {
                c.sentAt = sentTs;
                if (!c.status || c.status === 'pending') c.status = 'in_progress';
              }
            }
          }
          saveSoon();
        }
        const replyText = String(sendRes?.text || '');
        queueItem.replySummary = replyText.replace(/\s+/g, ' ').slice(0, 200);
        queueItem.error = '';
        queueItem.updatedAt = Date.now();

        // Dual-track receipt parsing & anti-blind-test guard
        const parsedReceipt = extractBamReceiptFromText(replyText);
        if (parsedReceipt) {
          await reportRevisionResult({
            ...parsedReceipt,
            revisionId: parsedReceipt.revisionId || revId || queueItem.queueId,
            queueId: queueItem.queueId,
            slotId: queueItem.slotId,
            executor: parsedReceipt.executor || queueItem.targetLabel
          });
        } else if (queueItem.receiptStatus !== 'structured') {
          queueItem.receiptStatus = 'text_only';
          queueItem.status = 'text_only';
          saveSoon();
          notify('bam.workbench.changed', { reason: 'revision_text_only', queueId: queueItem.queueId, accountId: targetId });
        }

        return {
          ok: true,
          queueId: queueItem.queueId,
          mode,
          revisionId: revId,
          routeMode,
          lineageSource: queueItem.lineageSource,
          receiptStatus: queueItem.receiptStatus,
          annotationsCount: revAnnotations.length,
          imageUrls,
          expiresAt,
          needsGatewayUpgrade,
          via: sendRes.via,
          text: sendRes.text,
          accountId: targetId,
          targetAccountId: targetId,
          targetLabel: queueItem.targetLabel
        };
      } catch (err) {
        queueItem.status = 'failed';
        queueItem.error = String(err?.message || err || '返修派发失败');
        queueItem.updatedAt = Date.now();
        saveSoon();
        notify('bam.workbench.changed', { reason: 'revision_failed', queueId: queueItem.queueId, accountId: targetId });
        throw err;
      }
    }

    async function handleSendRevision(msg = {}) {
      const resolved = await resolveLineageTarget(msg);
      const batchName = String(msg.batch || '默认批次').trim();
      const slotName = String(msg.slot || '01').trim();
      const verLabel = String(msg.version || 'v1').trim();
      const slotId = String(msg.slotId || `${batchName}::${slotName}`).trim();
      const revComments = Array.isArray(msg.comments) ? msg.comments : [];
      const revAnnotations = Array.isArray(msg.annotations) ? msg.annotations : [];

      const queueItem = {
        queueId: uid('rq'),
        revisionId: '',
        slotId,
        batch: batchName,
        slot: slotName,
        version: verLabel,
        commentIds: revComments.map(c => c && c.id).filter(Boolean),
        targetAccountId: resolved.targetId,
        targetLabel: resolved.targetLabel,
        lineageSource: resolved.lineageSource,
        routeMode: resolved.routeMode,
        annotationsCount: revAnnotations.length,
        commentsCount: revComments.length,
        status: 'queued',
        receiptStatus: 'pending',
        receipt: null,
        mode: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        replySummary: '',
        error: ''
      };
      revisionQueue.unshift(queueItem);
      if (revisionQueue.length > 30) {
        const dropped = revisionQueue.slice(30);
        revisionQueue = revisionQueue.slice(0, 30);
        for (const d of dropped) revisionPayloads.delete(d.queueId);
      }
      const payload = { ...msg };
      revisionPayloads.set(queueItem.queueId, payload);
      saveSoon();
      notify('bam.workbench.changed', { reason: 'revision_queued', queueId: queueItem.queueId, accountId: resolved.targetId });

      if (msg.sync === true) {
        return await executeRevisionJob(queueItem, payload);
      }

      const bgTimer = setTimeout(() => {
        void executeRevisionJob(queueItem, payload).catch(() => {});
      }, 0);
      if (bgTimer && typeof bgTimer.unref === 'function') bgTimer.unref();

      return {
        ok: true,
        queued: true,
        queueId: queueItem.queueId,
        accountId: resolved.targetId,
        targetAccountId: resolved.targetId,
        targetLabel: resolved.targetLabel,
        lineageSource: resolved.lineageSource,
        routeMode: resolved.routeMode,
        annotationsCount: revAnnotations.length
      };
    }

    async function handleRetryRevision(msg = {}) {
      const queueId = String(msg.queueId || '').trim();
      if (!queueId) throw Error('缺少 queueId');
      const queueItem = revisionQueue.find(x => x.queueId === queueId);
      if (!queueItem) throw Error('未找到对应返修队列项');
      const payload = revisionPayloads.get(queueId) || {
        batch: queueItem.batch,
        slot: queueItem.slot,
        version: queueItem.version,
        routeMode: queueItem.routeMode,
        accountId: queueItem.targetAccountId,
        comments: [],
        annotations: [],
        images: []
      };
      queueItem.status = 'queued';
      queueItem.error = '';
      queueItem.updatedAt = Date.now();
      saveSoon();
      notify('bam.workbench.changed', { reason: 'revision_retry', queueId: queueItem.queueId });

      if (msg.sync === true) {
        return await executeRevisionJob(queueItem, payload);
      }
      const bgTimer = setTimeout(() => {
        void executeRevisionJob(queueItem, payload).catch(() => {});
      }, 0);
      if (bgTimer && typeof bgTimer.unref === 'function') bgTimer.unref();
      return {
        ok: true,
        queued: true,
        queueId: queueItem.queueId,
        accountId: queueItem.targetAccountId,
        targetAccountId: queueItem.targetAccountId,
        targetLabel: queueItem.targetLabel,
        lineageSource: queueItem.lineageSource
      };
    }

    function extractBamReceiptFromText(text) {
      const s = String(text || '');
      const fenced = /```bam-receipt\s*([\s\S]*?)```/i.exec(s)
        || /```json\s*(\{[\s\S]*?"revisionId"[\s\S]*?"status"[\s\S]*?\})\s*```/i.exec(s);
      if (!fenced) return null;
      try {
        const obj = JSON.parse(fenced[1].trim());
        if (!obj || typeof obj !== 'object' || !obj.status) return null;
        return obj;
      } catch (_) {
        return null;
      }
    }

    async function reportRevisionResult(receipt = {}) {
      await ensureLoaded();
      if (!receipt || typeof receipt !== 'object') {
        return { ok: false, error: '无效的回执参数对象' };
      }
      const reviewApiDisabled = Boolean(receipt.reviewApiDisabled);
      const dispatchIdRaw = String(receipt.dispatchId || '').replace(/^#+/, '').trim();
      const revId = String(receipt.revisionId || '').replace(/^#+/, '').trim();
      const taskIdRaw = String(receipt.taskId || '').replace(/^#+/, '').trim();
      const qId = String(receipt.queueId || '').trim();
      const status = String(receipt.status || '').trim().toLowerCase();
      if (!revId && !qId && !dispatchIdRaw && !taskIdRaw) {
        return { ok: false, error: '回执参数缺少 revisionId 或 dispatchId' };
      }
      if (reviewApiDisabled) {
        const isPureReview = (!dispatchIdRaw && /^REV-/i.test(revId)) || (dispatchIdRaw && /^REV-/i.test(dispatchIdRaw));
        const hasValidDispatch = Boolean(
          (dispatchIdRaw && !/^REV-/i.test(dispatchIdRaw))
          || (revId && !/^REV-/i.test(revId))
          || (taskIdRaw && !/^REV-/i.test(taskIdRaw))
        );
        if (isPureReview || !hasValidDispatch) {
          return {
            ok: false,
            status: 403,
            error: 'review_api_disabled',
            message: '当前版本已暂时关闭审片台接口，仅接受 Muse 组长派单回执'
          };
        }
      }
      if (!['done', 'partial', 'blocked', 'failed'].includes(status)) {
        return { ok: false, error: `回执参数 status 无效（须为 done / partial / blocked / failed，收到：${status || '空'}）` };
      }

      const idCandidates = [dispatchIdRaw, revId, taskIdRaw, qId].filter(Boolean);
      const queueItem = reviewApiDisabled
        ? null
        : (revisionQueue.find(q => (
          (revId && q.revisionId === revId)
          || (qId && q.queueId === qId)
          || (revId && q.queueId === revId)
          || (dispatchIdRaw && (q.revisionId === dispatchIdRaw || q.queueId === dispatchIdRaw))
        )) || null);

      const rawExecutor = String(receipt.executor || receipt.fromAgent || queueItem?.targetLabel || '').trim();
      let executorAccountId = String(receipt.executorAccountId || queueItem?.targetAccountId || '').trim();
      if (!executorAccountId && rawExecutor) {
        executorAccountId = resolveTargetAccountId(rawExecutor, [], cfg) || '';
        if (!executorAccountId) {
          const accts = await getAccounts().catch(() => []);
          executorAccountId = resolveTargetAccountId(rawExecutor, accts, cfg) || '';
        }
      }

      // Match leader dispatchLog by dispatchId / taskId / revisionId, or fallback to executor's latest running dispatch
      let dispatchEntry = null;
      if (idCandidates.length) {
        dispatchEntry = dispatchLog.find(d => d && idCandidates.some(id => (
          d.dispatchId === id || d.taskId === id || d.revisionId === id
        ))) || null;
      }
      if (!dispatchEntry && (executorAccountId || rawExecutor)) {
        const execNk = normKey(cleanTargetRef(rawExecutor));
        dispatchEntry = dispatchLog.find(d => d && (d.status === 'running' || d.status === 'dispatching') && (
          (executorAccountId && d.targetAccountId === executorAccountId)
          || (execNk && (normKey(d.targetLabel) === execNk || normKey(d.executor) === execNk))
        )) || null;
      }

      const items = Array.isArray(receipt.items) ? receipt.items : [];
      const slotId = String(receipt.slotId || queueItem?.slotId || items.find(it => it && it.slotId)?.slotId || '').trim();
      const executor = String(rawExecutor || dispatchEntry?.targetLabel || '').trim();
      const summary = String(receipt.summary || '').trim();
      const replyText = String(receipt.replyText || dispatchEntry?.replyText || '').trim();
      const now = Date.now();
      const effectiveRevId = revId || queueItem?.revisionId || dispatchEntry?.taskId || dispatchEntry?.dispatchId || dispatchIdRaw || taskIdRaw || qId;
      const effectiveDispatchId = dispatchEntry?.dispatchId || dispatchIdRaw || '';

      const structuredReceipt = {
        dispatchId: effectiveDispatchId,
        revisionId: effectiveRevId,
        taskId: taskIdRaw || dispatchEntry?.taskId || '',
        status,
        receiptStatus: 'structured',
        executor,
        delivery: receipt.delivery || null,
        items,
        metrics: receipt.metrics || null,
        summary,
        replyText,
        receivedAt: now
      };

      if (queueItem && !reviewApiDisabled) {
        queueItem.receipt = structuredReceipt;
        queueItem.receiptStatus = 'structured';
        queueItem.status = status === 'blocked' || status === 'failed' ? 'blocked' : 'ai_done_pending_review';
        if (summary) queueItem.replySummary = summary.replace(/\s+/g, ' ').slice(0, 200);
        queueItem.updatedAt = now;
      }

      if (dispatchEntry) {
        dispatchEntry.status = (status === 'blocked' || status === 'failed') ? 'blocked' : 'done';
        dispatchEntry.receiptStatus = 'structured';
        dispatchEntry.receipt = structuredReceipt;
        dispatchEntry.delivery = receipt.delivery || dispatchEntry.delivery || null;
        if (summary) dispatchEntry.replySummary = summary.replace(/\s+/g, ' ').slice(0, 200);
        if (replyText) dispatchEntry.replyText = replyText;
        dispatchEntry.resolvedAt = now;
        dispatchEntry.updatedAt = now;
        if (pendingGroup && dispatchEntry.targetAccountId && pendingGroup.targets?.has(dispatchEntry.targetAccountId)) {
          const pgEntry = pendingGroup.targets.get(dispatchEntry.targetAccountId);
          if (pgEntry) {
            pgEntry.reply = summary || replyText || pgEntry.reply;
            pgEntry.done = true;
          }
        }
      }

      let updatedComments = 0;
      if (!reviewApiDisabled && items.length) {
        for (const it of items) {
          if (!it || typeof it !== 'object') continue;
          const cid = String(it.commentId || '').trim();
          let itemSlotId = String(it.slotId || slotId || '').trim();
          if (!itemSlotId && cid) {
            for (const [sid, list] of Object.entries(comments)) {
              if (Array.isArray(list) && list.some(c => c.id === cid)) {
                itemSlotId = sid;
                break;
              }
            }
          }
          const slotComments = itemSlotId && Array.isArray(comments[itemSlotId]) ? comments[itemSlotId] : null;
          if (!slotComments) continue;
          const idxNum = Number(it.index);
          const targetComment = cid
            ? slotComments.find(c => c.id === cid)
            : (Number.isFinite(idxNum) && idxNum >= 1 ? slotComments[idxNum - 1] : null);
          if (!targetComment) continue;
          const itStatus = String(it.status || status).toLowerCase();
          if (itStatus === 'done') {
            targetComment.aiStatus = 'ai_done_pending_review';
            // NEVER auto-set resolved = true! Human review confirms via confirmComment.
          } else if (itStatus === 'blocked' || itStatus === 'failed') {
            targetComment.aiStatus = 'blocked';
          }
          if (it.note || summary) targetComment.aiNote = String(it.note || summary);
          if (executor) targetComment.aiExecutor = executor;
          targetComment.aiReceiptAt = now;
          updatedComments += 1;
        }
      } else if (!reviewApiDisabled && slotId && Array.isArray(comments[slotId])) {
        const slotComments = comments[slotId];
        const targetIds = new Set(Array.isArray(queueItem?.commentIds) ? queueItem.commentIds : []);
        for (const c of slotComments) {
          if (c.resolved) continue;
          if (targetIds.size && !targetIds.has(c.id)) continue;
          c.aiStatus = (status === 'blocked' || status === 'failed') ? 'blocked' : 'ai_done_pending_review';
          if (summary) c.aiNote = summary;
          if (executor) c.aiExecutor = executor;
          c.aiReceiptAt = now;
          updatedComments += 1;
        }
      }

      saveSoon();
      notify('bam.workbench.changed', {
        reason: 'revision_receipt',
        revisionId: effectiveRevId,
        dispatchId: effectiveDispatchId,
        queueId: queueItem?.queueId || qId,
        slotId,
        status
      });

      // Push structured receipt straight to the corresponding leader conversation (skip self-push)
      const targetExecId = dispatchEntry?.targetAccountId || executorAccountId || '';
      const leaderAccountId = String(receipt.leaderAccountId || dispatchEntry?.leaderAccountId || '').trim()
        || resolveGroupLeader({
          groupId: dispatchEntry?.groupId || '',
          groupName: dispatchEntry?.groupName || '',
          accountId: targetExecId
        })
        || '';
      const awaitLeaderPush = receipt.awaitLeaderPush === true;
      const leaderBusyNow = Boolean(
        leaderAccountId && (
          tabState[leaderAccountId]?.generating
          || inFlightSends.has(leaderAccountId)
          || museWeb?.isAccountBusy?.(leaderAccountId)
          || realtimeBus?.isAccountBusy?.(leaderAccountId)
        )
      );
      let pushedToLeader = false;
      let queuedForBusyLeader = false;
      const shouldPushLeader = receipt.skipLeaderPush !== true
        && Boolean(leaderAccountId)
        && leaderAccountId !== targetExecId
        && Boolean(dispatchEntry || dispatchIdRaw || receipt.pushToLeader === true || (realtimeBus && !queueItem && updatedComments === 0));

      if (shouldPushLeader) {
        const triggerLeaderPush = () => {
          if (realtimeBus && typeof realtimeBus.onReceipt === 'function') {
            return realtimeBus.onReceipt({
              dispatchId: effectiveDispatchId || effectiveRevId,
              revisionId: effectiveRevId,
              taskId: taskIdRaw || dispatchEntry?.taskId || '',
              status,
              executor: executor || targetExecId || '组员',
              executorAccountId: targetExecId,
              delivery: receipt.delivery || null,
              items,
              metrics: receipt.metrics || null,
              summary,
              replyText,
              leaderAccountId,
              batchKey: dispatchEntry?.batchKey || ''
            });
          }
          const idTag = effectiveDispatchId || effectiveRevId || 'unknown';
          const lines = [`【组员回执 #${idTag}】执行人：${executor || targetExecId || '组员'} | 状态：${status}（structured）`];
          if (summary) lines.push(`摘要：${summary.slice(0, 400)}`);
          const delUrl = String(receipt.delivery?.artifactUrl || receipt.delivery?.downloadUrl || receipt.delivery?.videoUrl || receipt.delivery?.url || '').trim();
          if (delUrl) lines.push(`交付：${delUrl}`);
          const text = lines.join('\n');
          return sendToAccount(leaderAccountId, text, [], { displayText: text, submitOnly: true })
            .then(() => ({ pushedToLeader: true }));
        };

        if (awaitLeaderPush) {
          try {
            const busRes = await triggerLeaderPush();
            pushedToLeader = Boolean(busRes?.pushedToLeader);
            queuedForBusyLeader = Boolean(busRes?.queuedForBusyLeader);
          } catch (e) {
            log('warn', '推送回执至组长失败: ' + (e?.message || e));
          }
        } else {
          queuedForBusyLeader = leaderBusyNow;
          pushedToLeader = !leaderBusyNow;
          try {
            void Promise.resolve(triggerLeaderPush()).catch(e => {
              log('warn', '异步推送回执至组长失败: ' + (e?.message || e));
            });
          } catch (e) {
            log('warn', '异步推送回执至组长失败: ' + (e?.message || e));
          }
        }
      }

      return {
        ok: true,
        revisionId: effectiveRevId,
        dispatchId: effectiveDispatchId,
        matchedDispatch: Boolean(dispatchEntry),
        queueId: queueItem?.queueId || qId,
        slotId,
        status,
        receiptStatus: 'structured',
        updatedComments,
        pushedToLeader,
        queuedLeaderPush: shouldPushLeader,
        queuedForBusyLeader,
        leaderAccountId,
        receipt: structuredReceipt
      };
    }

    async function mirrorWorkGroupsToWorker(groupsList) {
      try {
        const { workerUrl, token } = await resolveWorkerCredentials();
        if (!workerUrl || !fetchImpl) return;
        const accts = await getAccounts().catch(() => []);
        const acctById = new Map((Array.isArray(accts) ? accts : []).map(a => [a.id, a]));
        const labelFor = id => {
          if (!id) return '';
          const roleInfo = resolveAccountRole(id);
          const a = acctById.get(id);
          return roleInfo.alias || a?.label || a?.name || id;
        };
        const enriched = (Array.isArray(groupsList) ? groupsList : []).map(g => {
          if (!g || typeof g !== 'object') return g;
          const memberLabels = {};
          const ids = [g.leaderId, ...(Array.isArray(g.memberIds) ? g.memberIds : [])].filter(Boolean);
          for (const id of ids) {
            memberLabels[id] = labelFor(id);
          }
          return {
            ...g,
            leaderLabel: g.leaderId ? labelFor(g.leaderId) : '',
            memberLabels
          };
        });
        const headers = { 'Content-Type': 'application/json; charset=utf-8' };
        if (token) headers.Authorization = `Bearer ${token}`;
        await fetchImpl(`${workerUrl}/api/v1/workbench/work-groups`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ workGroups: enriched, updatedAt: Date.now() })
        });
      } catch (e) {
        log('warn', '镜像工作分组至火云失败: ' + (e?.message || e));
      }
    }

    function syncWorkGroupsToGroupRules(groupsList = [], updatedBy = 'work_groups') {
      const syncedRules = [];
      for (const wg of groupsList) {
        if (!wg || !wg.id) continue;
        const prev = groupRules[wg.id];
        const nextRule = {
          groupId: wg.id,
          groupName: wg.name,
          roleTitle: prev?.roleTitle || wg.name,
          rulesMarkdown: String(wg.rulesMarkdown || ''),
          updatedBy,
          updatedAt: Date.now()
        };
        groupRules[wg.id] = nextRule;
        syncedRules.push(nextRule);
      }
      return syncedRules;
    }

    function rotateGroupSessionsForWorkGroups(workGroups = []) {
      const nextSessions = {};
      for (const wg of (Array.isArray(workGroups) ? workGroups : [])) {
        if (!wg || !wg.id) continue;
        const ids = new Set([
          ...(wg.leaderId ? [wg.leaderId] : []),
          ...(Array.isArray(wg.memberIds) ? wg.memberIds : [])
        ].filter(Boolean));
        for (const aid of ids) {
          nextSessions[`${wg.id}::${aid}`] = generateSessionUuid();
        }
      }
      groupSessions = nextSessions;
    }

    async function saveWorkGroups(rawGroups = []) {
      await ensureLoaded();
      const next = normalizeConfig({ ...cfg, workGroups: Array.isArray(rawGroups) ? rawGroups : [] }).workGroups;
      cfg.workGroups = next;
      protocolSent = {};
      rotateGroupSessionsForWorkGroups(next);
      const syncedRules = syncWorkGroupsToGroupRules(next, 'work_groups');
      saveSoon();
      notify('bam.workbench.changed', { reason: 'work_groups' });
      void mirrorWorkGroupsToWorker(next);
      void (async () => {
        try {
          const { workerUrl, token } = await resolveWorkerCredentials();
          if (!workerUrl || !fetchImpl) return;
          const headers = { 'Content-Type': 'application/json; charset=utf-8' };
          if (token) headers.Authorization = `Bearer ${token}`;
          for (const r of syncedRules) {
            await fetchImpl(`${workerUrl}/api/v1/workbench/group-rules`, {
              method: 'POST',
              headers,
              body: JSON.stringify(r)
            }).catch(() => {});
          }
        } catch (_) {}
      })();
      return { ok: true, workGroups: next };
    }

    async function importSidebarGroups() {
      await ensureLoaded();
      const res = await listTeamGroups({ includeAllGroups: true });
      const sidebarGroups = Array.isArray(res?.groups) ? res.groups : [];
      const existingById = new Map(cfg.workGroups.map(g => [g.id, g]));
      const existingByName = new Map(cfg.workGroups.map(g => [normKey(g.name), g]));
      const merged = [];
      for (const sg of sidebarGroups) {
        if (!sg || !sg.groupName) continue;
        const prev = existingById.get(sg.groupId) || existingByName.get(normKey(sg.groupName));
        const memberIds = (Array.isArray(sg.members) ? sg.members : []).map(m => m.id).filter(Boolean);
        merged.push({
          id: prev?.id || sg.groupId || uid('wg'),
          name: sg.groupName,
          leaderId: prev?.leaderId || (memberIds.includes(cfg.leaderId) ? cfg.leaderId : ''),
          memberIds: [...new Set([...(prev?.memberIds || []), ...memberIds])],
          dispatchPolicy: prev?.dispatchPolicy || 'least_busy',
          autoFailover: prev?.autoFailover !== false,
          securityMode: normalizeSecurityMode(prev?.securityMode),
          rulesMarkdown: prev?.rulesMarkdown || sg.rulesMarkdown || '',
          driveSources: normalizeDriveSourcesList(prev?.driveSources)
        });
      }
      // Keep any custom user-created groups not in sidebar
      for (const prev of cfg.workGroups) {
        if (!merged.some(m => m.id === prev.id || normKey(m.name) === normKey(prev.name))) {
          merged.push(prev);
        }
      }
      cfg.workGroups = normalizeWorkGroups(merged);
      protocolSent = {};
      rotateGroupSessionsForWorkGroups(cfg.workGroups);
      saveSoon();
      notify('bam.workbench.changed', { reason: 'work_groups_imported' });
      void mirrorWorkGroupsToWorker(cfg.workGroups);
      return { ok: true, workGroups: cfg.workGroups, importedCount: sidebarGroups.length };
    }

    function getPublicScopedTokens() {
      const out = {};
      for (const [acctId, rec] of Object.entries(scopedTokens)) {
        const clean = sanitizeScopedTokenEntry(rec, acctId);
        if (clean && clean.accountId) out[clean.accountId] = clean;
      }
      return out;
    }

    async function persistScopedTokensNow() {
      try {
        await api.storage.local.set({ [K_SCOPED_TOKENS]: scopedTokens });
      } catch (_) {}
      saveSoon();
    }

    async function revokeScopedToken(msg = {}) {
      await ensureLoaded();
      const accountId = String(msg.accountId || '').trim();
      const existing = accountId ? (scopedTokens[accountId] || null) : null;
      const jti = String(msg.jti || existing?.jti || '').trim();
      if (!accountId && !jti) throw Error('缺少 accountId 或 jti');
      let groupId = String(msg.groupId || existing?.groupId || '').trim();
      if (!groupId && accountId) {
        const wg = findWorkGroupForAccount(accountId);
        if (wg?.id) groupId = wg.id;
      }
      const { workerUrl, token } = await resolveWorkerCredentials();
      if (!workerUrl) throw Error('未配置火云 MCP 网关地址');
      if (!fetchImpl) throw Error('当前环境不支持网络请求');

      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json'
      };
      if (token) headers.Authorization = `Bearer ${token}`;

      const revRes = await fetchImpl(`${workerUrl}/api/v1/auth/revoke-token`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jti, accountId, groupId })
      });
      let revData = null;
      try {
        revData = await revRes.json();
      } catch (_) {
        revData = null;
      }
      if (!revRes.ok || revData?.ok === false) {
        throw Error(String(revData?.error || `吊销作用域 Token 失败 (HTTP ${revRes.status})`));
      }

      const now = Date.now();
      const revokedJti = String(revData?.jti || jti || '');
      if (accountId) {
        scopedTokens[accountId] = sanitizeScopedTokenEntry({
          ...(existing || {}),
          accountId,
          groupId,
          jti: revokedJti,
          active: false,
          bound: false,
          revoked: true,
          revokedAt: now,
          updatedAt: now
        }, accountId);
      }

      if (Boolean(msg.rotate)) {
        if (!accountId) {
          await persistScopedTokensNow();
          notify('bam.workbench.changed', { reason: 'scoped_token_revoked', accountId });
          throw Error('轮换作用域 Token 需要指定 accountId');
        }
        const rawRole = String(msg.role || existing?.role || '').trim();
        const role = ['leader', 'member', 'file_only'].includes(rawRole)
          ? rawRole
          : (isAnyLeader(accountId) ? 'leader' : 'member');
        const effectiveGroupId = groupId || 'default';
        let label = String(msg.label || existing?.label || '').trim();
        if (!label) {
          const roleInfo = resolveAccountRole(accountId);
          label = roleInfo.alias || accountId;
        }
        const issueBody = {
          accountId,
          groupId: effectiveGroupId,
          role,
          label: label || accountId,
          allowCrossGroup: role === 'leader' && Boolean(msg.allowCrossGroup ?? existing?.allowCrossGroup)
        };
        const rawTtl = Number(msg.ttlSec);
        if (Number.isFinite(rawTtl) && rawTtl > 0) {
          issueBody.ttlSec = Math.floor(rawTtl);
        }
        const issueRes = await fetchImpl(`${workerUrl}/api/v1/auth/issue-scoped-token`, {
          method: 'POST',
          headers,
          body: JSON.stringify(issueBody)
        });
        let issueData = null;
        try {
          issueData = await issueRes.json();
        } catch (_) {
          issueData = null;
        }
        if (!issueRes.ok || issueData?.ok === false || !issueData?.token) {
          await persistScopedTokensNow();
          notify('bam.workbench.changed', { reason: 'scoped_token_revoked', accountId });
          throw Error(String(issueData?.error || `轮换签发作用域 Token 失败 (HTTP ${issueRes.status})`));
        }
        const maskedToken = maskScopedToken(issueData.token);
        const nextEntry = sanitizeScopedTokenEntry({
          accountId,
          groupId: String(issueData.groupId || effectiveGroupId),
          jti: String(issueData.jti || ''),
          maskedToken,
          role: String(issueData.role || role),
          label: String(issueData.label || label || accountId),
          allowCrossGroup: Boolean(issueData.allowCrossGroup),
          active: true,
          bound: true,
          revoked: false,
          issuedAt: now,
          expiresAt: Number(issueData.expiresAt || 0),
          revokedAt: 0,
          updatedAt: now
        }, accountId);
        scopedTokens[accountId] = nextEntry;
        await persistScopedTokensNow();
        notify('bam.workbench.changed', { reason: 'scoped_token_rotated', accountId });
        const pubScoped = getPublicScopedTokens();
        return {
          ok: true,
          revoked: true,
          rotated: true,
          accountId,
          groupId: nextEntry.groupId,
          revokedJti,
          jti: nextEntry.jti,
          maskedToken,
          token: issueData.token,
          expiresAt: nextEntry.expiresAt,
          entry: nextEntry,
          scopedTokens: pubScoped,
          scopedTokenStatus: pubScoped
        };
      }

      await persistScopedTokensNow();
      notify('bam.workbench.changed', { reason: 'scoped_token_revoked', accountId });
      const pubScoped = getPublicScopedTokens();
      return {
        ok: true,
        revoked: true,
        rotated: false,
        accountId,
        groupId,
        jti: revokedJti,
        scopedTokens: pubScoped,
        scopedTokenStatus: pubScoped
      };
    }

    async function issueScopedToken(msg = {}) {
      await ensureLoaded();
      const accountId = String(msg.accountId || '').trim();
      if (!accountId) throw Error('缺少 accountId');
      const { workerUrl, token } = await resolveWorkerCredentials();
      if (!workerUrl) throw Error('未配置火云 MCP 网关地址');
      if (!fetchImpl) throw Error('当前环境不支持网络请求');

      let groupId = String(msg.groupId || '').trim();
      if (!groupId) {
        const wg = findWorkGroupForAccount(accountId);
        if (wg?.id) groupId = wg.id;
      }
      const wgMatch = groupId ? cfg.workGroups.find(g => g && g.id === groupId) : findWorkGroupForAccount(accountId);
      const rawRole = String(msg.role || '').trim();
      const role = ['leader', 'member', 'file_only'].includes(rawRole)
        ? rawRole
        : ((wgMatch && wgMatch.leaderId === accountId) || isAnyLeader(accountId) ? 'leader' : 'member');

      let label = String(msg.label || '').trim();
      if (!label) {
        const accts = await getAccounts().catch(() => []);
        const acct = (Array.isArray(accts) ? accts : []).find(a => a && a.id === accountId);
        const roleInfo = resolveAccountRole(accountId);
        label = roleInfo.alias || acct?.label || acct?.name || accountId;
      }

      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json'
      };
      if (token) headers.Authorization = `Bearer ${token}`;

      const issueBody = {
        v: 2,
        accountId,
        ...(groupId ? { groupId } : {}),
        role,
        label: label || accountId,
        allowCrossGroup: role === 'leader' && Boolean(msg.allowCrossGroup ?? true)
      };
      const rawTtl = Number(msg.ttlSec);
      if (Number.isFinite(rawTtl) && rawTtl > 0) {
        issueBody.ttlSec = Math.floor(rawTtl);
      }

      const issueRes = await fetchImpl(`${workerUrl}/api/v1/auth/issue-scoped-token`, {
        method: 'POST',
        headers,
        body: JSON.stringify(issueBody)
      });
      let issueData = null;
      try {
        issueData = await issueRes.json();
      } catch (_) {
        issueData = null;
      }
      if (!issueRes.ok || issueData?.ok === false || !issueData?.token) {
        throw Error(String(issueData?.error || `签发作用域 Token 失败 (HTTP ${issueRes.status})`));
      }

      const now = Date.now();
      const maskedToken = maskScopedToken(issueData.token);
      const nextEntry = sanitizeScopedTokenEntry({
        accountId,
        groupId: String(issueData.groupId || groupId || ''),
        jti: String(issueData.jti || ''),
        maskedToken,
        role: String(issueData.role || role),
        label: String(issueData.label || label || accountId),
        allowCrossGroup: Boolean(issueData.allowCrossGroup ?? issueBody.allowCrossGroup),
        active: true,
        bound: true,
        revoked: false,
        issuedAt: now,
        expiresAt: Number(issueData.expiresAt || 0),
        revokedAt: 0,
        updatedAt: now
      }, accountId);
      scopedTokens[accountId] = nextEntry;
      await persistScopedTokensNow();
      notify('bam.workbench.changed', { reason: 'scoped_token_issued', accountId });
      const pubScoped = getPublicScopedTokens();
      const mcpUrl = String(issueData.mcpUrl || `${workerUrl.replace(/\/+$/, '')}/mcp`).trim();
      return {
        ok: true,
        accountId,
        groupId: nextEntry.groupId,
        role: nextEntry.role,
        label: nextEntry.label,
        jti: nextEntry.jti,
        maskedToken,
        token: issueData.token,
        mcpUrl,
        expiresAt: nextEntry.expiresAt,
        entry: nextEntry,
        scopedTokens: pubScoped,
        scopedTokenStatus: pubScoped
      };
    }

    async function issueGroupScopedTokens(msg = {}) {
      await ensureLoaded();
      const groupId = String(msg.groupId || '').trim();
      const wg = groupId ? cfg.workGroups.find(g => g && g.id === groupId) : null;
      const rawIds = Array.isArray(msg.accountIds) && msg.accountIds.length
        ? msg.accountIds
        : (wg ? [wg.leaderId, ...(Array.isArray(wg.memberIds) ? wg.memberIds : [])] : []);
      const accountIds = [...new Set(rawIds.map(x => String(x || '').trim()).filter(Boolean))];
      if (!accountIds.length) throw Error('当前分组暂无可签发凭证的成员');

      const leaderId = String(msg.leaderId || wg?.leaderId || '').trim();
      const accts = await getAccounts().catch(() => []);
      const acctById = new Map((Array.isArray(accts) ? accts : []).map(a => [a.id, a]));

      const results = await Promise.all(accountIds.map(async aid => {
        const role = (leaderId && aid === leaderId) || (!leaderId && isAnyLeader(aid)) ? 'leader' : 'member';
        const acct = acctById.get(aid);
        const roleInfo = resolveAccountRole(aid);
        const label = roleInfo.alias || acct?.label || acct?.name || aid;
        try {
          return await issueScopedToken({
            accountId: aid,
            groupId,
            role,
            label,
            ttlSec: msg.ttlSec
          });
        } catch (err) {
          return {
            ok: false,
            accountId: aid,
            label,
            role,
            error: String(err?.message || err || '签发失败')
          };
        }
      }));

      const okTokens = results.filter(r => r && r.ok);
      const pubScoped = getPublicScopedTokens();
      return {
        ok: okTokens.length > 0,
        groupId,
        results,
        tokens: okTokens,
        succeeded: okTokens.length,
        failed: results.length - okTokens.length,
        mcpUrl: okTokens.find(r => r.mcpUrl)?.mcpUrl || '',
        scopedTokens: pubScoped,
        scopedTokenStatus: pubScoped
      };
    }

    async function oneClickSetupAll() {
      await ensureLoaded();
      const { workerUrl, token } = await resolveWorkerCredentials();
      let gateway = { ok: false, workerUrl: workerUrl || '', message: '未配置火云 MCP 网关' };
      if (workerUrl) {
        if (museBridge && typeof museBridge.dispatch === 'function') {
          const testRes = await museBridge.dispatch({ op: 'test' }).catch(e => ({ ok: false, error: e?.message || String(e) }));
          gateway = {
            ok: Boolean(testRes?.ok),
            workerUrl,
            message: testRes?.ok ? '火云网关连通正常' : String(testRes?.error || '火云网关测试失败')
          };
        } else if (fetchImpl) {
          try {
            const r = await fetchImpl(`${workerUrl}/health`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
            gateway = { ok: r.ok, workerUrl, message: r.ok ? '火云网关连通正常' : `HTTP ${r.status}` };
          } catch (e) {
            gateway = { ok: false, workerUrl, message: String(e?.message || e) };
          }
        }
      }

      // 3-way concurrent autoBindTokens for all configured leaders/members/workGroups
      const allIds = [...new Set([
        cfg.leaderId,
        cfg.backupLeaderId,
        ...cfg.members.map(m => m.id),
        ...cfg.workGroups.flatMap(g => [g.leaderId, ...(g.memberIds || [])])
      ].map(x => String(x || '').trim()).filter(Boolean))];
      const accts = await getAccounts().catch(() => []);
      const labelsById = {};
      for (const a of accts) if (a?.id) labelsById[a.id] = a.label || a.name || a.id;

      let tokens = { ok: false, boundCount: 0, total: allIds.length, tokenStatus: {} };
      if (museKnock && typeof museKnock.autoBindAll === 'function') {
        if (allIds.length <= 3) {
          const bRes = await museKnock.autoBindAll(allIds, labelsById).catch(e => ({ ok: false, error: e?.message }));
          tokens = {
            ok: Boolean(bRes?.ok),
            boundCount: Number(bRes?.boundCount || 0),
            total: allIds.length,
            tokenStatus: bRes?.tokenStatus || {},
            error: bRes?.error || ''
          };
        } else {
          const chunks = [];
          for (let i = 0; i < allIds.length; i += 3) chunks.push(allIds.slice(i, i + 3));
          const mergedStatus = {};
          let boundCount = 0;
          await Promise.all(chunks.map(async chunk => {
            const r = await museKnock.autoBindAll(chunk, labelsById).catch(() => null);
            if (r?.tokenStatus) Object.assign(mergedStatus, r.tokenStatus);
            if (r?.boundCount) boundCount += Number(r.boundCount);
          }));
          tokens = { ok: boundCount > 0 || allIds.length === 0, boundCount, total: allIds.length, tokenStatus: mergedStatus };
        }
      }

      await mirrorWorkGroupsToWorker(cfg.workGroups);
      if (workerUrl && fetchImpl) {
        const headers = { 'Content-Type': 'application/json; charset=utf-8' };
        if (token) headers.Authorization = `Bearer ${token}`;
        for (const r of Object.values(groupRules)) {
          if (!r || typeof r !== 'object') continue;
          await fetchImpl(`${workerUrl}/api/v1/workbench/group-rules`, {
            method: 'POST',
            headers,
            body: JSON.stringify(r)
          }).catch(() => {});
        }
      }

      notify('bam.workbench.changed', { reason: 'one_click_setup' });
      return {
        ok: true,
        gateway,
        tokens,
        groups: { ok: true, workGroupsCount: cfg.workGroups.length, rulesCount: Object.keys(groupRules).length }
      };
    }

    async function dispatchToGroup(params = {}) {
      await ensureLoaded();
      const rawItems = Array.isArray(params.items)
        ? params.items.filter(it => it && typeof it === 'object')
        : [];
      const rawTargets = Array.isArray(params.targets)
        ? [...new Set(params.targets.map(t => String(t || '').trim()).filter(Boolean))]
        : [];

      const { accounts } = await getContainerCatalog();
      const acctById = new Map(accounts.map(a => [a.id, a]));
      const rawFromAgent = String(params.fromAgent || params.from || params.callerAgent || '').trim();
      let callerInfo = resolveCallerIdentity(params, accounts);
      if (!callerInfo) {
        const inferredCid = await inferActiveMuseCallerId(accounts);
        if (inferredCid) callerInfo = resolveCallerIdentity({ callerAccountId: inferredCid }, accounts);
      }
      const fromAccountId = callerInfo ? callerInfo.accountId : '';
      const fromAcct = fromAccountId ? (acctById.get(fromAccountId) || null) : null;
      const fromWorkGroup = callerInfo?.workGroup || null;
      const fromGroupId = callerInfo?.groupId || '';
      const fromGroupName = callerInfo?.groupName || '';
      const fromLabel = callerInfo ? callerInfo.label : rawFromAgent;
      const callerSelf = callerInfo ? {
        accountId: callerInfo.accountId,
        label: callerInfo.label,
        role: callerInfo.role,
        groupId: fromGroupId,
        groupName: fromGroupName
      } : null;

      if (rawItems.length > 0 || rawTargets.length > 0) {
        const sharedBatchKey = String(params.batchKey || params.batchId || '').trim() || uid('batch');
        const baseDispatchId = String(params.dispatchId || '').trim() || uid('dp');
        const useFastBatch = params.waitReply !== true && params.sync !== true && params.mode !== 'sync_chat';

        // Pre-resolve target group execution pool when multiple items[] omit targetAccountId (spread 0ms across group members)
        let batchPoolMembers = [];
        const batchTargetGroup = String(params.targetGroup || '').trim();
        const unnamedItemCount = rawItems.filter(it => !(it.targetAccountId ?? it.target ?? it.accountId ?? params.targetAccountId)).length;
        if (unnamedItemCount > 1) {
          let batchWg = batchTargetGroup
            ? cfg.workGroups.find(g => g.id === batchTargetGroup || normKey(g.id) === normKey(batchTargetGroup) || normKey(g.name) === normKey(batchTargetGroup))
            : fromWorkGroup;
          let batchSg = null;
          if (batchTargetGroup) {
            const sgRes = await listTeamGroups({ includeAllGroups: true });
            batchSg = (sgRes.groups || []).find(g => g.groupId === batchTargetGroup || normKey(g.groupName) === normKey(batchTargetGroup)) || null;
            if (!batchWg) batchWg = findMatchingWorkGroup(batchTargetGroup, batchSg);
          }
          const rawPoolIds = batchWg?.memberIds?.length
            ? batchWg.memberIds
            : (batchSg ? (batchSg.members || []).map(m => m.id).filter(Boolean) : []);
          const isBatchLeader = id => isAnyLeader(id) || Boolean(batchWg?.leaderId && id === batchWg.leaderId);
          batchPoolMembers = [...new Set(rawPoolIds.filter(id => id && !isBatchLeader(id)))].sort((a, b) => {
            const aa = acctById.get(a) || {};
            const bb = acctById.get(b) || {};
            const aUnhealthy = (tabState[a]?.needLogin || tabState[a]?.pageError) ? 1 : 0;
            const bUnhealthy = (tabState[b]?.needLogin || tabState[b]?.pageError) ? 1 : 0;
            if (aUnhealthy !== bUnhealthy) return aUnhealthy - bUnhealthy;
            const aBusy = (aa.busy || tabState[a]?.generating) ? 1 : 0;
            const bBusy = (bb.busy || tabState[b]?.generating) ? 1 : 0;
            if (aBusy !== bBusy) return aBusy - bBusy;
            return Number(aa.lastUsedAt || 0) - Number(bb.lastUsedAt || 0);
          });
        }

        let unnamedIdx = 0;
        const batchSpecs = rawItems.length > 0
          ? rawItems.map((it, idx) => {
            const itemTargetGroup = it.targetGroup !== undefined ? it.targetGroup : params.targetGroup;
            let itemTargetAcct = it.targetAccountId ?? it.target ?? it.accountId ?? params.targetAccountId ?? '';
            if (!itemTargetAcct && batchPoolMembers.length > 0) {
              itemTargetAcct = batchPoolMembers[unnamedIdx % batchPoolMembers.length];
              unnamedIdx += 1;
            }
            return {
              ...params,
              items: undefined,
              targets: undefined,
              fromAccountId,
              fromAgent: rawFromAgent || fromLabel,
              targetGroup: itemTargetGroup,
              targetAccountId: itemTargetAcct,
              taskId: it.taskId !== undefined ? it.taskId : params.taskId,
              title: it.title !== undefined ? it.title : params.title,
              payload: it.payload ?? it.message ?? params.payload ?? '',
              fileUrls: it.fileUrls ?? it.files ?? params.fileUrls ?? params.files,
              priority: it.priority ?? params.priority,
              requireReceipt: it.requireReceipt !== undefined ? it.requireReceipt : params.requireReceipt,
              allowFailover: it.allowFailover !== undefined ? it.allowFailover : (itemTargetAcct && !it.targetAccountId && !it.target && !it.accountId ? true : params.allowFailover),
              dispatchId: String(it.dispatchId || '').trim() || `${baseDispatchId}_${idx + 1}`,
              batchKey: sharedBatchKey
            };
          })
          : rawTargets.map((targetRef, idx) => ({
            ...params,
            items: undefined,
            targets: undefined,
            fromAccountId,
            fromAgent: rawFromAgent || fromLabel,
            targetAccountId: targetRef,
            dispatchId: `${baseDispatchId}_${idx + 1}`,
            batchKey: sharedBatchKey
          }));
        const sharedExpectedCount = Math.max(batchSpecs.length, Number(params.expectedCount || 0) || batchSpecs.length);
        const dispatches = await Promise.all(batchSpecs.map(async spec => {
          try {
            return await dispatchToGroup({ ...spec, expectedCount: sharedExpectedCount });
          } catch (err) {
            return {
              ok: false,
              dispatchId: spec.dispatchId,
              batchKey: sharedBatchKey,
              expectedCount: sharedExpectedCount,
              targetAccountId: String(spec.targetAccountId || '').trim(),
              targetLabel: String(spec.targetAccountId || '').trim(),
              status: 'failed',
              error: String(err?.message || err || '派单失败')
            };
          }
        }));
        const firstOk = dispatches.find(d => d && d.ok) || dispatches[0] || null;
        const okAny = dispatches.some(d => d && d.ok);
        return {
          ok: okAny,
          ...(callerSelf ? { _self: callerSelf } : {}),
          batchKey: sharedBatchKey,
          expectedCount: sharedExpectedCount,
          dispatchId: baseDispatchId,
          dispatchIds: dispatches.map(d => d?.dispatchId).filter(Boolean),
          dispatches,
          results: dispatches,
          count: dispatches.length,
          succeeded: dispatches.filter(d => d && d.ok).length,
          failed: dispatches.filter(d => !d || !d.ok).length,
          status: okAny ? 'running' : 'failed',
          async: useFastBatch,
          policy: 'parallel_batch',
          groupId: firstOk?.groupId || '',
          groupName: firstOk?.groupName || String(params.targetGroup || '').trim(),
          ...(dispatches.length === 1 && firstOk ? {
            targetAccountId: firstOk.targetAccountId || '',
            targetLabel: firstOk.targetLabel || ''
          } : {}),
          ...(!okAny ? { error: dispatches.map(d => d?.error).filter(Boolean).join('; ') || '批量派单失败' } : {})
        };
      }

      const targetGroup = String(params.targetGroup || '').trim();
      const rawTargetAccountId = String(params.targetAccountId || '').trim();
      const taskId = String(params.taskId || '').trim();
      const title = String(params.title || '').trim();
      const payload = String(params.payload || '').trim();
      const priority = String(params.priority || 'normal').trim();
      const requireReceipt = params.requireReceipt !== false;
      if (!payload) throw Error('派单内容 payload 不能为空');

      const nkGroup = normKey(targetGroup);
      let wg = targetGroup
        ? cfg.workGroups.find(g => g.id === targetGroup || normKey(g.id) === nkGroup || normKey(g.name) === nkGroup)
        : null;
      let sg = null;
      if (targetGroup) {
        const sgRes = await listTeamGroups({ includeAllGroups: true });
        sg = (sgRes.groups || []).find(g => g.groupId === targetGroup || normKey(g.groupName) === nkGroup) || null;
        if (!wg) {
          wg = findMatchingWorkGroup(targetGroup, sg);
        }
      }

      let explicitAccountId = '';
      if (rawTargetAccountId) {
        const preferWg = wg || (!targetGroup ? fromWorkGroup : null);
        const preferAid = preferWg?.leaderId || preferWg?.memberIds?.[0] || (!targetGroup ? fromAccountId : '');
        explicitAccountId = resolveScopedTargetAccountId(rawTargetAccountId, accounts, cfg, {
          preferWorkGroup: preferWg,
          preferAccountId: preferAid
        });
        if (!explicitAccountId) {
          const aliasSet = new Set();
          for (const m of cfg.members) {
            if (!m || !m.id || isAnyLeader(m.id)) continue;
            const a = acctById.get(m.id);
            const lbl = m.alias || a?.label || a?.name || m.id;
            if (lbl) aliasSet.add(lbl);
          }
          if (!aliasSet.size) {
            for (const a of accounts) {
              if (!a || !a.id || isAnyLeader(a.id)) continue;
              const lbl = a.label || a.name || a.id;
              if (lbl) aliasSet.add(lbl);
            }
          }
          const availableText = aliasSet.size ? [...aliasSet].join('、') : '暂无可用执行成员';
          throw Error(`未找到目标成员「${rawTargetAccountId}」，可用成员：${availableText}`);
        }
      }

      // Default own-group lock: when targetGroup is empty and no cross-group target was named, lock to caller's group!
      let ownGroupLocked = false;
      if (!targetGroup && !explicitAccountId && fromAccountId) {
        if (fromWorkGroup) {
          wg = fromWorkGroup;
          ownGroupLocked = true;
        } else if (fromAcct?.groupId && fromAcct.groupId !== '_ungrouped' && !NON_TEAM_POOL_RE.test(fromAcct.groupName || '')) {
          const sgRes = await listTeamGroups({ includeAllGroups: true });
          sg = (sgRes.groups || []).find(g => g.groupId === fromAcct.groupId) || {
            groupId: fromAcct.groupId,
            groupName: fromAcct.groupName || fromAcct.groupId,
            members: accounts.filter(a => a && a.groupId === fromAcct.groupId)
          };
          ownGroupLocked = true;
        }
      } else if (!targetGroup && explicitAccountId && !wg) {
        wg = findWorkGroupForAccount(explicitAccountId, accounts);
      }

      const explicitAcct = explicitAccountId ? (acctById.get(explicitAccountId) || null) : null;
      let groupId = wg?.id || sg?.groupId || (explicitAcct?.groupId && explicitAcct.groupId !== '_ungrouped' ? explicitAcct.groupId : '') || '';
      let groupName = sg?.groupName || wg?.name || (explicitAcct?.groupName && explicitAcct.groupName !== '未分组' ? explicitAcct.groupName : '') || targetGroup || '';
      let policy = wg?.dispatchPolicy || 'least_busy';
      const autoFailover = wg ? wg.autoFailover !== false : true;
      const allowNamedFailover = params.allowFailover === true;

      let rawCandidates = [];
      if (wg && wg.memberIds.length) {
        rawCandidates = [...wg.memberIds];
      } else if (sg) {
        rawCandidates = (sg.members || []).map(m => m.id).filter(Boolean);
      } else if (!ownGroupLocked && cfg.members.length) {
        rawCandidates = cfg.members.map(m => m.id);
      }

      const isLeaderAccount = id => isAnyLeader(id) || Boolean(wg && wg.leaderId && id === wg.leaderId);
      let candidates = [];
      if (explicitAccountId) {
        const poolNonLeaders = [...new Set(rawCandidates.filter(id => id && id !== explicitAccountId && !isLeaderAccount(id)))];
        candidates = [explicitAccountId, ...poolNonLeaders];
      } else {
        const uniqueRaw = [...new Set(rawCandidates.filter(Boolean))];
        const nonLeaderInGroup = uniqueRaw.filter(id => !isLeaderAccount(id));
        if (nonLeaderInGroup.length) {
          candidates = nonLeaderInGroup;
        } else if (!ownGroupLocked) {
          const nonLeaderCfg = cfg.members.map(m => m.id).filter(id => id && !isLeaderAccount(id));
          if (nonLeaderCfg.length) {
            candidates = nonLeaderCfg;
          } else if (uniqueRaw.length) {
            candidates = uniqueRaw;
          } else if (cfg.leaderId) {
            candidates = [cfg.leaderId];
          }
        }
      }
      if (!candidates.length) throw Error(`分组「${groupName || targetGroup || '默认'}」暂无可派发容器`);

      const rankLeastBusy = ids => [...ids].sort((a, b) => {
        const aa = acctById.get(a) || {};
        const bb = acctById.get(b) || {};
        const aUnhealthy = (tabState[a]?.needLogin || tabState[a]?.pageError) ? 1 : 0;
        const bUnhealthy = (tabState[b]?.needLogin || tabState[b]?.pageError) ? 1 : 0;
        if (aUnhealthy !== bUnhealthy) return aUnhealthy - bUnhealthy;
        const aBusy = (aa.busy || tabState[a]?.generating) ? 1 : 0;
        const bBusy = (bb.busy || tabState[b]?.generating) ? 1 : 0;
        if (aBusy !== bBusy) return aBusy - bBusy;
        return Number(aa.lastUsedAt || 0) - Number(bb.lastUsedAt || 0);
      });

      let ordered = [];
      if (explicitAccountId) {
        ordered = allowNamedFailover ? [explicitAccountId, ...rankLeastBusy(candidates.filter(id => id !== explicitAccountId))] : [explicitAccountId];
      } else if (policy === 'broadcast') {
        ordered = [...candidates];
      } else if (policy === 'round_robin') {
        const key = groupId || groupName || '_default';
        const cur = groupRrCursor.get(key) || 0;
        const idx = cur % candidates.length;
        groupRrCursor.set(key, cur + 1);
        ordered = [...candidates.slice(idx), ...candidates.slice(0, idx)];
      } else {
        ordered = rankLeastBusy(candidates);
      }

      const ruleText = wg?.rulesMarkdown?.trim()
        ? `【工作分组「${groupName}」规则】${summarizeRuleText(wg.rulesMarkdown)}`
        : '';

      const rawFiles = Array.isArray(params.fileUrls) ? params.fileUrls : (Array.isArray(params.files) ? params.files : []);
      const normalizedFileUrls = rawFiles
        .map(f => (typeof f === 'string' ? f.trim() : String(f?.downloadUrl || f?.url || '').trim()))
        .filter(Boolean);
      const batchKey = String(params.batchKey || params.batchId || '').trim();
      const expectedCount = Math.max(1, Number(params.expectedCount || 1));
      const useFastSubmit = params.waitReply !== true && params.sync !== true && params.mode !== 'sync_chat';
      const fastSubmitRaceMs = Math.max(150, Math.min(1450, Number(params.submitWaitMs || 1400)));

      const resolveCrossGroupForTarget = targetAid => {
        if (!fromAccountId) return false;
        const tWg = wg || findWorkGroupForAccount(targetAid, accounts);
        const tAcct = targetAid ? (acctById.get(targetAid) || null) : null;
        const tGroupId = String(tWg?.id || groupId || (tAcct?.groupId && tAcct.groupId !== '_ungrouped' ? tAcct.groupId : '') || '').trim();
        const tGroupName = String(tWg?.name || groupName || (tAcct?.groupName && tAcct.groupName !== '未分组' ? tAcct.groupName : '') || '').trim();
        if (fromGroupId && tGroupId) {
          if (fromGroupId === tGroupId) return false;
          if (fromGroupName && tGroupName && normKey(fromGroupName) === normKey(tGroupName)) return false;
          return true;
        }
        return Boolean(fromGroupName && tGroupName && normKey(fromGroupName) !== normKey(tGroupName));
      };
      const isCrossGroup = resolveCrossGroupForTarget(explicitAccountId || ordered[0] || '');

      const dispatchId = String(params.dispatchId || '').trim() || uid('dp');
      const makePrompt = async acctId => {
        const parts = [];
        if (resolveCrossGroupForTarget(acctId)) {
          parts.push(`【跨组协同派单 · 来自 ${fromLabel || fromAccountId}（${fromGroupName || '发起组'}）】`);
        }
        if (title) parts.push(`【协同派单 #${dispatchId}${priority === 'high' ? ' · 紧急' : ''}】${title}`);
        if (taskId) parts.push(`任务编号：${taskId}`);
        parts.push(payload);
        if (normalizedFileUrls.length && !normalizedFileUrls.every(u => payload.includes(u))) {
          parts.push('附件直链（直接读取）：\n' + normalizedFileUrls.map(u => `- ${u}`).join('\n'));
        }
        const hint = ruleText || (await buildGroupRuleHint(acctId));
        if (hint) parts.push(hint);
        if (requireReceipt) {
          parts.push(`完成后请调 bam_report_revision_result(revisionId="${taskId || dispatchId}", status="done", summary="...") 回执。`);
        }
        return parts.join('\n');
      };

      const labelOf = id => {
        const r = resolveAccountRole(id);
        const a = acctById.get(id);
        return r.alias || a?.label || a?.name || id;
      };

      const resolveDispatchLeaderId = targetAid => {
        if (params.leaderAccountId && String(params.leaderAccountId).trim()) {
          return String(params.leaderAccountId).trim();
        }
        if (resolveCrossGroupForTarget(targetAid) && fromAccountId) {
          return fromAccountId;
        }
        if (fromAccountId && isAnyLeader(fromAccountId)) {
          return fromAccountId;
        }
        return resolveGroupLeader({ groupId, groupName, accountId: targetAid || '' }) || '';
      };

      const makeBgCompletionHandler = (entryRef, didRef) => job => {
        const replyText = String(job?.text ?? job?.replyText ?? '').trim();
        const errMsg = String(job?.error || (job?.status === 'error' ? '后台执行异常' : '')).trim();
        if (replyText) {
          entryRef.replyText = replyText;
          entryRef.replySummary = replyText.replace(/\s+/g, ' ').slice(0, 200);
          entryRef.updatedAt = Date.now();
        }
        if (realtimeBus && typeof realtimeBus.notifyTaskComplete === 'function') {
          realtimeBus.notifyTaskComplete(didRef, { text: replyText, error: errMsg });
          return;
        }
        if (entryRef.receiptStatus === 'structured') return;
        if (errMsg && !replyText) {
          entryRef.status = 'failed';
          entryRef.error = errMsg;
          entryRef.updatedAt = Date.now();
          saveSoon();
          notify('bam.workbench.changed', { reason: 'dispatch_group_failed', dispatchId: didRef, accountId: entryRef.targetAccountId });
          return;
        }
        const parsed = extractBamReceiptFromText(replyText);
        if (parsed) {
          void reportRevisionResult({
            ...parsed,
            dispatchId: didRef,
            revisionId: parsed.revisionId || entryRef.taskId || didRef,
            executor: parsed.executor || entryRef.targetLabel,
            executorAccountId: entryRef.targetAccountId,
            replyText
          }).catch(() => {});
          return;
        }
        entryRef.status = 'replied';
        entryRef.receiptStatus = requireReceipt ? 'text_reply' : 'not_required';
        entryRef.updatedAt = Date.now();
        saveSoon();
        notify('bam.workbench.changed', { reason: 'dispatch_resolved', dispatchId: didRef, accountId: entryRef.targetAccountId });
      };

      if (policy === 'broadcast' && !explicitAccountId) {
        const broadcastBatchKey = batchKey || dispatchId;
        const broadcastExpectedCount = Math.max(ordered.length, expectedCount);
        const results = await Promise.all(ordered.map(async (aid, i) => {
          const subDispatchId = `${dispatchId}_${i + 1}`;
          const leaderAid = resolveDispatchLeaderId(aid);
          const entry = {
            dispatchId: subDispatchId,
            revisionId: taskId || subDispatchId,
            taskId,
            title,
            groupId,
            groupName,
            batchKey: broadcastBatchKey,
            expectedCount: broadcastExpectedCount,
            fromAgent: rawFromAgent,
            leaderAccountId: leaderAid,
            policy,
            mode: useFastSubmit ? 'async_task' : 'sync_chat',
            targetAccountId: aid,
            targetLabel: labelOf(aid),
            failoverFrom: '',
            status: 'running',
            receiptStatus: requireReceipt ? 'pending' : 'not_required',
            receipt: null,
            replySummary: '',
            replyText: '',
            fileUrls: normalizedFileUrls,
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          dispatchLog.unshift(entry);
          if (realtimeBus && typeof realtimeBus.registerDispatch === 'function') {
            realtimeBus.registerDispatch({
              dispatchId: subDispatchId,
              revisionId: entry.revisionId,
              taskId,
              title,
              batchKey: broadcastBatchKey,
              expectedCount: broadcastExpectedCount,
              fromAgent: rawFromAgent,
              fromAccountId,
              leaderAccountId: leaderAid,
              targetAccountId: aid,
              targetLabel: entry.targetLabel,
              mode: 'async_task',
              status: 'running',
              receiptStatus: entry.receiptStatus
            });
          }
          try {
            const pText = await makePrompt(aid);
            const onBgComplete = makeBgCompletionHandler(entry, subDispatchId);
            const sendPromise = sendToAccount(aid, pText, [], { groupId, submitOnly: useFastSubmit, onComplete: onBgComplete });
            let r = null;
            let timedOutFastSubmit = false;
            if (useFastSubmit) {
              let raceTimer = null;
              const raceOutcome = await new Promise(resolve => {
                raceTimer = setTimeout(() => resolve({ timedOut: true }), fastSubmitRaceMs);
                if (raceTimer && typeof raceTimer.unref === 'function') raceTimer.unref();
                sendPromise.then(
                  val => { clearTimeout(raceTimer); resolve({ ok: true, val }); },
                  err => { clearTimeout(raceTimer); resolve({ ok: false, err }); }
                );
              });
              if (raceOutcome.timedOut) {
                timedOutFastSubmit = true;
                sendPromise.then(
                  val => {
                    if (val && val.submitted !== true && typeof val.text === 'string') onBgComplete(val);
                  },
                  err => {
                    onBgComplete({ status: 'error', error: String(err?.message || err || '派单投递失败') });
                  }
                );
              } else if (!raceOutcome.ok) {
                throw raceOutcome.err;
              } else {
                r = raceOutcome.val;
              }
            } else {
              r = await sendPromise;
            }
            entry.updatedAt = Date.now();
            if (timedOutFastSubmit || r?.submitted === true) {
              entry.status = 'running';
              return {
                accountId: aid,
                targetAccountId: aid,
                label: entry.targetLabel,
                targetLabel: entry.targetLabel,
                dispatchId: subDispatchId,
                batchKey: broadcastBatchKey,
                expectedCount: broadcastExpectedCount,
                ok: true,
                submitted: !timedOutFastSubmit,
                ...(timedOutFastSubmit ? { pendingSubmit: true } : {}),
                status: 'running'
              };
            }
            entry.status = 'replied';
            entry.replyText = String(r?.text || '').trim();
            entry.replySummary = entry.replyText.replace(/\s+/g, ' ').slice(0, 200);
            return {
              accountId: aid,
              targetAccountId: aid,
              label: entry.targetLabel,
              targetLabel: entry.targetLabel,
              dispatchId: subDispatchId,
              batchKey: broadcastBatchKey,
              expectedCount: broadcastExpectedCount,
              ok: true,
              text: r?.text || ''
            };
          } catch (err) {
            entry.status = 'failed';
            entry.error = String(err?.message || err);
            entry.updatedAt = Date.now();
            return {
              accountId: aid,
              targetAccountId: aid,
              label: entry.targetLabel,
              targetLabel: entry.targetLabel,
              dispatchId: subDispatchId,
              batchKey: broadcastBatchKey,
              expectedCount: broadcastExpectedCount,
              ok: false,
              error: entry.error
            };
          }
        }));
        if (dispatchLog.length > 50) dispatchLog = dispatchLog.slice(0, 50);
        saveSoon();
        notify('bam.workbench.changed', { reason: 'dispatch_group', dispatchId });
        return {
          ok: results.some(x => x.ok),
          ...(callerSelf ? { _self: callerSelf } : {}),
          dispatchId,
          batchKey: broadcastBatchKey,
          expectedCount: broadcastExpectedCount,
          dispatchIds: results.map(x => x.dispatchId).filter(Boolean),
          dispatches: results,
          policy,
          groupId,
          groupName,
          results
        };
      }

      const attempts = explicitAccountId
        ? (allowNamedFailover ? ordered : ordered.slice(0, 1))
        : (autoFailover ? ordered : ordered.slice(0, 1));
      const initialLeaderAid = resolveDispatchLeaderId(attempts[0] || '');
      const entry = {
        dispatchId,
        revisionId: taskId || dispatchId,
        taskId,
        title,
        groupId,
        groupName,
        batchKey,
        expectedCount,
        fromAgent: rawFromAgent,
        leaderAccountId: initialLeaderAid,
        policy,
        mode: useFastSubmit ? 'async_task' : 'sync_chat',
        targetAccountId: attempts[0] || '',
        targetLabel: labelOf(attempts[0] || ''),
        failoverFrom: '',
        status: 'running',
        receiptStatus: requireReceipt ? 'pending' : 'not_required',
        receipt: null,
        replySummary: '',
        replyText: '',
        fileUrls: normalizedFileUrls,
        error: '',
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      dispatchLog.unshift(entry);
      if (dispatchLog.length > 50) dispatchLog = dispatchLog.slice(0, 50);
      saveSoon();
      notify('bam.workbench.changed', { reason: 'dispatch_group', dispatchId, accountId: entry.targetAccountId });

      let failoverFrom = '';
      let lastErr = null;
      for (let i = 0; i < attempts.length; i++) {
        const aid = attempts[i];
        const leaderAid = resolveDispatchLeaderId(aid);
        entry.targetAccountId = aid;
        entry.targetLabel = labelOf(aid);
        entry.leaderAccountId = leaderAid;
        entry.failoverFrom = failoverFrom;
        entry.updatedAt = Date.now();
        if (realtimeBus && typeof realtimeBus.registerDispatch === 'function') {
          realtimeBus.registerDispatch({
            dispatchId,
            revisionId: taskId || dispatchId,
            taskId,
            title,
            batchKey,
            expectedCount,
            fromAgent: rawFromAgent,
            fromAccountId,
            leaderAccountId: leaderAid,
            targetAccountId: aid,
            targetLabel: entry.targetLabel,
            mode: 'async_task',
            status: 'running',
            receiptStatus: entry.receiptStatus
          });
        }
        try {
          const pText = await makePrompt(aid);
          const cleanDisplay = [isCrossGroup ? `【跨组协同派单 · 来自 ${fromLabel || fromAccountId}（${fromGroupName || '发起组'}）】` : '', title ? `【${title}】` : '', payload].filter(Boolean).join('\n');
          const onBgComplete = makeBgCompletionHandler(entry, dispatchId);
          const sendPromise = sendToAccount(aid, pText, [], {
            groupId,
            displayText: cleanDisplay,
            submitOnly: useFastSubmit,
            onComplete: onBgComplete
          });

          let sendRes = null;
          let timedOutFastSubmit = false;
          if (useFastSubmit) {
            let raceTimer = null;
            const raceOutcome = await new Promise(resolve => {
              raceTimer = setTimeout(() => resolve({ timedOut: true }), fastSubmitRaceMs);
              if (raceTimer && typeof raceTimer.unref === 'function') raceTimer.unref();
              sendPromise.then(
                val => { clearTimeout(raceTimer); resolve({ ok: true, val }); },
                err => { clearTimeout(raceTimer); resolve({ ok: false, err }); }
              );
            });
            if (raceOutcome.timedOut) {
              timedOutFastSubmit = true;
              sendPromise.then(
                val => {
                  if (val && val.submitted !== true && typeof val.text === 'string') {
                    onBgComplete(val);
                  }
                },
                err => {
                  onBgComplete({ status: 'error', error: String(err?.message || err || '派单投递失败') });
                }
              );
            } else if (!raceOutcome.ok) {
              throw raceOutcome.err;
            } else {
              sendRes = raceOutcome.val;
            }
          } else {
            sendRes = await sendPromise;
          }

          if (timedOutFastSubmit || sendRes?.submitted === true) {
            entry.status = 'running';
            entry.error = '';
            entry.updatedAt = Date.now();
            saveSoon();
            notify('bam.workbench.changed', { reason: 'dispatch_group', dispatchId, accountId: aid });
            return {
              ok: true,
              ...(callerSelf ? { _self: callerSelf } : {}),
              dispatchId,
              ...(batchKey ? { batchKey, expectedCount } : {}),
              status: 'running',
              submitted: !timedOutFastSubmit,
              ...(timedOutFastSubmit ? { pendingSubmit: true } : {}),
              async: true,
              policy,
              groupId,
              groupName,
              targetAccountId: aid,
              targetLabel: entry.targetLabel,
              failoverFrom,
              receiptStatus: entry.receiptStatus,
              jobId: sendRes?.jobId || ''
            };
          }

          const replyText = String(sendRes?.text || '').trim();
          const parsed = extractBamReceiptFromText(replyText);
          if (parsed) {
            await reportRevisionResult({
              ...parsed,
              dispatchId,
              revisionId: parsed.revisionId || taskId || dispatchId,
              executor: parsed.executor || entry.targetLabel,
              executorAccountId: aid,
              replyText
            }).catch(() => {});
          } else {
            entry.status = 'replied';
            entry.receiptStatus = requireReceipt ? 'text_only' : 'not_required';
            entry.replyText = replyText;
            entry.replySummary = replyText.replace(/\s+/g, ' ').slice(0, 200);
            entry.error = '';
            entry.updatedAt = Date.now();
            saveSoon();
            notify('bam.workbench.changed', { reason: 'dispatch_group', dispatchId, accountId: aid });
          }
          return {
            ok: true,
            ...(callerSelf ? { _self: callerSelf } : {}),
            dispatchId,
            ...(batchKey ? { batchKey, expectedCount } : {}),
            status: entry.status,
            policy,
            groupId,
            groupName,
            targetAccountId: aid,
            targetLabel: entry.targetLabel,
            failoverFrom,
            receiptStatus: entry.receiptStatus,
            text: replyText
          };
        } catch (err) {
          lastErr = err;
          if (!failoverFrom) failoverFrom = aid;
        }
      }
      entry.failoverFrom = failoverFrom;
      entry.status = 'failed';
      entry.error = String(lastErr?.message || lastErr || '派单失败');
      entry.updatedAt = Date.now();
      saveSoon();
      notify('bam.workbench.changed', { reason: 'dispatch_group_failed', dispatchId, accountId: entry.targetAccountId });
      throw Error(entry.error);
    }

    async function talkToAgent(params = {}) {
      await ensureLoaded();
      const { accounts } = await getContainerCatalog();
      let callerInfo = resolveCallerIdentity(params, accounts);
      if (!callerInfo) {
        const inferredCid = await inferActiveMuseCallerId(accounts);
        if (inferredCid) callerInfo = resolveCallerIdentity({ callerAccountId: inferredCid }, accounts);
      }
      const callerSelf = callerInfo ? {
        accountId: callerInfo.accountId,
        label: callerInfo.label,
        role: callerInfo.role,
        groupId: callerInfo.groupId,
        groupName: callerInfo.groupName
      } : null;
      const isStrictTeam = Boolean(params?.remote || params?.mcpMode || params?.isMcpStrict || params?.teamOnly || params?.teamMembersOnly);
      if (isStrictTeam) {
        const rawTargetCheck = String(params.target || params.targetAccountId || params.to || '').trim();
        if (rawTargetCheck) {
          const teamIds = getConfiguredTeamMemberIds();
          const cleanedCheck = cleanTargetRef(rawTargetCheck);
          const nkCheck = normKey(cleanedCheck);
          let resolvedTargetId = '';
          if (['组长', '总控组长', '小组长', '主组长', 'leader', 'teamleader', 'mainleader'].includes(nkCheck)) {
            resolvedTargetId = resolveGroupLeader({ accountId: callerInfo?.accountId || '' });
          } else {
            resolvedTargetId = resolveScopedTargetAccountId(rawTargetCheck, accounts, cfg, { preferAccountId: callerInfo?.accountId || '' });
          }
          if (!resolvedTargetId || !teamIds.has(resolvedTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'target_not_in_team',
              error: `安全拦截：仅允许与已配置团队工作组成员对话，拒绝目标「${rawTargetCheck}」`
            };
          }
        }
      }
      const sanitizeStrictTalkResult = res => {
        if (!isStrictTeam || !res || typeof res !== 'object') return res;
        const isRawCid = v => /^firefox-container-/i.test(String(v || '').trim());
        const out = { ...res };
        const tLabel = (out.targetLabel && !isRawCid(out.targetLabel)) ? out.targetLabel : '成员';
        const fLabel = (out.fromLabel && !isRawCid(out.fromLabel)) ? out.fromLabel : '发起成员';
        if (isRawCid(out.targetAccountId)) out.targetAccountId = tLabel;
        if (isRawCid(out.to)) out.to = tLabel;
        if (isRawCid(out.from)) out.from = fLabel;
        if (out._self && typeof out._self === 'object' && isRawCid(out._self.accountId)) {
          out._self = { ...out._self, accountId: out._self.label || fLabel };
        }
        return out;
      };
      if (realtimeBus && typeof realtimeBus.talkToAgent === 'function') {
        const busRes = await realtimeBus.talkToAgent({
          ...params,
          ...(callerInfo && !params.fromAccountId ? { fromAccountId: callerInfo.accountId } : {})
        });
        const withSelf = (callerSelf && busRes && typeof busRes === 'object' && !busRes._self)
          ? { ...busRes, _self: callerSelf }
          : busRes;
        return sanitizeStrictTalkResult(withSelf);
      }
      // Graceful fallback when BAMMuseRealtimeBus is not loaded
      const startAt = Date.now();
      const rawTarget = String(params.target || params.targetAccountId || params.to || '').trim();
      const rawFrom = String(params.fromAgent || params.from || params.callerAgent || '').trim();
      const message = String(params.message ?? params.payload ?? params.text ?? '').trim();
      const rawMode = String(params.mode || 'sync_chat').trim().toLowerCase();
      const mode = (rawMode === 'async_task' || rawMode === 'async') ? 'async_task' : 'sync_chat';
      const rawFiles = Array.isArray(params.fileUrls) ? params.fileUrls : (Array.isArray(params.files) ? params.files : []);
      const fileUrls = rawFiles.map(f => (typeof f === 'string' ? f.trim() : String(f?.downloadUrl || f?.url || '').trim())).filter(Boolean);
      if (!rawTarget) return { ok: false, ...(callerSelf ? { _self: callerSelf } : {}), code: 'missing_target', error: '缺少对话目标 target', elapsedMs: Date.now() - startAt };
      if (!message && !fileUrls.length) return { ok: false, ...(callerSelf ? { _self: callerSelf } : {}), code: 'missing_message', error: '消息内容 message 不能为空', elapsedMs: Date.now() - startAt };

      const acctById = new Map(accounts.map(a => [a.id, a]));
      const fromAccountId = callerInfo ? callerInfo.accountId : '';
      const fromLabel = callerInfo ? callerInfo.label : (rawFrom || '团队成员');
      const cleanedTarget = cleanTargetRef(rawTarget);
      const nkTarget = normKey(cleanedTarget);
      let targetAccountId = '';
      if (['组长', '总控组长', '小组长', '主组长', 'leader', 'teamleader', 'mainleader'].includes(nkTarget)) {
        targetAccountId = resolveGroupLeader({ accountId: fromAccountId });
      } else {
        targetAccountId = resolveScopedTargetAccountId(rawTarget, accounts, cfg, { preferAccountId: fromAccountId });
      }
      if (!targetAccountId) {
        return { ok: false, code: 'target_not_found', error: `未找到目标容器「${rawTarget}」`, from: fromLabel, to: rawTarget, elapsedMs: Date.now() - startAt };
      }
      const targetLabel = resolveAccountRole(targetAccountId).alias || acctById.get(targetAccountId)?.label || acctById.get(targetAccountId)?.name || targetAccountId;
      if (fromAccountId && fromAccountId === targetAccountId) {
        return { ok: false, code: 'self_talk_forbidden', error: `不可向自身容器「${targetLabel}」发起实时对话`, from: fromLabel, to: targetLabel, targetAccountId, targetLabel, elapsedMs: Date.now() - startAt };
      }

      const parts = [`【实时对话 · 来自 ${fromLabel}${params.dispatchId ? ` #${params.dispatchId}` : ''}】`];
      if (message) parts.push(message);
      if (fileUrls.length) parts.push('附件直链（直接读取）：\n' + fileUrls.map(u => `- ${u}`).join('\n'));
      const wirePrompt = parts.join('\n');
      const timeoutMs = Math.max(5000, Math.min(600000, Number(params.timeoutMs) || 45000));
      const res = await sendToAccount(targetAccountId, wirePrompt, [], {
        displayText: message || wirePrompt,
        submitOnly: mode === 'async_task',
        timeoutMs
      });
      if (mode === 'async_task') {
        const did = String(params.dispatchId || '').trim() || uid('dp');
        return sanitizeStrictTalkResult({ ok: true, ...(callerSelf ? { _self: callerSelf } : {}), dispatchId: did, from: fromLabel, to: targetLabel, targetAccountId, targetLabel, status: 'running', submitted: res?.submitted !== false, elapsedMs: Date.now() - startAt });
      }
      const replyText = String(res?.text || '').trim();
      return sanitizeStrictTalkResult({
        ok: true,
        ...(callerSelf ? { _self: callerSelf } : {}),
        from: fromLabel,
        to: targetLabel,
        targetAccountId,
        targetLabel,
        replyText,
        receipt: extractBamReceiptFromText(replyText),
        elapsedMs: Date.now() - startAt
      });
    }

    async function getDispatchStatus(params = {}) {
      await ensureLoaded();
      const did = String(params.dispatchId || '').trim();
      const batch = String(params.batch || '').trim();
      const limit = Math.max(1, Math.min(50, Number(params.limit) || 20));
      let list = [...dispatchLog];
      if (did) list = list.filter(x => x.dispatchId === did || x.taskId === did);
      if (batch) list = list.filter(x => String(x.title || '').includes(batch) || String(x.taskId || '').includes(batch));
      return { ok: true, dispatches: list.slice(0, limit), total: list.length };
    }

    async function sendToReview(params = {}) {
      await ensureLoaded();
      const batch = String(params.batch || params.batchId || '默认批次').trim();
      const slot = String(params.slot || params.slotKey || params.consoleTaskId || '01').trim();
      const stageType = params.stageType === 'raw' ? 'raw' : 'final';
      const compositeKey = `${batch}::${slot}::${stageType}`;
      const localPath = String(params.localPath || '').trim();
      const cloudVideoUrl = String(params.cloudVideoUrl || params.videoUrl || params.url || '').trim();
      if (!localPath && !cloudVideoUrl) {
        throw Error('送审至少需要 localPath 或 cloudVideoUrl');
      }
      const rawOriginAccountId = String(params.originAccountId || '').trim();
      let resolvedOriginAccountId = rawOriginAccountId;
      if (rawOriginAccountId) {
        const { accounts } = await getContainerCatalog();
        resolvedOriginAccountId = resolveTargetAccountId(rawOriginAccountId, accounts, cfg) || rawOriginAccountId;
      }
      const entry = {
        id: String(params.id || uid('rv')),
        batchId: batch,
        slotKey: slot,
        stageType,
        compositeKey,
        consoleTaskId: String(params.consoleTaskId || '').trim(),
        localPath,
        cloudVideoUrl,
        videoUrl: cloudVideoUrl,
        platform: String(params.platform || '').trim(),
        originAccountId: resolvedOriginAccountId,
        title: String(params.title || slot).trim(),
        prompt: String(params.prompt || '').trim(),
        createdAt: Number(params.createdAt || Date.now())
      };
      const existingIdx = params.stackVersion === true
        ? -1
        : cloudVideos.findIndex(v => v && (
          v.compositeKey === compositeKey
          || (String(v.batchId || v.batch || '').trim() === batch
            && String(v.slotKey || v.slot || '').trim() === slot
            && (v.stageType === 'raw' ? 'raw' : 'final') === stageType)
        ));
      if (existingIdx >= 0) {
        cloudVideos[existingIdx] = { ...cloudVideos[existingIdx], ...entry, id: cloudVideos[existingIdx].id || entry.id };
      } else {
        cloudVideos.push(entry);
      }
      cloudCache.ts = 0;
      saveSoon();
      notify('bam.workbench.changed', { reason: 'send_to_review', slotId: compositeKey, stageType });
      return { ok: true, slotKey: compositeKey, stageType, video: existingIdx >= 0 ? cloudVideos[existingIdx] : entry };
    }

    async function cleanupReviewItems(params = {}) {
      await ensureLoaded();
      const mode = String(params.mode || '').trim().toLowerCase();
      if (!['approved', 'batch', 'slots', 'older_than', 'all'].includes(mode)) {
        return { ok: false, error: `无效的清理模式: ${mode || '空'}（可选: approved | batch | slots | older_than | all）` };
      }
      if (mode === 'all' && params.confirm !== true) {
        return { ok: false, error: '清空全部审片条目必须显式传入 confirm: true' };
      }

      const stageFilter = (params.stageType === 'raw' || params.stageType === 'final') ? params.stageType : '';
      const targetBatch = String(params.batch || '').trim();
      if (mode === 'batch' && !targetBatch) {
        return { ok: false, error: 'mode=batch 时必须传入 batch' };
      }
      const targetSlotSet = new Set((Array.isArray(params.slotIds) ? params.slotIds : []).map(x => String(x || '').trim()).filter(Boolean));
      const targetRevSet = new Set((Array.isArray(params.revisionIds) ? params.revisionIds : []).map(x => String(x || '').replace(/^#+/, '').trim()).filter(Boolean));
      const cutoffTs = mode === 'older_than'
        ? Date.now() - Math.max(0.001, Number(params.olderThanHours) || 72) * 3600 * 1000
        : 0;

      const stageOfSlotId = sid => (String(sid || '').endsWith('::raw') ? 'raw' : 'final');
      const slotOfVideo = v => {
        const st = v?.stageType === 'raw' ? 'raw' : 'final';
        return String(v?.compositeKey || `${String(v?.batchId || v?.batch || '默认批次').trim()}::${String(v?.slotKey || v?.slot || v?.id || '01').trim()}::${st}`);
      };
      const legacySlotOfVideo = v => `${String(v?.batchId || v?.batch || '默认批次').trim()}::${String(v?.slotKey || v?.slot || v?.id || '01').trim()}`;
      const matchSlotId = sid => {
        if (!sid) return false;
        if (stageFilter && stageOfSlotId(sid) !== stageFilter) return false;
        if (mode === 'all') return true;
        if (mode === 'approved') {
          if (fields[sid]?.stage === 'approved') return true;
          const parts = String(sid).split('::');
          if (parts.length === 3 && fields[`${parts[0]}::${parts[1]}`]?.stage === 'approved') return true;
          return false;
        }
        if (mode === 'batch') return sid.startsWith(`${targetBatch}::`);
        if (mode === 'slots') {
          if (targetSlotSet.has(sid)) return true;
          const parts = String(sid).split('::');
          if (parts.length === 3 && targetSlotSet.has(`${parts[0]}::${parts[1]}`)) return true;
          return false;
        }
        return false;
      };

      let deletedVideos = 0;
      let deletedRevisions = 0;
      let deletedComments = 0;

      if (mode === 'all' && !stageFilter) {
        deletedVideos = cloudVideos.length;
        cloudVideos = [];
        cloudCache = { ts: 0, list: [] };
        for (const list of Object.values(comments)) {
          if (Array.isArray(list)) deletedComments += list.length;
        }
        comments = {};
        fields = {};
        deletedRevisions = revisionQueue.length;
        revisionQueue = [];
        revisionPayloads.clear();
      } else {
        const shouldDropVideo = v => {
          if (!v || typeof v !== 'object') return false;
          const vStage = v.stageType === 'raw' ? 'raw' : 'final';
          if (stageFilter && vStage !== stageFilter) return false;
          const sid = slotOfVideo(v);
          const legSid = legacySlotOfVideo(v);
          if (mode === 'older_than') return Number(v.createdAt || 0) < cutoffTs;
          if (mode === 'batch') return String(v.batchId || v.batch || '').trim() === targetBatch || sid.startsWith(`${targetBatch}::`);
          return matchSlotId(sid) || (vStage === 'final' && matchSlotId(legSid));
        };
        const nextVideos = [];
        for (const v of cloudVideos) {
          if (shouldDropVideo(v)) deletedVideos += 1;
          else nextVideos.push(v);
        }
        cloudVideos = nextVideos;
        if (Array.isArray(cloudCache.list) && cloudCache.list.length) {
          cloudCache.list = cloudCache.list.filter(v => !shouldDropVideo(v));
        }

        const allSlotKeys = new Set([...Object.keys(comments), ...Object.keys(fields)]);
        for (const sid of allSlotKeys) {
          let dropSlot = matchSlotId(sid);
          if (mode === 'older_than') {
            const list = Array.isArray(comments[sid]) ? comments[sid] : [];
            const kept = list.filter(c => Number(c?.createdAt || 0) >= cutoffTs);
            deletedComments += (list.length - kept.length);
            if (kept.length) comments[sid] = kept;
            else delete comments[sid];
            if (!kept.length && !cloudVideos.some(v => slotOfVideo(v) === sid)) {
              delete fields[sid];
            }
            continue;
          }
          if (dropSlot) {
            if (Array.isArray(comments[sid])) {
              deletedComments += comments[sid].length;
              delete comments[sid];
            }
            delete fields[sid];
          }
        }

        const nextQueue = [];
        for (const q of revisionQueue) {
          const qRev = String(q?.revisionId || '').replace(/^#+/, '').trim();
          const dropQ = (mode === 'older_than' && Number(q?.createdAt || 0) < cutoffTs)
            || (mode === 'batch' && String(q?.batch || '').trim() === targetBatch)
            || (targetRevSet.size > 0 && qRev && targetRevSet.has(qRev))
            || matchSlotId(q?.slotId);
          if (dropQ) {
            deletedRevisions += 1;
            if (q?.queueId) revisionPayloads.delete(q.queueId);
          } else {
            nextQueue.push(q);
          }
        }
        revisionQueue = nextQueue;
      }

      saveSoon();
      notify('bam.workbench.changed', { reason: 'review_cleanup', mode });

      if (params.skipCloudMirror !== true && !params.fromRemote) {
        void (async () => {
          try {
            const { workerUrl, token } = await resolveWorkerCredentials();
            if (!workerUrl || !fetchImpl) return;
            const headers = { 'Content-Type': 'application/json; charset=utf-8' };
            if (token) headers.Authorization = `Bearer ${token}`;
            await fetchImpl(`${workerUrl}/api/v1/review/cleanup`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                mode,
                batch: params.batch,
                slotIds: params.slotIds,
                revisionIds: params.revisionIds,
                olderThanHours: params.olderThanHours,
                confirm: params.confirm === true,
                skipLocal: true
              })
            });
          } catch (e) {
            log('warn', '同步清理火云审片条目失败: ' + (e?.message || e));
          }
        })();
      }

      return {
        ok: true,
        mode,
        deletedVideos,
        deletedRevisions,
        deletedComments
      };
    }

    async function handleDockNativeTab() {
      return { ok: true, nativeSplitActive: false };
    }

    async function handleUndockNativeTab() {
      return { ok: true, nativeSplitActive: false };
    }

    async function dispatch(msg) {
      await ensureLoaded();
      const op = msg?.op;
      if (op === 'state') {
        const [accounts, batches, tokenStatus, groupRes] = await Promise.all([
          getAccounts(),
          buildBatches(Boolean(msg.force)),
          museKnock ? museKnock.getPublicStatus() : Promise.resolve({}),
          listTeamGroups().catch(() => ({ groups: [] }))
        ]);
        const pub = museBridge && typeof museBridge.publicState === 'function' ? museBridge.publicState() : null;
        const cloudStatus = {
          configured: Boolean(pub?.configured || pub?.workerUrl || cfg.workerUrl),
          connected: Boolean(pub?.connected),
          workerUrl: String(pub?.workerUrl || cfg.workerUrl || '')
        };
        const scopedTokenStatus = getPublicScopedTokens();
        return {
          ok: true,
          config: cfg,
          accounts,
          sidebarGroups: groupRes?.groups || [],
          groupRules,
          batches,
          threads,
          tabState,
          comments,
          fields,
          alerts,
          cloudStatus,
          cloudSync: { ...cloudSyncState },
          tokenStatus,
          scopedTokens: scopedTokenStatus,
          scopedTokenStatus,
          revisionQueue,
          dispatchLog: dispatchLog.slice(0, 20),
          nativeSplitActive: false,
          dockedAccountId: ''
        };
      }
      if (op === 'invalidateCloudCache') { invalidateCloudCache(); return { ok: true }; }
      if (op === 'listTeamGroups') return await listTeamGroups(msg);
      if (op === 'getGroupRules') return await getGroupRules(msg);
      if (op === 'setGroupRules') return await setGroupRules(msg);
      if (op === 'saveWorkGroups') return await saveWorkGroups(msg.workGroups || msg.groups || []);
      if (op === 'importSidebarGroups') return await importSidebarGroups();
      if (op === 'revokeScopedToken') return await revokeScopedToken(msg);
      if (op === 'issueScopedToken') return await issueScopedToken(msg);
      if (op === 'issueGroupScopedTokens') return await issueGroupScopedTokens(msg);
      if (op === 'oneClickSetupAll') return await oneClickSetupAll();
      if (op === 'dispatchToGroup') return await dispatchToGroup(msg);
      if (op === 'talkToAgent') return await talkToAgent(msg);
      if (op === 'getDispatchStatus') return await getDispatchStatus(msg);
      if (op === 'reportRevisionResult') {
        const baseReceipt = (msg.receipt && typeof msg.receipt === 'object') ? { ...msg.receipt } : { ...msg };
        if (msg.reviewApiDisabled !== undefined && baseReceipt.reviewApiDisabled === undefined) {
          baseReceipt.reviewApiDisabled = Boolean(msg.reviewApiDisabled);
        }
        return await reportRevisionResult(baseReceipt);
      }
      if (op === 'markMcpCallStart') return { ok: true, token: realtimeBus ? realtimeBus.markMcpCallStart(msg.agentRef || msg.agent || '', msg) : '' };
      if (op === 'markMcpCallEnd') return { ok: true, released: realtimeBus ? realtimeBus.markMcpCallEnd(msg.agentRef || msg.agent || '', msg.token || '') : false };
      if (op === 'chatState') {
        const tokenStatus = museKnock ? await museKnock.getPublicStatus() : {};
        const scopedTokenStatus = getPublicScopedTokens();
        return { ok: true, config: cfg, threads, tabState, alerts, tokenStatus, scopedTokens: scopedTokenStatus, scopedTokenStatus, revisionQueue, dispatchLog: dispatchLog.slice(0, 20), nativeSplitActive: false, dockedAccountId: '' };
      }
      if (op === 'saveConfig') { cfg = normalizeConfig({ ...cfg, ...(msg.config || msg) }); syncWorkGroupsToGroupRules(cfg.workGroups, 'save_config'); protocolSent = {}; saveSoon(); notify('bam.workbench.changed', { reason: 'config' }); return { ok: true, config: cfg }; }
      if (op === 'bindBatchAccount') return { ok: true };
      if (op === 'autoBindTokens') {
        if (!museKnock) throw Error('MuseKnock 设备 Token 模块未初始化');
        const fromMsg = Array.isArray(msg.accountIds) ? msg.accountIds : (msg.accountId ? [msg.accountId] : []);
        const fromCfg = [
          cfg.leaderId,
          cfg.backupLeaderId,
          ...cfg.members.map(m => m.id),
          ...cfg.workGroups.flatMap(g => [g.leaderId, ...(g.memberIds || [])])
        ];
        let ids = (msg.onlyExplicit && fromMsg.length)
          ? [...new Set(fromMsg.map(x => String(x || '').trim()).filter(Boolean))]
          : [...new Set([...fromMsg, ...fromCfg].map(x => String(x || '').trim()).filter(Boolean))];
        if (!ids.length && museWeb?.listMuseContainers) {
          const mc = await museWeb.listMuseContainers().catch(() => null);
          ids = (mc?.accounts || []).map(a => a.id);
        }
        const accts = await getAccounts().catch(() => []);
        const labelsById = {};
        for (const a of accts) {
          if (a && a.id) labelsById[a.id] = a.label || a.name || a.id;
        }
        const out = await museKnock.autoBindAll(ids, labelsById);
        notify('bam.workbench.changed', { reason: 'token_bind' });
        return out;
      }
      if (op === 'stopGeneration') {
        const accountId = String(msg.accountId || '').trim();
        const out = museWeb?.stopAccountGeneration ? await museWeb.stopAccountGeneration(accountId) : { ok: false, stopped: false };
        if (accountId) {
          tabState[accountId] = { ...(tabState[accountId] || {}), generating: false, updatedAt: Date.now() };
          notify('bam.workbench.stream', { accountId, text: '', generating: false });
          notify('bam.workbench.changed', { reason: 'stop_generation', accountId });
          if (realtimeBus && typeof realtimeBus.notifyAccountIdle === 'function') {
            void Promise.resolve(realtimeBus.notifyAccountIdle(accountId)).catch(() => {});
          }
        }
        return out;
      }
      if (op === 'getChatImage') {
        const refId = String(msg.idbRef || '').trim();
        if (!refId || !refId.startsWith('wb_chat_img_')) return { ok: false, dataUrl: '' };
        const rec = await root.BAMFlowDB?.getImage?.(refId).catch(() => null);
        return { ok: Boolean(rec?.dataUrl), dataUrl: String(rec?.dataUrl || '') };
      }
      if (op === 'runAutoApprove') {
        const results = await runAutoApproveOnce(String(msg.accountId || '').trim());
        return { ok: true, results };
      }
      if (op === 'sendRevision') return await handleSendRevision(msg);
      if (op === 'retryRevision') return await handleRetryRevision(msg);
      if (op === 'dockNativeTab') return await handleDockNativeTab();
      if (op === 'undockNativeTab') return await handleUndockNativeTab();
      if (op === 'send') {
        const sendOpts = {};
        if (msg.skipIdentitySync === true) sendOpts.skipIdentitySync = true;
        if (msg.displayText) sendOpts.displayText = msg.displayText;
        return await sendToAccount(msg.accountId || resolveGroupLeader(), msg.text, Array.isArray(msg.images) ? msg.images : [], sendOpts);
      }
      if (op === 'clickOption') {
        const optText = String(msg.optionText || msg.text || '').trim();
        if (optText) return await sendToAccount(msg.accountId || resolveGroupLeader(), optText);
        return { ok: true };
      }
      if (op === 'jumpAndConnect') {
        await museWeb?.focusAccountTab?.(msg.accountId, msg.label || '');
        return { ok: true };
      }
      if (op === 'summarizeToLeader') {
        if (pendingGroup) return await flushPendingGroup(true);
        const lines = ['【组员汇报汇总】'];
        for (const m of await getRoster()) {
          const ai = (threads[m.id] || []).filter(x => x.role === 'ai');
          if (ai.length) lines.push(`- [${m.alias || m.label}]: ${ai[ai.length - 1].text.replace(/\s+/g, ' ').slice(0, 260)}`);
        }
        const targetLeader = resolveGroupLeader({ accountId: msg.accountId || '' });
        if (targetLeader && lines.length > 1) await sendToAccount(targetLeader, lines.join('\n'));
        return { ok: true, summary: lines.join('\n') };
      }
      if (op === 'addComment') {
        const slotId = String(msg.slotId || ''); if (!slotId) throw Error('缺少 slotId');
        if (!comments[slotId]) comments[slotId] = [];
        const timeSec = msg.timeSec == null ? null : Number(msg.timeSec);
        const frameCode = timeSec == null ? '' : String(msg.frameCode || msg.timecode || '');
        const c = {
          id: uid('cm'),
          timeSec,
          endSec: timeSec == null || msg.endSec == null ? null : Number(msg.endSec),
          frameCode,
          timecode: frameCode,
          text: String(msg.text || '').trim(),
          shapes: Array.isArray(msg.shapes) ? msg.shapes : [],
          legendLines: Array.isArray(msg.legendLines) ? msg.legendLines : [],
          previewDataUrl: String(msg.previewDataUrl || ''),
          resolved: false,
          createdAt: Date.now()
        };
        comments[slotId].push(c); saveSoon(); notify('bam.workbench.changed', { reason: 'comment_add', slotId });
        return { ok: true, comment: c };
      }
      if (op === 'toggleCommentResolved') {
        const c = (comments[msg.slotId] || []).find(x => x.id === msg.commentId); if (!c) throw Error('评论不存在');
        c.resolved = msg.resolved !== undefined ? Boolean(msg.resolved) : !c.resolved;
        if (c.resolved) c.aiStatus = 'confirmed';
        saveSoon(); notify('bam.workbench.changed', { reason: 'comment_toggle', slotId: msg.slotId });
        return { ok: true, comment: c };
      }
      if (op === 'confirmComment') {
        const c = (comments[msg.slotId] || []).find(x => x.id === msg.commentId); if (!c) throw Error('评论不存在');
        c.resolved = true;
        c.aiStatus = 'confirmed';
        c.confirmedAt = Date.now();
        saveSoon(); notify('bam.workbench.changed', { reason: 'comment_confirm', slotId: msg.slotId, commentId: c.id });
        return { ok: true, comment: c };
      }
      if (op === 'reopenComment') {
        const c = (comments[msg.slotId] || []).find(x => x.id === msg.commentId); if (!c) throw Error('评论不存在');
        c.round = (Number(c.round) || 1) + 1;
        c.resolved = false;
        c.aiStatus = 'pending';
        const extra = String(msg.extraNote || '').trim();
        if (extra) {
          c.text = c.text ? `${c.text}\n[第${c.round}轮补充] ${extra}` : extra;
        }
        c.reopenedAt = Date.now();
        saveSoon(); notify('bam.workbench.changed', { reason: 'comment_reopen', slotId: msg.slotId, commentId: c.id, round: c.round });
        return { ok: true, comment: c };
      }
      if (op === 'deleteComment') {
        if (comments[msg.slotId]) comments[msg.slotId] = comments[msg.slotId].filter(x => x.id !== msg.commentId);
        saveSoon(); notify('bam.workbench.changed', { reason: 'comment_delete', slotId: msg.slotId });
        return { ok: true };
      }
      if (op === 'updateFields') {
        const slotId = String(msg.slotId || ''); if (!slotId) throw Error('缺少 slotId');
        fields[slotId] = { ...(fields[slotId] || { stage: 'review' }), ...(msg.fields || {}) };
        saveSoon(); notify('bam.workbench.changed', { reason: 'fields_update', slotId });
        return { ok: true, fields: fields[slotId] };
      }
      if (op === 'setReviewStage') {
        const ids = Array.isArray(msg.ids) ? msg.ids : (msg.slotId || msg.id ? [msg.slotId || msg.id] : []);
        for (const id of ids) fields[id] = { ...(fields[id] || {}), stage: msg.stage || 'approved' };
        saveSoon(); notify('bam.workbench.changed', { reason: 'review_stage' });
        return { ok: true };
      }
      if (op === 'cleanupReviewItems') return await cleanupReviewItems(msg);
      if (op === 'sendToReview') return await sendToReview(msg);
      if (op === 'registerReviewVideo') {
        const v = msg.video || msg;
        cloudVideos.push({ ...v, id: v.id || uid('rv'), createdAt: Number(v.createdAt || Date.now()) });
        cloudCache.ts = 0; saveSoon(); notify('bam.workbench.changed', { reason: 'video_register' });
        return { ok: true };
      }
      if (op === 'syncCloudVideos') { const batches = await buildBatches(true); notify('bam.workbench.changed', { reason: 'cloud_sync' }); return { ok: true, batches }; }
      if (op === 'focusTab') return await museWeb?.focusAccountTab?.(msg.accountId, msg.label || '');
      if (op === 'sleepTab') return await museWeb?.sleepAccountTab?.(msg.accountId);
      if (op === 'resetGroupSession') return await resetGroupSession(msg);
      if (op === 'clearThread') {
        let rotated = null;
        if (msg.accountId) {
          threads[msg.accountId] = [];
          lastTabBubbleSig.delete(msg.accountId);
          delete protocolSent[msg.accountId];
          rotated = await resetGroupSession({ accountId: msg.accountId, groupId: msg.groupId || '' });
          saveSoon();
          notify('bam.workbench.changed', { reason: 'clear_thread', accountId: msg.accountId });
        }
        return { ok: true, ...(rotated ? { sessionId: rotated.sessionId, groupId: rotated.groupId } : {}) };
      }
      if (op === 'setAutoApprove') { cfg.autoApprove = Boolean(msg.enabled); saveSoon(); notify('bam.workbench.changed', { reason: 'auto_approve' }); return { ok: true, autoApprove: cfg.autoApprove }; }
      if (op === 'dismissAlert') { alerts = alerts.filter(a => a.id !== msg.id); notify('bam.workbench.changed', { reason: 'alert_dismiss' }); return { ok: true }; }
      throw Error('未知审片台指令: ' + op);
    }

    function applyTabSnapshot(snap) {
      const id = String(snap?.accountId || '').trim();
      if (!id || inFlightSends.has(id)) return false;
      let changed = false;
      const prevSt = tabState[id] || {};
      const wasGenerating = Boolean(prevSt.generating);
      const nowGenerating = Boolean(snap.generating || snap.hasActiveToolCard || snap.hasPendingApprovalBtn);
      const nowNeedLogin = Boolean(snap.needLogin);
      const nowPageError = Boolean(snap.pageError);
      if (wasGenerating !== nowGenerating
        || Boolean(prevSt.needLogin) !== nowNeedLogin
        || Boolean(prevSt.pageError) !== nowPageError
        || (snap.url && prevSt.url !== snap.url)) {
        tabState[id] = {
          ...prevSt,
          generating: nowGenerating,
          needLogin: nowNeedLogin,
          pageError: nowPageError,
          url: snap.url || prevSt.url || '',
          updatedAt: Date.now()
        };
        changed = true;
      }
      if (!nowGenerating && realtimeBus && typeof realtimeBus.notifyAccountIdle === 'function') {
        void Promise.resolve(realtimeBus.notifyAccountIdle(id)).catch(() => {});
      }
      // Do not append partial mid-generation bubbles; wait until turn settles
      if (nowGenerating) return changed;
      const rawBubbles = Array.isArray(snap.bubbles) ? snap.bubbles : [];
      if (!rawBubbles.length) return changed;
      const bSig = JSON.stringify(rawBubbles);
      if (lastTabBubbleSig.get(id) === bSig) return changed;
      const isFirstScan = !lastTabBubbleSig.has(id);
      lastTabBubbleSig.set(id, bSig);

      const list = (threads[id] ||= []);
      // Self-heal any previously glued [user + ai] bubble when live DOM now reports them cleanly split
      for (let bi = 0; bi + 1 < rawBubbles.length; bi++) {
        const bU = rawBubbles[bi], bA = rawBubbles[bi + 1];
        if (bU?.role === 'user' && bA?.role === 'ai' && bU.text && bA.text) {
          const uNorm = normBubbleText(bU.text);
          const aNorm = normBubbleText(bA.text);
          const aHead = aNorm.slice(0, Math.min(36, aNorm.length));
          const gluedExact = normBubbleText(`${bU.text} ${bA.text}`);
          const hitIdx = list.findIndex(m => {
            if (!m || m.role !== 'user') return false;
            const mNorm = normBubbleText(m.text);
            if (mNorm === gluedExact) return true;
            return Boolean(uNorm && aHead.length >= 8 && mNorm.length > uNorm.length + 6 && mNorm.startsWith(uNorm) && mNorm.includes(aHead));
          });
          if (hitIdx >= 0) {
            list.splice(
              hitIdx,
              1,
              { id: list[hitIdx].id || uid('u'), role: 'user', text: String(bU.text).trim(), createdAt: list[hitIdx].createdAt || Date.now() },
              { id: uid('a'), role: 'ai', text: String(bA.text).trim(), createdAt: (list[hitIdx].createdAt || Date.now()) + 1 }
            );
            changed = true;
          }
        }
      }
      const allNorms = new Set();
      for (const m of list) {
        if (m?.text) allNorms.add(canonBubbleText(m.text));
        if (m?.wireText) allNorms.add(canonBubbleText(m.wireText));
      }
      let candidates = [];
      if (list.length === 0) {
        candidates = rawBubbles;
      } else if (isFirstScan) {
        // On initial attach to an already-populated thread, ONLY check if the very last turn was missed (e.g. post-timeout finish)
        candidates = rawBubbles.slice(-1);
      } else {
        let anchorIdx = -1;
        for (let i = 0; i < rawBubbles.length; i++) {
          if (allNorms.has(canonBubbleText(rawBubbles[i]?.text))) anchorIdx = i;
        }
        candidates = anchorIdx >= 0 ? rawBubbles.slice(anchorIdx + 1) : rawBubbles.slice(-1);
      }

      for (const b of candidates) {
        let role = b?.role === 'user' ? 'user' : 'ai';
        let txt = String(b?.text || '').trim();
        const userPref = /^(?:你|You|用户消息|用戶訊息)\s*[:：]\s*\n+/i.exec(txt);
        if (userPref) { role = 'user'; txt = txt.slice(userPref[0].length).trim(); }
        const norm = canonBubbleText(txt);
        if (!norm || allNorms.has(norm)) continue;
        if (role === 'user' && /^【(?:四维修改单|审片台修改)/.test(txt)) continue;
        list.push({ id: uid(role === 'user' ? 'u' : 'a'), role, text: txt, createdAt: Date.now() });
        allNorms.add(norm);
        changed = true;
      }
      if (list.length > 80) threads[id] = list.slice(-80);
      return changed;
    }

    const safeMuseTabSender = sender => {
      if (!sender || typeof sender !== 'object') return false;
      if (api?.runtime?.id && sender.id && sender.id !== api.runtime.id) return false;
      const tab = sender.tab;
      if (!tab || typeof tab.id !== 'number') return false;
      const url = String(sender.url || tab.url || '').trim();
      return /^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(url);
    };

    function handleMuseLiveEvent(msg, senderTab = null) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type && msg.type !== 'bam.museLive' && msg.type !== 'bam.museAutoApproveAlert') return;
      const boundCid = String(senderTab?.cookieStoreId || '').trim();
      const claimedCid = String(msg.accountId || '').trim();
      // SEC-GAP-04: Strictly bind to sender.tab.cookieStoreId to prevent cross-container spoofing
      if (senderTab) {
        if (!boundCid) return;
        if (claimedCid && claimedCid !== boundCid) return;
      }
      const accountId = boundCid || claimedCid;
      if (!accountId) return;
      if (msg.highRiskBlocked || msg.type === 'bam.museAutoApproveAlert') {
        alerts.push({
          id: uid('al'),
          accountId,
          reason: String(msg.reason || '高危操作已拦截'),
          snippet: String(msg.snippet || ''),
          createdAt: Date.now()
        });
        if (alerts.length > 20) alerts = alerts.slice(-20);
        notify('bam.workbench.changed', { reason: 'alert', accountId });
        if (msg.type === 'bam.museAutoApproveAlert') return;
      }
      const runApply = () => {
        const changed = applyTabSnapshot({ ...msg, accountId });
        if (changed) {
          saveSoon();
          notify('bam.workbench.changed', { reason: 'muse_live', accountId });
        }
        if (cfg.autoApprove && (msg.hasPendingApprovalBtn || msg.pendingApprove || msg.needApprove)) {
          void runAutoApproveOnce(accountId).catch(() => {});
        }
      };
      if (loaded) runApply();
      else void ensureLoaded().then(runApply).catch(() => {});
    }

    let syncTabsBusy = false;
    async function syncOpenTabsOnce() {
      if (syncTabsBusy || !museWeb?.syncOpenTabsSnapshot) return [];
      syncTabsBusy = true;
      try {
        await ensureLoaded();
        const snaps = await museWeb.syncOpenTabsSnapshot().catch(() => []);
        if (!Array.isArray(snaps) || !snaps.length) return [];
        let changed = false;
        for (const snap of snaps) {
          if (applyTabSnapshot(snap)) changed = true;
        }
        if (changed) {
          saveSoon();
          notify('bam.workbench.changed', { reason: 'open_tabs_sync' });
        }
        return snaps;
      } finally {
        syncTabsBusy = false;
      }
    }

    // Event-driven live tab sync via Port ('bam-muse-live') & runtime messages ('bam.museLive') — zero 5s polling
    if (api?.runtime?.onConnect?.addListener) {
      try {
        api.runtime.onConnect.addListener(port => {
          if (!port || port.name !== 'bam-muse-live') return;
          if (!safeMuseTabSender(port.sender)) {
            try { port.disconnect?.(); } catch (_) {}
            return;
          }
          const senderTab = port.sender.tab;
          const boundCid = String(senderTab?.cookieStoreId || '').trim();
          if (!boundCid) {
            try { port.disconnect?.(); } catch (_) {}
            return;
          }
          port.onMessage?.addListener?.(msg => {
            if (!msg || typeof msg !== 'object') return;
            const claimed = String(msg.accountId || '').trim();
            if (claimed && claimed !== boundCid) return;
            handleMuseLiveEvent({ ...msg, accountId: boundCid }, senderTab);
          });
          port.onDisconnect?.addListener?.(() => {
            if (boundCid && tabState[boundCid]?.generating && !inFlightSends.has(boundCid)) {
              tabState[boundCid] = { ...tabState[boundCid], generating: false, updatedAt: Date.now() };
              saveSoon();
              notify('bam.workbench.changed', { reason: 'muse_live_disconnect', accountId: boundCid });
              if (realtimeBus && typeof realtimeBus.notifyAccountIdle === 'function') {
                void Promise.resolve(realtimeBus.notifyAccountIdle(boundCid)).catch(() => {});
              }
            }
          });
        });
      } catch (_) {}
    }
    if (api?.runtime?.onMessage?.addListener) {
      try {
        api.runtime.onMessage.addListener((msg, sender) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'bam.museLive' || msg.type === 'bam.museAutoApproveAlert') {
            if (!safeMuseTabSender(sender)) return;
            handleMuseLiveEvent(msg, sender.tab);
          }
        });
      } catch (_) {}
    }
    if (museWeb?.syncOpenTabsSnapshot && typeof setTimeout === 'function') {
      const bootSync = setTimeout(() => { void syncOpenTabsOnce().catch(() => {}); }, 800);
      if (typeof bootSync?.unref === 'function') bootSync.unref();
    }

    return {
      dispatch,
      syncOpenTabsOnce,
      handleMuseLiveEvent,
      parseLeaderCommands,
      listTeamGroups,
      getGroupRules,
      setGroupRules,
      resolveLineageTarget,
      dispatchToGroup,
      talkToAgent,
      getDispatchStatus,
      reportRevisionResult,
      saveWorkGroups,
      importSidebarGroups,
      revokeScopedToken,
      issueScopedToken,
      issueGroupScopedTokens,
      resetGroupSession,
      getOrCreateGroupSessionId,
      oneClickSetupAll,
      resolveGroupLeader,
      resolveTargetAccountId: (rawRef, accounts = []) => resolveTargetAccountId(rawRef, accounts, cfg),
      findMatchingWorkGroup,
      invalidateCloudCache,
      realtimeBus,
      getRealtimeBus: () => realtimeBus,
      markMcpCallStart: (agentRef, opts) => (realtimeBus ? realtimeBus.markMcpCallStart(agentRef, opts) : ''),
      markMcpCallEnd: (agentRefOrToken, token) => (realtimeBus ? realtimeBus.markMcpCallEnd(agentRefOrToken, token) : false),
      isAccountBusyInMcp: accountId => (realtimeBus ? realtimeBus.isAccountBusyInMcp(accountId) : false),
      isAccountBusy: accountId => Boolean(tabState[accountId]?.generating || inFlightSends.has(accountId) || museWeb?.isAccountBusy?.(accountId) || realtimeBus?.isAccountBusy?.(accountId)),
      notifyAccountIdle: accountId => (realtimeBus && typeof realtimeBus.notifyAccountIdle === 'function'
        ? realtimeBus.notifyAccountIdle(accountId)
        : Promise.resolve({ ok: true, flushed: false, count: 0 }))
    };
  }

  root.BAMMuseTeam = {
    createMuseTeam,
    DEFAULT_LEADER_PROTOCOL,
    DEFAULT_MEMBER_PROTOCOL,
    extractDriveFolderId,
    normalizeWorkGroups,
    parseLeaderCommands,
    resolveTargetAccountId,
    K_GROUP_RULES,
    K_REV_QUEUE,
    K_DISPATCH_LOG,
    K_PROTOCOL_SENT,
    K_SCOPED_TOKENS,
    K_GROUP_SESSIONS
  };
})(typeof globalThis === 'object' ? globalThis : this);
