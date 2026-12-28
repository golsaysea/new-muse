/* 火狐多账户管理 · 原生 muse.ai 隔离 Shadow DOM 协作角标与真指针安全自动审批 */
(root => {
  'use strict';

  const HOST_ID = 'bam-muse-hud-host';
  const OVERLAY_VER = 4;
  const APPROVAL_LOCK_TTL_MS = 45000;
  const ZH_T2S = {
    開: '开', 傳: '传', 發: '发', 審: '审', 準: '准', 許: '许', 儲: '储', 連: '连', 結: '结', 檔: '档',
    刪: '删', 頻: '频', 額: '额', 達: '达', 週: '周', 復: '复', 複: '复', 後: '后', 會: '会', 請: '请',
    訊: '讯', 語: '语', 圖: '图', 視: '视', 給: '给', 們: '们', 這: '这', 個: '个', 與: '与', 點: '点',
    擊: '击', 載: '载', 無: '无', 誤: '误', 絕: '绝', 違: '违', 規: '规', 級: '级', 創: '创', 數: '数',
    備: '备', 製: '制', 轉: '转', 續: '续', 錄: '录', 過: '过', 時: '时', 間: '间', 號: '号', 兩: '两',
    項: '项', 終: '终', 總: '总', 調: '调', 毀: '毁', 註: '注', 銷: '销', 記: '记', 內: '内', 確: '确',
    認: '认', 執: '执', 權: '权', 設: '设', 選: '选', 單: '单', 頁: '页', 標: '标', 籤: '签', 鈕: '钮',
    顯: '显', 隱: '隐', 閉: '闭', 關: '关', 動: '动', 斷: '断', 錯: '错', 險: '险', 護: '护', 鎖: '锁',
    碼: '码', 帳: '帐', 戶: '户', 組: '组', 長: '长', 員: '员', 協: '协', 處: '处', 檢: '检', 測: '测',
    試: '试', 報: '报', 計: '计', 統: '统', 資: '资', 庫: '库', 讀: '读', 寫: '写', 編: '编', 輯: '辑',
    變: '变', 還: '还', 進: '进', 來: '来', 說: '说', 話: '话', 問: '问', 體: '体', 驗: '验', 實: '实',
    現: '现', 應: '应', 當: '当', 幫: '帮', 讓: '让', 運: '运', 網: '网', 絡: '络', 鏈: '链', 遠: '远',
    區: '区', 類: '类', 別: '别', 種: '种', 樣: '样', 態: '态', 狀: '状', 環: '环', 夾: '夹', 稱: '称',
    層: '层', 順: '顺', 欄: '栏', 對: '对', 頭: '头', 裡: '里', 邊: '边', 側: '侧', 徑: '径', 線: '线',
    併: '并', 壓: '压', 縮: '缩', 裝: '装', 帶: '带', 導: '导', 壞: '坏', 為: '为', 嗎: '吗', 麼: '么',
    於: '于', 將: '将', 從: '从', 僅: '仅', 機: '机', 條: '条', 覽: '览', 蓋: '盖'
  };
  function normZh(str) {
    return String(str == null ? '' : str).replace(/[^\x00-\x7f]/g, ch => ZH_T2S[ch] || ch);
  }
  const ALLOW_BTN_RE = /^(?:allow|allow\s+once|allow\s+always|always\s+allow|allow\s+for\s+this\s+chat|approve|允许|允许一次|始终允许|总是允许|批准|通过|同意)$/i;
  const APPROVAL_TAB_BTN_RE = /^(?:批准|审核|去审核|查看审核|查看批准|Approvals?|Review)$/i;
  const REVIEW_BANNER_CTX_RE = /(?:(?:[一二三四五六七八九十两\d]+\s*(?:项|个)|多项)?任务需要(?:审核|批准)|Muse\s*·\s*需要(?:审核|批准)|需要(?:审核|批准)|待(?:审核|批准)|\b(?:Approval\s+needed|Review\s+needed)\b|\b(?:\d+|one|two|three|four|five|several|multiple)\s+tasks?\s+need(?:s)?\s+(?:review|approval)\b)/i;
  const APPROVAL_HISTORY_RE = /(?:批准记录|审核记录|approval\s+history|review\s+history)/i;
  const DANGER_CTX_RE = /(删除|清空|移除|销毁|覆盖|格式化|注销|(?:^|[^a-zA-Z])(delete|remove|drop|clear|destroy|reset|overwrite|wipe|revoke|format)(?:$|[^a-zA-Z])|rm\s+-rf)/i;
  const DANGER_CAMEL_RE = /([a-z](?:Delete|Remove|Drop|Clear|Destroy|Reset|Overwrite|Wipe|Revoke|Format)|(?:^|[^a-zA-Z])(?:delete|remove|drop|clear|destroy|reset|overwrite|wipe|revoke|format)[A-Z])/;
  const TOOL_CONFIRM_CTX_RE = /(?:工具调用|调用工具|请求调用|请求使用|想要调用|授权调用|MCP\s*工具|tool\s*call|wants\s+to\s+(?:use|run|call|upload)|permission\s+to\s+(?:run|use|upload)|call\s+tool|Muse\s*存储|Muse\s*storage|(?:批准|审核)请求|(?:approval|review)\s+request|需要(?:你)?(?:审核|批准)|允许\s*Muse\s*上传|上传(?:这个|此)?文件|创建公开(?:下载)?(?:链接|连结)|上传到远程存储|远程存储|muse\.ai\/files\/|remote[\s-]*storage|upload[\s-]*file|upload\s+this\s+file|create\s+(?:a\s+)?public\s+link)/i;
  const EXEMPT_PATH_RE = /\/(?:settings|connectors|mcp|account|profile)(?:\/|$|\?|#)/i;
  const DECISION_IN_FLIGHT_RE = /Decision\s+already\s+in\s+flight/i;
  const CLOSE_PANEL_LABEL_RE = /^(?:关闭面板|關閉面板|close\s+panel)$/i;
  const DRAWER_CHROME_TEXT_RE = /(?:Muse\s*·\s*需要(?:审核|批准)|批准记录|审核记录|approval\s+history|review\s+history|(?:已连接|connected)[\s\S]{0,120}(?:今天|昨天|today|yesterday|需要审核|需要批准|approval\s+needed|review\s+needed))/i;
  const DRAWER_ATTR_RE = /(?:drawer|side[-_]?panel|right[-_]?panel|sidebar|approval[-_]?panel|review[-_]?panel)/i;

  const clickedButtons = new WeakSet();
  const blockedButtons = new WeakMap();
  const approvalTabClickTimes = new WeakMap();
  const approvalLocksByDoc = (root.__bamOverlayApprovalLocks instanceof WeakMap)
    ? root.__bamOverlayApprovalLocks
    : (root.__bamOverlayApprovalLocks = new WeakMap());
  const observerCtrls = (root.__bamOverlayObservers instanceof WeakMap)
    ? root.__bamOverlayObservers
    : (root.__bamOverlayObservers = new WeakMap());
  let lastDangerAlert = null;

  function extractApprovalFingerprint(ctxNorm) {
    const s = normZh(ctxNorm || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const mMedia = /media-generation-[a-z0-9._-]+\.mp4/i.exec(s);
    if (mMedia) return mMedia[0].toLowerCase();
    const mFiles = /files\/[^\s"'`<>()[\]{}]+/i.exec(s);
    if (mFiles) {
      const cleanFiles = mFiles[0].replace(/[.,;!?)+]+$/, '').toLowerCase();
      const innerMedia = /media-generation-[a-z0-9._-]+\.mp4/i.exec(cleanFiles);
      if (innerMedia) return innerMedia[0].toLowerCase();
      return cleanFiles;
    }
    const stripped = s
      .replace(/^(?:(?:approvals?|reviews?)\b|muse\s*·\s*需要(?:审核|批准)|需要(?:审核|批准)|待(?:审核|批准))[\s:：·-]*/i, '')
      .replace(/(?:\s+(?:allow(?:\s+once|\s+always|\s+for\s+this\s+chat)?|always\s+allow|allowing\.{0,3}|approve|approving\.{0,3}|deny|reject|cancel|submitting\.{0,3}|允许(?:一次)?|始终允许|总是允许|批准|通过|同意|拒绝|取消|处理中\.{0,3}|提交中\.{0,3}))+\s*$/i, '')
      .trim()
      .toLowerCase();
    return (stripped || s.toLowerCase()).slice(0, 140);
  }

  function getApprovalLockMap(doc) {
    if (!doc || (typeof doc !== 'object' && typeof doc !== 'function')) return null;
    let map = approvalLocksByDoc.get(doc);
    if (!map) {
      map = new Map();
      approvalLocksByDoc.set(doc, map);
    }
    return map;
  }

  function readSharedWindowLockTs(doc, win, fp) {
    try {
      const checkHolder = holder => {
        if (!holder) return 0;
        const shared = holder.__bamApprovalLockMap;
        if (!shared) return 0;
        if (typeof shared.get === 'function') return Number(shared.get(fp) || 0);
        if (typeof shared === 'object') return Number(shared[fp] || 0);
        return 0;
      };
      const docTs = checkHolder(doc);
      if (docTs > 0) return docTs;
      if (win && win.document === doc) {
        const w = (win.wrappedJSObject && typeof win.wrappedJSObject === 'object') ? win.wrappedJSObject : win;
        return Math.max(checkHolder(win), checkHolder(w));
      }
    } catch (_) {}
    return 0;
  }

  function isApprovalFingerprintLocked(doc, fp, win, now = Date.now()) {
    if (!doc || !fp) return false;
    const map = getApprovalLockMap(doc);
    if (map) {
      const ts = map.get(fp);
      if (typeof ts === 'number') {
        if (now - ts < APPROVAL_LOCK_TTL_MS) return true;
        map.delete(fp);
      }
    }
    const sharedTs = readSharedWindowLockTs(doc, win, fp);
    return sharedTs > 0 && (now - sharedTs < APPROVAL_LOCK_TTL_MS);
  }

  function recordApprovalFingerprintLock(doc, fp, win, now = Date.now()) {
    if (!doc || !fp) return;
    const map = getApprovalLockMap(doc);
    if (map) {
      for (const [k, v] of map.entries()) {
        if (now - v >= APPROVAL_LOCK_TTL_MS) map.delete(k);
      }
      map.set(fp, now);
    }
    try {
      const writeExisting = holder => {
        if (!holder || !holder.__bamApprovalLockMap) return;
        const shared = holder.__bamApprovalLockMap;
        if (typeof shared.set === 'function') shared.set(fp, now);
        else if (typeof shared === 'object') shared[fp] = now;
      };
      writeExisting(doc);
      if (win && win.document === doc) {
        writeExisting(win);
        const w = (win.wrappedJSObject && typeof win.wrappedJSObject === 'object') ? win.wrappedJSObject : null;
        if (w && w !== win) writeExisting(w);
      }
    } catch (_) {}
  }

  function matchDangerKeyword(text) {
    const s = normZh(text || '');
    if (!s) return '';
    const m1 = DANGER_CTX_RE.exec(s);
    if (m1) return String(m1[2] || m1[1] || m1[0]).trim();
    const m2 = DANGER_CAMEL_RE.exec(s);
    if (m2) return String(m2[1] || m2[0]).trim();
    return '';
  }

  function isDangerText(text) {
    return Boolean(matchDangerKeyword(text));
  }

  const HUD_CSS = [
    ':host { all: initial; position: fixed; right: 16px; bottom: 76px; z-index: 2147483646; pointer-events: none; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }',
    '.bam-hud-wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; pointer-events: none; }',
    '.bam-hud-pill { display: inline-flex; align-items: center; gap: 8px; padding: 5px 10px; border-radius: 999px; background: rgba(17, 24, 39, 0.88); color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.28); box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28); backdrop-filter: blur(8px); font-size: 12px; line-height: 1.2; pointer-events: auto; user-select: none; }',
    '.bam-hud-dot { width: 7px; height: 7px; border-radius: 50%; background: #10b981; flex: none; }',
    '.bam-hud-dot.is-leader { background: #f59e0b; }',
    '.bam-hud-role { font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; }',
    '.bam-hud-btn { appearance: none; border: 1px solid rgba(56, 189, 248, 0.45); background: rgba(14, 116, 144, 0.35); color: #e0f2fe; border-radius: 999px; padding: 2px 8px; font-size: 11px; font-weight: 500; cursor: pointer; white-space: nowrap; transition: background 0.15s ease; }',
    '.bam-hud-btn:hover { background: rgba(14, 116, 144, 0.65); }',
    '.bam-hud-btn:disabled { opacity: 0.6; cursor: default; }',
    '.bam-hud-status { max-width: 280px; padding: 5px 10px; border-radius: 8px; background: rgba(15, 23, 42, 0.92); color: #bae6fd; border: 1px solid rgba(56, 189, 248, 0.35); font-size: 11px; line-height: 1.35; pointer-events: auto; }',
    '.bam-hud-alert { max-width: 310px; padding: 7px 10px; border-radius: 10px; background: rgba(127, 29, 29, 0.95); color: #fee2e2; border: 1px solid rgba(248, 113, 113, 0.65); box-shadow: 0 8px 22px rgba(127, 29, 29, 0.45); font-size: 11.5px; line-height: 1.4; pointer-events: auto; display: flex; align-items: flex-start; gap: 8px; }',
    '.bam-hud-alert-close { appearance: none; border: 0; background: transparent; color: #fecaca; font-size: 13px; cursor: pointer; padding: 0 2px; line-height: 1; }',
    '.hidden { display: none !important; }'
  ].join('\n');

  function dispatchRealPointerClick(btn, win = typeof window !== 'undefined' ? window : globalThis) {
    if (!btn) return [];
    const w = (win && typeof win.wrappedJSObject === 'object' && win.wrappedJSObject) ? win.wrappedJSObject : win;
    const rawBtn = btn.wrappedJSObject || btn;
    const rect = typeof btn.getBoundingClientRect === 'function'
      ? btn.getBoundingClientRect()
      : { left: 20, top: 20, width: 40, height: 24 };
    const cx = Math.round((rect.left || 0) + Math.max(4, (rect.width || 24) / 2));
    const cy = Math.round((rect.top || 0) + Math.max(4, (rect.height || 16) / 2));
    const toP = obj => (typeof cloneInto === 'function' && w !== win) ? cloneInto(obj, w) : obj;

    const downBase = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: cx,
      clientY: cy,
      screenX: cx,
      screenY: cy,
      button: 0,
      buttons: 1
    };
    const upBase = {
      ...downBase,
      buttons: 0
    };

    const fired = [];
    const emit = (type, isPointer, initObj) => {
      try {
        const Ctor = isPointer ? (w.PointerEvent || win.PointerEvent || w.MouseEvent || win.MouseEvent) : (w.MouseEvent || win.MouseEvent);
        if (typeof Ctor === 'function') {
          const payload = isPointer
            ? { ...initObj, pointerId: 1, pointerType: 'mouse', isPrimary: true }
            : initObj;
          rawBtn.dispatchEvent(new Ctor(type, toP(payload)));
          fired.push(type);
        }
      } catch (_) {}
    };

    emit('pointerdown', true, downBase);
    emit('mousedown', false, downBase);
    emit('pointerup', true, upBase);
    emit('mouseup', false, upBase);
    if (typeof rawBtn.click === 'function') {
      try {
        rawBtn.click();
        fired.push('click');
      } catch (_) {
        emit('click', false, upBase);
      }
    } else {
      emit('click', false, upBase);
    }
    return fired;
  }

  function ensureHudDom(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || !doc.documentElement) return null;
    let host = doc.getElementById(HOST_ID);
    if (host && !host.__bamHudRefs) {
      // Across extension hot-reload, the previous closed ShadowRoot cannot be re-attached; replace cleanly.
      try { host.remove(); } catch (_) {}
      host = null;
    }
    if (!host) {
      host = doc.createElement('div');
      host.id = HOST_ID;
      host.setAttribute('data-bam-hud', '1');
      // Attach strictly to document.documentElement — NEVER touch document.body or React root!
      doc.documentElement.appendChild(host);
    }
    if (!host.__bamHudRefs) {
      const shadow = host.attachShadow({ mode: 'closed' });
      const styleEl = doc.createElement('style');
      styleEl.textContent = HUD_CSS;

      const wrap = doc.createElement('div');
      wrap.className = 'bam-hud-wrap';

      const alertBox = doc.createElement('div');
      alertBox.className = 'bam-hud-alert hidden';
      const alertText = doc.createElement('span');
      const alertClose = doc.createElement('button');
      alertClose.type = 'button';
      alertClose.className = 'bam-hud-alert-close';
      alertClose.textContent = '✕';
      alertClose.addEventListener('click', () => {
        alertBox.classList.add('hidden');
      });
      alertBox.appendChild(alertText);
      alertBox.appendChild(alertClose);

      const statusBox = doc.createElement('div');
      statusBox.className = 'bam-hud-status hidden';

      const pill = doc.createElement('div');
      pill.className = 'bam-hud-pill';
      const dot = doc.createElement('span');
      dot.className = 'bam-hud-dot';
      const roleSpan = doc.createElement('span');
      roleSpan.className = 'bam-hud-role';
      roleSpan.textContent = 'Muse 协作容器';

      const bindBtn = doc.createElement('button');
      bindBtn.type = 'button';
      bindBtn.className = 'bam-hud-btn';
      bindBtn.textContent = '一键绑定火云 MCP';
      bindBtn.addEventListener('click', async () => {
        const rt = (typeof browser !== 'undefined' && browser?.runtime) ? browser.runtime : null;
        if (!rt || typeof rt.sendMessage !== 'function') return;
        bindBtn.disabled = true;
        bindBtn.textContent = '读取中…';
        try {
          const res = await rt.sendMessage({ type: 'bam.museHud', op: 'bindCloudMcp' });
          statusBox.classList.remove('hidden');
          if (res && res.ok) {
            statusBox.textContent = res.message || `已复制火云 MCP 配置（${res.keyMask || '已就绪'}），粘贴到连接器即可完成绑定`;
          } else {
            statusBox.textContent = (res && res.error) || '请先在控制台「设置 → 远程 AI 连接」配置火云网关';
          }
          setTimeout(() => { statusBox.classList.add('hidden'); }, 6500);
        } catch (err) {
          statusBox.classList.remove('hidden');
          statusBox.textContent = String(err?.message || '获取火云 MCP 配置失败');
          setTimeout(() => { statusBox.classList.add('hidden'); }, 5000);
        } finally {
          bindBtn.disabled = false;
          bindBtn.textContent = '一键绑定火云 MCP';
        }
      });

      pill.appendChild(dot);
      pill.appendChild(roleSpan);
      pill.appendChild(bindBtn);

      wrap.appendChild(alertBox);
      wrap.appendChild(statusBox);
      wrap.appendChild(pill);
      shadow.appendChild(styleEl);
      shadow.appendChild(wrap);

      host.__bamHudRefs = { shadow, dot, roleSpan, bindBtn, statusBox, alertBox, alertText, alertCount: 0 };
    }
    return { host, refs: host.__bamHudRefs };
  }

  function isExtensionDoc(doc, win = typeof window !== 'undefined' ? window : globalThis) {
    try {
      const proto = String(doc?.location?.protocol || win?.location?.protocol || '');
      return /^moz-extension:/i.test(proto);
    } catch (_) {
      return false;
    }
  }

  function isMusePageDoc(doc, win = typeof window !== 'undefined' ? window : globalThis) {
    try {
      const host = String(doc?.location?.hostname || win?.location?.hostname || '');
      return /(?:^|\.)muse\.ai$/i.test(host);
    } catch (_) {
      return false;
    }
  }

  function mountOrUpdateHud(meta = {}, doc = typeof document !== 'undefined' ? document : null) {
    const hud = ensureHudDom(doc);
    if (!hud) return { ok: false, mounted: false };
    const { host, refs } = hud;
    const isLeader = meta.role === 'leader' || /组长|組長/.test(String(meta.roleLabel || ''));
    const rolePrefix = meta.roleLabel
      || (meta.role === 'leader' ? '★ 组长' : (meta.role === 'backup' ? '副组长' : '成员'));
    const groupSuffix = meta.groupName ? ` · ${meta.groupName}` : '';
    const aliasPart = meta.alias ? ` ${meta.alias}` : '';
    const displayText = `${rolePrefix}${aliasPart}${groupSuffix}`.trim();

    refs.dot.classList.toggle('is-leader', isLeader);
    refs.roleSpan.textContent = displayText;
    host.setAttribute('data-bam-role', displayText);
    host.setAttribute('data-bam-group', String(meta.groupName || ''));
    if (meta.autoApprove !== false && meta.observe !== false && (isMusePageDoc(doc) || meta.observe === true)) {
      startAutoApproveObserver({ autoApprove: true, skipImmediateEval: true }, doc);
    }
    return {
      ok: true,
      mounted: true,
      hostId: HOST_ID,
      parentTag: host.parentElement ? host.parentElement.tagName : '',
      displayText
    };
  }

  function showHudDangerAlert(reason, snippet = '', doc = typeof document !== 'undefined' ? document : null) {
    const cleanReason = String(reason || '高危操作已拦截');
    const cleanSnippet = String(snippet || '').slice(0, 120);
    lastDangerAlert = { reason: cleanReason, snippet: cleanSnippet, ts: Date.now() };
    const hud = ensureHudDom(doc);
    if (!hud) return;
    const { host, refs } = hud;
    refs.alertCount += 1;
    host.setAttribute('data-bam-alerts', String(refs.alertCount));
    const detail = cleanSnippet ? `（${cleanSnippet.slice(0, 72)}）` : '';
    refs.alertText.textContent = `⛔ 高危操作已硬拦截：${cleanReason}${detail}`;
    refs.alertBox.classList.remove('hidden');
  }

  function isElementVisible(el, doc, win) {
    if (!el) return false;
    try {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.id === HOST_ID) return false;
        if (cur.hasAttribute?.('hidden') || cur.hasAttribute?.('inert') || cur.getAttribute?.('aria-hidden') === 'true') return false;
        if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.opacity === '0')) return false;
        if (win && typeof win.getComputedStyle === 'function') {
          const cs = win.getComputedStyle(cur);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) return false;
        }
        cur = cur.parentElement;
      }
      if (doc && !doc.hidden && typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect();
        if (r && (r.width > 0 || r.height > 0) && (r.width < 2 || r.height < 2)) return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function isButtonDisabledOrBusy(btn) {
    if (!btn) return false;
    if (btn.disabled === true || btn.hasAttribute?.('disabled')) return true;
    if (String(btn.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true') return true;
    if (String(btn.getAttribute?.('aria-busy') || '').toLowerCase() === 'true') return true;
    const card = btn.closest?.('[data-hatch-tool-card], [role="dialog"], [role="alertdialog"], [role="group"], article');
    if (card && String(card.getAttribute?.('aria-busy') || '').toLowerCase() === 'true') return true;
    return false;
  }

  function isButtonVisible(btn, doc, win) {
    if (!btn || isButtonDisabledOrBusy(btn)) return false;
    try {
      let cur = btn;
      while (cur && cur.nodeType === 1) {
        if (cur.id === HOST_ID) return false;
        if (cur.hasAttribute?.('hidden') || cur.hasAttribute?.('inert') || cur.getAttribute?.('aria-hidden') === 'true') return false;
        if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.opacity === '0')) return false;
        if (win && typeof win.getComputedStyle === 'function') {
          const cs = win.getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
        }
        cur = cur.parentElement;
      }
      if (doc && !doc.hidden && typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect();
        if ((r.width > 0 || r.height > 0) && (r.width < 10 || r.height < 10)) return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function hasDecisionInFlightToast(doc, win) {
    if (!doc || !doc.body) return false;
    try {
      const candidates = [];
      const seen = new Set();
      const pushCand = el => {
        if (!el || el.nodeType !== 1 || seen.has(el)) return;
        seen.add(el);
        candidates.push(el);
      };
      const queried = doc.querySelectorAll?.('[role="status"], [role="alert"], [data-sonner-toast], li, div, span, p') || [];
      for (const el of queried) pushCand(el);
      const stack = Array.isArray(doc.body.children) ? [...doc.body.children] : [];
      let walked = 0;
      while (stack.length > 0 && walked < 240) {
        const node = stack.pop();
        walked += 1;
        if (!node || node.nodeType !== 1 || node.id === HOST_ID) continue;
        pushCand(node);
        if (Array.isArray(node.children) && node.children.length) {
          for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
        }
      }
      const hasMatchingChild = el => {
        const kids = el.children || el.childNodes;
        if (!kids || !kids.length) return false;
        for (const ch of kids) {
          if (ch && ch.nodeType === 1) {
            const ct = String(ch.innerText || ch.textContent || '');
            if (ct && DECISION_IN_FLIGHT_RE.test(ct)) return true;
          }
        }
        return false;
      };
      let matchedAnyNode = false;
      for (const el of candidates) {
        if (el === doc.body || el === doc.documentElement) continue;
        if (el.id === HOST_ID || el.closest?.(`#${HOST_ID}, pre, code, textarea, [contenteditable="true"]`)) continue;
        const txt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || !DECISION_IN_FLIGHT_RE.test(txt)) continue;
        matchedAnyNode = true;
        if (hasMatchingChild(el)) continue;
        if (txt.length <= 320 && isElementVisible(el, doc, win)) {
          return true;
        }
      }
      if (!matchedAnyNode) {
        const bodyTxt = String(doc.body.innerText || doc.body.textContent || '');
        if (DECISION_IN_FLIGHT_RE.test(bodyTxt) && isElementVisible(doc.body, doc, win)) {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function getApprovalCardRoot(btn, doc) {
    if (!btn) return null;
    const sem = btn.closest?.('[data-hatch-tool-card], [role="dialog"], [role="alertdialog"], [role="group"], article');
    if (sem && sem !== doc?.body && sem !== doc?.documentElement) return sem;
    return btn.parentElement || btn;
  }

  function hasSiblingInFlightCard(doc, win, allButtons, candidateBtn, fp, composer) {
    if (!fp || !Array.isArray(allButtons) || !allButtons.length) return false;
    const candidateCard = getApprovalCardRoot(candidateBtn, doc);
    for (const other of allButtons) {
      if (!other || other === candidateBtn) continue;
      if (composer && composer.contains?.(other)) continue;
      if (other.closest?.(`nav, header, #${HOST_ID}`)) continue;
      if (!isApprovalAsideContainer(other)) continue;
      if (!isElementVisible(other, doc, win)) continue;
      if (!isButtonDisabledOrBusy(other)) continue;
      const otherCard = getApprovalCardRoot(other, doc);
      if (otherCard && candidateCard && (otherCard === candidateCard || otherCard.contains?.(candidateBtn) || candidateCard.contains?.(other))) {
        continue;
      }
      const otherCtx = collectCardContextText(other, doc);
      const otherCtxNorm = normZh(otherCtx);
      if (!otherCtxNorm || !TOOL_CONFIRM_CTX_RE.test(otherCtxNorm)) continue;
      const otherFp = extractApprovalFingerprint(otherCtxNorm);
      if (otherFp && otherFp === fp) {
        return true;
      }
    }
    return false;
  }

  function collectRightDrawerContainers(allButtons, doc, composer) {
    const containers = new Set();
    if (!Array.isArray(allButtons)) return containers;
    for (const b of allButtons) {
      const rawLabel = String(b?.getAttribute?.('aria-label') || b?.getAttribute?.('title') || '').trim();
      if (!rawLabel || !CLOSE_PANEL_LABEL_RE.test(rawLabel)) continue;
      let cur = b.parentElement;
      while (cur && cur.nodeType === 1) {
        if (cur === doc?.body || cur === doc?.documentElement || cur.tagName === 'MAIN') break;
        if (cur.parentElement === doc?.body && /^(?:root|app|__next)$/i.test(String(cur.id || ''))) break;
        if (composer && cur.contains?.(composer)) break;
        containers.add(cur);
        cur = cur.parentElement;
      }
    }
    return containers;
  }

  function isRightDrawerButton(btn, doc, win, composer, drawerContainers) {
    if (!btn) return false;
    try {
      let cur = btn;
      while (cur && cur.nodeType === 1) {
        if (cur === doc?.body || cur === doc?.documentElement || cur.tagName === 'MAIN') break;
        if (cur.parentElement === doc?.body && /^(?:root|app|__next)$/i.test(String(cur.id || ''))) break;
        if (composer && cur.contains?.(composer)) return false;
        if (cur.tagName === 'ASIDE') return true;
        const role = String(cur.getAttribute?.('role') || '').toLowerCase();
        if (role === 'complementary') return true;
        if (drawerContainers && drawerContainers.has(cur)) return true;
        const attrSig = [
          cur.id,
          typeof cur.className === 'string' ? cur.className : '',
          cur.getAttribute?.('data-testid'),
          cur.getAttribute?.('data-panel')
        ].filter(Boolean).join(' ');
        if (attrSig && DRAWER_ATTR_RE.test(attrSig)) return true;
        if (cur !== btn && !cur.hasAttribute?.('data-hatch-tool-card') && role !== 'group') {
          if (cur.querySelector?.('button[aria-label="关闭面板"], button[aria-label="關閉面板"], button[aria-label="Close panel"]')) {
            return true;
          }
          const rawTxt = normZh(String(cur.innerText || cur.textContent || '').slice(0, 600));
          if (rawTxt && DRAWER_CHROME_TEXT_RE.test(rawTxt)) return true;
        }
        cur = cur.parentElement;
      }
      if (doc && !doc.hidden && win && Number(win.innerWidth) >= 720 && typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect();
        if (r && r.width > 0 && r.left > Number(win.innerWidth) * 0.65) {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function collectCardContextText(btn, doc) {
    const parts = [];
    const seen = new Set();
    const readNodeText = el => [el?.getAttribute?.('aria-label'), el?.innerText || el?.textContent]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const addText = el => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      const t = readNodeText(el);
      if (!t || APPROVAL_HISTORY_RE.test(normZh(t))) return;
      parts.push(t);
    };
    const semanticCard = btn.closest?.('[role="dialog"], [role="alertdialog"], [role="group"], article, [data-hatch-tool-card]');
    if (semanticCard && semanticCard !== doc?.body && semanticCard !== doc?.documentElement) {
      const cardRaw = String(semanticCard.innerText || semanticCard.textContent || '').replace(/\s+/g, ' ').trim();
      const combined = readNodeText(semanticCard);
      if (combined && !APPROVAL_HISTORY_RE.test(normZh(cardRaw))) {
        return combined.slice(0, 600);
      }
    }
    let cur = btn.parentElement;
    for (let depth = 0; depth < 8 && cur && cur.nodeType === 1; depth++) {
      if (cur === doc?.body || cur === doc?.documentElement) break;
      const rawCur = String(cur.innerText || cur.textContent || '');
      if (APPROVAL_HISTORY_RE.test(normZh(rawCur))) break;
      addText(cur);
      if (cur.tagName === 'ASIDE') break;
      cur = cur.parentElement;
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  }

  function isApprovalAsideContainer(b) {
    const asideEl = b?.closest?.('aside');
    if (!asideEl) return true; // not in aside -> not exempt
    if (b.closest?.('[role="group"], [data-hatch-tool-card], [role="dialog"], [role="alertdialog"]')) {
      return true;
    }
    const asideHint = normZh([
      asideEl.getAttribute?.('aria-label'),
      asideEl.innerText || asideEl.textContent
    ].filter(Boolean).join(' ').slice(0, 2400));
    return /(?:需要审核|需要批准|批准请求|审核请求|Muse\s*存储|Muse\s*storage|公开(?:链接|连结)|public\s+link|remote[\s-]*storage|Approvals?|Approval\s*(?:needed|required|request)|Review)/i.test(asideHint);
  }

  function findReviewBannerOpener(doc, win) {
    try {
      const nodes = doc.querySelectorAll?.('[role="status"], [data-hatch-composer-chrome] div, div, section, p, span');
      if (!nodes) return null;
      for (const el of nodes) {
        if (el.id === HOST_ID || el.closest?.(`#${HOST_ID}, nav, header, pre, code, textarea, [contenteditable="true"]`)) continue;
        const t = normZh(String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim());
        if (!t || t.length > 96 || !REVIEW_BANNER_CTX_RE.test(t)) continue;
        const cands = el.querySelectorAll?.('button, [role="button"], [role="tab"], a, span, div') || [];
        for (const c of cands) {
          if (c.closest?.('textarea, input, [contenteditable="true"]')) continue;
          if (!isButtonVisible(c, doc, win)) continue;
          const ct = normZh(String(c.innerText || c.textContent || c.getAttribute?.('aria-label') || c.getAttribute?.('title') || '').replace(/\s+/g, ' ').trim());
          if (ct && APPROVAL_TAB_BTN_RE.test(ct)) return c;
        }
      }
    } catch (_) {}
    return null;
  }

  function hasStandaloneApprovalNeeded(doc, composer) {
    try {
      const nodes = doc.querySelectorAll?.('[role="status"], [data-hatch-tool-card], [data-hatch-composer-chrome] div, span, div, p, button');
      if (nodes && nodes.length) {
        for (const el of nodes) {
          if (el.id === HOST_ID || el.closest?.(`#${HOST_ID}, nav, header, pre, code, textarea, [contenteditable="true"]`)) continue;
          const t = normZh(String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim());
          if (composer && composer.contains?.(el) && !REVIEW_BANNER_CTX_RE.test(t)) {
            continue;
          }
          if (!t || t.length > 84) continue;
          if (REVIEW_BANNER_CTX_RE.test(t)) {
            return true;
          }
        }
      }
      const bodyTxt = normZh(String(doc.body?.innerText || doc.body?.textContent || ''));
      if (/Muse\s*·\s*需要(?:批准|审核)|(?:项|个)?任务需要(?:审核|批准)/i.test(bodyTxt)) return true;
      if (/^\s*(?:需要批准|需要审核|Approval\s+needed|Review\s+needed)\s*$/im.test(bodyTxt)) return true;
      if (/\b(?:\d+|one|two|three|four|five|several|multiple)\s+tasks?\s+need(?:s)?\s+(?:review|approval)\b/i.test(bodyTxt)) return true;
    } catch (_) {}
    return false;
  }

  function ensureUserInputBackoffTracker(doc, win) {
    if (!doc || !win) return;
    try {
      if (win.__bamSandboxInputTrackerInstalled) return;
      win.__bamSandboxInputTrackerInstalled = true;
      const w = (win.wrappedJSObject && typeof win.wrappedJSObject === 'object') ? win.wrappedJSObject : win;
      let lastNotifiedAt = 0;
      const mark = ev => {
        if (ev && ev.isTrusted) {
          const now = Date.now();
          w.__bamLastUserInputAt = now;
          if (now - lastNotifiedAt >= 800 && !isExtensionDoc(doc, win)) {
            lastNotifiedAt = now;
            try {
              if (typeof browser !== 'undefined' && browser?.runtime?.sendMessage) {
                browser.runtime.sendMessage({ type: 'bam.museTab.event', kind: 'user_active' }).catch(() => {});
              }
            } catch (_) {}
          }
        }
      };
      doc.addEventListener?.('pointerdown', mark, true);
      doc.addEventListener?.('keydown', mark, true);
    } catch (_) {}
  }

  function isAutoApproveExempt(doc, win) {
    try {
      const href = String(doc?.location?.pathname || win?.location?.pathname || doc?.location?.href || win?.location?.href || '');
      if (EXEMPT_PATH_RE.test(href)) return true;
      if (doc?.querySelector?.('[role="dialog"] input, [role="dialog"] textarea, [role="alertdialog"] input, [role="alertdialog"] textarea')) {
        return true;
      }
      const w = (win?.wrappedJSObject && typeof win.wrappedJSObject === 'object') ? win.wrappedJSObject : win;
      const lastInput = Number(w?.__bamLastUserInputAt || 0);
      if (lastInput > 0 && (Date.now() - lastInput) < 5000) return true;
    } catch (_) {}
    return false;
  }

  function isHudMutationOnly(mutations) {
    if (!Array.isArray(mutations) || !mutations.length) return false;
    for (const m of mutations) {
      const t = m?.target;
      if (!t) return false;
      if (t.id === HOST_ID || t.closest?.(`#${HOST_ID}`)) continue;
      return false;
    }
    return true;
  }

  function stopAutoApproveObserver(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return false;
    const ctrl = observerCtrls.get(doc);
    if (!ctrl) return false;
    ctrl.stopped = true;
    if (ctrl.rafId != null && typeof ctrl.cancelAF === 'function') {
      try { ctrl.cancelAF(ctrl.rafId); } catch (_) {}
      ctrl.rafId = null;
    }
    if (ctrl.timerId != null) {
      clearTimeout(ctrl.timerId);
      ctrl.timerId = null;
    }
    try { ctrl.observer?.disconnect?.(); } catch (_) {}
    observerCtrls.delete(doc);
    return true;
  }

  function startAutoApproveObserver(opts = {}, doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : globalThis) {
    if (!doc) return { ok: false, observing: false };
    if (isExtensionDoc(doc, win) && opts.allowExtensionDoc !== true) {
      return { ok: false, observing: false, reason: 'extension_doc' };
    }
    const ObserverCtor = (win && typeof win.MutationObserver === 'function' ? win.MutationObserver : null)
      || (typeof MutationObserver === 'function' ? MutationObserver : null);
    if (!ObserverCtor) return { ok: false, observing: false, reason: 'no_mutation_observer' };

    const existing = observerCtrls.get(doc);
    if (existing && !existing.stopped && existing.version === OVERLAY_VER) {
      existing.opts = { ...existing.opts, ...opts, observe: false };
      if (!opts.skipImmediateEval && existing.opts.autoApprove !== false) {
        existing.schedule();
      }
      return { ok: true, observing: true, reused: true };
    }
    if (existing && !existing.stopped) {
      stopAutoApproveObserver(doc);
    }

    const rAF = (win && typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null)
      || (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
    const cAF = (win && typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null)
      || (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);

    const ctrl = {
      version: OVERLAY_VER,
      stopped: false,
      pending: false,
      rafId: null,
      timerId: null,
      cancelAF: cAF,
      observer: null,
      opts: { ...opts, observe: false },
      schedule: null
    };

    const flush = () => {
      if (ctrl.stopped || !ctrl.pending) return;
      ctrl.pending = false;
      if (ctrl.rafId != null && typeof cAF === 'function') {
        try { cAF(ctrl.rafId); } catch (_) {}
      }
      ctrl.rafId = null;
      if (ctrl.timerId != null) {
        clearTimeout(ctrl.timerId);
        ctrl.timerId = null;
      }
      if (ctrl.opts.autoApprove === false) return;
      const res = evaluateAutoApproveOnDocument({ ...ctrl.opts, observe: false, fromObserver: true }, doc, win);
      if (res && (res.clicked || res.blocked)) {
        if (typeof ctrl.opts.onResult === 'function') {
          try { ctrl.opts.onResult(res); } catch (_) {}
        }
        if (ctrl.opts.emitRuntimeEvent !== false && !isExtensionDoc(doc, win)) {
          try {
            if (typeof browser !== 'undefined' && browser?.runtime?.sendMessage) {
              browser.runtime.sendMessage({
                type: 'bam.museTab.event',
                kind: res.blocked ? 'high_risk_blocked' : 'auto_approved',
                label: res.label || '',
                reason: res.reason || '',
                context: res.snippet || '',
                url: String(doc?.location?.href || win?.location?.href || '')
              }).catch(() => {});
            }
          } catch (_) {}
        }
      }
    };

    ctrl.schedule = () => {
      if (ctrl.stopped || ctrl.pending || ctrl.opts.autoApprove === false) return;
      ctrl.pending = true;
      if (typeof rAF === 'function') {
        try { ctrl.rafId = rAF(flush); } catch (_) { ctrl.rafId = null; }
      }
      // Race with <=12ms timer fallback so background/hidden tabs where rAF throttles still approve <15ms
      ctrl.timerId = setTimeout(flush, typeof rAF === 'function' ? 12 : 0);
      if (ctrl.timerId && typeof ctrl.timerId.unref === 'function') ctrl.timerId.unref();
    };

    const target = doc.body || doc.documentElement;
    if (!target) return { ok: false, observing: false, reason: 'no_root_node' };

    try {
      const obs = new ObserverCtor(mutations => {
        if (ctrl.stopped || isHudMutationOnly(mutations)) return;
        ctrl.schedule();
      });
      obs.observe(target, { childList: true, subtree: true, characterData: true, attributes: true });
      ctrl.observer = obs;
      observerCtrls.set(doc, ctrl);
      if (!opts.skipImmediateEval && ctrl.opts.autoApprove !== false) {
        ctrl.schedule();
      }
      return { ok: true, observing: true, reused: false };
    } catch (_) {
      return { ok: false, observing: false };
    }
  }

  function evaluateAutoApproveOnDocument(opts = {}, doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : globalThis) {
    if (!doc) return { clicked: false, blocked: false };
    ensureUserInputBackoffTracker(doc, win);
    if (opts.roleMeta) mountOrUpdateHud({ ...opts.roleMeta, observe: false }, doc);
    if (opts.autoApprove === false) {
      const ctrl = observerCtrls.get(doc);
      if (ctrl) ctrl.opts.autoApprove = false;
      return { clicked: false, blocked: false };
    }
    if (opts.observe !== false && !isExtensionDoc(doc, win)) {
      startAutoApproveObserver({ ...opts, skipImmediateEval: true }, doc, win);
    }
    if (isAutoApproveExempt(doc, win)) return { clicked: false, blocked: false, skipped: 'exempt_or_user_active' };

    const composer = doc.querySelector?.('[data-hatch-composer-chrome]');
    const rawButtons = [...(doc.querySelectorAll?.('button, [role="button"]') || [])];
    const drawerContainers = collectRightDrawerContainers(rawButtons, doc, composer);
    const buttons = rawButtons
      .map((b, idx) => ({ b, idx, inDrawer: isRightDrawerButton(b, doc, win, composer, drawerContainers) ? 1 : 0 }))
      .sort((a, c) => (a.inDrawer - c.inDrawer) || (a.idx - c.idx))
      .map(item => item.b);

    const now = (typeof opts.now === 'number' && Number.isFinite(opts.now)) ? opts.now : Date.now();
    const toastInFlight = hasDecisionInFlightToast(doc, win);
    let skippedReason = '';
    let skippedFp = '';

    for (const b of buttons) {
      if (!opts.forceReevaluate && clickedButtons.has(b)) continue;
      if (composer && composer.contains(b)) continue;
      if (b.closest?.('nav, header')) continue;
      if (!isApprovalAsideContainer(b)) continue;
      if (!isButtonVisible(b, doc, win)) continue;
      const txt = String(b.innerText || b.textContent || b.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
      const txtNorm = normZh(txt);
      if (!txtNorm || txtNorm.length > 36) continue;
      if (APPROVAL_TAB_BTN_RE.test(txtNorm) && (b.getAttribute?.('role') === 'tab' || b.hasAttribute?.('aria-selected') || b.hasAttribute?.('aria-pressed'))) {
        continue;
      }

      const ctxTxt = collectCardContextText(b, doc);
      const ctxNorm = normZh(ctxTxt);
      const dangerInTxt = matchDangerKeyword(txtNorm);
      const dangerInCtx = matchDangerKeyword(ctxNorm);

      // Only evaluate inside a genuine AI tool / MCP permission confirmation card
      if (!ALLOW_BTN_RE.test(txtNorm) && !(dangerInTxt && TOOL_CONFIRM_CTX_RE.test(ctxNorm))) continue;
      if (!TOOL_CONFIRM_CTX_RE.test(ctxNorm)) continue;

      // Hard-block ANY destructive keyword on the button OR inside the confirmation card!
      if (dangerInTxt || dangerInCtx) {
        if (!opts.forceReevaluate && blockedButtons.get(b) === ctxTxt) continue;
        blockedButtons.set(b, ctxTxt);
        const hitKw = dangerInCtx || dangerInTxt || txt;
        const reason = `命中高危词「${hitKw}」`;
        showHudDangerAlert(reason, ctxTxt.slice(0, 120), doc);
        return { clicked: false, blocked: true, label: txt, reason, snippet: ctxTxt.slice(0, 120) };
      }

      if (ALLOW_BTN_RE.test(txtNorm)) {
        const fp = extractApprovalFingerprint(ctxNorm);
        if (!opts.ignoreCooldown && fp && isApprovalFingerprintLocked(doc, fp, win, now)) {
          skippedReason = skippedReason || 'fingerprint_locked';
          skippedFp = skippedFp || fp;
          continue;
        }
        if (toastInFlight) {
          if (fp) recordApprovalFingerprintLock(doc, fp, win, now);
          skippedReason = 'decision_in_flight';
          skippedFp = skippedFp || fp;
          continue;
        }
        if (fp && hasSiblingInFlightCard(doc, win, rawButtons, b, fp, composer)) {
          recordApprovalFingerprintLock(doc, fp, win, now);
          skippedReason = 'sibling_in_flight';
          skippedFp = skippedFp || fp;
          continue;
        }
        clickedButtons.add(b);
        if (fp) recordApprovalFingerprintLock(doc, fp, win, now);
        const events = dispatchRealPointerClick(b, win);
        return { clicked: true, blocked: false, label: txt, fingerprint: fp, events, snippet: ctxTxt.slice(0, 100) };
      }
    }

    if (toastInFlight || skippedReason) {
      return { clicked: false, blocked: false, skipped: skippedReason || 'decision_in_flight', fingerprint: skippedFp };
    }

    // If no active Allow button is visible yet, check for "一项任务需要审核 [审核]" banner OR "Muse · 需要批准/审核" + unpressed tab button
    const scheduleFollowupApprove = () => {
      const ctrl = observerCtrls.get(doc);
      if (ctrl && !ctrl.stopped) {
        const t1 = setTimeout(() => { if (!ctrl.stopped) ctrl.schedule(); }, 180);
        const t2 = setTimeout(() => { if (!ctrl.stopped) ctrl.schedule(); }, 550);
        t1?.unref?.();
        t2?.unref?.();
      }
    };
    const lastTabClick = Number(approvalTabClickTimes.get(doc) || 0);
    if (Date.now() - lastTabClick >= 2200) {
      const bannerBtn = findReviewBannerOpener(doc, win);
      if (bannerBtn) {
        approvalTabClickTimes.set(doc, Date.now());
        const txt = String(bannerBtn.innerText || bannerBtn.textContent || bannerBtn.getAttribute?.('aria-label') || '审核').replace(/\s+/g, ' ').trim();
        const events = dispatchRealPointerClick(bannerBtn, win);
        scheduleFollowupApprove();
        return { clicked: true, blocked: false, kind: 'open_approvals_tab', label: txt, events };
      }
      if (hasStandaloneApprovalNeeded(doc, composer)) {
        for (const b of buttons) {
          if (composer && composer.contains(b)) continue;
          if (b.closest?.('nav, header')) continue;
          if (!isButtonVisible(b, doc, win)) continue;
          const txt = String(b.innerText || b.textContent || b.getAttribute?.('aria-label') || b.getAttribute?.('title') || '').replace(/\s+/g, ' ').trim();
          const txtNorm = normZh(txt);
          if (!txtNorm || !APPROVAL_TAB_BTN_RE.test(txtNorm)) continue;
          const isPressed = b.getAttribute?.('aria-selected') === 'true'
            || b.getAttribute?.('aria-pressed') === 'true'
            || b.getAttribute?.('data-state') === 'active';
          if (isPressed) continue;
          approvalTabClickTimes.set(doc, Date.now());
          const events = dispatchRealPointerClick(b, win);
          scheduleFollowupApprove();
          return { clicked: true, blocked: false, kind: 'open_approvals_tab', label: txt, events };
        }
      }
    }
    return { clicked: false, blocked: false };
  }

  root.BAMMuseNativeOverlay = {
    HOST_ID,
    APPROVAL_LOCK_TTL_MS,
    normZh,
    ALLOW_BTN_RE,
    APPROVAL_TAB_BTN_RE,
    REVIEW_BANNER_CTX_RE,
    APPROVAL_HISTORY_RE,
    DANGER_CTX_RE,
    DANGER_CAMEL_RE,
    TOOL_CONFIRM_CTX_RE,
    isDangerText,
    extractApprovalFingerprint,
    isApprovalFingerprintLocked,
    hasDecisionInFlightToast,
    isRightDrawerButton,
    collectCardContextText,
    isAutoApproveExempt,
    mountOrUpdateHud,
    showHudDangerAlert,
    dispatchRealPointerClick,
    evaluateAutoApproveOnDocument,
    startAutoApproveObserver,
    stopAutoApproveObserver,
    getLastAlert: () => lastDangerAlert
  };
})(typeof globalThis === 'object' ? globalThis : this);
