/* RunningHub 账号：每个账号（= 火狐容器）在后台标签里用 Google 登录 RunningHub，读积分、按需填写邀请码。
 * 不再获取、创建、重置或保存 RunningHub API Key（API 方式已停用，任务全部走网页登录）；以前存下的 Key 启动时清除。 */
(root => {
  'use strict';
  const RH = 'https://www.runninghub.ai';
  // A light page (not the heavy home page with videos); signed out, it opens the login box by itself.
  const START = RH + '/zh-cn/invite';
  const STORE = 'bam_rh';
  const isRh = u => { try { return /(^|\.)runninghub\.ai$/.test(new URL(u).hostname); } catch (_) { return false; } };

  // Runs inside the RunningHub page. Signed in → returns points/balance; otherwise opens the login box and clicks "Google 登录".
  function rhPageStep(opts) {
    if (location.origin !== 'https://www.runninghub.ai' && location.origin !== 'https://runninghub.ai') return { waiting: true, step: '等待 RunningHub 页面' };
    const vis = el => { if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const byText = (re, sel = 'button, a, div, span, label') => [...document.querySelectorAll(sel)].filter(e => vis(e) && re.test((e.textContent || '').trim()) && (e.textContent || '').trim().length < 30);
    const click = el => { try { el.scrollIntoView({ block: 'center' }); } catch (_) {} el.click(); return true; };
    const readCookie = k => { const m = (document.cookie || '').match(new RegExp('(?:^|;\\s*)' + k + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : ''; };
    // Prioritize fresh Cookie Rh-Accesstoken over potentially stale localStorage after cross-tab Google OAuth re-login
    const ckTok = readCookie('Rh-Accesstoken');
    let tok = ckTok || localStorage.getItem('Rh-Accesstoken') || '';
    if (ckTok && localStorage.getItem('Rh-Accesstoken') !== ckTok) { try { localStorage.setItem('Rh-Accesstoken', ckTok); } catch (_) {} }
    for (const k of ['Rh-Comfy-Auth', 'Rh-Identify']) {
      const cv = readCookie(k);
      if (cv && !localStorage.getItem(k)) { try { localStorage.setItem(k, cv); } catch (_) {} }
    }
    const promptLoginDom = () => {
      if (opts.onlyPoints) return { error: 'RunningHub 未登录或登录已过期，请重新登录该账号' };
      if (opts.skip) return { waiting: true, step: '等待 RunningHub 页面…' };
      const g = [...document.querySelectorAll('button.ai-google, button[data-reference-google], [data-reference-google]')].find(vis)
        || byText(/(?:使用\s*|Continue\s+with\s*|Sign\s+in\s+with\s*)?Google(?:\s*(?:登录|登入|账号登录|login|sign\s*in))?/i, 'button, [role=button], a, div').pop();
      if (g) {
        // 仅在存在真实勾选框时勾选协议，避免误点新版 p.login-policy 中的协议链接跳转
        const agree = [...document.querySelectorAll('input[type=checkbox], [role=checkbox], .ant-checkbox')].find(e => vis(e) && /同意|agree/i.test((e.closest('label, div, p') || e).parentElement?.textContent || ''));
        if (agree && !(agree.checked || agree.getAttribute('aria-checked') === 'true' || /checked/.test(agree.className || ''))) click(agree);
        click(g);
        return { acted: true, step: '点击 Google 登录' };
      }
      const open = [...document.querySelectorAll('button.login-btn, button.login-btn--welfare')].find(vis)
        || byText(/^(登录\/注册|登录|登录领积分|立即登录|立即登录领取|Log in|Sign in)$/i, 'button, a, div, span').pop();
      if (open) { click(open); return { acted: true, step: '打开登录框' }; }
      return { waiting: true, step: '等待登录按钮…' };
    };
    if (!tok) return promptLoginDom();
    // 已检测到令牌：核验登录有效性并读取积分、填邀请码
    const F = (typeof content !== 'undefined' && content.fetch) ? content.fetch.bind(content) : fetch;
    const teamId = localStorage.getItem('currentTeamId');
    const makeHeaders = curTok => Object.assign(
      { 'content-type': 'application/json', Authorization: 'Bearer ' + curTok, client: 'WEB', 'X-RH-Lang': 'zh-CN', 'User-Language': 'zh_CN' },
      (teamId && teamId !== '0' && teamId !== 'null') ? { 'X-Team-Id': teamId } : {}
    );
    const data = async r => {
      if (r.status === 401) throw Object.assign(Error('HTTP 401'), { code: 412 });
      const j = await r.json();
      if (j && j.code !== undefined && Number(j.code) !== 0) {
        throw Object.assign(Error((j.msg || 'code ' + j.code) + '（' + (r.url || '').replace(/^https?:\/\/[^/]+/, '') + '）'), { code: Number(j.code) });
      }
      return j && j.data !== undefined ? j.data : j;
    };
    return (async () => {
      const tryRefresh = async () => {
        const ref = readCookie('Rh-Refreshtoken') || localStorage.getItem('Rh-Refreshtoken') || '';
        if (!ref) return '';
        try {
          const r = await F('/uc/token/refresh', { method: 'POST', headers: makeHeaders(ref), body: '{}', credentials: 'include' });
          const j = await r.json().catch(() => null);
          const nt = j && Number(j.code) === 0 && (j.data?.access_token || j.data?.accessToken || (typeof j.data === 'string' ? j.data : ''));
          if (nt) { try { localStorage.setItem('Rh-Accesstoken', nt); } catch (_) {} return nt; }
        } catch (_) {}
        return '';
      };
      const clearExpiredToken = () => {
        try { localStorage.removeItem('Rh-Accesstoken'); } catch (_) {}
        try {
          document.cookie = 'Rh-Accesstoken=; Max-Age=0; path=/; domain=.runninghub.ai';
          document.cookie = 'Rh-Accesstoken=; Max-Age=0; path=/';
        } catch (_) {}
      };
      if (!localStorage.getItem('Rh-Accesstoken') && tok) { try { localStorage.setItem('Rh-Accesstoken', tok); } catch (_) {} }
      let uid = localStorage.getItem('userId') || '';
      if (!uid) {
        try {
          const b64 = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
          const j = JSON.parse(atob(b64 + '='.repeat((4 - b64.length % 4) % 4)));
          uid = String(j.sub || j.userId || j.id || '');
          if (uid) localStorage.setItem('userId', uid);
        } catch (_) {}
      }
      // 和网页自己一样读余额：新计费（billingVersion = NEW）看 /uc/point/summary 的 balancePoint；
      // 旧计费（OLD，大部分账号）看 /uc/getUserInfo 的 totalCoin（网页右上角的 R）。旧计费下 balancePoint 永远是 0，不能用。
      let email = '', userCoin = null, wallet = null, billing = '', newPoints = null, points = null, authExpired = false;
      const num = v => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
      // 刚领取每日登录赠送时第一次返回的可能还是领取前的数：读到 0（或刚领取）隔 2 秒再读，最多 3 次
      for (let tries = 0; tries < 3; tries++) {
        if (tries) await new Promise(r => setTimeout(r, 2000));
        let gifted = false;
        let userInfoOk = false;
        authExpired = false;
        try {
          const u = await data(await F('/uc/getUserInfo', { method: 'POST', headers: makeHeaders(tok), body: JSON.stringify(uid ? { userId: uid } : {}), credentials: 'include' }));
          userInfoOk = true;
          email = email || (JSON.stringify(u || {}).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/) || [''])[0];
          if (u && u.id && !uid) { uid = String(u.id); try { localStorage.setItem('userId', uid); } catch (_) {} }
          userCoin = num(u?.totalCoin); wallet = num(u?.walletInfo?.balance); gifted = !!u?.loginCoinTriggered;
        } catch (e) {
          if (Number(e?.code) === 412 || Number(e?.code) === 401) authExpired = true;
        }
        try {
          const p = await data(await F('/uc/point/summary', { method: 'POST', headers: makeHeaders(tok), body: '{}', credentials: 'include' }));
          billing = String(p?.billingVersion || ''); newPoints = num(p?.balancePoint);
        } catch (e) {
          if (!userInfoOk && (Number(e?.code) === 412 || Number(e?.code) === 401)) authExpired = true;
        }
        if (authExpired && tries === 0) {
          const refreshed = await tryRefresh();
          if (refreshed) { tok = refreshed; continue; }
        }
        if (authExpired) {
          if (opts.onlyPoints) return { error: 'RunningHub 登录已过期，请重新登录该账号' };
          clearExpiredToken();
          if (!sessionStorage.getItem('bamRhReloginReload')) {
            try { sessionStorage.setItem('bamRhReloginReload', '1'); location.reload(); } catch (_) {}
            return { acted: true, step: '登录令牌已过期，正在刷新重新登录…' };
          }
          return promptLoginDom();
        }
        points = billing === 'NEW' ? newPoints : userCoin;
        if (points == null) points = userCoin != null ? userCoin : newPoints; // 读不到就是“未知”，不当成 0
        if (!((points != null && points <= 0 && !(wallet > 0)) || (gifted && tries === 0))) break;
      }
      try { sessionStorage.removeItem('bamRhReloginReload'); } catch (_) {}
      // Invite code (邀请码): skip accounts that already have one, fill it in for the others.
      let invite = null;
      if (opts.invite) {
        try {
          const b = await data(await F('/uc/invite/baseInfo', { method: 'POST', headers: makeHeaders(tok), body: '{}', credentials: 'include' }));
          if (b && b.inviteCodeUsed) invite = { state: 'bound', code: String(b.usedInviteCode || '') };
          else {
            try { await data(await F('/uc/bindInviteCode', { method: 'POST', headers: makeHeaders(tok), body: JSON.stringify({ inviteCode: opts.invite }), credentials: 'include' })); invite = { state: 'bound', code: opts.invite }; }
            catch (e) { const m = String(e.message || e); invite = /ALREADY_BIND/.test(m) ? { state: 'bound', code: '' } : /INVALID/.test(m) ? { state: 'invalid', code: opts.invite } : /ONESELF/.test(m) ? { state: 'self', code: opts.invite } : { state: 'error', code: opts.invite, note: m.slice(0, 80) }; }
          }
        } catch (e) { invite = { state: 'error', code: opts.invite, note: String(e.message || e).slice(0, 80) }; }
      }
      return { done: true, invite, email, points, wallet };
    })().catch(e => ({ error: String(e && e.message || e) }));
  }

  const RH_CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5];
  const normRhConcurrency = v => {
    const n = Number(v);
    if (n >= 5) return 5;
    return RH_CONCURRENCY_OPTIONS.includes(n) ? n : 1;
  };

  function createRunningHub(api, flowTasks) {
    let data = { accounts: {} };
    const loaded = api.storage.local.get(STORE).then(x => {
      if (x && x[STORE] && typeof x[STORE] === 'object') {
        data = { accounts: {}, ...x[STORE] };
        data.accounts = data.accounts || {};
      }
    }).catch(() => {});
    const save = () => api.storage.local.set({ [STORE]: data }).catch(() => {});
    const rec = id => (data.accounts[id] = data.accounts[id] || {});
    async function getRecycledIdSet() {
      const recycled = new Set();
      if (!api?.storage?.local?.get) return recycled;
      try {
        const stored = await api.storage.local.get('bam_rebuild_prefs').catch(() => ({}));
        const pAccts = stored?.bam_rebuild_prefs?.accounts;
        if (pAccts && typeof pAccts === 'object') {
          for (const [cid, metaObj] of Object.entries(pAccts)) {
            if (metaObj?.recycled === true) recycled.add(cid);
          }
        }
      } catch (_) {}
      return recycled;
    }
    let notifyTimer = null;
    const notify = () => {
      clearTimeout(notifyTimer);
      notifyTimer = setTimeout(() => {
        notifyTimer = null;
        api.runtime.sendMessage({ event: 'bam.rh.changed' }).catch(() => {});
        api.runtime.sendMessage({ event: 'bam.flow.changed' }).catch(() => {});
      }, 150);
      notifyTimer?.unref?.();
    };
    let selChain = Promise.resolve();
    const serialize = fn => { const p = selChain.then(fn); selChain = p.catch(() => {}); return p; };
    const queue = []; const running = new Set(), jobs = new Map(); let stopped = false;
    const RH_KEYS_COOLDOWN_MS = 10 * 60_000;
    let cooldownTimer = null;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    // Into the shared run log (Downloads/FlowDiagnose); only problems are written there.
    const log = (lvl, name, msg) => { if (lvl === 'info') return; try { flowTasks.dispatch({ op: 'log', lvl: 'warn', msg: `RunningHub | 账号 ${name} | ${msg}`, where: 'runninghub' }); } catch (_) {} };

    function recoverExpiredCooldowns(now = Date.now()) {
      let changed = false;
      for (const r of Object.values(data.accounts)) {
        if (!r || typeof r !== 'object') continue;
        if (r.status === 'failed' && Number(r.cooldownUntil || 0) > 0 && now >= Number(r.cooldownUntil)) {
          r.status = (r.loggedIn || r.points != null) ? 'ok' : '';
          r.cooldownUntil = 0;
          r.note = '';
          changed = true;
        }
      }
      return changed;
    }

    function scheduleCooldownTimer() {
      if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
      if (stopped) return;
      const now = Date.now();
      let earliest = Infinity;
      for (const r of Object.values(data.accounts)) {
        if (r && r.status === 'failed' && Number(r.cooldownUntil || 0) > now) {
          if (r.cooldownUntil < earliest) earliest = r.cooldownUntil;
        }
      }
      if (!Number.isFinite(earliest)) return;
      const delay = Math.max(1000, Math.min(2_147_483_000, earliest - now + 50));
      cooldownTimer = setTimeout(() => {
        cooldownTimer = null;
        if (recoverExpiredCooldowns()) {
          save().catch(() => {});
          notify();
        }
        scheduleCooldownTimer();
      }, delay);
      cooldownTimer?.unref?.();
    }

    async function withRhTabActiveGuard(tabId, fn) {
      if (tabId == null) return await fn();
      const g = root.BAMTabActiveGuard;
      if (g && typeof g.withTabActiveGuard === 'function') {
        return await g.withTabActiveGuard(tabId, fn, { api, ttlMs: 180000, renewMs: 60000 });
      }
      if (root.BAMFlowLogin?.withTabActiveGuard) {
        return await root.BAMFlowLogin.withTabActiveGuard(api, tabId, fn);
      }
      let held = false;
      let renewTimer = null;
      try {
        if (root.BAMFlowLogin?.setTabActiveState) {
          held = !!(await root.BAMFlowLogin.setTabActiveState(api, tabId, true, 180000));
          if (held) {
            renewTimer = setInterval(() => {
              root.BAMFlowLogin?.setTabActiveState?.(api, tabId, true, 180000).catch(() => {});
            }, 60000);
            renewTimer?.unref?.();
          }
        }
        return await fn();
      } finally {
        if (renewTimer) { clearInterval(renewTimer); renewTimer = null; }
        if (held && root.BAMFlowLogin?.setTabActiveState) {
          held = false;
          await root.BAMFlowLogin.setTabActiveState(api, tabId, false, 0).catch(() => {});
        }
      }
    }

    // What the RunningHub page shows when it gets stuck (for the log).
    const V = root.BAMVault || { ready: Promise.resolve(), enc: async v => v || '', dec: async v => v || '', isSealed: () => false, onRekey() {}, isLocked: () => false }; // tests run without the vault
    // 以前版本存下的 RunningHub API Key 一律清除（不再使用）
    loaded.then(async () => {
      let n = 0;
      for (const r of Object.values(data.accounts)) if ('apiKey' in r || 'mask' in r) { delete r.apiKey; delete r.mask; n++; }
      if (n) await save();
    }).catch(() => {});
    const rhSnapshot = async tabId => {
      const [s] = await api.tabs.executeScript(tabId, { code: `(() => { const v = e => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
        const login = [...document.querySelectorAll('button,a,div,span')].some(e => v(e) && /^(登录\\/注册|登录)$/.test((e.textContent || '').trim()));
        return '登录按钮:' + (login ? '有' : '无') + ' | 存储:' + Object.keys(localStorage).filter(k => /^Rh-/.test(k)).join(',') + ' | VPNFail:' + sessionStorage.getItem('VPNFail') + ' | ' + location.pathname; })()` }).catch(() => ['']);
      return s ? '；页面：' + s : '';
    };
    // job 'login' / 'invite'：登录并（有邀请码时）填写邀请码；job 'points'：只读积分
    async function acquire(id, job = 'login') {
      const r = rec(id), info = (flowTasks.accountInfo && await flowTasks.accountInfo(id)) || { name: id };
      const inviteCode = ''; // 邀请码功能已取消：只登录、读积分
      const knownMail = info?.email || r.email || root.BAMContainerCoordinator?.getKnownEmail?.(id) || '';
      const leaseKind = job === 'points' ? 'check' : 'login';
      const sched = root.BAMGlobalScheduler;
      let lr = null;
      if (sched && (typeof sched.acquire === 'function' || typeof sched.tryAcquire === 'function')) {
        const req = {
          platformId: 'runninghub',
          containerId: id,
          emailKey: knownMail,
          taskId: `rh_${job}:${id}`,
          kind: leaseKind
        };
        lr = typeof sched.acquire === 'function'
          ? await sched.acquire(req, { shouldStop: () => stopped })
          : sched.tryAcquire(req);
        if (lr && !lr.ok) {
          if (stopped || lr.reason === 'aborted' || lr.reason === 'stopped') {
            Object.assign(r, { status: r.loggedIn ? 'ok' : '', note: '已手动停止' });
          } else if (lr.reason === 'container_busy' || lr.reason === 'email_busy') {
            Object.assign(r, { status: r.loggedIn ? 'ok' : '', note: '容器正在其他平台运行中' });
          } else {
            Object.assign(r, { status: r.loggedIn ? 'ok' : '', note: '全局调度忙，暂缓操作' });
          }
          await save(); notify();
          return;
        }
      }
      const leaseId = lr?.lease?.leaseId || '';
      const leaseHb = leaseId && sched?.renew
        ? setInterval(() => { try { sched.renew(leaseId); } catch (_) {} }, 45_000)
        : null;
      leaseHb?.unref?.();
      Object.assign(r, { status: 'working', note: job === 'points' ? '读取积分…' : inviteCode ? '登录并填写邀请码…' : '登录 RunningHub…' }); notify();
      let tab = null;
      try {
        const w = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
        tab = await api.tabs.create({ url: START, cookieStoreId: id, active: false, ...(w ? { windowId: w.id } : {}) });
        if (api.sessions && api.sessions.setTabValue) api.sessions.setTabValue(tab.id, 'bamWorker', '1').catch(() => {});
        await api.tabs.hide([tab.id]).catch(() => {});
        Promise.resolve(api.tabs.update?.(tab.id, { autoDiscardable: false })).catch(() => {});
        r.tabId = tab.id;
        return await withRhTabActiveGuard(tab.id, async () => {
        const end = Date.now() + 150000;
        let lastAct = 0, googleDone = 0, rounds = 0, hostPermFails = 0;
        while (Date.now() < end) {
          if (stopped) throw Error('已停止');
          const t = await api.tabs.get(tab.id).catch(() => null);
          if (!t) throw Error('网页被关闭');
          if (isRh(t.url)) {
            if (t.status === 'complete' && /页面加载出错|找不到服务器|连接超时|Problem loading page|Server Not Found|Unable to connect/i.test(String(t.title || ''))) {
              if (++hostPermFails >= 3) throw Error('无法连接 RunningHub 服务器（www.runninghub.ai 网络或代理异常）');
              await sleep(1000);
              continue;
            }
            // No need to wait for the whole page: the sign-in token is there as soon as the page's script runs.
            // Back from Google, RunningHub finishes the sign-in by itself. Its own step (exchanging Google's answer) sometimes
            // fails on the site's side (network / too many sign-ins): then it never finishes. Give it 25 s, then stop with a
            // clear reason instead of pressing login again and again.
            const skip = googleDone ? Date.now() - googleDone < 25000 : Date.now() - lastAct < 1500;
            if (googleDone && !skip) throw Object.assign(Error('RunningHub 网站响应失败（Google 已通过，网站没有完成登录），请稍后重试' + await rhSnapshot(tab.id)), { later: true });
            const [res] = await api.tabs.executeScript(tab.id, { code: `(${rhPageStep.toString()})(${JSON.stringify({ skip, invite: job === 'points' ? '' : inviteCode, onlyPoints: job === 'points' })})`, runAt: 'document_end' }).catch(e => [{ waiting: true, step: String(e.message || e) }]);
            if (/missing host permission|host permission for the tab/i.test(String(res?.step || ''))) {
              if (++hostPermFails >= 4) throw Error('无法连接 RunningHub 服务器（www.runninghub.ai 页面加载出错，请检查网络或代理）');
            } else {
              hostPermFails = 0;
            }
            if (res && res.done) {
              if (res.invite) r.invite = { ...res.invite, at: Date.now() };
              if (res.points != null && Number.isFinite(res.points)) Object.assign(r, { points: res.points, wallet: Number.isFinite(res.wallet) ? res.wallet : null, pointsAt: Date.now() });
              {
                const st = r.invite && r.invite.state, why = { invalid: '邀请码无效', self: '不能填自己的邀请码', error: '填写邀请码出错' }[st];
                Object.assign(r, { status: 'ok', loggedIn: true, cooldownUntil: 0, at: Date.now(), note: why ? why + (r.invite?.note ? '：' + r.invite.note : '') : '', email: info.email || res.email || r.email || '' });
                if (res.email && !info.email) Promise.resolve().then(() => flowTasks.dispatch({ op: 'setEmail', id, email: res.email })).catch(() => {});
                log('info', info.name, 'RunningHub 已登录，积分：' + (r.points ?? '0'));
                return;
              }
            }
            if (res && res.error) throw Error(res.error);
            if (res && res.acted) lastAct = Date.now();
            if (res && res.step) { r.note = res.step; notify(); }
            await sleep(700);
            continue;
          }
          if (t.status === 'loading') { await sleep(500); continue; }
          // On Google's (or the sign-in handler's) pages: the shared Google sign-in.
          r.note = 'Google 登录中…'; notify();
          const out = await root.BAMFlowLogin.runFlowLogin(api, tab.id, info, step => { r.note = 'Google：' + step; notify(); }, { doneWhen: isRh, allowNoCreds: true, fallbackHomeUrl: START, leaseHeld: true });
          if (!out || !out.ok) throw Object.assign(Error((out && (out.unusable || out.manual)) || 'Google 登录没有完成'), { unusable: !!(out && out.unusable) });
          googleDone = Date.now(); lastAct = Date.now(); rounds++;
        }
        throw Error('超时（停在：' + String((await api.tabs.get(tab.id).catch(() => ({}))).url || '').replace(/^https?:\/\//, '').split('?')[0].slice(0, 60) + '）' + await rhSnapshot(tab.id));
        });
      } catch (e) {
        const msg = String(e && e.message || e);
        if (stopped || /^已停止/.test(msg)) {
          Object.assign(r, { status: r.loggedIn ? 'ok' : '', cooldownUntil: 0, note: '已手动停止' });
          log('info', info.name, 'RunningHub 登录已手动停止');
        } else if (e.unusable) {
          Object.assign(r, { status: 'bad', cooldownUntil: 0, note: msg });
          log('warn', info.name, 'RunningHub 登录失败：' + r.note);
        } else {
          const cdMs = e.later ? Math.min(RH_KEYS_COOLDOWN_MS, 5 * 60_000) : RH_KEYS_COOLDOWN_MS;
          Object.assign(r, { status: 'failed', cooldownUntil: Date.now() + cdMs, note: msg });
          scheduleCooldownTimer();
          log('warn', info.name, 'RunningHub 登录失败：' + r.note);
        }
      } finally {
        delete r.tabId;
        if (tab) await api.tabs.remove(tab.id).catch(() => {});
        if (leaseHb) clearInterval(leaseHb);
        if (leaseId) {
          try { root.BAMGlobalScheduler?.release?.(leaseId); } catch (_) {}
          try { root.BAMGlobalScheduler?.requestPump?.('runninghub:loginDone'); } catch (_) {}
        }
        await save(); notify();
      }
    }
    root.BAMRunningHubCount = () => running.size;
    root.BAMRhWorkingAccounts = () => [...running];
    root.BAMRhLoginBusyTab = tabId => Object.values(data.accounts).some(r => r && r.tabId === tabId);
    const MAX_CONCURRENT_RH_KEYS = 3;
    function pump() {
      const cfg = root.BAMGlobalScheduler?.getConfig?.();
      const limit = Math.max(1, Math.min(4, Number(cfg?.loginCap) || MAX_CONCURRENT_RH_KEYS));
      while (!stopped && queue.length && running.size < limit) {
        const id = queue.shift(), job = jobs.get(id) || 'invite'; jobs.delete(id);
        running.add(id);
        acquire(id, job).finally(() => { running.delete(id); pump(); });
      }
    }
    async function dispatch(msg) {
      await loaded;
      switch (msg.op) {
        case 'state': {
          await loaded;
          if (recoverExpiredCooldowns()) await save();
          const recycled = await getRecycledIdSet();
          const view = {};
          const hasSelected = Array.isArray(data.selectedAccounts);
          const selectedAccounts = (hasSelected
            ? [...data.selectedAccounts]
            : Object.keys(data.accounts).filter(id => data.accounts[id].selected !== false)
          ).filter(id => !recycled.has(id));
          const selSet = new Set(selectedAccounts);
          const hasSelectedCredits = Array.isArray(data.selectedAccountsCredits);
          const selectedAccountsCredits = (hasSelectedCredits
            ? [...data.selectedAccountsCredits]
            : Object.keys(data.accounts).filter(id => (
              data.accounts[id].selectedCredits !== undefined
                ? data.accounts[id].selectedCredits !== false
                : (hasSelected ? selSet.has(id) : data.accounts[id].selected !== false)
            ))
          ).filter(id => !recycled.has(id));
          const selCreditsSet = new Set(selectedAccountsCredits);
          for (const [id, r] of Object.entries(data.accounts)) {
            if (recycled.has(id)) continue;
            const selFree = hasSelected ? selSet.has(id) : r.selected !== false;
            const selCred = hasSelectedCredits
              ? selCreditsSet.has(id)
              : (r.selectedCredits !== undefined ? r.selectedCredits !== false : selFree);
            view[id] = { ...r, selected: selFree, selectedCredits: selCred, concurrency: normRhConcurrency(r.concurrency) };
          }
          for (const id of selectedAccounts) {
            if (!view[id]) view[id] = { selected: true, selectedCredits: selCreditsSet.has(id), concurrency: 1 };
          }
          for (const id of selectedAccountsCredits) {
            if (!view[id]) view[id] = { selected: selSet.has(id), selectedCredits: true, concurrency: 1 };
          }
          return {
            accounts: view,
            selectedAccounts,
            hasSelected,
            selectedAccountsCredits,
            hasSelectedCredits,
            running: [...running].filter(id => !recycled.has(id)),
            waiting: [...queue].filter(id => !recycled.has(id)),
            inviteCode: data.inviteCode || ''
          };
        }
        case 'enableAccount':
        case 'selectAccount': {
          return serialize(async () => {
            await loaded;
            const id = typeof msg.id === 'string' ? msg.id.trim() : '';
            if (!id) throw Error('缺少账号 ID');
            const recycled = await getRecycledIdSet();
            if (recycled.has(id)) throw Error('该账号已移入回收站');
            const sel = msg.selected !== false && msg.enabled !== false;
            const isCredits = msg.channel === 'credits';
            const listKey = isCredits ? 'selectedAccountsCredits' : 'selectedAccounts';
            const fieldKey = isCredits ? 'selectedCredits' : 'selected';
            let cur;
            if (Array.isArray(data[listKey])) {
              cur = new Set(data[listKey].filter(x => !recycled.has(x)));
            } else {
              let allIds = Object.keys(data.accounts).filter(x => !recycled.has(x));
              if (api?.contextualIdentities?.query) {
                try {
                  const cids = (await api.contextualIdentities.query({})).map(x => x.cookieStoreId).filter(x => x && !recycled.has(x));
                  if (cids.length) allIds = [...new Set([...allIds, ...cids])];
                } catch (_) {}
              }
              cur = new Set(allIds.filter(k => {
                const r = data.accounts[k];
                if (isCredits && r && r.selectedCredits !== undefined) return r.selectedCredits !== false;
                return r?.selected !== false;
              }));
            }
            if (api?.contextualIdentities?.query) {
              try {
                const live = new Set((await api.contextualIdentities.query({})).map(x => x.cookieStoreId).filter(x => x && !recycled.has(x)));
                if (live.size) { for (const x of [...cur]) if (!live.has(x) && x !== id) cur.delete(x); }
              } catch (_) {}
            }
            rec(id)[fieldKey] = sel;
            if (sel) cur.add(id); else cur.delete(id);
            data[listKey] = [...cur];
            await save(); notify();
            return isCredits
              ? { ok: true, channel: 'credits', selectedAccountsCredits: data.selectedAccountsCredits, hasSelectedCredits: true }
              : { ok: true, channel: 'free', selectedAccounts: data.selectedAccounts, hasSelected: true };
          });
        }
        case 'enableAccounts':
        case 'selectAccounts': {
          return serialize(async () => {
            await loaded;
            const recycled = await getRecycledIdSet();
            const ids = (msg.ids || []).filter(x => typeof x === 'string' && x.trim().length > 0).map(x => x.trim()).filter(x => !recycled.has(x));
            const sel = msg.selected !== false && msg.enabled !== false;
            const isCredits = msg.channel === 'credits';
            const listKey = isCredits ? 'selectedAccountsCredits' : 'selectedAccounts';
            const fieldKey = isCredits ? 'selectedCredits' : 'selected';
            let cur;
            if (Array.isArray(data[listKey])) {
              cur = new Set(data[listKey].filter(x => !recycled.has(x)));
            } else {
              let allIds = Object.keys(data.accounts).filter(x => !recycled.has(x));
              if (api?.contextualIdentities?.query) {
                try {
                  const cids = (await api.contextualIdentities.query({})).map(x => x.cookieStoreId).filter(x => x && !recycled.has(x));
                  if (cids.length) allIds = [...new Set([...allIds, ...cids])];
                } catch (_) {}
              }
              cur = new Set(allIds.filter(k => {
                const r = data.accounts[k];
                if (isCredits && r && r.selectedCredits !== undefined) return r.selectedCredits !== false;
                return r?.selected !== false;
              }));
            }
            if (api?.contextualIdentities?.query) {
              try {
                const live = new Set((await api.contextualIdentities.query({})).map(x => x.cookieStoreId).filter(x => x && !recycled.has(x)));
                if (live.size) { for (const x of [...cur]) if (!live.has(x) && !ids.includes(x)) cur.delete(x); }
              } catch (_) {}
            }
            for (const id of ids) {
              rec(id)[fieldKey] = sel;
              if (sel) cur.add(id); else cur.delete(id);
            }
            data[listKey] = [...cur];
            await save(); notify();
            return isCredits
              ? { ok: true, channel: 'credits', selectedAccountsCredits: data.selectedAccountsCredits, hasSelectedCredits: true }
              : { ok: true, channel: 'free', selectedAccounts: data.selectedAccounts, hasSelected: true };
          });
        }
        case 'setSelected': {
          return serialize(async () => {
            await loaded;
            const recycled = await getRecycledIdSet();
            const ids = (msg.ids || []).filter(x => typeof x === 'string' && x.trim().length > 0).map(x => x.trim()).filter(x => !recycled.has(x));
            const set = new Set(ids);
            const isCredits = msg.channel === 'credits';
            const listKey = isCredits ? 'selectedAccountsCredits' : 'selectedAccounts';
            const fieldKey = isCredits ? 'selectedCredits' : 'selected';
            for (const id of Object.keys(data.accounts)) {
              data.accounts[id][fieldKey] = set.has(id);
            }
            for (const id of set) {
              rec(id)[fieldKey] = true;
            }
            data[listKey] = [...set];
            await save(); notify();
            return isCredits
              ? { ok: true, channel: 'credits', selectedAccountsCredits: data.selectedAccountsCredits, hasSelectedCredits: true }
              : { ok: true, channel: 'free', selectedAccounts: data.selectedAccounts, hasSelected: true };
          });
        }
        case 'setConcurrency': {
          return serialize(async () => {
            await loaded;
            const id = typeof msg.id === 'string' ? msg.id.trim() : '';
            if (!id) throw Error('缺少账号 ID');
            const conc = Number(msg.concurrency);
            if (!RH_CONCURRENCY_OPTIONS.includes(conc)) {
              throw Error(`并发数仅支持 ${RH_CONCURRENCY_OPTIONS.join(' / ')}`);
            }
            const r = rec(id);
            const hasSelected = Array.isArray(data.selectedAccounts);
            const isFreeEnabled = hasSelected ? data.selectedAccounts.includes(id) : r.selected !== false;
            const hasSelectedCredits = Array.isArray(data.selectedAccountsCredits);
            const isCreditsEnabled = hasSelectedCredits
              ? data.selectedAccountsCredits.includes(id)
              : (r.selectedCredits !== undefined ? r.selectedCredits !== false : isFreeEnabled);
            if (!isFreeEnabled && !isCreditsEnabled) {
              throw Error('请先勾选开启该账号后再设置并发');
            }
            r.concurrency = conc;
            await save(); notify();
            return { ok: true, id, concurrency: conc };
          });
        }
        case 'acquire': case 'invite': case 'login': {
          const kp = root.__bamKeePassVaultInstance;
          const locked = (kp && kp.isConfigured?.()) ? !kp.isUnlocked?.() : V.isLocked();
          if (locked) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
          if (msg.inviteCode !== undefined) data.inviteCode = String(msg.inviteCode || '').trim().slice(0, 40);
          if (msg.op === 'invite' && !data.inviteCode) throw Error('请先填写邀请码');
          recoverExpiredCooldowns();
          const recycled = await getRecycledIdSet();
          stopped = false;
          const nowTs = Date.now();
          for (const id of msg.ids || []) if (!recycled.has(id) && !running.has(id) && !queue.includes(id) && rec(id).status !== 'bad' && !(rec(id).status === 'failed' && Number(rec(id).cooldownUntil || 0) > nowTs)) {
            if (data.inviteCode && rec(id).invite && rec(id).invite.state !== 'bound') delete rec(id).invite;
            queue.push(id); jobs.set(id, 'invite'); Object.assign(rec(id), { status: 'waiting', cooldownUntil: 0, note: '排队登录中' });
          }
          await save(); notify(); pump(); return true;
        }
        case 'points': {
          const kp = root.__bamKeePassVaultInstance;
          const locked = (kp && kp.isConfigured?.()) ? !kp.isUnlocked?.() : V.isLocked();
          if (locked) throw Error('已锁定：请先在控制台输入主密码解锁密码库');
          recoverExpiredCooldowns();
          const recycled = await getRecycledIdSet();
          stopped = false;
          const nowTs = Date.now();
          for (const id of msg.ids || []) if (!recycled.has(id) && !running.has(id) && !queue.includes(id) && rec(id).status !== 'bad' && !(rec(id).status === 'failed' && Number(rec(id).cooldownUntil || 0) > nowTs)) {
            queue.push(id); jobs.set(id, 'points'); Object.assign(rec(id), { status: 'waiting', cooldownUntil: 0, note: '排队读取积分' });
          }
          await save(); notify(); pump(); return true;
        }
        case 'setInvite': { data.inviteCode = String(msg.inviteCode || '').trim().slice(0, 40); for (const r of Object.values(data.accounts)) if (r.invite && r.invite.state !== 'bound') delete r.invite; await save(); notify(); return true; }
        case 'stop': {
          stopped = true;
          for (const id of queue.splice(0)) Object.assign(rec(id), { status: (data.accounts[id].loggedIn || data.accounts[id].points != null) ? 'ok' : '', note: '' });
          await save(); notify(); return true;
        }
        // 查看: bring the page that is working right now to the front.
        case 'show': {
          const r = data.accounts[msg.id], t = r && r.tabId != null && await api.tabs.get(r.tabId).catch(() => null);
          if (!t) throw Error('这个账号现在没有打开的网页');
          await api.tabs.show([t.id]).catch(() => {}); await api.tabs.update(t.id, { active: true }); await api.windows.update(t.windowId, { focused: true }).catch(() => {});
          return true;
        }
        // 启动: manually launch or focus this account's container browser tab on RunningHub.
        case 'open': {
          const tabs = await api.tabs.query({ cookieStoreId: msg.id }).catch(() => []);
          const workerTabId = data.accounts[msg.id]?.tabId;
          let existing = null;
          for (const item of tabs) {
            if (item.id === workerTabId || !isRh(item.url || '')) continue;
            const isWorker = await api.sessions?.getTabValue?.(item.id, 'bamWorker').catch(() => null);
            if (!isWorker) { existing = item; break; }
          }
          if (existing) {
            await api.tabs.show?.([existing.id]).catch(() => {});
            await api.tabs.update(existing.id, { active: true });
            await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
            return true;
          }
          const w = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
          const t = await api.tabs.create({ url: RH + '/zh-cn/', cookieStoreId: msg.id, active: true, ...(w ? { windowId: w.id } : {}) });
          await api.windows.update(t.windowId, { focused: true }).catch(() => {});
          return true;
        }
        // 去处理: open RunningHub of this account so a person can sign in / look.
        case 'openFix': {
          const w = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
          const t = await api.tabs.create({ url: START, cookieStoreId: msg.id, active: true, ...(w ? { windowId: w.id } : {}) });
          await api.windows.update(t.windowId, { focused: true }).catch(() => {});
          return true;
        }
        // 提交任务前 / 完成后在账号网页里读到的余额（读用户信息时同时领取当天登录赠送）
        case 'setPoints': {
          const r = rec(msg.id);
          if (Number.isFinite(msg.points)) Object.assign(r, { points: msg.points, wallet: Number.isFinite(msg.wallet) ? msg.wallet : null, pointsAt: Date.now(), loggedIn: true });
          if (!['working', 'waiting', 'bad', 'failed'].includes(r.status)) r.status = 'ok';
          await save(); notify(); return true;
        }
        case 'resolved': { const r = rec(msg.id); if (!['working', 'waiting'].includes(r.status)) Object.assign(r, { status: (r.loggedIn || r.points != null) ? 'ok' : '', note: '' }); await save(); notify(); return true; }
        case 'mark': {
          if (msg.auto && !data.accounts[msg.id]) return false;
          if (msg.auto && data.accounts[msg.id]?.status === 'bad') return true;
          const r = rec(msg.id);
          const noteText = String(msg.note || '手动标记：不能用');
          if (msg.value) {
            Object.assign(r, { status: 'bad', note: noteText });
            if (msg.auto) {
              r.selected = false;
              r.selectedCredits = false;
              if (Array.isArray(data.selectedAccounts)) {
                data.selectedAccounts = data.selectedAccounts.filter(x => x !== msg.id);
              }
              if (Array.isArray(data.selectedAccountsCredits)) {
                data.selectedAccountsCredits = data.selectedAccountsCredits.filter(x => x !== msg.id);
              }
            }
          } else {
            Object.assign(r, { status: (r.loggedIn || r.points != null) ? 'ok' : '', note: '' });
          }
          await save(); notify(); return true;
        }
        default: throw Error('未知操作：' + msg.op);
      }
    }
    const onPrefsStorageChanged = (changes, area) => {
      if ((!area || area === 'local') && changes && changes.bam_rebuild_prefs) {
        const pAccts = changes.bam_rebuild_prefs.newValue?.accounts;
        if (pAccts && typeof pAccts === 'object' && queue.length) {
          for (let i = queue.length - 1; i >= 0; i--) {
            const qid = queue[i];
            if (pAccts[qid]?.recycled === true) {
              queue.splice(i, 1);
              jobs.delete(qid);
              if (data.accounts[qid]?.status === 'waiting') {
                Object.assign(data.accounts[qid], { status: (data.accounts[qid].loggedIn || data.accounts[qid].points != null) ? 'ok' : '', note: '' });
              }
            }
          }
        }
        notify();
      }
    };
    function connect() {
      // A reload interrupted work: nothing is running now.
      loaded.then(() => {
        for (const r of Object.values(data.accounts)) {
          if (r.status === 'working' || r.status === 'waiting') Object.assign(r, { status: (r.loggedIn || r.points != null) ? 'ok' : '', note: '' });
          else if (r.status === 'bad' && !r.pwdRecheck2 && /密码(错误|不正确)|密码已变更/.test(String(r.note || ''))) Object.assign(r, { status: 'failed', pwdRecheck2: true });
        }
        recoverExpiredCooldowns();
        save();
        scheduleCooldownTimer();
      });
      try {
        if (api?.storage?.onChanged?.addListener) {
          api.storage.onChanged.removeListener?.(onPrefsStorageChanged);
          api.storage.onChanged.addListener(onPrefsStorageChanged);
        }
      } catch (_) {}
    }
    function disconnect() {
      stopped = true;
      clearTimeout(notifyTimer);
      notifyTimer = null;
      if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
      try { api?.storage?.onChanged?.removeListener?.(onPrefsStorageChanged); } catch (_) {}
    }
    return { connect, disconnect, dispatch };
  }
  root.BAMRunningHub = { createRunningHub, rhPageStep };
})(typeof window !== 'undefined' ? window : globalThis);
