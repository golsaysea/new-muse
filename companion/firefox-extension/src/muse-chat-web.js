/* Muse (https://muse.ai/) 多容器协同池与流式对话引擎（仅在测试窗口挂载，基于容器标签页 DOM/输入事件驱动）
 *
 * 安全与合规边界：
 * - 仅操作用户已在「火狐多账户管理」"Muse" 分组登录好的真实容器会话；
 * - 若遇到登录失效或验证码/人机校验拦截，立即标记账号状态并自动切换其他健康账号或暂停人工处理，绝不尝试破解或绕过校验。
 */
(root => {
  'use strict';

  const MUSE_HOME_URL = 'https://muse.ai/';
  const MUSE_NEW_THREAD_URL = 'https://muse.ai/thread/new';
  const COOLDOWN_MS = 90 * 1000;
  const MUSES_COOLDOWN_MS = 60 * 60 * 1000;
  const MUSES_7D_MS = 7 * 86400 * 1000;
  const MUSES_24H_MS = 24 * 3600 * 1000;
  const MUSES_META_STORAGE_KEY = 'bamMusesAccountMetaV1';
  const JOB_TTL_MS = 20 * 60 * 1000;

  const ZH_TRAD_TO_SIMP = Object.freeze({
    開: '开', 傳: '传', 發: '发', 審: '审', 準: '准', 許: '许', 儲: '储', 連: '连', 結: '结', 檔: '档',
    刪: '删', 頻: '频', 額: '额', 達: '达', 週: '周', 復: '复', 後: '后', 會: '会', 請: '请', 訊: '讯',
    語: '语', 圖: '图', 視: '视', 給: '给', 們: '们', 這: '这', 個: '个', 與: '与', 點: '点', 擊: '击',
    載: '载', 無: '无', 誤: '误', 絕: '绝', 違: '违', 規: '规', 級: '级', 創: '创', 數: '数', 備: '备',
    製: '制', 轉: '转', 續: '续', 執: '执', 監: '监', 測: '测', 參: '参', 張: '张', 複: '复', 試: '试',
    驗: '验', 證: '证', 錄: '录', 錯: '错', 敗: '败', 過: '过', 滿: '满', 餘: '余', 鐘: '钟', 時: '时',
    間: '间', 號: '号', 賬: '账', 帳: '账', 設: '设', 關: '关', 閉: '闭', 選: '选', 擇: '择', 項: '项',
    確: '确', 認: '认', 動: '动', 畫: '画', 態: '态', 進: '进', 運: '运', 網: '网', 絡: '络', 頁: '页',
    鏈: '链', 換: '换', 寫: '写', 讀: '读', 顯: '显', 機: '机', 體: '体', 應: '应', 該: '该', 當: '当',
    為: '为', 對: '对', 從: '从', 來: '来', 裡: '里', 樣: '样', 還: '还', 沒: '没', 經: '经', 條: '条',
    產: '产', 業: '业', 務: '务', 總: '总', 計: '计', 買: '买', 費: '费', 購: '购', 權: '权', 專: '专',
    屬: '属', 獨: '独', 線: '线', 資: '资', 斷: '断', 暫: '暂', 標: '标', 籤: '签', 記: '记', 歷: '历',
    範: '范', 圍: '围', 內: '内', 評: '评', 論: '论', 說: '说', 話: '话', 聽: '听', 讓: '让', 幫: '帮',
    問: '问', 題: '题', 處: '处', 報: '报', 歡: '欢', 謝: '谢', 啟: '启', 僅: '仅', 並: '并', 將: '将',
    實: '实', 際: '际', 統: '统', 碼: '码', 類: '类', 質: '质', 預: '预', 釋: '释', 放: '放'
  });

  function normZh(str) {
    const s = String(str || '');
    if (!s) return '';
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      out += ZH_TRAD_TO_SIMP[ch] || ch;
    }
    return out.toLowerCase();
  }

  const MUSES_REGION_UNAVAILABLE_RE = /(?:muse\s*video[^\n]{0,28}(?:地区|区域|账号)[^\n]{0,16}(?:不可用|不支持|未开放|受限)|生成式视频[^\n]{0,28}(?:地区|区域|账号)[^\n]{0,16}(?:不可用|不支持|未开放|受限)|所在地区[^\n]{0,12}(?:仍然|暂|目前|仍)?(?:不可用|不支持|未开放)|(?:做|生成|制作)替代成片|替代视频|用[^\n]{0,16}参考图做替代|muse\s*video[^\n]{0,36}(?:not\s+available|unavailable|not\s+supported)\s+in\s+(?:your|this)\s+(?:region|country|area|account)|generative\s+video[^\n]{0,36}(?:not\s+available|unavailable)\s+in\s+(?:your|this)\s+(?:region|country|area)|fallback\s+(?:slideshow|video)|alternative\s+(?:slideshow|video))/i;
  const MUSES_WEEKLY_QUOTA_RE = /(?:每周视频生成数量上限|每周影片生成数量上限|过去\s*7\s*天.*额度.*用完|过去\s*7\s*天[^\n]{0,24}(?:上限|次数|用完)|weekly\s+video.*limit|video\s+limit\s+for\s+the\s+(?:last|past)\s+7\s+days|upgrade\s+to\s+create\s+more\s+videos)/i;
  const MUSES_OVERLOAD_RE = /(?:(?<!(?:如遇|如果|若是?|倘若|假如|万一|一旦)(?:遇到)?[^\n，。；！？,.\x3b!?]{0,20})(?:视频模型现在过载|模型现在过载|生成服务(?:刚才|仍|目前|暂时)?繁忙|服务仍繁忙)|这次没生成出来|提示过几分钟再试|已安排约?\s*\d+\s*分钟后[^\n]{0,16}自动重试|查看预定任务|(?<!(?:\b(?:if|unless|whether)\b|\bin\s+case\b)[^\n.\x3b!?]{0,64})(?<!\b(?:when|whenever|should)\s+(?:the\s+)?(?:(?:video|image|generation|generating|ai|muse)\s+)?(?:(?:service|model|server|system)\s+is\s+(?:currently\s+|temporarily\s+)?(?:busy|overloaded)\s+(?:or|and)\s+(?:the\s+)?(?:(?:video|image|generation|generating|ai|muse)\s+)?)?)\b(?:model\s+is\s+(?:currently\s+)?overloaded|service\s+is\s+(?:currently\s+)?busy))/i;
  const MUSES_CONDITIONAL_OVERLOAD_CLAUSE_RE = /(?:(?:\b(?:if|unless|whether)\b|\bin\s+case\b)[^\n.\x3b!?]{0,96}?\b(?:service|model|server|system)\s+(?:is|be|becomes|gets)\s+(?:currently\s+|temporarily\s+|still\s+)?(?:busy|overloaded|unavailable)(?:\s*(?:,|or|and|\/)\s*(?:the\s+)?(?:(?:video|image|generation|generating|ai|muse)\s+)?(?:(?:service|model|server|system)\s+(?:is|be|becomes|gets)\s+)?(?:currently\s+|temporarily\s+|still\s+)?(?:busy|overloaded|unavailable))*|\b(?:when|whenever|should)\s+(?:the\s+)?(?:(?:video|image|generation|generating|ai|muse)\s+)?(?:service|model|server|system)\s+(?:is|be|becomes|gets)?\s*(?:currently\s+|temporarily\s+|still\s+)?(?:busy|overloaded|unavailable)(?:\s*(?:,|or|and|\/)\s*(?:the\s+)?(?:(?:video|image|generation|generating|ai|muse)\s+)?(?:(?:service|model|server|system)\s+(?:is|be|becomes|gets)?\s*)?(?:currently\s+|temporarily\s+|still\s+)?(?:busy|overloaded|unavailable))*|(?:如遇|如果|若是?|倘若|假如|万一|一旦)(?:遇到)?[^\n。！？；\x3b!?]{0,36}?(?:服务[^\n，。；！？,.\x3b!?]{0,8}繁忙|模型[^\n，。；！？,.\x3b!?]{0,8}过载)(?:\s*(?:或(?:者)?|和|及|与|、|\/)\s*[^\n，。；！？,.\x3b!?]{0,16}?(?:服务[^\n，。；！？,.\x3b!?]{0,8}繁忙|模型[^\n，。；！？,.\x3b!?]{0,8}过载))*)/gi;
  const MUSES_CONDITIONAL_RATE_LIMIT_CLAUSE_RE = /(?:(?:\b(?:if|when|whenever|should|unless|whether)\b|\bin\s+case\b)[^\n.\x3b!?]{0,64}?\b(?:rate\s+limit|quota\s+exceeded|usage\s+limit|limit\s+reached|out\s+of\s+credits|too\s+many\s+requests)\b|(?:如遇|如果|若是?|倘若|假如|万一|一旦)(?:遇到)?[^\n。！？；\x3b!?]{0,28}?(?:额度|次数|频率|请求)[^\n，。；！？,.\x3b!?]{0,12}(?:受限|用完|不足|耗尽|上限|频繁))/gi;
  const MUSES_RATE_LIMIT_RE = /(?:请求过于频繁|操作太频繁|稍后再试|too\s+many\s+requests|rate\s+limit|out\s+of\s+credits|usage\s+limit|limit\s+reached|quota\s+exceeded|额度[^\n]{0,16}(?:用完|不足|耗尽|上限)|次数[^\n]{0,16}(?:用完|上限)|达到上限|已达上限)/i;
  const MUSES_POLICY_REFUSAL_RE = /(?:无法生成|不能生成|无法为你生成|不能为你生成|拒绝生成|不予生成|没能生成|未能生成|安全检查|安全过滤|拦下|拦截|没有成片文件|按柔化版重新生成|违反[^\n]{0,16}政策|违规|内容安全|安全策略|cannot\s+generate|can't\s+generate|unable\s+to\s+generate|safety\s+policy|content\s+policy|violates?\s+(?:our\s+)?(?:policy|policies|guidelines)|offered\s+softened)/i;
  const MUSES_HARD_SAFETY_BLOCK_RE = /(?:安全检查[^\n]{0,16}(?:拦|拒|未过)|安全过滤[^\n]{0,16}拦|没能生成出来[^\n]{0,30}安全|没有成片文件|按柔化版重新生成|crash\s+video\s+failed;\s*offered\s+softened)/i;
  const MUSES_GENERATING_HINT_RE = /(?:开始[^\n]{0,12}生成|已按原始描述开始生成|已开始直接生成|直接[^\n]{0,16}生成[^\n]{0,24}(?:视频|影片)|正在[^\n]{0,12}(?:生成|渲染|制作)|已经在[^\n]{0,16}生成|生成中|渲染中|制作中|已提交[^\n]{0,16}生成|已用\s*muse\s*video|已启动[^\n]{0,16}(?:muse\s*video|生成|视频|影片)|完成后[^\n]{0,16}(?:上传|发给|返回|链接|连结)|发到这里|remote-storage[^\n]{0,12}上传|muse\s*video|视频生成|影片生成|生成视频|生成影片|不会重复[^\n]{0,8}(?:生成|启动|发起)|started\s+generating|started\s*[—–\-:,]?\s*i['’]?m\s+generating|i['’]?m\s+generating\s+(?:your\s+)?(?:\d+\s*[- ]?second|\d+s|video)|already\s+generating|generating\s+(?:a\s+|the\s+|your\s+)?video|creating\s+(?:a\s+|the\s+|your\s+)?video|video\s+is\s+being\s+generated|working\s+on\s+(?:your\s+)?video|will\s+upload)/i;
  const MUSES_IMAGE_QUOTA_RE = /(?:图片生成[^\n]{0,20}(?:上限|用完|不足|耗尽|限流)|生图[^\n]{0,20}(?:上限|用完|不足|耗尽|限流)|每日图片[^\n]{0,16}(?:上限|用完)|weekly\s+image.*limit|daily\s+image.*limit|image\s+generation\s+limit|upgrade\s+to\s+create\s+more\s+images)/i;
  const MUSES_IMAGE_GENERATING_HINT_RE = /(?:开始[^\n]{0,12}(?:生图|生成图片|绘制|编辑图片)|直接为你生成|生成后上传|正在[^\n]{0,12}(?:生图|生成图片|绘制|渲染|编辑|上传)|已生成[^\n]{0,20}图片|正在检查并上传|上传获取公开|已经在[^\n]{0,16}(?:生图|生成|绘制|编辑)|生成中|绘制中|编辑中|完成后[^\n]{0,16}(?:上传|发给|返回|链接|连结)|remote-storage[^\n]{0,12}上传|generating\s+(?:your\s+|the\s+|an?\s+)?image|creating\s+(?:your\s+|the\s+|an?\s+)?image|editing\s+(?:your\s+|the\s+)?image|working\s+on\s+(?:your\s+)?image|will\s+upload)/i;
  const MUSES_IMAGE_MIN_BYTES = 10 * 1024;
  const MUSES_VIDEO_SALVAGE_MIN_BYTES = 250000;
  const MUSES_VIDEO_SALVAGE_MAX_BYTES = 64 * 1024 * 1024;

  function stripMuseConditionalClauses(rawText) {
    const norm = normZh(rawText);
    if (!norm) return '';
    return norm
      .replace(MUSES_CONDITIONAL_OVERLOAD_CLAUSE_RE, ' ')
      .replace(MUSES_CONDITIONAL_RATE_LIMIT_CLAUSE_RE, ' ');
  }

  function isGenuineMuseOverload(rawText) {
    const norm = normZh(rawText);
    if (!norm || !MUSES_OVERLOAD_RE.test(norm)) return false;
    const cleaned = stripMuseConditionalClauses(norm).trim();
    if (!cleaned) return false;
    return MUSES_OVERLOAD_RE.test(cleaned);
  }

  function isGenuineMuseRateLimit(rawText, extraRe = null) {
    const cleaned = stripMuseConditionalClauses(rawText).trim();
    if (!cleaned) return false;
    return MUSES_RATE_LIMIT_RE.test(cleaned) || Boolean(extraRe && extraRe.test(cleaned));
  }

  function parseServerQuotaResetAt(replyText, now = Date.now()) {
    const raw = String(replyText || '').trim();
    if (!raw) return null;
    const norm = normZh(raw);
    const maxFuture = now + 31 * 86400 * 1000;
    const acceptTs = ts => (Number.isFinite(ts) && ts > now + 30 * 1000 && ts <= maxFuture) ? ts : null;

    // 1. ISO / YYYY-MM-DD(T| )HH:MM(:SS)?(Z)?
    const isoMatch = raw.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?\b/i);
    if (isoMatch) {
      const hasTime = Boolean(isoMatch[4]);
      const y = Number(isoMatch[1]);
      const mo = Number(isoMatch[2]);
      const d = Number(isoMatch[3]);
      const hh = hasTime ? Number(isoMatch[4]) : 0;
      const mm = hasTime ? Number(isoMatch[5]) : 0;
      const ss = isoMatch[6] ? Number(isoMatch[6]) : 0;
      const tz = isoMatch[7] || '';
      const ts = tz
        ? Date.parse(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}${tz}`)
        : new Date(y, mo - 1, d, hh, mm, ss).getTime();
      const ok = acceptTs(ts);
      if (ok) return ok;
    }

    // 2. Chinese full date: 2026年12月25日 (optional HH:MM)
    const zhFull = norm.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号](?:\s*(\d{1,2})[:：](\d{2}))?/);
    if (zhFull) {
      const ts = new Date(Number(zhFull[1]), Number(zhFull[2]) - 1, Number(zhFull[3]), zhFull[4] ? Number(zhFull[4]) : 0, zhFull[5] ? Number(zhFull[5]) : 0, 0).getTime();
      const ok = acceptTs(ts);
      if (ok) return ok;
    }

    // 3. Chinese month/day near reset/recover keywords: 12月25日 恢复/重置/可用
    if (/(?:恢复|重置|刷新|可用|解锁|重新|reset|refresh|available)/.test(norm)) {
      const zhMd = norm.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号](?:\s*(\d{1,2})[:：](\d{2}))?/);
      if (zhMd) {
        const base = new Date(now);
        const mo = Number(zhMd[1]);
        const d = Number(zhMd[2]);
        const hh = zhMd[3] ? Number(zhMd[3]) : 0;
        const mm = zhMd[4] ? Number(zhMd[4]) : 0;
        let ts = new Date(base.getFullYear(), mo - 1, d, hh, mm, 0).getTime();
        if (ts <= now) ts = new Date(base.getFullYear() + 1, mo - 1, d, hh, mm, 0).getTime();
        const ok = acceptTs(ts);
        if (ok) return ok;
      }
    }

    // 4. English month date: Dec 25, 2026 (optional time)
    const enDate = raw.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*(20\d{2}))?(?:\s+(?:at\s+)?(\d{1,2}:\d{2}(?:\s*(?:AM|PM))?(?:\s*(?:UTC|GMT))?))?/i);
    if (enDate) {
      const yr = enDate[3] || String(new Date(now).getFullYear());
      const timePart = enDate[4] ? ` ${enDate[4]}` : '';
      let ts = Date.parse(`${enDate[1]} ${enDate[2]}, ${yr}${timePart}`);
      if (!enDate[3] && Number.isFinite(ts) && ts <= now) {
        ts = Date.parse(`${enDate[1]} ${enDate[2]}, ${Number(yr) + 1}${timePart}`);
      }
      const ok = acceptTs(ts);
      if (ok) return ok;
    }

    // 5. Explicit relative reset phrase (never matches "last 7 days" / "过去 7 天")
    const relEn = norm.match(/(?:resets?|refresh(?:es)?|available(?:\s+again)?|try\s+again)\s+in\s+(\d+)\s*(day|hour|hr|minute|min)s?\b/i);
    if (relEn) {
      const n = Number(relEn[1]);
      const unit = relEn[2].toLowerCase();
      const mult = unit.startsWith('day') ? 86400000 : (unit.startsWith('h') ? 3600000 : 60000);
      const ok = acceptTs(now + n * mult);
      if (ok) return ok;
    }
    const relZh = norm.match(/(\d+)\s*(天|小时|分钟)\s*后(?:恢复|重置|刷新|可用|再试)/);
    if (relZh) {
      const n = Number(relZh[1]);
      const unit = relZh[2];
      const mult = unit === '天' ? 86400000 : (unit === '小时' ? 3600000 : 60000);
      const ok = acceptTs(now + n * mult);
      if (ok) return ok;
    }

    return null;
  }

  function createMuseChatCore(api, deps = {}, pageInject = root.BAMMusePageInject) {
    const inject = pageInject || root.BAMMusePageInject || {};
    const {
      VISIBILITY_SHIELD_CODE,
      pageInspectReady,
      pageSnapshotAndStream,
      pageSubmitPromptAndImages,
      pageAutoApproveOnce,
      pageCheckMusesSession,
      pageDismissMusesPromo
    } = inject;
    const engine = deps.engine;
    const log = (lvl, msg, extra) => {
      try { deps.log?.(lvl, 'Muse多号池 | ' + msg, extra); } catch (_) {}
    };

    let museBridgeSecret = '';
    async function setMuseTabActive(tabId, active, ttlMs = 180000) {
      if (!tabId) return false;
      try {
        if (root.BAMFlowLogin?.setTabActiveState) {
          return !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, active, ttlMs).catch(() => false));
        }
        const aiBase = root.BAM_AI_ORIGIN || root.BAMBuildChannel?.aiBase || 'http://127.0.0.1:19774';
        const extOrig = api?.runtime?.getURL ? String(api.runtime.getURL('')).replace(/\/+$/, '') : '';
        if (typeof fetch !== 'function' || !extOrig) return false;
        if (!museBridgeSecret) {
          const br = await fetch(`${aiBase}/internal/bootstrap?ext=${encodeURIComponent(extOrig)}`, {
            method: 'GET',
            headers: { 'X-BAM-Ext': '1' }
          }).catch(() => null);
          const bj = br ? await br.json().catch(() => null) : null;
          if (bj?.ok && bj.bridgeSecret) museBridgeSecret = bj.bridgeSecret;
        }
        const headers = { 'Content-Type': 'application/json', 'X-BAM-Ext': '1' };
        if (museBridgeSecret) headers['X-BAM-Bridge'] = museBridgeSecret;
        const r = await fetch(`${aiBase}/internal/tab-active-state?ext=${encodeURIComponent(extOrig)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ tabId, active: !!active, ...(active && ttlMs > 0 ? { ttlMs } : {}) })
        }).catch(() => null);
        return !!r?.ok;
      } catch (_) {
        return false;
      }
    }

    async function acquireMuseTabActiveGuard(tabId) {
      if (tabId == null) return async () => {};
      const g = root.BAMTabActiveGuard;
      if (g && typeof g.acquire === 'function') {
        return await g.acquire(tabId, { api, ttlMs: 180000, renewMs: 60000 });
      }
      let held = await setMuseTabActive(tabId, true, 180000);
      let renewTimer = null;
      if (held) {
        renewTimer = setInterval(() => {
          setMuseTabActive(tabId, true, 180000).catch(() => {});
        }, 60000);
        renewTimer?.unref?.();
      }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held) {
          held = false;
          await setMuseTabActive(tabId, false, 0).catch(() => {});
        }
      };
    }

    async function withMuseTabActiveGuard(tabId, fn) {
      if (tabId == null) return await fn();
      const g = root.BAMTabActiveGuard;
      if (g && typeof g.withTabActiveGuard === 'function') {
        return await g.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
      }
      if (root.BAMFlowLogin?.withTabActiveGuard) {
        return await root.BAMFlowLogin.withTabActiveGuard(api, tabId, fn);
      }
      const release = await acquireMuseTabActiveGuard(tabId);
      try {
        return await fn();
      } finally {
        await release();
      }
    }

    const poolState = new Map(); // cookieStoreId -> { id, label, status, cooldownUntil, lastUsedAt, lastOkAt, useCount, lastError, tabId, needsFreshThread }
    const convAffinity = new Map(); // conversationKey -> cookieStoreId (1 Batch <-> 1 Dedicated Account)
    const accountReservedFor = new Map(); // cookieStoreId -> conversationKey (strict exclusive lock)
    const jobs = new Map(); // jobId -> job state
    const workerTabOpening = new Map(); // cookieStoreId -> Promise<tab>
    const livePorts = new Map(); // accountId -> { port, tabId, accountId, lastEvent, lastEventAt }
    const liveWaiters = new Map(); // accountId -> Set<() => void>
    const liveListeners = new Set(); // Set<(event) => void>
    const musesMeta = new Map(); // cookieStoreId -> { id, label, status, cooldownUntil, lastUsedAt, lastOkAt, lastError, hasTab, tabId, manuallyClosedAt }
    const musesBusyLocks = new Set(); // cookieStoreId strictly locked by active runMusesVideoJob
    const musesProgrammaticClosingTabs = new Set(); // tabId closed programmatically (idle/check) so manuallyClosedAt is not set
    let musesMetaLoadPromise = null;
    let rrCursor = 0;
    let busyInMcpChecker = typeof deps.isAccountBusyInMcp === 'function' ? deps.isAccountBusyInMcp : null;
    let onAccountIdleCb = typeof deps.onAccountIdle === 'function' ? deps.onAccountIdle : null;

    const userActiveAt = new Map(); // accountId -> last trusted user input timestamp in muse.ai tab

    function recordUserActive(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return;
      userActiveAt.set(id, Date.now());
    }

    function getLiveAccountActivity(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return { liveGenerating: false, busy: false, lastLiveEventAt: 0, lastUserActiveAt: 0 };
      const m = poolState.get(id);
      const now = Date.now();
      const liveGen = Boolean(m?.liveGenerating && (now - Number(m.lastLiveEventAt || 0) < 120000));
      return {
        liveGenerating: liveGen,
        busy: isAccountBusy(id),
        lastLiveEventAt: Number(m?.lastLiveEventAt || 0),
        lastUserActiveAt: Number(userActiveAt.get(id) || 0)
      };
    }

    if (api?.tabs?.onUpdated?.addListener) {
      try {
        api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
          if (changeInfo?.status !== 'complete' || !tab || tab.discarded) return;
          if (!isMuseAppUrl(tab.url)) return;
          void (async () => {
            try {
              await api.tabs.executeScript(tabId, { file: 'src/muse-native-overlay.js', frameId: 0 }).catch(() => {});
              await api.tabs.executeScript(tabId, {
                code: '(() => { try { return window.BAMMuseNativeOverlay?.evaluateAutoApproveOnDocument?.({ autoApprove: true }); } catch (_) { return null; } })()',
                frameId: 0
              }).catch(() => {});
            } catch (_) {}
          })();
        });
      } catch (_) {}
    }

    function setBusyInMcpChecker(fn) {
      busyInMcpChecker = typeof fn === 'function' ? fn : null;
    }

    function setOnAccountIdle(fn) {
      onAccountIdleCb = typeof fn === 'function' ? fn : null;
    }

    function onLiveTabUpdate(fn) {
      if (typeof fn !== 'function') return () => {};
      liveListeners.add(fn);
      return () => { liveListeners.delete(fn); };
    }

    function checkAccountBusyInMcp(accountId) {
      if (!accountId) return false;
      try {
        if (typeof deps.isAccountBusyInMcp === 'function' && deps.isAccountBusyInMcp(accountId)) return true;
        if (typeof busyInMcpChecker === 'function' && busyInMcpChecker(accountId)) return true;
        if (typeof root?.BAMMuseRealtimeBus?.isAccountBusyInMcp === 'function' && root.BAMMuseRealtimeBus.isAccountBusyInMcp(accountId)) return true;
      } catch (_) {}
      return false;
    }

    function isAccountBusy(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return false;
      if (musesBusyLocks.has(id)) return true;
      const m = poolState.get(id);
      if (m) {
        if (m.status === 'busy') return true;
        if (m.liveGenerating) {
          if (Date.now() - (m.lastLiveEventAt || 0) < 120000) return true;
          m.liveGenerating = false;
        }
      }
      if (checkAccountBusyInMcp(id)) return true;
      return false;
    }

    function emitAccountIdle(accountId) {
      const id = String(accountId || '').trim();
      if (!id || isAccountBusy(id)) return;
      try { deps.onAccountIdle?.(id); } catch (_) {}
      if (onAccountIdleCb && onAccountIdleCb !== deps.onAccountIdle) {
        try { onAccountIdleCb(id); } catch (_) {}
      }
    }

    function wakeLiveWaiters(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return;
      const set = liveWaiters.get(id);
      if (!set || !set.size) return;
      const fns = [...set];
      set.clear();
      liveWaiters.delete(id);
      for (const fn of fns) {
        try { fn(); } catch (_) {}
      }
    }

    function waitForLiveOrTimeout(accountId, fallbackMs = 120) {
      const id = String(accountId || '').trim();
      const ms = Math.max(10, Number(fallbackMs) || 120);
      return new Promise(resolve => {
        let done = false;
        let tm = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (tm) clearTimeout(tm);
          if (id) {
            const set = liveWaiters.get(id);
            if (set) {
              set.delete(finish);
              if (set.size === 0) liveWaiters.delete(id);
            }
          }
          resolve();
        };
        if (id) {
          let set = liveWaiters.get(id);
          if (!set) {
            set = new Set();
            liveWaiters.set(id, set);
          }
          set.add(finish);
        }
        tm = setTimeout(finish, ms);
      });
    }

    function handleLivePortMessage(msg, senderTab = null) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type && msg.type !== 'bam.museLive' && msg.type !== 'bam.museAutoApproveAlert') return;
      const tabId = senderTab?.id ?? msg.tabId ?? null;
      const cid = String(msg.accountId || senderTab?.cookieStoreId || '').trim();
      if (!cid) return;
      const m = getMeta(cid);
      if (tabId != null && !m.tabId) m.tabId = tabId;
      const hasLoadingVideo = Array.isArray(msg.videoAttachments) && msg.videoAttachments.some(v => v && v.loading);
      const prevLiveGen = Boolean(m.liveGenerating);
      const nowGen = Boolean(msg.generating || msg.hasActiveToolCard || msg.hasPendingApprovalBtn || msg.hasPendingApproval || hasLoadingVideo);
      m.liveGenerating = nowGen;
      m.lastLiveEventAt = Date.now();
      const existingPort = livePorts.get(cid);
      livePorts.set(cid, {
        port: existingPort?.port || null,
        tabId: tabId ?? existingPort?.tabId ?? null,
        accountId: cid,
        lastEvent: msg,
        lastEventAt: Date.now()
      });
      wakeLiveWaiters(cid);
      const evt = { ...msg, accountId: cid, tabId };
      for (const fn of liveListeners) {
        try { fn(evt); } catch (_) {}
      }
      if (prevLiveGen && !nowGen) {
        emitAccountIdle(cid);
      }
    }

    if (api?.runtime?.onConnect?.addListener) {
      try {
        api.runtime.onConnect.addListener(port => {
          if (!port || port.name !== 'bam-muse-live') return;
          const senderTab = port.sender?.tab || null;
          const initialCid = String(senderTab?.cookieStoreId || '').trim();
          const portKey = initialCid || (senderTab?.id != null ? `tab_${senderTab.id}` : '');
          if (portKey) {
            livePorts.set(portKey, { port, tabId: senderTab?.id ?? null, accountId: initialCid, lastEvent: null, lastEventAt: Date.now() });
          }
          port.onMessage?.addListener?.(msg => {
            const cid = String(msg?.accountId || initialCid || '').trim();
            if (cid) {
              livePorts.set(cid, { port, tabId: senderTab?.id ?? null, accountId: cid, lastEvent: msg, lastEventAt: Date.now() });
            }
            handleLivePortMessage(msg, senderTab);
          });
          port.onDisconnect?.addListener?.(() => {
            for (const [k, entry] of [...livePorts.entries()]) {
              if (entry && entry.port === port) {
                livePorts.delete(k);
                const cid = entry.accountId;
                if (cid) {
                  const m = poolState.get(cid);
                  if (m && m.liveGenerating) {
                    m.liveGenerating = false;
                    emitAccountIdle(cid);
                  }
                }
              }
            }
          });
        });
      } catch (_) {}
    }


    async function execTabScriptWithTimeout(tabId, details, timeoutMs = 15000) {
      if (!api?.tabs?.executeScript) return [null];
      const ms = Math.max(500, Number(timeoutMs) || 15000);
      let timer = null;
      const timeoutErr = Object.assign(Error(`executeScript timeout (${ms}ms)`), {
        code: 'exec_script_timeout',
        isExecTimeout: true
      });
      const runPromise = (async () => await api.tabs.executeScript(tabId, details))();
      const timerPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(timeoutErr), ms);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
      try {
        return await Promise.race([runPromise, timerPromise]);
      } finally {
        if (timer) clearTimeout(timer);
        runPromise.catch(() => {});
      }
    }

    let contentScriptRegPromise = null;
    function ensureVisibilityContentScript() {
      if (contentScriptRegPromise) return contentScriptRegPromise;
      if (api?.contentScripts?.register) {
        contentScriptRegPromise = api.contentScripts.register({
          matches: ['https://*.muse.ai/*', 'https://muse.ai/*'],
          runAt: 'document_start',
          allFrames: false,
          js: [{ code: VISIBILITY_SHIELD_CODE }]
        }).catch(() => null);
      } else {
        contentScriptRegPromise = Promise.resolve(null);
      }
      return contentScriptRegPromise;
    }
    void ensureVisibilityContentScript();

    // Proactively install shield & auto-heal any already-open muse.ai tabs that crashed before extension reload
    async function healExistingMuseTabsOnce() {
      try {
        await ensureVisibilityContentScript();
        if (!api?.tabs?.query || !api?.tabs?.executeScript) return;
        const tabs = await api.tabs.query({}).catch(() => []);
        for (const t of tabs) {
          if (!t || t.discarded || !isMuseAppUrl(t.url)) continue;
          await api.tabs.executeScript(t.id, { code: VISIBILITY_SHIELD_CODE, frameId: 0 }).catch(() => {});
          const [st] = await api.tabs.executeScript(t.id, { code: `(${pageInspectReady.toString()})()`, frameId: 0 }).catch(() => [null]);
          if (st?.pageError && api.tabs.reload) {
            await api.tabs.reload(t.id).catch(() => {});
          } else {
            await api.tabs.executeScript(t.id, { file: 'src/muse-native-overlay.js', frameId: 0 }).catch(() => {});
            await api.tabs.executeScript(t.id, {
              code: `(() => { try { return window.BAMMuseNativeOverlay?.mountOrUpdateHud?.({ alias: '' }); } catch (_) { return null; } })()`,
              frameId: 0
            }).catch(() => {});
          }
        }
      } catch (_) {}
    }
    const healBootTimer = setTimeout(() => { void healExistingMuseTabsOnce(); }, 600);
    if (healBootTimer && typeof healBootTimer.unref === 'function') healBootTimer.unref();

    function isExclusiveConvKey(key) {
      const s = String(key || '').trim();
      return Boolean(s && s !== '__global__' && !s.startsWith('__harvest_'));
    }

    function bindAccountToConv(convKey, accountId) {
      const k = String(convKey || '').trim();
      if (!k || !accountId) return;
      const prevAcct = convAffinity.get(k);
      if (prevAcct && prevAcct !== accountId && accountReservedFor.get(prevAcct) === k) {
        accountReservedFor.delete(prevAcct);
      }
      if (isExclusiveConvKey(k)) {
        const prevConv = accountReservedFor.get(accountId);
        if (prevConv && prevConv !== k) {
          convAffinity.delete(prevConv);
        }
        accountReservedFor.set(accountId, k);
      }
      convAffinity.set(k, accountId);
    }

    function releaseConvBinding(convKey, markFresh = true) {
      const k = String(convKey || '').trim();
      if (!k) return '';
      const acctId = convAffinity.get(k) || '';
      convAffinity.delete(k);
      if (acctId && accountReservedFor.get(acctId) === k) {
        accountReservedFor.delete(acctId);
        if (markFresh) {
          const m = getMeta(acctId);
          m.needsFreshThread = true;
        }
      }
      return acctId;
    }

    function pruneJobs() {
      const now = Date.now();
      for (const [id, j] of jobs.entries()) {
        if (j.status !== 'sending' && j.status !== 'streaming' && now - (j.updatedAt || j.createdAt) > JOB_TTL_MS) {
          jobs.delete(id);
        }
      }
    }

    function getMeta(id, label = '') {
      let m = poolState.get(id);
      if (!m) {
        m = {
          id,
          label: label || id,
          status: 'unknown', // 'unknown' | 'warming' | 'ready' | 'busy' | 'cooldown' | 'auth_required' | 'captcha_required'
          cooldownUntil: 0,
          lastUsedAt: 0,
          lastOkAt: 0,
          useCount: 0,
          lastError: '',
          tabId: null
        };
        poolState.set(id, m);
      } else if (label) {
        m.label = label;
      }
      if (m.status === 'cooldown' && m.cooldownUntil > 0 && Date.now() >= m.cooldownUntil) {
        m.status = 'unknown';
        m.cooldownUntil = 0;
        m.lastError = '';
      }
      return m;
    }

    async function listAllContainers() {
      if (!engine) return { groups: [], accounts: [] };
      const snap = await engine.dispatch({ type: 'snapshot' });
      const groups = Array.isArray(snap?.groups) ? snap.groups : [];
      const groupNameById = new Map(groups.map(g => [g.id, g.name || '未分组']));
      const all = Array.isArray(snap?.accounts) ? snap.accounts : [];
      const accounts = all.map(a => {
        const m = getMeta(a.id, a.label || a.name || a.id);
        return {
          id: a.id,
          name: a.name || '',
          label: m.label,
          groupId: a.groupId || '_ungrouped',
          groupName: groupNameById.get(a.groupId) || '未分组',
          color: a.color || 'blue',
          status: m.status,
          busy: m.status === 'busy',
          cooldownUntil: m.cooldownUntil,
          lastUsedAt: m.lastUsedAt,
          lastOkAt: m.lastOkAt,
          useCount: m.useCount,
          lastError: m.lastError,
          hasTab: !!m.tabId,
          threadChars: m.threadChars || 0,
          reservedFor: accountReservedFor.get(a.id) || ''
        };
      });
      return { groups, accounts };
    }

    async function listMuseContainers() {
      if (!engine) return { group: null, accounts: [] };
      const snap = await engine.dispatch({ type: 'snapshot' });
      const groups = Array.isArray(snap?.groups) ? snap.groups : [];
      const museGroup = groups.find(g => String(g?.name || '').trim().toLowerCase() === 'muse')
        || groups.find(g => {
          const name = String(g?.name || '').trim();
          return /muse/i.test(name) && !/^muses$/i.test(name);
        })
        || null;
      if (!museGroup) return { group: null, accounts: [] };
      const all = Array.isArray(snap?.accounts) ? snap.accounts : [];
      const accounts = all
        .filter(a => a.groupId === museGroup.id)
        .map(a => {
          const m = getMeta(a.id, a.label || a.name || a.id);
          return {
            id: a.id,
            name: a.name || '',
            label: m.label,
            status: m.status,
            busy: m.status === 'busy',
            cooldownUntil: m.cooldownUntil,
            lastUsedAt: m.lastUsedAt,
            lastOkAt: m.lastOkAt,
            useCount: m.useCount,
            lastError: m.lastError,
            hasTab: !!m.tabId,
            threadChars: m.threadChars || 0,
            reservedFor: accountReservedFor.get(a.id) || ''
          };
        });
      return { group: museGroup, accounts };
    }

    function isMuseAppUrl(url) {
      const u = String(url || '');
      if (!/^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(u)) return false;
      if (/^https:\/\/auth\.muse\.ai\//i.test(u)) return false;
      if (/^https:\/\/muse\.ai\/(?:oidc|api\/oidc)\b/i.test(u)) return false;
      return true;
    }

    function isMuseDomainUrl(url) {
      return /^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(String(url || ''))
        || /^https:\/\/(auth|accountscenter)\.meta\.com\//i.test(String(url || ''));
    }

    async function findExistingMuseTab(cookieStoreId) {
      const m = getMeta(cookieStoreId);
      if (m.tabId) {
        const t = await api.tabs.get(m.tabId).catch(() => null);
        if (t && t.cookieStoreId === cookieStoreId && isMuseAppUrl(t.url)) {
          return t;
        }
        m.tabId = null;
      }
      const tabs = await api.tabs.query({ cookieStoreId }).catch(() => []);
      const appTab = tabs.find(t => isMuseAppUrl(t.url));
      if (appTab) {
        m.tabId = appTab.id;
        return appTab;
      }
      // If redirected to auth.muse.ai / auth.meta.com, return it so ensureWorkerTab detects auth_required instead of spawning duplicate tabs
      const authTab = tabs.find(t => isMuseDomainUrl(t.url));
      if (authTab) {
        m.tabId = authTab.id;
        return authTab;
      }
      return null;
    }


    async function ensureWorkerTab(cookieStoreId, label = '', forceReload = false, freshHome = false) {
      if (workerTabOpening.has(cookieStoreId)) return workerTabOpening.get(cookieStoreId);
      const p = (async () => {
        const m = getMeta(cookieStoreId, label);
        const needHome = Boolean(freshHome || m.needsFreshThread);
        let tab = await findExistingMuseTab(cookieStoreId);
        await ensureVisibilityContentScript();
        if (!tab) {
          tab = await api.tabs.create({ url: MUSE_HOME_URL, cookieStoreId, active: false });
          await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
          m.tabId = tab.id;
          m.needsFreshThread = false;
        } else {
          await api.tabs.executeScript(tab.id, { code: VISIBILITY_SHIELD_CODE, frameId: 0 }).catch(() => {});
          if (needHome || (!isMuseAppUrl(tab.url) && !/(auth\.muse\.ai|auth\.meta\.com)/i.test(tab.url || ''))) {
            await api.tabs.update(tab.id, { url: MUSE_HOME_URL, autoDiscardable: false }).catch(() => {});
            m.needsFreshThread = false;
            m.threadChars = 0;
            await new Promise(r => setTimeout(r, 450));
          } else {
            await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
            if (forceReload || tab.discarded) {
              if (api.tabs.reload) await api.tabs.reload(tab.id).catch(() => {});
            }
          }
        }

        let redirectedSubpage = false;
        let notReadyCompleteCount = 0;
        let pageErrorHealCount = 0;
        let authTransientCount = 0;
        for (let i = 0; i < 45; i++) {
          const cur = await api.tabs.get(tab.id).catch(() => null);
          if (!cur) {
            m.tabId = null;
            throw Object.assign(Error('Muse 标签页在打开期间被关闭'), { code: 'tab_closed' });
          }
          if (!cur.discarded && isMuseDomainUrl(cur.url) && cur.status === 'complete') {
            const [st] = await api.tabs.executeScript(cur.id, {
              code: `${VISIBILITY_SHIELD_CODE}; (${pageInspectReady.toString()})()`,
              frameId: 0
            }).catch(() => [null]);
            if (st?.pageError) {
              if (pageErrorHealCount < 2) {
                pageErrorHealCount += 1;
                if (pageErrorHealCount === 1) {
                  const [clickedRetry] = await api.tabs.executeScript(cur.id, {
                    code: `(() => { try { const b = [...document.querySelectorAll('button, [role="button"]')].find(el => /^(重试|重試|retry|try again|reload|refresh|刷新)$/i.test((el.innerText || el.textContent || '').trim())); if (b) { b.click(); return true; } } catch (_) {} return false; })()`,
                    frameId: 0
                  }).catch(() => [false]);
                  if (!clickedRetry) {
                    await api.tabs.update(cur.id, { url: MUSE_HOME_URL }).catch(() => {});
                  }
                } else {
                  await api.tabs.update(cur.id, { url: MUSE_HOME_URL }).catch(() => {});
                  if (api.tabs.reload) await api.tabs.reload(cur.id, { bypassCache: true }).catch(() => {});
                }
                await new Promise(r => setTimeout(r, 1200));
                continue;
              }
              m.status = 'unknown';
              m.lastError = 'Muse 页面渲染错误（自动恢复未成功，请点「看原窗」刷新）';
              throw Object.assign(Error(m.lastError), { code: 'page_error', accountId: cookieStoreId, retryable: true });
            }
            if (st?.captchaRequired) {
              m.status = 'captcha_required';
              m.lastError = '遇到人机验证拦截，已跳过等待人工处理';
              throw Object.assign(Error(m.lastError), { code: 'captcha_required', accountId: cookieStoreId });
            }
            if (st?.authRequired) {
              authTransientCount += 1;
              if (authTransientCount < 4) {
                await new Promise(r => setTimeout(r, 900));
                continue;
              }
              m.status = 'auth_required';
              m.lastError = 'Muse 账号未登录或登录已过期';
              throw Object.assign(Error(m.lastError), { code: 'auth_required', accountId: cookieStoreId });
            }
            authTransientCount = 0;
            if (st?.rateLimited) {
              m.status = 'cooldown';
              m.cooldownUntil = Date.now() + COOLDOWN_MS;
              m.lastError = 'Muse 请求频率受限';
              throw Object.assign(Error(m.lastError), { code: 'rate_limited', accountId: cookieStoreId, retryable: true });
            }
            if (st?.ready) {
              if (m.status !== 'busy') m.status = 'ready';
              m.lastOkAt = Date.now();
              m.lastError = '';
              m.threadChars = Number(st.threadChars || 0);
              await api.tabs.executeScript(cur.id, { file: 'src/muse-native-overlay.js', frameId: 0 }).catch(() => {});
              await api.tabs.executeScript(cur.id, {
                code: `(() => { try { return window.BAMMuseNativeOverlay?.mountOrUpdateHud?.(${JSON.stringify({ alias: m.label || '' })}); } catch (_) { return null; } })()`,
                frameId: 0
              }).catch(() => {});
              return cur;
            }
            notReadyCompleteCount += 1;
            if (!redirectedSubpage && notReadyCompleteCount >= 4 && !/^https:\/\/(?:www\.)?muse\.ai\/(?:$|chats?\/|\?)/i.test(cur.url || '')) {
              redirectedSubpage = true;
              await api.tabs.update(cur.id, { url: MUSE_HOME_URL }).catch(() => {});
              await new Promise(r => setTimeout(r, 600));
              continue;
            }
          }
          await new Promise(r => setTimeout(r, 800));
        }

        const [lastSt] = await api.tabs.executeScript(tab.id, {
          code: `(${pageInspectReady.toString()})()`,
          frameId: 0
        }).catch(() => [null]);
        if (lastSt?.authRequired) {
          m.status = 'auth_required';
          m.lastError = 'Muse 账号未登录或登录已过期';
          throw Object.assign(Error(m.lastError), { code: 'auth_required', accountId: cookieStoreId });
        }
        if (lastSt?.captchaRequired) {
          m.status = 'captcha_required';
          m.lastError = '遇到人机验证拦截，已跳过等待人工处理';
          throw Object.assign(Error(m.lastError), { code: 'captcha_required', accountId: cookieStoreId });
        }
        if (lastSt?.connecting || lastSt?.prehydrated) {
          m.status = 'cooldown';
          m.cooldownUntil = Date.now() + 90000;
          m.lastError = 'Muse 页面连接或水合超时';
          throw Object.assign(Error(m.lastError), { code: 'connect_timeout', accountId: cookieStoreId, retryable: true });
        }
        throw Object.assign(Error('Muse 聊天输入框加载超时（请检查代理网络或账号登录态）'), { code: 'load_timeout', accountId: cookieStoreId, retryable: true });
      })().finally(() => workerTabOpening.delete(cookieStoreId));
      workerTabOpening.set(cookieStoreId, p);
      return p;
    }

    function pickCandidateIds(accounts, opts = {}) {
      const { conversationKey = '', role = 'chat', preferredAccountId = '', exclude = new Set() } = opts;
      const now = Date.now();
      const convKey = String(conversationKey || '').trim();
      const boundId = convKey ? (convAffinity.get(convKey) || '') : '';

      // 1. If this batch/draft already owns an exclusive Muse account, ALWAYS keep using ONLY that account unless it failed/died
      if (boundId && !exclude.has(boundId)) {
        const boundAcct = accounts.find(a => a.id === boundId);
        if (boundAcct && boundAcct.status !== 'auth_required' && boundAcct.status !== 'captcha_required' && !(boundAcct.status === 'cooldown' && boundAcct.cooldownUntil > now) && boundAcct.status !== 'busy') {
          return [boundAcct];
        }
      }

      const isHealthyIdle = a => {
        if (exclude.has(a.id)) return false;
        if (a.status === 'busy' || a.status === 'auth_required' || a.status === 'captcha_required') return false;
        if (a.status === 'cooldown' && a.cooldownUntil > now) return false;
        return true;
      };

      // 2. Strictly filter out accounts reserved by OTHER batches (1 Account = at most 1 Batch)
      let usable = accounts.filter(a => {
        if (!isHealthyIdle(a)) return false;
        const owner = accountReservedFor.get(a.id);
        if (owner && owner !== convKey) return false;
        return true;
      });

      // Emergency fallback ONLY if all 30+ accounts are simultaneously bound to active batches and role !== 'harvest'
      if (!usable.length && role !== 'harvest') {
        usable = accounts.filter(isHealthyIdle);
      }
      if (!usable.length) return [];

      // Harvest mode only queries the explicitly requested idle unreserved veteran account
      if (role === 'harvest' && preferredAccountId) {
        const vet = usable.find(a => a.id === preferredAccountId);
        return vet ? [vet] : [];
      }

      const ordered = [];
      const pushIf = id => {
        const found = usable.find(a => a.id === id);
        if (found && !ordered.some(x => x.id === id)) ordered.push(found);
      };

      if (preferredAccountId) pushIf(preferredAccountId);
      if (boundId) pushIf(boundId);

      const warmReady = usable.filter(a => a.status === 'ready');
      const lightReady = warmReady.filter(a => (a.threadChars || 0) <= 12000);
      const heavyReady = warmReady.filter(a => (a.threadChars || 0) > 12000);
      const coldUnknown = usable.filter(a => a.status !== 'ready');

      lightReady.sort((a, b) => (a.threadChars || 0) - (b.threadChars || 0) || (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
      heavyReady.sort((a, b) => (a.threadChars || 0) - (b.threadChars || 0) || (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
      const rotated = [];
      if (coldUnknown.length) {
        const start = rrCursor % coldUnknown.length;
        for (let i = 0; i < coldUnknown.length; i++) {
          rotated.push(coldUnknown[(start + i) % coldUnknown.length]);
        }
        rrCursor = (rrCursor + 1) % Math.max(1, coldUnknown.length);
      }

      const poolOrder = [...lightReady, ...rotated, ...heavyReady];
      for (const item of poolOrder) pushIf(item.id);
      return ordered;
    }

    // Runs inside https://muse.ai/ to read conversation baseline OR stream progress after sending

    async function runAskOnContainer(account, payload, job) {
      const m = getMeta(account.id, account.label);
      m.status = 'busy';
      m.lastUsedAt = Date.now();
      m.useCount += 1;

      let handoffToBg = false;
      let activeTabId = null;
      let releaseTabGuard = null;
      try {
        const tab = await ensureWorkerTab(account.id, account.label, false, Boolean(payload.freshThread));
        activeTabId = tab.id;
        releaseTabGuard = await acquireMuseTabActiveGuard(tab.id);
        await execTabScriptWithTimeout(tab.id, { code: `(${pageDismissMusesPromo.toString()})()`, frameId: 0 }, 8000).catch(() => null);
        const prompt = String(payload.prompt || '').trim();
        const useClean = Boolean(payload.cleanPrompt);
        const reqHeader = '[MUSE_REQ_' + Date.now().toString(36) + ']';
        const submitPromptText = useClean ? prompt : `${reqHeader}\n${prompt}`;
        const images = Array.isArray(payload.images) ? payload.images : [];
        const linesNonEmpty = prompt.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const firstLine = linesNonEmpty[0] || prompt;
        const lastLine = linesNonEmpty[linesNonEmpty.length - 1] || firstLine;
        const promptSnippet = useClean ? firstLine.slice(0, 48) : reqHeader;
        const promptTail = useClean ? lastLine.slice(0, 48) : '';
        const promptEndAnchor = '';

        // Anti-turn-collision serial guard: if previous turn is still generating (hasStopBtn / active tool card), wait before capturing baseline
        let [baseSnap] = await api.tabs.executeScript(tab.id, {
          code: `(${pageSnapshotAndStream.toString()})(${JSON.stringify({ mode: 'baseline' })})`,
          frameId: 0
        });
        const collisionWaitStart = Date.now();
        while ((baseSnap?.hasStopBtn || baseSnap?.hasActiveToolCard || baseSnap?.hasPendingApprovalBtn) && (Date.now() - collisionWaitStart < 120000)) {
          if (job.cancelled) throw Object.assign(Error('用户取消了当前请求'), { code: 'cancelled', retryable: false });
          await new Promise(r => setTimeout(r, 250));
          [baseSnap] = await api.tabs.executeScript(tab.id, {
            code: `(${pageSnapshotAndStream.toString()})(${JSON.stringify({ mode: 'baseline' })})`,
            frameId: 0
          }).catch(() => [baseSnap]);
        }
        const baselineTextLen = baseSnap?.baselineTextLen || 0;
        const baselineUserCount = baseSnap?.baselineUserCount || 0;
        const baselineAssistantCount = baseSnap?.baselineAssistantCount || 0;
        const baselineFailBadgeCount = baseSnap?.baselineFailBadgeCount || 0;
        const baselineDeliveringBadgeCount = baseSnap?.baselineDeliveringBadgeCount || 0;
        const baselineMarkerTail = baseSnap?.baselineMarkerTail || '';

        const askSubmitTimeoutMs = Math.max(75000, 45000 + images.length * 15000);
        let askSubmitTimedOut = false;
        const [submitRes] = await execTabScriptWithTimeout(tab.id, {
          code: `(${pageSubmitPromptAndImages.toString()})(${JSON.stringify({ prompt: submitPromptText, images })})`,
          frameId: 0
        }, askSubmitTimeoutMs).catch(err => {
          if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) askSubmitTimedOut = true;
          return [{ ok: false, error: String(err && err.message || err) }];
        });
        if (askSubmitTimedOut) {
          if (api.tabs.reload) await api.tabs.reload(tab.id).catch(() => {});
          m.status = 'unknown';
          throw Object.assign(Error(`Muse 提交超时 (${Math.round(askSubmitTimeoutMs / 1000)}s)`), { code: 'submit_timeout', retryable: true });
        }
        if (!submitRes || !submitRes.ok) {
          if (submitRes?.authRequired) {
            m.status = 'auth_required';
            m.lastError = submitRes.error || '未登录';
          } else {
            m.status = 'unknown';
          }
          throw Object.assign(Error(submitRes?.error || '发送 Muse 消息失败'), { code: 'submit_failed', retryable: true });
        }

        if (payload.conversationKey) bindAccountToConv(payload.conversationKey, account.id);
        job.accountId = account.id;
        job.accountLabel = m.label;
        job.attachDebug = submitRes;
        job.submitted = true;
        job.status = 'streaming';
        job.updatedAt = Date.now();

        const streamUntilComplete = async () => {
          const maxWallMs = 600000;
          const effectiveWallMs = payload.submitOnly === true
            ? maxWallMs
            : Math.min(maxWallMs, Math.max(5000, Number(payload.timeoutMs) || maxWallMs));
          const idleTimeoutMs = Math.min(effectiveWallMs, Math.max(90000, Number(payload.idleTimeoutMs || 90000)));
          const startAt = Date.now();
          let lastText = '';
          let lastChangeAt = Date.now();
          let lastAliveAt = Date.now();
          let lastToolBusyAt = 0;
          let stableCount = 0;
          let sawAssist = false;

          try {
            while (Date.now() - startAt < effectiveWallMs) {
              if (job.cancelled) throw Object.assign(Error('用户取消了当前请求'), { code: 'cancelled', retryable: false });
              await waitForLiveOrTimeout(account.id, livePorts.has(account.id) ? 200 : 120);

              const [st] = await api.tabs.executeScript(tab.id, {
                code: `(${pageSnapshotAndStream.toString()})(${JSON.stringify({
                  promptSnippet,
                  promptTail,
                  promptEndAnchor,
                  sentPromptRaw: submitPromptText.slice(-300),
                  baselineTextLen,
                  baselineUserCount,
                  baselineAssistantCount,
                  baselineFailBadgeCount,
                  baselineDeliveringBadgeCount,
                  baselineMarkerTail
                })})`,
                frameId: 0
              }).catch(err => [{ ok: false, tabErr: String(err && err.message || err) }]);

              if (!st || !st.ok) {
                throw Object.assign(Error(st?.tabErr || st?.error || '读取 Muse 页面状态失败'), { code: 'stream_read_error', retryable: !lastText });
              }
              if (st.captchaHit) {
                m.status = 'captcha_required';
                m.lastError = '会话触发人机验证';
                throw Object.assign(Error('该 Muse 账号触发人机验证，已自动切换账号'), { code: 'captcha_required', retryable: !lastText });
              }
              if (st.rateHit && !st.replyText) {
                m.status = 'cooldown';
                m.cooldownUntil = Date.now() + COOLDOWN_MS;
                m.lastError = '触发频率限制，冷却 90s';
                throw Object.assign(Error('该 Muse 账号请求过频，已切换其他账号'), { code: 'rate_limited', retryable: true });
              }

              const elapsedMs = Date.now() - startAt;
              const genuineDeliveryFail = !sawAssist && !lastText && st.deliveryFailed && elapsedMs > 6000;
              const genuineDeliveringStuck = !sawAssist && !lastText && st.stillDelivering && elapsedMs > 30000;
              if (st.pageErrorHit || genuineDeliveryFail || genuineDeliveringStuck) {
                if (!payload._retriedDeadGateway) {
                  log('warn', `检测到 Muse 异常或未送达 (${st.pageErrorHit ? '页面错误' : genuineDeliveryFail ? '新增未确认送达徽标' : '仍在发送中超时'})，自动刷新重连并重发一次`);
                  if (api.tabs.reload) await api.tabs.reload(tab.id).catch(() => {});
                  await new Promise(r => setTimeout(r, 1500));
                  m.status = 'ready';
                  return await runAskOnContainer(account, { ...payload, submitOnly: false, onComplete: null, _retriedDeadGateway: true }, job);
                }
                throw Object.assign(Error('Muse 消息未确认送达（网关连接中断且重试失败）'), { code: 'delivery_failed', retryable: true });
              }

              if (!st.userAppeared && (Date.now() - startAt > 25000)) {
                break;
              }
              if (st.hasAssistRole || st.gainedAssistantTurn || st.siblingTurnFound || st.replyText) sawAssist = true;
              const curText = sawAssist ? String(st.replyText || '') : '';
              const hasActiveToolCard = Boolean(st.hasActiveToolCard || st.hasPendingApprovalBtn);
              const mcpBusy = checkAccountBusyInMcp(account.id);
              const generating = !!(st.hasStopBtn || st.busyEl || st.stillThinkingHint || hasActiveToolCard || mcpBusy);

              if (hasActiveToolCard || mcpBusy) {
                lastToolBusyAt = Date.now();
                stableCount = 0;
              }

              if (generating) {
                lastAliveAt = Date.now();
                if (!curText && typeof payload.onStream === 'function') {
                  try { payload.onStream(''); } catch (_) {}
                }
              }

              if (curText && curText !== lastText) {
                lastText = curText;
                lastChangeAt = Date.now();
                lastAliveAt = Date.now();
                stableCount = 0;
                job.text = curText;
                job.conversationUrl = st.url || tab.url || '';
                job.updatedAt = Date.now();
                if (typeof payload.onStream === 'function') {
                  try { payload.onStream(curText); } catch (_) {}
                }
              } else if (curText) {
                if (!generating) stableCount += 1;
                else stableCount = 0;
              }

              if (!generating && (Date.now() - lastAliveAt > idleTimeoutMs)) {
                break;
              }

              // Done condition: assistant reply appeared, settled (120ms micro-debounce), and no active stop/streaming/tool-card/MCP-busy signal
              const quietMs = Date.now() - lastChangeAt;
              const toolCoolMs = lastToolBusyAt > 0 ? (Date.now() - lastToolBusyAt) : Infinity;
              const postToolSettled = lastToolBusyAt === 0 || toolCoolMs >= 120 || stableCount >= 2;
              const hasCompleteIntakeJson = payload.role === 'intake'
                && /```(?:json)?[\s\S]*\{[\s\S]*"tasks"\s*:\s*\[[\s\S]*\][\s\S]*\}[\s\S]*```/i.test(lastText);
              const settledAfterOutput = hasCompleteIntakeJson
                ? quietMs >= 120
                : ((st.gainedAssistantTurn && quietMs >= 120) || stableCount >= 2 || quietMs >= 120);
              if (sawAssist && lastText && !generating && !hasActiveToolCard && !mcpBusy && postToolSettled && settledAfterOutput) {
                m.status = 'ready';
                m.liveGenerating = false;
                m.lastOkAt = Date.now();
                m.lastError = '';
                m.threadChars = Number(st.baselineTextLenNow || m.threadChars || 0);
                job.text = lastText;
                job.conversationUrl = st.url || tab.url || '';
                job.status = 'done';
                job.updatedAt = Date.now();
                emitAccountIdle(account.id);
                return job;
              }
            }

            if (sawAssist && lastText.length > 20 && !checkAccountBusyInMcp(account.id)) {
              m.status = 'ready';
              m.liveGenerating = false;
              job.text = lastText;
              job.status = 'done';
              job.updatedAt = Date.now();
              emitAccountIdle(account.id);
              return job;
            }
            m.status = 'cooldown';
            m.liveGenerating = false;
            m.cooldownUntil = Date.now() + 60000;
            m.threadChars = Math.max(m.threadChars || 0, baselineTextLen || 50000);
            m.lastError = '等待回复超时，已切换其他容器';
            throw Object.assign(Error('等待 Muse 回复超时'), { code: 'reply_timeout', retryable: true, submitted: true });
          } catch (postSubmitErr) {
            if (postSubmitErr && typeof postSubmitErr === 'object') postSubmitErr.submitted = true;
            throw postSubmitErr;
          } finally {
            if (handoffToBg && releaseTabGuard) {
              const rel = releaseTabGuard;
              releaseTabGuard = null;
              await rel().catch(() => {});
            }
            if (m.status === 'busy') {
              m.status = 'ready';
              m.liveGenerating = false;
              emitAccountIdle(account.id);
            }
          }
        };

        if (payload.submitOnly === true) {
          handoffToBg = true;
          job._bgPromise = streamUntilComplete()
            .then(doneJob => {
              if (typeof payload.onComplete === 'function') {
                try { payload.onComplete(doneJob); } catch (_) {}
              }
              return doneJob;
            })
            .catch(bgErr => {
              job.status = 'error';
              job.error = String(bgErr && bgErr.message || bgErr || 'Muse 后台流式接收失败');
              job.updatedAt = Date.now();
              if (typeof payload.onComplete === 'function') {
                try { payload.onComplete(job); } catch (_) {}
              }
            });
          return {
            ok: true,
            submitted: true,
            jobId: job.jobId,
            status: job.status,
            accountId: job.accountId,
            accountLabel: job.accountLabel
          };
        }

        const doneJob = await streamUntilComplete();
        if (typeof payload.onComplete === 'function') {
          try { payload.onComplete(doneJob); } catch (_) {}
        }
        return doneJob;
      } finally {
        if (!handoffToBg && releaseTabGuard) {
          const rel = releaseTabGuard;
          releaseTabGuard = null;
          await rel().catch(() => {});
        }
        if (!handoffToBg && m.status === 'busy') {
          m.status = 'ready';
          m.liveGenerating = false;
          emitAccountIdle(account.id);
        }
      }
    }

    async function executeJob(job, payload) {
      const tried = new Set();
      let lastErr = null;
      const convKey = String(payload.conversationKey || '').trim();
      const initialBoundId = convKey ? (convAffinity.get(convKey) || '') : '';

      // If this batch's dedicated Muse account is momentarily busy finishing the previous turn, wait briefly instead of splitting the batch!
      if (initialBoundId) {
        const waitDeadline = Date.now() + 14000;
        while (Date.now() < waitDeadline && getMeta(initialBoundId).status === 'busy') {
          await new Promise(r => setTimeout(r, 250));
        }
      }

      // Strict mode: target one exact manually-assigned leader/member container (any group)
      if (payload.strictAccount && payload.accountId) {
        const { accounts: allAccts } = await listAllContainers();
        const target = allAccts.find(a => a.id === payload.accountId);
        if (!target) {
          job.status = 'error';
          job.error = `找不到指定的容器账号 (${payload.accountId})`;
          job.updatedAt = Date.now();
          throw Error(job.error);
        }
        const waitDeadline = Date.now() + 20000;
        while (Date.now() < waitDeadline && getMeta(target.id).status === 'busy') {
          await new Promise(r => setTimeout(r, 250));
        }
        try {
          return await runAskOnContainer(target, payload, job);
        } catch (err) {
          job.status = 'error';
          job.error = String(err && err.message || err || 'Muse 调用失败');
          job.updatedAt = Date.now();
          throw err;
        }
      }

      for (let attempt = 0; attempt < 3; attempt++) {
        const { accounts } = await listMuseContainers();
        const candidates = pickCandidateIds(accounts, {
          conversationKey: convKey,
          role: payload.role || 'chat',
          preferredAccountId: payload.accountId || '',
          exclude: tried
        });
        if (!candidates.length) {
          lastErr = lastErr || Error('Muse 分组中暂无可用容器账号（均在忙碌、未登录或冷却中）');
          break;
        }
        const acct = candidates[0];
        tried.add(acct.id);
        if (initialBoundId && acct.id !== initialBoundId) {
          job.failoverFrom = initialBoundId;
        }
        try {
          return await runAskOnContainer(acct, payload, job);
        } catch (err) {
          lastErr = err;
          log('warn', `账号 ${acct.label} 调用失败（第 ${attempt + 1} 次）：${err.message}`);
          if (err?.retryable === false) break;
        }
      }
      job.status = 'error';
      job.error = String(lastErr && lastErr.message || lastErr || 'Muse 调用失败');
      job.updatedAt = Date.now();
      throw lastErr || Error(job.error);
    }

    async function warmup(count = 2, opts = {}) {
      if (!opts || opts.explicit !== true) {
        return { ok: true, skipped: true, reason: 'on_demand_only', warmed: [] };
      }
      const n = Math.min(6, Math.max(1, Number(count) || 2));
      const { group, accounts } = await listMuseContainers();
      if (!group) return { ok: false, error: '未找到名称为 Muse 的分组', warmed: [] };
      const picked = pickCandidateIds(accounts, { role: 'chat' }).slice(0, n);
      const warmed = [];
      for (const a of picked) {
        try {
          await ensureWorkerTab(a.id, a.label, false);
          warmed.push({ id: a.id, label: a.label, status: getMeta(a.id).status });
        } catch (err) {
          warmed.push({ id: a.id, label: a.label, status: getMeta(a.id).status, error: err.message });
        }
      }
      return { ok: true, group, warmed };
    }

    async function ask(payload = {}) {
      pruneJobs();
      const prompt = String(payload.prompt || '').trim();
      if (!prompt) throw Error('prompt 不能为空');

      if (!payload.strictAccount) {
        const { group, accounts } = await listMuseContainers();
        if (!group || !accounts.length) {
          throw Error('「火狐多账户管理」中未找到 Muse 分组或该分组暂无容器');
        }
      }

      const jobId = `mj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const job = {
        jobId,
        status: 'sending',
        text: '',
        error: '',
        accountId: '',
        accountLabel: '',
        conversationUrl: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        cancelled: false
      };
      jobs.set(jobId, job);

      if (payload.async) {
        void executeJob(job, payload).catch(() => {});
        // Wait briefly (up to 350ms) so fast failure/selection populates accountLabel immediately if available
        await new Promise(r => setTimeout(r, 120));
        return {
          ok: true,
          async: true,
          jobId,
          status: job.status,
          accountId: job.accountId,
          accountLabel: job.accountLabel
        };
      }

      const execRes = await executeJob(job, payload);
      if (payload.submitOnly === true) {
        return {
          ok: true,
          submitted: true,
          jobId,
          status: job.status,
          accountId: job.accountId || execRes?.accountId || '',
          accountLabel: job.accountLabel || execRes?.accountLabel || ''
        };
      }
      return {
        ok: true,
        jobId,
        status: job.status,
        text: job.text,
        accountId: job.accountId,
        accountLabel: job.accountLabel,
        conversationUrl: job.conversationUrl
      };
    }

    function getJob(jobId, since = 0) {
      pruneJobs();
      const j = jobs.get(String(jobId || ''));
      if (!j) return { ok: false, error: 'Muse 任务不存在或已过期' };
      const cursor = Math.max(0, Number(since) || 0);
      const fullText = j.text || '';
      const delta = cursor <= fullText.length ? fullText.slice(cursor) : fullText;
      return {
        ok: j.status !== 'error',
        jobId: j.jobId,
        status: j.status,
        text: fullText,
        delta,
        nextCursor: fullText.length,
        accountId: j.accountId,
        accountLabel: j.accountLabel,
        failoverFrom: j.failoverFrom || '',
        conversationUrl: j.conversationUrl,
        attachDebug: j.attachDebug || null,
        error: j.error || ''
      };
    }

    async function resetConversation(body = {}) {
      const convKey = String(body.conversationKey || '').trim();
      const prevId = releaseConvBinding(convKey, true);
      const { accounts } = await listMuseContainers();
      const candidates = pickCandidateIds(accounts, {
        conversationKey: convKey,
        role: 'chat',
        exclude: prevId && accounts.length > 1 ? new Set([prevId]) : new Set()
      });
      const next = candidates[0] || null;
      if (next && convKey) bindAccountToConv(convKey, next.id);
      if (next) void ensureWorkerTab(next.id, next.label, false, true).catch(() => {});
      return {
        ok: true,
        previousAccountId: prevId || '',
        nextAccountId: next ? next.id : '',
        nextAccountLabel: next ? next.label : ''
      };
    }

    async function releaseConversation(body = {}) {
      const convKey = String(body.conversationKey || '').trim();
      const releasedAccountId = releaseConvBinding(convKey, true);
      return { ok: true, conversationKey: convKey, releasedAccountId };
    }

    async function rebindConversation(body = {}) {
      const fromKey = String(body.fromKey || '').trim();
      const toKey = String(body.toKey || '').trim();
      const explicitAccountId = String(body.accountId || '').trim();
      const acctId = (fromKey && convAffinity.get(fromKey)) || explicitAccountId || '';
      if (fromKey && fromKey !== toKey) {
        convAffinity.delete(fromKey);
      }
      if (acctId && toKey) {
        bindAccountToConv(toKey, acctId);
      }
      return { ok: true, fromKey, toKey, accountId: acctId };
    }

    async function getPoolStatus() {
      const { group, accounts } = await listMuseContainers();
      const readyCount = accounts.filter(a => a.status === 'ready').length;
      const unusableCount = accounts.filter(a => a.status === 'auth_required' || a.status === 'captcha_required').length;
      const reservedCount = accounts.filter(a => !!a.reservedFor).length;
      return {
        ok: true,
        groupName: group?.name || 'Muse',
        groupId: group?.id || '',
        total: accounts.length,
        readyCount,
        reservedCount,
        availableCount: Math.max(0, accounts.length - unusableCount),
        unusableCount,
        accounts
      };
    }

    async function focusAccountTab(accountId, label = '') {
      if (!accountId) throw Error('缺少账号 ID');
      let tab = await findExistingMuseTab(accountId);
      if (!tab) {
        tab = await api.tabs.create({ url: MUSE_HOME_URL, cookieStoreId: accountId, active: true });
        const m = getMeta(accountId, label);
        m.tabId = tab.id;
      } else {
        if (api.tabs.show) await api.tabs.show([tab.id]).catch(() => {});
        await api.tabs.update(tab.id, { active: true }).catch(() => {});
      }
      if (tab.windowId != null) {
        await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return { ok: true, tabId: tab.id, url: tab.url || MUSE_HOME_URL };
    }

    async function sleepAccountTab(accountId) {
      if (!accountId) return { ok: false };
      const tab = await findExistingMuseTab(accountId);
      const m = getMeta(accountId);
      if (tab && tab.id != null) {
        await api.tabs.remove(tab.id).catch(() => {});
      }
      m.tabId = null;
      if (m.status === 'ready' || m.status === 'busy') m.status = 'unknown';
      return { ok: true, accountId };
    }


    async function ensureOverlayAndRunOnTab(tabId, opts = {}) {
      if (!api?.tabs?.executeScript) return null;
      return await withMuseTabActiveGuard(tabId, async () => {
        const [hasMod] = await api.tabs.executeScript(tabId, {
          code: 'Boolean(window.BAMMuseNativeOverlay && typeof window.BAMMuseNativeOverlay.evaluateAutoApproveOnDocument === "function")',
          frameId: 0
        }).catch(() => [false]);
        if (!hasMod) {
          await api.tabs.executeScript(tabId, { file: 'src/muse-native-overlay.js', frameId: 0 }).catch(() => {});
        }
        const [res] = await api.tabs.executeScript(tabId, {
          code: `(() => {
            if (window.BAMMuseNativeOverlay && typeof window.BAMMuseNativeOverlay.evaluateAutoApproveOnDocument === 'function') {
              return window.BAMMuseNativeOverlay.evaluateAutoApproveOnDocument(${JSON.stringify(opts)});
            }
            return (${pageAutoApproveOnce.toString()})();
          })()`,
          frameId: 0
        }).catch(() => [null]);
        return res;
      });
    }

    async function autoApproveForAccounts(entries = [], opts = {}) {
      const results = [];
      for (const item of entries) {
        const id = typeof item === 'string' ? item : String(item?.id || '').trim();
        if (!id) continue;
        const tab = await findExistingMuseTab(id);
        if (!tab || tab.discarded) continue;
        const roleMeta = (item && typeof item === 'object')
          ? { role: item.role || 'member', alias: item.alias || '', groupName: item.groupName || '', roleLabel: item.roleLabel || '' }
          : null;
        const r = await ensureOverlayAndRunOnTab(tab.id, {
          roleMeta,
          autoApprove: opts.autoApprove !== false
        });
        if (r && (r.clicked || r.blocked)) {
          results.push(Object.assign({ accountId: id }, r));
        }
      }
      return results;
    }

    async function autoApproveAllOpenTabs(entries = [], opts = {}) {
      const results = [];
      const metaById = new Map();
      for (const item of entries) {
        const id = typeof item === 'string' ? item : String(item?.id || '').trim();
        if (!id) continue;
        metaById.set(id, (item && typeof item === 'object')
          ? { role: item.role || 'member', alias: item.alias || '', groupName: item.groupName || '', roleLabel: item.roleLabel || '' }
          : null);
      }
      const tabs = await (api?.tabs?.query?.({}) || Promise.resolve([])).catch(() => []);
      const seenTabs = new Set();
      for (const t of tabs) {
        if (!t || t.discarded || !isMuseAppUrl(t.url)) continue;
        seenTabs.add(t.id);
        const cid = String(t.cookieStoreId || '').trim();
        const r = await ensureOverlayAndRunOnTab(t.id, {
          roleMeta: metaById.get(cid) || null,
          autoApprove: opts.autoApprove !== false
        });
        if (r && (r.clicked || r.blocked)) {
          results.push(Object.assign({ accountId: cid, tabId: t.id }, r));
        }
      }
      for (const [id, roleMeta] of metaById.entries()) {
        const tab = await findExistingMuseTab(id);
        if (!tab || tab.discarded || seenTabs.has(tab.id)) continue;
        const r = await ensureOverlayAndRunOnTab(tab.id, {
          roleMeta,
          autoApprove: opts.autoApprove !== false
        });
        if (r && (r.clicked || r.blocked)) {
          results.push(Object.assign({ accountId: id, tabId: tab.id }, r));
        }
      }
      return results;
    }

    async function stopAccountGeneration(accountId) {
      const id = String(accountId || '').trim();
      if (!id) return { ok: false, stopped: false };
      for (const j of jobs.values()) {
        if (j && j.accountId === id && j.status !== 'done' && j.status !== 'error') {
          j.cancelled = true;
        }
      }
      let stopped = false;
      const tabs = await (api?.tabs?.query?.({}) || Promise.resolve([])).catch(() => []);
      for (const t of tabs) {
        if (!t || t.discarded || t.cookieStoreId !== id || !isMuseAppUrl(t.url)) continue;
        const [clicked] = await api.tabs.executeScript(t.id, {
          code: `(() => {
            const btn = [...document.querySelectorAll('button')].find(b => {
              const r = b.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return false;
              const txt = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
              return /^(停止|Stop|停止生成|Stop generating)$/i.test(txt);
            });
            if (btn) { btn.click(); return true; }
            return false;
          })()`,
          frameId: 0
        }).catch(() => [false]);
        if (clicked) stopped = true;
      }
      const m = poolState.get(id);
      if (m) {
        m.status = 'ready';
        m.liveGenerating = false;
        emitAccountIdle(id);
      }
      return { ok: true, stopped };
    }

    async function syncOpenTabsSnapshot(accountIds = []) {
      const allow = Array.isArray(accountIds) && accountIds.length ? new Set(accountIds.map(x => String(x || '').trim()).filter(Boolean)) : null;
      const tabs = await (api?.tabs?.query?.({}) || Promise.resolve([])).catch(() => []);
      const snapshots = [];
      for (const t of tabs) {
        if (!t || t.discarded || !isMuseAppUrl(t.url)) continue;
        const cid = String(t.cookieStoreId || '').trim();
        if (!cid || (allow && !allow.has(cid))) continue;
        const [snap] = await api.tabs.executeScript(t.id, {
          code: `(() => {
            const PERM_RE = /显示批准详情|已允许\\s*·|这项任务的网络访问权限|在\\s*Google\\s*云端硬盘中管理分享权限|已允许这项任务/;
            const SKIP_BTN_RE = /^(?:傳達心情|传达心情|留下心情|回覆|回复|更多選項|更多选项|在資料庫中顯示|在数据库中显示|傳送訊息|发送消息|Copy code|複製程式碼|复制代码|允许|Allow|Approve|继续|Run)$/i;
            const ROLE_HEAD_RE = /^(用戶訊息|用户消息|你|You|助理訊息|助理消息|助手消息|User message|Assistant message)[:：]?$/i;
            const USER_ROLE_RE = /^(?:用戶訊息|用户消息|你|You|User message)/i;
            const composer = document.querySelector('textarea, [contenteditable="true"]');
            const rootMain = document.querySelector('main, [role="main"]') || document.body;
            const stopBtn = [...rootMain.querySelectorAll('button, [role="button"]')].find(b => {
              const r = b.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return false;
              const txt = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).trim();
              return /^(停止|Stop|停止生成|Stop generating|中斷|中断)$/i.test(txt);
            });
            const activeToolCard = [...rootMain.querySelectorAll('[data-hatch-tool-card]')].some(c => {
              const stAttr = (c.getAttribute('data-status') || c.getAttribute('data-state') || '').toLowerCase();
              if (c.getAttribute('aria-busy') === 'true' || /^(?:running|pending|loading|executing|in_progress|streaming)$/.test(stAttr)) return true;
              if (c.querySelector('[aria-busy="true"], [role="progressbar"], .animate-spin, svg.animate-spin')) return true;
              return [...c.querySelectorAll('button, [role="button"]')].some(b => {
                if (b.disabled) return false;
                const r = b.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return false;
                const bt = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim();
                return /^(?:allow|allow once|allow always|always allow|approve|允许|允許|允许一次|允許一次|始终允许|始終允許|批准)$/i.test(bt);
              });
            });
            const bodyTxt = (document.body?.innerText || '').slice(0, 2000);
            const needLogin = /登录|Sign in|Log in/i.test(bodyTxt) && !composer;
            const pageError = /Something went wrong|出错了|無法載入|无法加载/i.test(bodyTxt) && !composer;

            const TURN_BTN_SEL = 'button[aria-label="回覆"], button[aria-label="回复"], button[aria-label="複製回覆"], button[aria-label="复制回复"], button[aria-label="傳達心情"], button[aria-label="传达心情"], button[aria-label="留下心情"], button[aria-label="Reply"], button[aria-label="Copy response"]';
            const isComposerRel = el => !!(composer && (el === composer || el.contains(composer) || composer.contains(el)));
            const isAfterComposer = el => !!(composer && (composer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
            const isSidebarPane = el => !!(el && (el.matches?.('aside, nav, [role="complementary"]') || el.querySelector?.('aside, nav, [role="complementary"], [data-testid*="activity"], [data-testid*="sidebar"]')));

            const extractSubtree = subRoot => {
              const parts = [];
              const walk = node => {
                if (!node) return;
                if (node.nodeType === 3) { parts.push(node.nodeValue || ''); return; }
                if (node.nodeType !== 1) return;
                const tag = node.tagName;
                if (tag === 'ASIDE' || tag === 'NAV' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG') return;
                if (isComposerRel(node)) return;
                if (node.getAttribute?.('aria-hidden') === 'true' || node.hasAttribute?.('hidden') || node.getAttribute?.('data-hatch-composer-chrome')) return;
                if (tag !== 'MAIN' && tag !== 'BODY' && node.getAttribute?.('role') !== 'main') {
                  const nt = (node.textContent || '').trim();
                  if (nt.length > 0 && nt.length < 400 && PERM_RE.test(nt) && !node.querySelector?.(TURN_BTN_SEL)) return;
                }
                if (tag === 'BUTTON' || node.getAttribute?.('role') === 'button') {
                  const al = (node.getAttribute('aria-label') || '').trim();
                  const bt = (node.innerText || node.textContent || '').trim();
                  if (SKIP_BTN_RE.test(al) || SKIP_BTN_RE.test(bt) || /在資料庫中顯示|複製程式碼|Copy code/i.test(bt)) return;
                }
                const leafTxt = (node.textContent || '').trim();
                if ((node.classList?.contains('sr-only') && ROLE_HEAD_RE.test(leafTxt))
                  || ((tag === 'SPAN' || tag === 'H5' || tag === 'H6' || tag === 'DIV') && node.childNodes.length <= 1 && /^(用戶訊息|用户消息|你|You|助理訊息|助理消息|助手消息|User message|Assistant message)[:：]$/i.test(leafTxt))) {
                  parts.push('\\n@@ROLE_MARK:' + leafTxt + '@@\\n');
                  return;
                }
                if (tag === 'PRE') {
                  const codeEl = node.querySelector('code');
                  const lang = ((codeEl?.className || '').match(/language-([a-z0-9_-]+)/i) || [])[1] || '';
                  const rawCode = (codeEl ? codeEl.textContent : node.textContent) || '';
                  parts.push('\\n\`\`\`' + lang + '\\n' + rawCode.replace(/\\n+$/, '') + '\\n\`\`\`\\n');
                  return;
                }
                if (tag === 'BR') { parts.push('\\n'); return; }
                const isBlock = /^(DIV|P|LI|BLOCKQUOTE|H1|H2|H3|H4|H5|H6|TR)$/.test(tag);
                if (isBlock && parts.length && !String(parts[parts.length - 1]).endsWith('\\n')) parts.push('\\n');
                for (const ch of node.childNodes) walk(ch);
                if (isBlock && parts.length && !String(parts[parts.length - 1]).endsWith('\\n')) parts.push('\\n');
              };
              walk(subRoot);
              return parts.join('').replace(/\\n{3,}/g, '\\n\\n').trim();
            };

            const cleanTurnBody = raw => String(raw || '')
              .replace(/@@ROLE_MARK:[^@]+@@/g, '')
              .replace(/^\\s*(?:用戶訊息|用户消息|你|You|助理訊息|助理消息|助手消息|User message|Assistant message)\\s*[:：]?\\s*/i, '')
              .replace(/^\\s*(?:傳達心情|传达心情|留下心情|回覆|回复|更多選項|更多选项|在資料庫中顯示|在数据库中显示|傳送訊息|发送消息|Copy code|複製程式碼|复制代码)\\s*$/gm, '')
              .replace(/\\n{3,}/g, '\\n\\n')
              .trim();

            const userRoleEls = [...rootMain.querySelectorAll('.sr-only, span, h5, h6, div')].filter(node => {
              if (isComposerRel(node)) return false;
              const txt = (node.textContent || '').trim();
              if (node.classList?.contains('sr-only') && /^(用戶訊息|用户消息|你|You|User message)[:：]?$/i.test(txt)) return true;
              if (node.childNodes.length <= 1 && /^(用戶訊息|用户消息|你|You|User message)[:：]$/i.test(txt)) return true;
              return false;
            });

            const bubbles = [];
            if (userRoleEls.length > 0) {
              // Walk BOTTOM-UP from uEl (never top-down!) stopping BEFORE any ancestor that contains TURN_BTN_SEL or another userRoleEl,
              // so nested <article> wrappers containing [user + ai] NEVER get returned as the user bubble!
              const recentUserEls = userRoleEls.slice(-6);
              const findTurnRow = uEl => {
                let best = null;
                for (let cur = uEl; cur && cur !== rootMain; cur = cur.parentElement) {
                  if (isComposerRel(cur) || isSidebarPane(cur)) break;
                  if (cur.querySelector?.(TURN_BTN_SEL)) break;
                  if (userRoleEls.some(other => other !== uEl && cur.contains(other))) break;
                  best = cur;
                }
                return best;
              };

              let usedDomSplit = false;
              for (let i = 0; i < recentUserEls.length; i++) {
                const uEl = recentUserEls[i];
                const nextUEl = recentUserEls[i + 1] || null;
                const uRow = findTurnRow(uEl);
                if (!uRow) continue;
                usedDomSplit = true;
                const uBody = cleanTurnBody(extractSubtree(uRow));
                if (uBody && !PERM_RE.test(uBody)) bubbles.push({ role: 'user', text: uBody });
                const aiParts = [];
                let sib = uRow.nextElementSibling;
                while (sib) {
                  if (nextUEl && (sib === nextUEl || sib.contains(nextUEl))) break;
                  if (userRoleEls.some(other => other !== uEl && sib.contains(other))) break;
                  if (!isComposerRel(sib) && !isAfterComposer(sib) && !isSidebarPane(sib)) {
                    const t = cleanTurnBody(extractSubtree(sib));
                    if (t && !PERM_RE.test(t)) aiParts.push(t);
                  }
                  sib = sib.nextElementSibling;
                }
                if (aiParts.length > 0) {
                  bubbles.push({ role: 'ai', text: aiParts.join('\\n\\n') });
                }
              }

              if (!usedDomSplit) {
                const full = extractSubtree(rootMain);
                const toks = full.split(/@@ROLE_MARK:([^@]+)@@/);
                for (let i = 1; i < toks.length; i += 2) {
                  const roleLabel = (toks[i] || '').trim();
                  const body = cleanTurnBody(toks[i + 1] || '');
                  if (!body || PERM_RE.test(body)) continue;
                  bubbles.push({ role: USER_ROLE_RE.test(roleLabel) ? 'user' : 'ai', text: body });
                }
              }
            } else {
              for (const el of rootMain.querySelectorAll('[data-message-author-role]')) {
                if (el.querySelector('[data-message-author-role]')) continue;
                let txt = (el.innerText || el.textContent || '').trim();
                if (!txt || PERM_RE.test(txt)) continue;
                const roleAttr = (el.getAttribute('data-message-author-role') || '').toLowerCase();
                let role = roleAttr === 'user' ? 'user' : 'ai';
                const userPref = /^(?:你|You|用户消息|用戶訊息)\\s*[:：]\\s*\\n+/i.exec(txt);
                if (userPref) { role = 'user'; txt = txt.slice(userPref[0].length).trim(); }
                if (txt) bubbles.push({ role, text: txt });
              }
            }
            return { url: location.href, needLogin, pageError, generating: !!(stopBtn || activeToolCard), bubbles: bubbles.slice(-8) };
          })()`,
          frameId: 0
        }).catch(() => [null]);
        if (snap) snapshots.push({ accountId: cid, ...snap });
      }
      return snapshots;
    }

    async function syncHudOnAccounts(entries = []) {
      return await autoApproveForAccounts(entries, { autoApprove: false });
    }

    // ==================== Muses (https://muse.ai/) 视频生成专用驱动 ====================
    // 严格隔离侧边栏「Muses」分组（/^muses$/i），零自动登录、1账号1任务并发锁、正常按 lastUsedAt 升序轮询。

    function normalizeMusesStatus(rawStatus, cooldownUntil = 0, meta = null) {
      const s = String(rawStatus || '').trim();
      const hasAuthHistory = Boolean(meta && (Number(meta.lastOkAt || 0) > 0 || meta.everLoggedIn === true));
      if (s === 'cooldown' && cooldownUntil > 0 && Date.now() >= cooldownUntil) {
        return hasAuthHistory ? 'ready' : 'unknown';
      }
      if (s === 'busy') {
        return hasAuthHistory ? 'ready' : 'unknown';
      }
      if (s === 'ready' || s === 'auth_required' || s === 'captcha_required' || s === 'region_blocked' || s === 'cooldown') return s;
      return 'unknown';
    }

    function pruneRecent7dTimestamps(list, now = Date.now()) {
      if (!Array.isArray(list)) return [];
      if (list.length === 0) return list;
      const cutoff = now - MUSES_7D_MS;
      const maxTs = now + 60000;
      let allValid = true;
      for (let i = 0; i < list.length; i++) {
        const ts = Number(list[i]);
        if (!Number.isFinite(ts) || ts < cutoff || ts > maxTs || ts !== list[i]) {
          allValid = false;
          break;
        }
      }
      if (allValid) return list;
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const ts = Number(list[i]);
        if (Number.isFinite(ts) && ts >= cutoff && ts <= maxTs) out.push(ts);
      }
      return out;
    }

    function makeQuotaBucket(raw = null, nowTs = Date.now()) {
      if (raw && typeof raw === 'object' && raw.status === 'ready' && !raw.cooldownUntil && !raw.quotaReason && raw.quotaResetAt == null) {
        return { status: 'ready', cooldownUntil: 0, quotaReason: '', quotaResetAt: null };
      }
      const cd = Number(raw?.cooldownUntil || 0) || 0;
      const rawSt = String(raw?.status || '').trim();
      const cooling = cd > nowTs;
      const status = cooling ? 'cooldown' : (rawSt === 'cooldown' ? 'ready' : (rawSt || 'ready'));
      return {
        status,
        cooldownUntil: cooling ? cd : 0,
        quotaReason: cooling ? String(raw?.quotaReason || '') : '',
        quotaResetAt: cooling && Number.isFinite(Number(raw?.quotaResetAt)) && Number(raw?.quotaResetAt) > 0
          ? Number(raw.quotaResetAt)
          : null
      };
    }

    function refreshQuotaBucket(bucket, nowTs = Date.now()) {
      if (bucket && typeof bucket === 'object') {
        if (bucket.status === 'ready' && !bucket.cooldownUntil && !bucket.quotaReason && bucket.quotaResetAt === null) {
          return bucket;
        }
        const b = makeQuotaBucket(bucket, nowTs);
        bucket.status = b.status;
        bucket.cooldownUntil = b.cooldownUntil;
        bucket.quotaReason = b.quotaReason;
        bucket.quotaResetAt = b.quotaResetAt;
        return bucket;
      }
      return makeQuotaBucket(bucket, nowTs);
    }

    function syncVideoQuotaFromLegacy(m, nowTs = Date.now()) {
      if (!m) return;
      const inVideoCd = m.status === 'cooldown' && Number(m.cooldownUntil || 0) > nowTs;
      if (inVideoCd) {
        m.videoQuota = {
          status: 'cooldown',
          cooldownUntil: Number(m.cooldownUntil || 0),
          quotaReason: String(m.quotaReason || ''),
          quotaResetAt: Number.isFinite(Number(m.quotaResetAt)) && Number(m.quotaResetAt) > 0 ? Number(m.quotaResetAt) : null
        };
      } else {
        m.videoQuota = refreshQuotaBucket(m.videoQuota, nowTs);
        if (m.videoQuota.status === 'cooldown' && m.videoQuota.cooldownUntil > nowTs) {
          if (m.status !== 'busy' && m.status !== 'auth_required' && m.status !== 'captcha_required' && m.status !== 'region_blocked') {
            m.status = 'cooldown';
          }
          m.cooldownUntil = m.videoQuota.cooldownUntil;
          m.quotaReason = m.videoQuota.quotaReason;
          m.quotaResetAt = m.videoQuota.quotaResetAt;
        }
      }
    }

    function getMusesMeta(id, label = '', nowTsOverride = 0) {
      const cid = typeof id === 'string' ? id.trim() : String(id || '').trim();
      let m = musesMeta.get(cid);
      if (!m) {
        const nowTs = nowTsOverride || Date.now();
        m = {
          id: cid,
          label: label || cid,
          email: '',
          status: 'unknown', // 'unknown' | 'ready' | 'busy' | 'cooldown' | 'auth_required' | 'captcha_required' | 'region_blocked'
          cooldownUntil: 0,
          quotaReason: '',
          quotaResetAt: null,
          quotaRecoverEstimatedAt: null,
          quotaResetConfidence: '',
          recentVideoTimestamps: [],
          videoQuota: { status: 'ready', cooldownUntil: 0, quotaReason: '', quotaResetAt: null },
          imageQuota: { status: 'ready', cooldownUntil: 0, quotaReason: '', quotaResetAt: null },
          lastUsedAt: 0,
          lastOkAt: 0,
          everLoggedIn: false,
          lastError: '',
          hasTab: false,
          tabId: null,
          manuallyClosedAt: 0
        };
        musesMeta.set(cid, m);
        return m;
      }
      if (label) m.label = label;
      if (
        m.status !== 'cooldown'
        && m.recentVideoTimestamps.length === 0
        && m.videoQuota?.status === 'ready' && !m.videoQuota.cooldownUntil && !m.videoQuota.quotaReason && m.videoQuota.quotaResetAt === null
        && m.imageQuota?.status === 'ready' && !m.imageQuota.cooldownUntil && !m.imageQuota.quotaReason && m.imageQuota.quotaResetAt === null
      ) {
        return m;
      }
      const nowTs = nowTsOverride || Date.now();
      if (m.recentVideoTimestamps.length > 0) {
        m.recentVideoTimestamps = pruneRecent7dTimestamps(m.recentVideoTimestamps, nowTs);
      }
      if (m.status === 'cooldown' && m.cooldownUntil > 0 && nowTs >= m.cooldownUntil) {
        const hasAuthHistory = Boolean(Number(m.lastOkAt || 0) > 0 || m.everLoggedIn === true);
        m.status = hasAuthHistory ? 'ready' : 'unknown';
        m.cooldownUntil = 0;
        m.quotaReason = '';
        m.quotaResetAt = null;
        m.quotaRecoverEstimatedAt = null;
        m.quotaResetConfidence = '';
        m.lastError = '';
        m.videoQuota = makeQuotaBucket(null, nowTs);
      } else {
        syncVideoQuotaFromLegacy(m, nowTs);
      }
      m.imageQuota = refreshQuotaBucket(m.imageQuota, nowTs);
      return m;
    }

    async function loadMusesMetaOnce() {
      if (musesMetaLoadPromise) return musesMetaLoadPromise;
      musesMetaLoadPromise = (async () => {
        try {
          if (!api?.storage?.local?.get) return;
          const stored = await api.storage.local.get(MUSES_META_STORAGE_KEY).catch(() => null);
          const raw = stored?.[MUSES_META_STORAGE_KEY];
          if (!raw || typeof raw !== 'object') return;
          const entries = Array.isArray(raw)
            ? raw.map(v => [v?.id, v])
            : Object.entries(raw);
          let healedMeta = false;
          const nowTs = Date.now();
          for (const [key, item] of entries) {
            if (!item || typeof item !== 'object') continue;
            const cid = String(item.id || key || '').trim();
            if (!cid) continue;
            const cd = Number(item.cooldownUntil || 0) || 0;
            let everLoggedIn = Boolean(
              item.everLoggedIn === true
              || Number(item.lastOkAt || 0) > 0
              || item.status === 'ready'
              || item.status === 'cooldown'
            );
            let st = normalizeMusesStatus(item.status, cd, { ...item, everLoggedIn });
            let rawLastErr = String(item.lastError || '');
            if (st === 'region_blocked' && /(?:今天|昨天|Today|Yesterday|Delivered)/i.test(rawLastErr)) {
              st = 'ready';
              rawLastErr = '';
              everLoggedIn = true;
              healedMeta = true;
            }
            const wasBusyOrExpiredCd = item.status === 'busy' || (item.status === 'cooldown' && cd > 0 && nowTs >= cd);
            if (st === 'unknown' && (wasBusyOrExpiredCd || Number(item.lastOkAt || 0) > 0 || (Number(item.lastUsedAt || 0) > 0 && !rawLastErr))) {
              if (everLoggedIn || Number(item.lastOkAt || 0) > 0) {
                st = 'ready';
                everLoggedIn = true;
                healedMeta = true;
              } else if ((await hasMuseSessionCookies(cid)) === true) {
                st = 'ready';
                everLoggedIn = true;
                healedMeta = true;
              }
            }
            if (st !== item.status) healedMeta = true;
            const inCooldown = st === 'cooldown';
            const videoQuota = item.videoQuota && typeof item.videoQuota === 'object'
              ? makeQuotaBucket(item.videoQuota, nowTs)
              : makeQuotaBucket(inCooldown ? {
                status: 'cooldown',
                cooldownUntil: cd,
                quotaReason: item.quotaReason || '',
                quotaResetAt: item.quotaResetAt ?? null
              } : null, nowTs);
            const imageQuota = makeQuotaBucket(item.imageQuota, nowTs);
            musesMeta.set(cid, {
              id: cid,
              label: String(item.label || cid),
              email: String(item.email || ''),
              status: st,
              cooldownUntil: inCooldown ? cd : 0,
              quotaReason: inCooldown ? String(item.quotaReason || '') : '',
              quotaResetAt: inCooldown && Number.isFinite(Number(item.quotaResetAt)) && Number(item.quotaResetAt) > 0 ? Number(item.quotaResetAt) : null,
              quotaRecoverEstimatedAt: inCooldown && Number.isFinite(Number(item.quotaRecoverEstimatedAt)) && Number(item.quotaRecoverEstimatedAt) > 0 ? Number(item.quotaRecoverEstimatedAt) : null,
              quotaResetConfidence: inCooldown ? String(item.quotaResetConfidence || '') : '',
              recentVideoTimestamps: pruneRecent7dTimestamps(item.recentVideoTimestamps, nowTs),
              videoQuota,
              imageQuota,
              lastUsedAt: Number(item.lastUsedAt || 0) || 0,
              lastOkAt: Number(item.lastOkAt || 0) || 0,
              everLoggedIn,
              lastError: (item.status === 'cooldown' && st !== 'cooldown') ? '' : rawLastErr,
              hasTab: false,
              tabId: null,
              manuallyClosedAt: Number(item.manuallyClosedAt || 0) || 0
            });
          }
          if (healedMeta) {
            await persistMusesMeta();
          }
        } catch (_) {}
      })();
      return musesMetaLoadPromise;
    }

    async function persistMusesMeta() {
      try {
        if (!api?.storage?.local?.set) return;
        const out = {};
        const nowTs = Date.now();
        for (const [cid, m] of musesMeta.entries()) {
          if (!cid || !m) continue;
          const cd = Number(m.cooldownUntil || 0) || 0;
          const st = normalizeMusesStatus(m.status, cd, m);
          const inCooldown = st === 'cooldown';
          m.recentVideoTimestamps = pruneRecent7dTimestamps(m.recentVideoTimestamps, nowTs);
          const vq = inCooldown
            ? makeQuotaBucket({
              status: 'cooldown',
              cooldownUntil: cd,
              quotaReason: m.quotaReason || m.videoQuota?.quotaReason || '',
              quotaResetAt: m.quotaResetAt ?? m.videoQuota?.quotaResetAt ?? null
            }, nowTs)
            : makeQuotaBucket(m.videoQuota, nowTs);
          const iq = makeQuotaBucket(m.imageQuota, nowTs);
          m.videoQuota = vq;
          m.imageQuota = iq;
          out[cid] = {
            id: cid,
            label: m.label || cid,
            email: String(m.email || ''),
            status: st,
            cooldownUntil: inCooldown ? cd : 0,
            quotaReason: inCooldown ? String(m.quotaReason || '') : '',
            quotaResetAt: inCooldown && Number.isFinite(Number(m.quotaResetAt)) && Number(m.quotaResetAt) > 0 ? Number(m.quotaResetAt) : null,
            quotaRecoverEstimatedAt: inCooldown && Number.isFinite(Number(m.quotaRecoverEstimatedAt)) && Number(m.quotaRecoverEstimatedAt) > 0 ? Number(m.quotaRecoverEstimatedAt) : null,
            quotaResetConfidence: inCooldown ? String(m.quotaResetConfidence || '') : '',
            recentVideoTimestamps: m.recentVideoTimestamps.slice(),
            videoQuota: vq,
            imageQuota: iq,
            lastUsedAt: Number(m.lastUsedAt || 0) || 0,
            lastOkAt: Number(m.lastOkAt || 0) || 0,
            everLoggedIn: Boolean(m.everLoggedIn || Number(m.lastOkAt || 0) > 0 || st === 'ready' || st === 'cooldown'),
            lastError: String(m.lastError || ''),
            manuallyClosedAt: Number(m.manuallyClosedAt || 0) || 0
          };
        }
        await api.storage.local.set({ [MUSES_META_STORAGE_KEY]: out }).catch(() => {});
      } catch (_) {}
    }

    async function clearMusesAccountCooldown(accountId, opts = {}) {
      await loadMusesMetaOnce();
      const id = String(accountId || '').trim();
      if (!id) return { ok: false, error: '缺少账号 ID' };
      const scope = String(opts?.scope || 'all').trim().toLowerCase();
      const m = getMusesMeta(id);
      if (scope !== 'image') {
        m.status = 'ready';
        m.cooldownUntil = 0;
        m.quotaReason = '';
        m.quotaResetAt = null;
        m.quotaRecoverEstimatedAt = null;
        m.quotaResetConfidence = '';
        m.videoQuota = makeQuotaBucket(null);
        m.lastError = '';
      }
      if (scope !== 'video') {
        m.imageQuota = makeQuotaBucket(null);
      }
      await persistMusesMeta();
      return { ok: true, accountId: id, status: m.status, videoQuota: { ...m.videoQuota }, imageQuota: { ...m.imageQuota } };
    }

    const musesPrewarmLastAt = new Map();
    async function prewarmIdleMusesAccount(excludeId = '', enabledMap = null) {
      try {
        if (!api?.tabs?.executeScript && typeof deps.prewarmMusesAccount !== 'function') return;
        const now = Date.now();
        const { accounts } = await listMusesContainers(enabledMap);
        const idleReady = accounts.find(a => (
          a
          && a.id
          && a.id !== excludeId
          && a.enabled !== false
          && !a.busy
          && !musesBusyLocks.has(a.id)
          && a.status === 'ready'
          && a.tabId != null
          && (now - (musesPrewarmLastAt.get(a.id) || 0) > 60000)
        ));
        if (!idleReady) return;
        musesPrewarmLastAt.set(idleReady.id, now);
        if (typeof deps.prewarmMusesAccount === 'function') {
          await Promise.resolve(deps.prewarmMusesAccount(idleReady.id, idleReady)).catch(() => {});
          return;
        }
        await api.tabs.executeScript(idleReady.tabId, {
          code: '(() => { try { fetch("/api/hatch/vm/wake", { method: "POST", credentials: "include" }).catch(() => {}); } catch (_) {} return true; })()',
          frameId: 0
        }).catch(() => {});
      } catch (_) {}
    }

    if (api?.tabs?.onRemoved?.addListener) {
      try {
        api.tabs.onRemoved.addListener(tabId => {
          const isProgrammatic = musesProgrammaticClosingTabs.delete(tabId);
          let changed = false;
          for (const m of musesMeta.values()) {
            if (m && m.tabId === tabId) {
              m.tabId = null;
              m.hasTab = false;
              if (!isProgrammatic) {
                m.manuallyClosedAt = Date.now();
              }
              changed = true;
            }
          }
          if (changed) void persistMusesMeta();
        });
      } catch (_) {}
    }

    function isEnabledInMap(id, enabledMap) {
      if (!enabledMap) return true;
      if (enabledMap instanceof Set) return enabledMap.has(id);
      if (enabledMap instanceof Map) {
        if (!enabledMap.has(id)) return true;
        const v = enabledMap.get(id);
        return typeof v === 'object' && v !== null ? v.enabled !== false : v !== false;
      }
      if (typeof enabledMap === 'object') {
        if (!Object.prototype.hasOwnProperty.call(enabledMap, id)) return true;
        const v = enabledMap[id];
        return typeof v === 'object' && v !== null ? v.enabled !== false : v !== false;
      }
      return true;
    }

    function resolveMusesEmailKey(cid, fallbackEmail = '', allKnownEmails = null) {
      const id = String(cid || '').trim();
      if (!id) return String(fallbackEmail || '').trim();
      if (allKnownEmails && typeof allKnownEmails === 'object') {
        return String(allKnownEmails[id] || fallbackEmail || '').trim();
      }
      const coord = root.BAMContainerCoordinator;
      const known = coord && typeof coord.getKnownEmail === 'function' ? coord.getKnownEmail(id) : '';
      return String(known || fallbackEmail || '').trim();
    }

    function isGloballyBusyForMuses(cid, fallbackEmail = '', allKnownEmails = null) {
      const id = String(cid || '').trim();
      if (!id) return false;
      const sched = root.BAMGlobalScheduler;
      if (sched && typeof sched.isContainerBusy === 'function') {
        return Boolean(sched.isContainerBusy(id, resolveMusesEmailKey(id, fallbackEmail, allKnownEmails)));
      }
      return false;
    }

    async function listMusesContainers(enabledMap = null) {
      await loadMusesMetaOnce();
      if (!engine) return { group: null, accounts: [] };
      const snap = await engine.dispatch({ type: 'snapshot', skipRecycled: true, slimSidebar: true });
      const groups = Array.isArray(snap?.groups) ? snap.groups : [];
      const groupById = new Map();
      let musesGroup = null;
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        if (!g || !g.id) continue;
        groupById.set(g.id, g);
        if (!musesGroup && /^muses$/i.test(String(g.name || '').trim())) {
          musesGroup = g;
        }
      }

      const all = Array.isArray(snap?.accounts) ? snap.accounts : [];
      const allKnownEmails = (root.BAMContainerCoordinator && typeof root.BAMContainerCoordinator.getAllKnownEmails === 'function')
        ? root.BAMContainerCoordinator.getAllKnownEmails()
        : {};
      let eligibleAccounts = null;
      const registry = root.BAMPlatformRegistry;
      if (registry && typeof registry.listEligibleContainers === 'function') {
        try {
          const storedPrefs = await api?.storage?.local?.get?.('bam_rebuild_prefs').catch(() => ({}));
          let prefs = storedPrefs && storedPrefs.bam_rebuild_prefs;
          if (!prefs) {
            const fallbackAccs = {};
            for (let i = 0; i < all.length; i++) {
              const a = all[i];
              if (a && a.id) fallbackAccs[a.id] = a;
            }
            prefs = { groups, accounts: fallbackAccs };
          }
          const eligible = registry.listEligibleContainers('muses', all, prefs, allKnownEmails);
          if (Array.isArray(eligible)) {
            eligibleAccounts = eligible;
          }
        } catch (_) {
          eligibleAccounts = null;
        }
      }

      if (!Array.isArray(eligibleAccounts)) {
        const hasExplicitPlatforms = all.some(a => a && Array.isArray(a.platforms));
        if (hasExplicitPlatforms) {
          eligibleAccounts = all.filter(a => a && !a.recycled && Array.isArray(a.platforms) && a.platforms.includes('muses'));
        } else {
          if (!musesGroup) return { group: null, accounts: [] };
          eligibleAccounts = all.filter(a => a && !a.recycled && a.groupId === musesGroup.id);
        }
      }

      const openTabs = await (api?.tabs?.query?.({}) || Promise.resolve([])).catch(() => []);
      const tabByCid = new Map();
      for (let i = 0; i < openTabs.length; i++) {
        const t = openTabs[i];
        if (!t || !t.cookieStoreId || !isMuseDomainUrl(t.url)) continue;
        const prev = tabByCid.get(t.cookieStoreId);
        if (!prev || (!isMuseAppUrl(prev.url) && isMuseAppUrl(t.url))) {
          tabByCid.set(t.cookieStoreId, t);
        }
      }

      const sched = root.BAMGlobalScheduler;
      const hasTaskBusyFn = typeof sched?.isContainerBusyForTask === 'function';
      const hasLegacyBusyFn = !hasTaskBusyFn && typeof sched?.isContainerBusy === 'function';
      const hasOpenTabs = tabByCid.size > 0;
      const nowTs = Date.now();
      const musesGroupId = musesGroup ? musesGroup.id : '';
      const musesGroupName = (musesGroup && musesGroup.name) || 'Muses';
      const hasEnabledObj = Boolean(enabledMap && typeof enabledMap === 'object' && !(enabledMap instanceof Map));
      const hasEnabledMap = enabledMap instanceof Map;

      const accounts = new Array(eligibleAccounts.length);
      for (let i = 0; i < eligibleAccounts.length; i++) {
        const a = eligibleAccounts[i];
        const aName = a.name || a.label || a.id;
        const m = getMusesMeta(a.id, a.label || aName, nowTs);
        const openTab = hasOpenTabs ? (tabByCid.get(a.id) || null) : null;
        m.tabId = openTab ? openTab.id : null;
        m.hasTab = Boolean(openTab);
        const email = m.email || a.email || '';
        const emailKey = allKnownEmails[a.id] || email;
        const globallyBusyForTask = hasTaskBusyFn
          ? Boolean(sched.isContainerBusyForTask(a.id, emailKey))
          : (hasLegacyBusyFn ? Boolean(sched.isContainerBusy(a.id, emailKey)) : false);
        const busy = musesBusyLocks.has(a.id) || globallyBusyForTask;
        const status = busy ? 'busy' : m.status;
        let enabled = true;
        if (hasEnabledMap) {
          if (enabledMap.has(a.id)) {
            const v = enabledMap.get(a.id);
            enabled = typeof v === 'object' && v !== null ? v.enabled !== false : v !== false;
          }
        } else if (hasEnabledObj && Object.prototype.hasOwnProperty.call(enabledMap, a.id)) {
          const v = enabledMap[a.id];
          enabled = typeof v === 'object' && v !== null ? v.enabled !== false : v !== false;
        }
        const grpObj = a.groupId ? groupById.get(a.groupId) : null;
        const vq = m.videoQuota;
        const iq = m.imageQuota;
        accounts[i] = {
          id: a.id,
          name: aName,
          label: m.label,
          email,
          groupId: a.groupId || musesGroupId,
          groupName: (grpObj && grpObj.name) || musesGroupName,
          color: a.color || 'blue',
          enabled,
          status,
          busy,
          cooldownUntil: m.cooldownUntil || 0,
          quotaReason: m.quotaReason || '',
          quotaResetAt: m.quotaResetAt ?? null,
          quotaRecoverEstimatedAt: m.quotaRecoverEstimatedAt ?? null,
          quotaResetConfidence: m.quotaResetConfidence || '',
          videoQuota: { status: vq.status, cooldownUntil: vq.cooldownUntil, quotaReason: vq.quotaReason, quotaResetAt: vq.quotaResetAt },
          imageQuota: { status: iq.status, cooldownUntil: iq.cooldownUntil, quotaReason: iq.quotaReason, quotaResetAt: iq.quotaResetAt },
          recent7dVideoCount: Array.isArray(m.recentVideoTimestamps) ? m.recentVideoTimestamps.length : 0,
          lastUsedAt: m.lastUsedAt || 0,
          lastOkAt: m.lastOkAt || 0,
          everLoggedIn: Boolean(m.everLoggedIn || Number(m.lastOkAt || 0) > 0 || m.status === 'ready' || m.status === 'cooldown'),
          lastError: m.lastError || '',
          hasTab: m.hasTab,
          tabId: m.tabId,
          manuallyClosedAt: m.manuallyClosedAt || 0
        };
      }
      return { group: musesGroup, accounts };
    }

    async function pickNextMusesAccount(accountsOrOpts = [], maybeOpts = {}) {
      const isArrayArg = Array.isArray(accountsOrOpts);
      const opts = isArrayArg ? (maybeOpts || {}) : ((accountsOrOpts && typeof accountsOrOpts === 'object') ? accountsOrOpts : {});
      const enabledMap = opts.enabledMap || null;
      const list = isArrayArg
        ? accountsOrOpts
        : (await listMusesContainers(enabledMap)).accounts;
      const now = Number(opts.now || 0) || Date.now();
      const exclude = new Set(
        opts.exclude instanceof Set
          ? opts.exclude
          : (Array.isArray(opts.exclude) ? opts.exclude : [])
      );
      if (opts.excludeIds instanceof Set || Array.isArray(opts.excludeIds)) {
        for (const x of opts.excludeIds) if (x) exclude.add(x);
      }
      if (Array.isArray(opts.triedAccounts)) {
        for (const x of opts.triedAccounts) if (x) exclude.add(x);
      }
      const quotaBucket = String(opts.quotaBucket || 'video').trim().toLowerCase() === 'image' ? 'image' : 'video';
      const healthy = (Array.isArray(list) ? list : []).filter(a => {
        if (!a || !a.id) return false;
        if (exclude.has(a.id)) return false;
        if (a.enabled === false || !isEnabledInMap(a.id, enabledMap)) return false;
        if (musesBusyLocks.has(a.id) || a.busy || a.status === 'busy' || isGloballyBusyForMuses(a.id, a.email || '')) return false;
        const m = getMusesMeta(a.id, a.label || a.name || a.id);
        const effStatus = a.status && a.status !== 'unknown' ? a.status : m.status;
        if (effStatus === 'auth_required' || effStatus === 'captcha_required') return false;
        if (m.status === 'auth_required' || m.status === 'captcha_required') return false;
        if (quotaBucket === 'image') {
          const iqA = a.imageQuota || null;
          const iqM = m.imageQuota || null;
          const imgCd = Math.max(Number(iqA?.cooldownUntil || 0) || 0, Number(iqM?.cooldownUntil || 0) || 0);
          if ((iqA?.status === 'cooldown' || iqM?.status === 'cooldown') && imgCd > now) return false;
          if (imgCd > now) return false;
          return true;
        }
        const effCd = Math.max(
          Number(a.cooldownUntil || 0) || 0,
          Number(a.videoQuota?.cooldownUntil || 0) || 0,
          Number(m.cooldownUntil || 0) || 0,
          Number(m.videoQuota?.cooldownUntil || 0) || 0
        );
        if (effStatus === 'region_blocked' || m.status === 'region_blocked') return false;
        if ((effStatus === 'cooldown' || m.status === 'cooldown' || m.videoQuota?.status === 'cooldown') && effCd > now) return false;
        return true;
      });
      if (!healthy.length) return null;
      healthy.sort((a, b) => {
        const ma = musesMeta.get(a.id);
        const mb = musesMeta.get(b.id);
        const sa = ma?.status === 'ready' ? 'ready' : ((a.status && a.status !== 'unknown') ? a.status : (ma?.status || 'unknown'));
        const sb = mb?.status === 'ready' ? 'ready' : ((b.status && b.status !== 'unknown') ? b.status : (mb?.status || 'unknown'));
        const ra = sa === 'ready' ? 0 : 1;
        const rb = sb === 'ready' ? 0 : 1;
        if (ra !== rb) return ra - rb;
        const la = Number(a.lastUsedAt ?? ma?.lastUsedAt ?? 0) || 0;
        const lb = Number(b.lastUsedAt ?? mb?.lastUsedAt ?? 0) || 0;
        if (la !== lb) return la - lb;
        const na = String(a.label || a.name || ma?.label || a.id || '');
        const nb = String(b.label || b.name || mb?.label || b.id || '');
        return na.localeCompare(nb, undefined, { numeric: true, sensitivity: 'base' });
      });
      return opts.all === true ? healthy : (healthy[0] || null);
    }

    async function findExistingMusesTab(cookieStoreId) {
      const m = getMusesMeta(cookieStoreId);
      if (m.tabId != null) {
        const t = await api?.tabs?.get?.(m.tabId).catch(() => null);
        if (t && t.cookieStoreId === cookieStoreId && isMuseDomainUrl(t.url)) {
          m.hasTab = true;
          return t;
        }
        m.tabId = null;
        m.hasTab = false;
      }
      const tabs = await (api?.tabs?.query?.({ cookieStoreId }) || Promise.resolve([])).catch(() => []);
      const appTab = tabs.find(t => isMuseAppUrl(t.url));
      if (appTab) {
        m.tabId = appTab.id;
        m.hasTab = true;
        return appTab;
      }
      const domainTab = tabs.find(t => isMuseDomainUrl(t.url));
      if (domainTab) {
        m.tabId = domainTab.id;
        m.hasTab = true;
        return domainTab;
      }
      return null;
    }

    function markMusesProgrammaticClose(tabId) {
      if (tabId == null) return;
      musesProgrammaticClosingTabs.add(tabId);
      const t = setTimeout(() => { musesProgrammaticClosingTabs.delete(tabId); }, 5000);
      if (t && typeof t.unref === 'function') t.unref();
    }

    async function openMusesAccountTab(accountId, label = '', opts = {}) {
      await loadMusesMetaOnce();
      const id = String(accountId || '').trim();
      if (!id) throw Error('缺少账号 ID');
      const m = getMusesMeta(id, label);
      const active = opts.active !== false;
      const targetUrl = String(opts.url || MUSE_HOME_URL);
      let tab = await findExistingMusesTab(id);
      await ensureVisibilityContentScript();
      if (!tab) {
        tab = await api.tabs.create({ url: targetUrl, cookieStoreId: id, active });
        await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
      } else {
        await api.tabs.executeScript(tab.id, { code: VISIBILITY_SHIELD_CODE, frameId: 0 }).catch(() => {});
        if (opts.navigate || !isMuseDomainUrl(tab.url)) {
          await api.tabs.update(tab.id, { url: targetUrl, active, autoDiscardable: false }).catch(() => {});
        } else {
          if (active && api.tabs.show) await api.tabs.show([tab.id]).catch(() => {});
          await api.tabs.update(tab.id, { active, autoDiscardable: false }).catch(() => {});
        }
      }
      if (active && tab?.windowId != null && api?.windows?.update) {
        await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      m.tabId = tab.id;
      m.hasTab = true;
      m.manuallyClosedAt = 0;
      await persistMusesMeta();
      return { ok: true, accountId: id, tabId: tab.id, url: tab.url || targetUrl };
    }

    async function closeMusesAccountTab(accountId, opts = {}) {
      await loadMusesMetaOnce();
      const id = String(accountId || '').trim();
      if (!id) return { ok: false, error: '缺少账号 ID' };
      if (musesBusyLocks.has(id) && !opts.force) {
        return { ok: false, busy: true, error: '该 Muses 账号正在执行视频任务' };
      }
      const m = getMusesMeta(id);
      const tabs = await (api?.tabs?.query?.({ cookieStoreId: id }) || Promise.resolve([])).catch(() => []);
      const targetIds = new Set();
      for (const t of tabs) {
        if (t && t.id != null && isMuseDomainUrl(t.url)) targetIds.add(t.id);
      }
      if (m.tabId != null) targetIds.add(m.tabId);
      let closed = 0;
      for (const tid of targetIds) {
        markMusesProgrammaticClose(tid);
        try {
          await api.tabs.remove(tid);
          closed += 1;
        } catch (_) {}
      }
      m.tabId = null;
      m.hasTab = false;
      await persistMusesMeta();
      return { ok: true, accountId: id, closed };
    }

    const MUSE_NON_AUTH_COOKIE_RE = /^(?:_fbp|_fbc|datr|wd|dpr|locale|theme|layout_state|ps_l|ps_n|fs|hatch_native_auth_device|hatch_gw|hatch_vml)$/i;
    const MUSE_AUTH_COOKIE_RE = /^(?:hatch_sess|__Host-hatch_one_tap|sid|.*(?:sess|session|token|auth).*)$/i;

    async function hasMuseSessionCookies(accountId) {
      const cid = String(accountId || '').trim();
      if (!cid || typeof api?.cookies?.getAll !== 'function') return null;
      try {
        const cookies = await api.cookies.getAll({ storeId: cid });
        if (!Array.isArray(cookies)) return null;
        const nowSec = Date.now() / 1000;
        return cookies.some(c => {
          if (!c || typeof c !== 'object') return false;
          const dom = String(c.domain || '').toLowerCase().replace(/^\.+/, '');
          if (dom !== 'muse.ai' && !dom.endsWith('.muse.ai')) return false;
          const name = String(c.name || '').trim();
          if (!name || MUSE_NON_AUTH_COOKIE_RE.test(name) || !MUSE_AUTH_COOKIE_RE.test(name)) return false;
          if (!String(c.value ?? '').trim()) return false;
          const exp = Number(c.expirationDate);
          if (Number.isFinite(exp) && exp > 0 && exp <= nowSec) return false;
          return true;
        });
      } catch (_) {
        return null;
      }
    }


    async function checkMusesAccountLogin(accountId, label = '') {
      await loadMusesMetaOnce();
      const id = String(accountId || '').trim();
      if (!id) throw Error('缺少账号 ID');
      const m = getMusesMeta(id, label);

      const hasCookie = await hasMuseSessionCookies(id);
      if (hasCookie === false) {
        m.status = 'auth_required';
        m.lastError = 'Muses 账号未登录（容器无 muse.ai 会话 Cookie）';
        await persistMusesMeta();
        return {
          ok: false,
          id,
          accountId: id,
          label: m.label,
          email: m.email || '',
          status: m.status,
          loggedIn: false,
          sessionStatus: 'no_cookie',
          lastError: m.lastError
        };
      }

      await ensureVisibilityContentScript();

      const existingTab = await findExistingMusesTab(id);
      const openedTempTab = !existingTab;
      let tab = existingTab;
      if (!tab) {
        tab = await api.tabs.create({ url: MUSE_HOME_URL, cookieStoreId: id, active: false });
        await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
        m.tabId = tab.id;
        m.hasTab = true;
      } else {
        await api.tabs.executeScript(tab.id, { code: VISIBILITY_SHIELD_CODE, frameId: 0 }).catch(() => {});
        if (tab.discarded && api?.tabs?.reload) {
          await api.tabs.reload(tab.id).catch(() => {});
        }
      }

      let sessionRes = null;
      let loginConfirmed = false;
      let authTransientCount = 0;
      let navRetried = false;
      let reloadedOnce = false;
      const authUrlRe = /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/access\b|\/oidc\b)/i;
      const applyLoggedInState = (emailVal = '') => {
        loginConfirmed = true;
        const nowTs = Date.now();
        m.everLoggedIn = true;
        m.lastOkAt = nowTs;
        m.lastError = '';
        if (emailVal) m.email = String(emailVal).trim();
        m.videoQuota = refreshQuotaBucket(m.videoQuota, nowTs);
        m.imageQuota = refreshQuotaBucket(m.imageQuota, nowTs);
        const videoCdUntil = Math.max(
          Number(m.videoQuota?.cooldownUntil || 0) || 0,
          m.status === 'cooldown' ? (Number(m.cooldownUntil || 0) || 0) : 0
        );
        if (videoCdUntil > nowTs) {
          m.status = 'cooldown';
          m.cooldownUntil = videoCdUntil;
          m.videoQuota.status = 'cooldown';
          m.videoQuota.cooldownUntil = videoCdUntil;
          if (!m.videoQuota.quotaReason && m.quotaReason) m.videoQuota.quotaReason = m.quotaReason;
          if (!m.videoQuota.quotaResetAt && m.quotaResetAt) m.videoQuota.quotaResetAt = m.quotaResetAt;
        } else {
          m.status = 'ready';
          m.cooldownUntil = 0;
        }
      };

      try {
        await withMuseTabActiveGuard(tab.id, async () => {
        for (let i = 0; i < 30; i++) {
          const cur = await api.tabs.get(tab.id).catch(() => null);
          if (!cur) {
            m.tabId = null;
            m.hasTab = false;
            m.status = 'unknown';
            m.lastError = '检查登录期间标签页被关闭';
            break;
          }
          if (!navRetried && !cur.discarded && cur.status === 'complete' && (!cur.url || cur.url === 'about:blank')) {
            navRetried = true;
            await api.tabs.update(cur.id, { url: MUSE_HOME_URL }).catch(() => {});
          }
          if (!cur.discarded && cur.status === 'complete' && isMuseDomainUrl(cur.url)) {
            if (authUrlRe.test(cur.url || '')) {
              authTransientCount += 1;
              if (authTransientCount >= 3) {
                sessionRes = { ok: false, authRequired: true, url: cur.url };
                break;
              }
              await new Promise(r => setTimeout(r, 700));
              continue;
            }
            if (isMuseAppUrl(cur.url)) {
              const [res] = await api.tabs.executeScript(cur.id, {
                code: `${VISIBILITY_SHIELD_CODE}; (${pageCheckMusesSession.toString()})()`,
                frameId: 0
              }).catch(() => [null]);
              if (res && (res.loggedIn || res.assigned || res.authRequired || res.captchaRequired)) {
                sessionRes = res;
                break;
              }
              if (res) sessionRes = res;
              const [st] = await api.tabs.executeScript(cur.id, {
                code: `(${pageInspectReady.toString()})()`,
                frameId: 0
              }).catch(() => [null]);
              if (st?.authRequired) {
                const isConfirmedUnauth = authUrlRe.test(cur.url || '')
                  || Boolean(st?.explicitUnauth)
                  || sessionRes?.httpStatus === 401
                  || sessionRes?.httpStatus === 403
                  || sessionRes?.authRequired === true;
                if (!isConfirmedUnauth && hasCookie === true) {
                  if (!reloadedOnce && i >= 6 && api?.tabs?.reload) {
                    reloadedOnce = true;
                    await api.tabs.reload(cur.id).catch(() => {});
                    await new Promise(r => setTimeout(r, 1000));
                  }
                  await new Promise(r => setTimeout(r, 600));
                  continue;
                }
                authTransientCount += 1;
                if (authTransientCount >= 3) {
                  sessionRes = { ok: false, authRequired: true, url: cur.url, httpStatus: st?.httpStatus || sessionRes?.httpStatus, explicitUnauth: isConfirmedUnauth };
                  break;
                }
              } else if (st?.captchaRequired) {
                sessionRes = { ok: false, captchaRequired: true, url: cur.url };
                break;
              } else if (st?.sessionAuthenticated) {
                sessionRes = { ok: true, loggedIn: true, httpStatus: 200, url: cur.url };
                break;
              } else if (!reloadedOnce && i >= 6 && st && !st.ready && !st.authRequired && !st.captchaRequired && (st.blankPage || !st.threadChars) && api?.tabs?.reload) {
                reloadedOnce = true;
                await api.tabs.reload(cur.id).catch(() => {});
                await new Promise(r => setTimeout(r, 1000));
                continue;
              }
            }
          }
          await new Promise(r => setTimeout(r, 600));
        }

        if (sessionRes?.loggedIn || sessionRes?.assigned) {
          applyLoggedInState(sessionRes.email || '');
        } else if (sessionRes?.captchaRequired) {
          m.status = 'captcha_required';
          m.lastError = '遇到人机验证拦截，请手动处理';
        } else if (sessionRes?.authRequired) {
          const confirmedUnauth = authUrlRe.test(sessionRes.url || '')
            || Boolean(sessionRes.explicitUnauth)
            || sessionRes.httpStatus === 401
            || sessionRes.httpStatus === 403
            || hasCookie !== true;
          if (confirmedUnauth) {
            m.status = 'auth_required';
            m.lastError = 'Muses 账号未登录或登录已过期';
          } else {
            m.status = 'unknown';
            m.lastError = 'Muses 登录态校验未确认（容器会话 Cookie 仍存在）';
          }
        } else {
          // Fallback inspect DOM ready state without auto-login
          const cur = await api.tabs.get(tab.id).catch(() => null);
          const [st] = cur
            ? await api.tabs.executeScript(cur.id, { code: `(${pageInspectReady.toString()})()`, frameId: 0 }).catch(() => [null])
            : [null];
          if (st?.captchaRequired) {
            m.status = 'captcha_required';
            m.lastError = '遇到人机验证拦截，请手动处理';
          } else if (st?.sessionAuthenticated) {
            applyLoggedInState('');
          } else if (st?.authRequired) {
            const confirmedUnauth = authUrlRe.test(st.url || cur?.url || '')
              || Boolean(st.explicitUnauth)
              || st.httpStatus === 401
              || st.httpStatus === 403
              || hasCookie !== true;
            if (confirmedUnauth) {
              m.status = 'auth_required';
              m.lastError = 'Muses 账号未登录或登录已过期';
            } else {
              m.status = 'unknown';
              m.lastError = 'Muses 页面水合未完成（会话 Cookie 有效）';
            }
          } else if (st?.ready) {
            applyLoggedInState('');
          } else {
            m.status = 'unknown';
            m.lastError = sessionRes?.error
              || (sessionRes?.sessionStatus ? `会话状态: ${sessionRes.sessionStatus}` : 'Muses 登录态检查超时或未就绪');
          }
        }
        });
      } finally {
        if (openedTempTab && tab?.id != null && !musesBusyLocks.has(id)) {
          markMusesProgrammaticClose(tab.id);
          await api.tabs.remove(tab.id).catch(() => {});
          if (m.tabId === tab.id) {
            m.tabId = null;
            m.hasTab = false;
          }
        }
        await persistMusesMeta();
      }

      const isLoggedIn = loginConfirmed || m.status === 'ready';
      return {
        ok: isLoggedIn,
        id,
        accountId: id,
        label: m.label,
        email: sessionRes?.email || m.email || '',
        status: m.status,
        loggedIn: isLoggedIn,
        sessionStatus: sessionRes?.sessionStatus || '',
        lastError: m.lastError
      };
    }


    async function prepareFreshMusesThread(accountId, label = '', opts = {}) {
      await loadMusesMetaOnce();
      const id = String(accountId || '').trim();
      if (!id) throw Error('缺少账号 ID');
      const m = getMusesMeta(id, label);
      const quotaBucket = String(opts?.quotaBucket || 'video').trim().toLowerCase() === 'image' ? 'image' : 'video';
      const roleLabel = String(opts?.roleLabel || (quotaBucket === 'image' ? 'Muses 生图' : 'Muses 视频'));
      await ensureVisibilityContentScript();

      let tab = await findExistingMusesTab(id);
      if (!tab) {
        tab = await api.tabs.create({ url: MUSE_NEW_THREAD_URL, cookieStoreId: id, active: false });
        await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
      } else {
        await execTabScriptWithTimeout(tab.id, { code: VISIBILITY_SHIELD_CODE, frameId: 0 }, 12000).catch(() => {});
        await api.tabs.update(tab.id, { url: MUSE_NEW_THREAD_URL, autoDiscardable: false }).catch(() => {});
        if (tab.discarded && api?.tabs?.reload) {
          await api.tabs.reload(tab.id).catch(() => {});
        }
      }
      m.tabId = tab.id;
      m.hasTab = true;
      m.manuallyClosedAt = 0;
      await new Promise(r => setTimeout(r, 350));

      let pageErrorHealCount = 0;
      let probeTimeoutReloads = 0;
      let authTransientCount = 0;
      let reloadedOnce = false;
      let redirectedOnce = false;
      const authUrlRe = /(auth\.muse\.ai|auth\.meta\.com|accountscenter\.meta\.com|\/login\b|\/signin\b|\/access\b|\/oidc\b)/i;
      for (let i = 0; i < 45; i++) {
        const cur = await api.tabs.get(tab.id).catch(() => null);
        if (!cur) {
          m.tabId = null;
          m.hasTab = false;
          throw Object.assign(Error('Muses 标签页在打开期间被关闭'), { code: 'tab_closed', accountId: id, retryable: true });
        }
        if (!cur.discarded && isMuseDomainUrl(cur.url) && cur.status === 'complete') {
          await api.tabs.update(cur.id, { autoDiscardable: false }).catch(() => {});
          let probeTimedOut = false;
          const [st] = await execTabScriptWithTimeout(cur.id, {
            code: `${VISIBILITY_SHIELD_CODE}\n(${pageInspectReady.toString()})()`,
            frameId: 0
          }, 12000).catch(err => {
            if (err && (err.isExecTimeout || err.code === 'exec_script_timeout')) probeTimedOut = true;
            return [null];
          });

          if (probeTimedOut) {
            log('warn', `Muses 页面探测 12s 超时，重载标签页 [${m.label}] (tab=${cur.id}, try=${probeTimeoutReloads + 1})`, 'muse-web');
            if (probeTimeoutReloads < 2 && api?.tabs?.reload) {
              probeTimeoutReloads += 1;
              await api.tabs.reload(cur.id, { bypassCache: probeTimeoutReloads > 1 }).catch(() => {});
            } else {
              markMusesProgrammaticClose(cur.id);
              await api.tabs.remove(cur.id).catch(() => {});
              tab = await api.tabs.create({ url: MUSE_NEW_THREAD_URL, cookieStoreId: id, active: false });
              await api.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
              m.tabId = tab.id;
              m.hasTab = true;
              probeTimeoutReloads = 0;
            }
            await new Promise(r => setTimeout(r, 1200));
            continue;
          }

          await execTabScriptWithTimeout(cur.id, {
            code: `(${pageDismissMusesPromo.toString()})()`,
            frameId: 0
          }, 12000).catch(() => [null]);

          if (st?.pageError) {
            if (pageErrorHealCount < 2) {
              pageErrorHealCount += 1;
              await api.tabs.update(cur.id, { url: MUSE_NEW_THREAD_URL }).catch(() => {});
              if (pageErrorHealCount > 1 && api?.tabs?.reload) {
                await api.tabs.reload(cur.id, { bypassCache: true }).catch(() => {});
              }
              await new Promise(r => setTimeout(r, 1200));
              continue;
            }
            m.status = 'unknown';
            m.lastError = 'Muses 页面渲染错误';
            await persistMusesMeta();
            throw Object.assign(Error(m.lastError), { code: 'page_error', accountId: id, retryable: true });
          }
          if (st?.captchaRequired) {
            m.status = 'captcha_required';
            m.lastError = '遇到人机验证拦截，已跳过等待人工处理';
            await persistMusesMeta();
            throw Object.assign(Error(m.lastError), { code: 'captcha_required', accountId: id, retryable: true });
          }
          if (st?.authRequired) {
            const curUrl = String(cur.url || '');
            let confirmedUnauth = authUrlRe.test(curUrl) || Boolean(st?.explicitUnauth);
            let sessChk = null;
            if (!confirmedUnauth) {
              [sessChk] = await execTabScriptWithTimeout(cur.id, {
                code: `(${pageCheckMusesSession.toString()})()`,
                frameId: 0
              }, 8000).catch(() => [null]);
              if (sessChk?.loggedIn || sessChk?.assigned) {
                m.everLoggedIn = true;
                m.lastOkAt = Date.now();
                m.lastError = '';
                if (m.status !== 'busy') m.status = 'ready';
                authTransientCount = 0;
                if (!reloadedOnce && api?.tabs?.reload) {
                  reloadedOnce = true;
                  await api.tabs.reload(cur.id).catch(() => {});
                }
                await new Promise(r => setTimeout(r, 1000));
                continue;
              }
              const is401 = sessChk?.httpStatus === 401 || sessChk?.httpStatus === 403 || sessChk?.authRequired === true;
              const cookieAlive = await hasMuseSessionCookies(id);
              if (cookieAlive === true && !is401) {
                authTransientCount += 1;
                if (authTransientCount < 4) {
                  await new Promise(r => setTimeout(r, 900));
                  continue;
                }
                if (!reloadedOnce && api?.tabs?.reload) {
                  reloadedOnce = true;
                  await api.tabs.reload(cur.id).catch(() => {});
                  await new Promise(r => setTimeout(r, 1000));
                  continue;
                }
                throw Object.assign(Error('Muses 页面水合未就绪（已确认会话 Cookie 有效）'), { code: 'ui_not_ready', accountId: id, retryable: true });
              }
            }
            authTransientCount += 1;
            if (authTransientCount < 4) {
              await new Promise(r => setTimeout(r, 800));
              continue;
            }
            m.status = 'auth_required';
            m.lastError = 'Muses 账号未登录或登录已过期';
            await persistMusesMeta();
            throw Object.assign(Error(m.lastError), { code: 'auth_required', accountId: id, retryable: true });
          }
          authTransientCount = 0;
          if (st?.sessionAuthenticated) {
            m.everLoggedIn = true;
            m.lastOkAt = Date.now();
            m.lastError = '';
            if (m.status !== 'busy') m.status = 'ready';
            if (!reloadedOnce && i >= 6 && api?.tabs?.reload) {
              reloadedOnce = true;
              await api.tabs.reload(cur.id).catch(() => {});
              await new Promise(r => setTimeout(r, 1000));
              continue;
            }
          }
          if (st?.rateLimited) {
            const cdUntil = Date.now() + MUSES_COOLDOWN_MS;
            if (quotaBucket === 'image') {
              m.imageQuota = {
                status: 'cooldown',
                cooldownUntil: cdUntil,
                quotaReason: 'rate_limited',
                quotaResetAt: null
              };
              await persistMusesMeta();
              throw Object.assign(Error('Muses 生图请求频率/额度受限，冷却 60 分钟'), {
                code: 'rate_limited',
                quotaBucket: 'image',
                accountId: id,
                retryable: true,
                cooldownUntil: cdUntil,
                quotaReason: 'rate_limited'
              });
            }
            m.status = 'cooldown';
            m.cooldownUntil = cdUntil;
            m.quotaReason = 'rate_limited';
            m.videoQuota = { status: 'cooldown', cooldownUntil: cdUntil, quotaReason: 'rate_limited', quotaResetAt: null };
            m.lastError = 'Muses 请求频率/额度受限，冷却 60 分钟';
            await persistMusesMeta();
            throw Object.assign(Error(m.lastError), { code: 'rate_limited', accountId: id, retryable: true, cooldownUntil: m.cooldownUntil });
          }
          if (st?.ready) {
            m.everLoggedIn = true;
            if (m.status !== 'busy') m.status = 'ready';
            m.lastOkAt = Date.now();
            m.lastError = '';
            await execTabScriptWithTimeout(cur.id, { file: 'src/muse-native-overlay.js', frameId: 0 }, 12000).catch(() => {});
            await execTabScriptWithTimeout(cur.id, {
              code: `(() => { try { return window.BAMMuseNativeOverlay?.mountOrUpdateHud?.(${JSON.stringify({ role: 'worker', alias: m.label || label || '', groupName: 'Muses', roleLabel, autoApprove: true })}); } catch (_) { return null; } })()`,
              frameId: 0
            }, 12000).catch(() => {});
            await execTabScriptWithTimeout(cur.id, { file: 'src/muse-content.js', frameId: 0 }, 12000).catch(() => {});
            if (api?.tabs?.sendMessage) {
              await api.tabs.sendMessage(cur.id, { type: 'bam.museTab.activate', autoApprove: true }).catch(() => {});
            }
            await persistMusesMeta();
            return cur;
          }
          if (!redirectedOnce && i >= 6 && !/\/thread\/new/i.test(cur.url || '')) {
            redirectedOnce = true;
            await api.tabs.update(cur.id, { url: MUSE_NEW_THREAD_URL }).catch(() => {});
          }
        }
        await new Promise(r => setTimeout(r, 800));
      }

      const [lastSt] = await execTabScriptWithTimeout(tab.id, {
        code: `(${pageInspectReady.toString()})()`,
        frameId: 0
      }, 12000).catch(() => [null]);
      if (lastSt?.authRequired) {
        const lastUrl = String(lastSt.url || tab.url || '');
        let confirmedUnauth = authUrlRe.test(lastUrl) || Boolean(lastSt.explicitUnauth);
        if (!confirmedUnauth) {
          const [sessChk] = await execTabScriptWithTimeout(tab.id, {
            code: `(${pageCheckMusesSession.toString()})()`,
            frameId: 0
          }, 8000).catch(() => [null]);
          if (sessChk?.loggedIn || sessChk?.assigned) {
            m.everLoggedIn = true;
            m.lastOkAt = Date.now();
            if (m.status !== 'busy') m.status = 'ready';
            await persistMusesMeta();
            throw Object.assign(Error('Muses 新建会话页面水合超时（会话已登录）'), { code: 'load_timeout', accountId: id, retryable: true });
          }
          const is401 = sessChk?.httpStatus === 401 || sessChk?.httpStatus === 403 || sessChk?.authRequired === true;
          const cookieAlive = await hasMuseSessionCookies(id);
          if (cookieAlive === true && !is401) {
            throw Object.assign(Error('Muses 新建会话页面加载超时（会话 Cookie 有效）'), { code: 'load_timeout', accountId: id, retryable: true });
          }
          confirmedUnauth = true;
        }
        if (confirmedUnauth) {
          m.status = 'auth_required';
          m.lastError = 'Muses 账号未登录或登录已过期';
          await persistMusesMeta();
          throw Object.assign(Error(m.lastError), { code: 'auth_required', accountId: id, retryable: true });
        }
      }
      if (lastSt?.captchaRequired) {
        m.status = 'captcha_required';
        m.lastError = '遇到人机验证拦截，已跳过等待人工处理';
        await persistMusesMeta();
        throw Object.assign(Error(m.lastError), { code: 'captcha_required', accountId: id, retryable: true });
      }
      throw Object.assign(Error('Muses 新建会话页面加载超时'), { code: 'load_timeout', accountId: id, retryable: true });
    }

    const publicApi = {
      normZh,
      isGenuineMuseOverload,
      isGenuineMuseRateLimit,
      listAllContainers,
      listMuseContainers,
      listMusesContainers,
      listMusesAccounts: listMusesContainers,
      isMusesAccountBusy: id => {
        const cid = String(id || '').trim();
        if (!cid) return false;
        return musesBusyLocks.has(cid) || isGloballyBusyForMuses(cid);
      },
      pickNextMusesAccount,
      clearMusesAccountCooldown,
      hasMuseSessionCookies,
      checkMusesAccountLogin,
      prepareFreshMusesThread,
      openMusesAccountTab,
      closeMusesAccountTab,
      getPoolStatus,
      warmup,
      ask,
      getJob,
      stopAccountGeneration,
      syncOpenTabsSnapshot,
      ensureAccountTab: (accountId, label = '') => ensureWorkerTab(accountId, label, false, false),
      focusAccountTab,
      sleepAccountTab,
      autoApproveForAccounts,
      autoApproveAllOpenTabs,
      syncHudOnAccounts,
      resetConversation,
      releaseConversation,
      rebindConversation,
      isAccountBusy,
      recordUserActive,
      getLiveAccountActivity,
      setOnAccountIdle,
      onLiveTabUpdate,
      handleLivePortMessage,
      setBusyInMcpChecker,
      setIsAccountBusyInMcp: setBusyInMcpChecker,
      setRealtimeBus: bus => {
        setBusyInMcpChecker(bus && typeof bus.isAccountBusyInMcp === 'function' ? id => bus.isAccountBusyInMcp(id) : null);
        if (bus && typeof bus.notifyAccountIdle === 'function') {
          setOnAccountIdle(id => {
            try { bus.notifyAccountIdle(id); } catch (_) {}
          });
        }
      }
    };

    const sharedCtx = {
      api,
      deps,
      log,
      pageInject: inject,
      VISIBILITY_SHIELD_CODE,
      withMuseTabActiveGuard,
      execTabScriptWithTimeout,
      ensureOverlayAndRunOnTab,
      getMusesMeta,
      loadMusesMetaOnce,
      persistMusesMeta,
      makeQuotaBucket,
      pruneRecent7dTimestamps,
      resolveMusesEmailKey,
      listMusesContainers,
      pickNextMusesAccount,
      prepareFreshMusesThread,
      prewarmIdleMusesAccount,
      markMusesProgrammaticClose,
      isGloballyBusyForMuses,
      musesBusyLocks,
      livePorts,
      waitForLiveOrTimeout,
      emitAccountIdle,
      checkAccountBusyInMcp,
      normZh,
      isGenuineMuseOverload,
      isGenuineMuseRateLimit,
      parseServerQuotaResetAt,
      MUSE_HOME_URL,
      MUSE_NEW_THREAD_URL,
      COOLDOWN_MS,
      MUSES_COOLDOWN_MS,
      MUSES_7D_MS,
      MUSES_24H_MS,
      MUSES_REGION_UNAVAILABLE_RE,
      MUSES_WEEKLY_QUOTA_RE,
      MUSES_OVERLOAD_RE,
      MUSES_RATE_LIMIT_RE,
      MUSES_POLICY_REFUSAL_RE,
      MUSES_HARD_SAFETY_BLOCK_RE,
      MUSES_GENERATING_HINT_RE,
      MUSES_IMAGE_QUOTA_RE,
      MUSES_IMAGE_GENERATING_HINT_RE,
      MUSES_IMAGE_MIN_BYTES,
      MUSES_VIDEO_SALVAGE_MIN_BYTES,
      MUSES_VIDEO_SALVAGE_MAX_BYTES
    };

    return { publicApi, sharedCtx };
  }

  root.BAMMuseChatWeb = {
    createMuseChatCore,
    normZh,
    stripMuseConditionalClauses,
    isGenuineMuseOverload,
    isGenuineMuseRateLimit,
    parseServerQuotaResetAt,
    ZH_TRAD_TO_SIMP,
    MUSE_HOME_URL,
    MUSE_NEW_THREAD_URL,
    COOLDOWN_MS,
    MUSES_COOLDOWN_MS,
    MUSES_7D_MS,
    MUSES_24H_MS,
    MUSES_META_STORAGE_KEY,
    JOB_TTL_MS,
    MUSES_REGION_UNAVAILABLE_RE,
    MUSES_WEEKLY_QUOTA_RE,
    MUSES_OVERLOAD_RE,
    MUSES_CONDITIONAL_OVERLOAD_CLAUSE_RE,
    MUSES_CONDITIONAL_RATE_LIMIT_CLAUSE_RE,
    MUSES_RATE_LIMIT_RE,
    MUSES_POLICY_REFUSAL_RE,
    MUSES_HARD_SAFETY_BLOCK_RE,
    MUSES_GENERATING_HINT_RE,
    MUSES_IMAGE_QUOTA_RE,
    MUSES_IMAGE_GENERATING_HINT_RE,
    MUSES_IMAGE_MIN_BYTES,
    MUSES_VIDEO_SALVAGE_MIN_BYTES,
    MUSES_VIDEO_SALVAGE_MAX_BYTES
  };
})(typeof globalThis === 'object' ? globalThis : this);
