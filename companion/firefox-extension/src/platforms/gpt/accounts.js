/* 账号池模块 · ChatGPT（与 Flow / RunningHub / Colab 全平台统一：第 1 列「参与」勾选启用开关、统一状态筛选与单行操作栏） */
(() => {
  'use strict';
  const { $, el, X, toast } = Tk;
  const gptCall = async (op, p = {}) => {
    const r = await browser.runtime.sendMessage({ type: 'bam.gpt', op, ...p });
    if (!r?.ok) throw Error(r?.error || X.noBackend);
    return r.data;
  };
  const DAILY_QUOTA_CHOICES = [
    [2, '2'],
    [4, '4'],
    [6, '6'],
    [8, '8'],
    [10, '10'],
    [20, '20'],
    [999, '不限']
  ];
  let gptFilter = 'all';
  let defaultDailyQuota = 4;
  const gptRows = new Map();
  const gptLoggingIn = new Map();
  let gptNavSig = '';
  let gptTimer = null;
  let settingsSyncedOnce = false;
  let settingsSyncing = false;

  function isPendingGptLogin(id, r, lsRunning = false) {
    const entry = gptLoggingIn.get(id);
    if (!entry) return false;
    const t0 = typeof entry === 'number' ? entry : entry.at;
    if (r?.status === 'ok' || r?.loggedIn || r?.status === 'bad' || r?.status === 'attention') {
      gptLoggingIn.delete(id);
      return false;
    }
    if (r?.status === 'loginFailed' && Date.now() - t0 > 1500 && !r?.busy && !lsRunning) {
      gptLoggingIn.delete(id);
      return false;
    }
    if (!r?.busy && !lsRunning && Date.now() - t0 > 2500) {
      gptLoggingIn.delete(id);
      return false;
    }
    return true;
  }

  const isUnlimitedQuota = q => Number(q) >= 999;
  const fmtQuotaLimit = q => (isUnlimitedQuota(q) ? '不限' : String(Math.floor(Number(q) || 0)));

  function ensureLocalAcct(id, fallback = {}) {
    if (!Tk.data) Tk.data = {};
    if (!Tk.data.gptAccounts || typeof Tk.data.gptAccounts !== 'object') Tk.data.gptAccounts = {};
    if (!Tk.data.gptAccounts[id]) {
      Tk.data.gptAccounts[id] = {
        id,
        name: fallback.name || id,
        email: fallback.email || '',
        enabled: true,
        status: 'unknown',
        loggedIn: false,
        dailyQuota: null,
        dailyUsed: 0,
        cooldownUntil: 0,
        loginCooldownUntil: 0,
        error: '',
        note: ''
      };
    }
    return Tk.data.gptAccounts[id];
  }

  function snapshotAcct(id) {
    const map = Tk.data?.gptAccounts;
    if (!map || !Object.prototype.hasOwnProperty.call(map, id) || !map[id]) {
      return { existed: false, data: null };
    }
    return { existed: true, data: { ...map[id] } };
  }

  function restoreAcct(id, snap) {
    if (!Tk.data?.gptAccounts) return;
    if (!snap || !snap.existed) delete Tk.data.gptAccounts[id];
    else Tk.data.gptAccounts[id] = snap.data;
  }

  async function gptOptimistic(id, fallback, mutateFn, op, p, done) {
    const snap = snapshotAcct(id);
    const acct = ensureLocalAcct(id, fallback);
    mutateFn(acct);
    Tk.acctShared.render();
    try {
      await gptCall(op, p);
      if (done) toast(done);
    } catch (e) {
      restoreAcct(id, snap);
      Tk.acctShared.render();
      toast(e.message || String(e), true);
    }
  }

  browser.runtime.onMessage.addListener((m, sender) => {
    if (sender && sender.tab) return;
    if (m?.event === 'bam.gpt.changed' && Tk.acctShared && Tk.acctShared.getPlatId() === 'gpt') {
      clearTimeout(gptTimer);
      gptTimer = setTimeout(() => Tk.acctShared.render(), 250);
    }
  });

  const isEnabled = r => r.status !== 'bad' && r.enabled !== false;

  const effQuotaOf = (r, defQuota = defaultDailyQuota) => {
    if (r?.effectiveQuota != null && r.effectiveQuota !== '') return Math.max(0, Math.floor(Number(r.effectiveQuota) || 0));
    if (r?.dailyQuota != null && r.dailyQuota !== '') return Math.max(0, Math.floor(Number(r.dailyQuota) || 0));
    return Math.max(1, Math.floor(Number(defQuota) || 4));
  };

  const gptBucket = (r, defQuota = defaultDailyQuota) => {
    if (r.status === 'working' || r.status === 'waiting' || r.status === 'loggingIn' || r.busy) return 'working';
    if (r.enabled === false || r.status === 'disabled') return 'off';
    if (r.status === 'bad') return 'unusable';
    if (r.status === 'unusual') return 'paused';
    if (r.status === 'failed' || r.status === 'loginFailed') return 'loginFailed';
    if (r.status === 'attention') return 'signedOut';
    if (r.status === 'ok' || r.status === 'loggedIn' || r.status === 'healthy' || r.loggedIn) {
      const eff = effQuotaOf(r, defQuota);
      const used = Math.floor(Number(r.dailyUsed) || 0);
      const cdUntil = Math.max(r.cooldownUntil || 0, r.loginCooldownUntil || 0);
      if (cdUntil > Date.now()) return 'paused';
      if (eff > 0 && !isUnlimitedQuota(eff) && used >= eff) return 'noCredits';
      return 'ready';
    }
    if (!r.status || r.status === 'unknown') return 'unchecked';
    return 'signedOut';
  };

  function gptReason(r) {
    const n = String(r.note || r.error || '');
    if (r.status === 'bad') {
      if (/手动标记/.test(n)) return '不能用·手动标记';
      if (/停用|删除|deactivated/i.test(n)) return '不能用·账户已停用';
      if (/密码|密碼/.test(n)) return '不能用·密码错';
      if (/2FA|身份验证器/.test(n)) return '不能用·2FA错';
      if (/手机|短信|扫码|電話|电话|安全密钥|安全码/.test(n)) return '不能用·要手机验证';
      if (/邮箱/.test(n)) return '不能用·邮箱无效';
      return n ? `不能用·${n.replace(/^不能用[（(]?|[）)]$/g, '').slice(0, 18)}` : '不能用';
    }
    if (r.status === 'attention') return n ? `需手动处理·${n.slice(0, 16)}` : '需手动处理';
    if (r.status === 'unusual') return n ? `暂停·${n.slice(0, 16)}` : '暂停·风控冷却';
    if (/cloudflare|turnstile|人机|recaptcha/i.test(n)) return '登录失败·人机验证';
    if (/被关闭/.test(n)) return '登录失败·网页被关闭';
    if (/超时|长时间/.test(n)) return '登录失败·超时';
    return n ? `登录失败·${n.slice(0, 18)}` : '登录失败';
  }

  function fmtCountdown(until) {
    const rem = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`;
  }

  function hasKnownNoCreds(id, r, cMeta) {
    const flowBase = Tk.data?.accounts?.[id];
    if (r?.hasCreds === true || r?.password || cMeta?.hasGoogleCookie === true || flowBase?.hasCreds === true) return false;
    if (flowBase && flowBase.hasCreds === false && !cMeta?.hasGoogleCookie) return true;
    if (/未保存密码|缺少邮箱或密码|没有保存/.test(String(r?.note || r?.error || ''))) return true;
    return false;
  }

  async function triggerGptLogin(items, { isRelogin = false, cMap = buildContainerMap() } = {}) {
    const lsRunning = !!Tk.data?.gptLogin?.running;
    const targets = (items || []).filter(it => it && !it.r?.busy && !isPendingGptLogin(it.id, it.r, lsRunning));
    if (!targets.length) return;

    const autoItems = [];
    const noCredItems = [];
    for (const it of targets) {
      if (hasKnownNoCreds(it.id, it.r, cMap.get(it.id))) noCredItems.push(it);
      else autoItems.push(it);
    }

    if (targets.length === 1 && !autoItems.length) {
      const it = targets[0];
      const name = it.acct?.name || it.id;
      toast(`${name} 未保存密码，已打开登录页`);
      try { await gptCall('openAccount', { id: it.id }); } catch (e) { toast(e.message || String(e), true); }
      return;
    }

    if (autoItems.length) {
      const snaps = autoItems.map(it => [it.id, snapshotAcct(it.id)]);
      for (const it of autoItems) {
        gptLoggingIn.set(it.id, { at: Date.now(), filter: isRelogin ? 'loginFailed' : 'signedOut' });
        const acct = ensureLocalAcct(it.id, it.acct);
        if (isRelogin) {
          acct.enabled = true;
          acct.cooldownUntil = 0;
          acct.loginCooldownUntil = 0;
          acct.error = '';
          acct.note = '正在重新登录…';
        } else {
          acct.note = '正在自动登录…';
        }
      }
      Tk.acctShared?.render?.();

      if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) {
        for (const [id, snap] of snaps) {
          gptLoggingIn.delete(id);
          restoreAcct(id, snap);
        }
        Tk.acctShared?.render?.();
        return;
      }

      try {
        if (isRelogin) {
          for (const it of autoItems) {
            await gptCall('resetAccount', { id: it.id }).catch(() => {});
          }
        }
        const res = await gptCall('loginAccounts', { ids: autoItems.map(it => it.id) });
        if (autoItems.length === 1 && res && res.queued === 0) {
          const it = autoItems[0];
          gptLoggingIn.delete(it.id);
          restoreAcct(it.id, snaps[0][1]);
          Tk.acctShared?.render?.();
          toast(`${it.acct?.name || it.id} 未保存密码，已打开登录页`);
          await gptCall('openAccount', { id: it.id });
          return;
        }
        if (autoItems.length === 1) {
          const name = autoItems[0].acct?.name || autoItems[0].id;
          toast(isRelogin ? `已开始重新登录：${name}` : `已开始登录：${name}`);
        } else {
          const noCredTip = noCredItems.length ? `（另有 ${noCredItems.length} 个未保存密码需手动打开）` : '';
          toast(`${isRelogin ? '已开始重新登录' : '已开始批量登录'}：${autoItems.length} 个账号${noCredTip}`);
        }
        await Tk.refresh();
      } catch (e) {
        for (const [id, snap] of snaps) {
          gptLoggingIn.delete(id);
          restoreAcct(id, snap);
        }
        Tk.acctShared?.render?.();
        toast(e.message || String(e), true);
      }
    } else if (noCredItems.length) {
      toast(`这 ${noCredItems.length} 个账号未保存密码，已打开第 1 个登录页`);
      try { await gptCall('openAccount', { id: noCredItems[0].id }); } catch (e) { toast(e.message || String(e), true); }
    }
  }

  async function gptLoginRun(ids) {
    if (!ids.length) return toast('没有需要登录的账号');
    if (Tk.ensureVaultUnlocked && !(await Tk.ensureVaultUnlocked())) return;
    try {
      await gptCall('loginAccounts', { ids });
      toast(`已开始：${ids.length} 个账号`);
      await Tk.refresh();
    } catch (e) {
      toast(e.message, true);
    }
  }

  const gptDo = (op, p, done) => async () => {
    try {
      await gptCall(op, p);
      if (done) toast(done);
    } catch (e) {
      toast(e.message, true);
    }
  };

  function quotaCell(id, r, defQuota, onSaved) {
    const td = el('td');
    const used = Tk.acctShared.int(r.dailyUsed);
    const eff = effQuotaOf(r, defQuota);
    const limText = fmtQuotaLimit(eff);
    const defText = fmtQuotaLimit(defQuota);
    const box = el('div', 'nm-box is-quota');
    box.style.justifyContent = 'flex-start';
    const span = el('span', 'nm-text', `已用 ${used}/${limText}`);
    span.style.fontVariantNumeric = 'tabular-nums';
    span.style.cursor = 'pointer';
    const pen = el('button', 'nm-edit', '✎');
    pen.type = 'button';
    pen.title = `修改该账号每日额度上限（1~999，999 为不限；留空恢复全局默认 ${defText}）`;
    pen.setAttribute('aria-label', `修改每日额度上限（当前 ${used}/${limText}）`);
    td.title = `今日已用 ${used} 张 / 每日上限 ${isUnlimitedQuota(eff) ? '不限' : eff + ' 张'}（点击可修改单号上限）`;

    const edit = e => {
      if (e) e.stopPropagation();
      const inp = el('input', 'nm-input');
      inp.type = 'number';
      inp.min = '1';
      inp.max = '999';
      inp.style.width = '56px';
      inp.value = r.dailyQuota != null ? String(r.dailyQuota) : String(eff);
      let done = false;
      const finish = async ok => {
        if (done) return;
        done = true;
        if (ok) {
          const raw = inp.value.trim();
          const next = raw === '' ? null : Math.max(1, Math.min(999, Math.floor(Number(raw) || defQuota)));
          const snap = snapshotAcct(id);
          const acct = ensureLocalAcct(id, r);
          acct.dailyQuota = next;
          acct.effectiveQuota = next == null ? defQuota : next;
          Tk.acctShared.render();
          try {
            const res = await gptCall('setAccountQuota', { id, dailyQuota: next });
            if (Tk.data?.gptAccounts?.[id] && res) {
              Tk.data.gptAccounts[id].dailyQuota = res.dailyQuota;
              Tk.data.gptAccounts[id].effectiveQuota = res.effectiveQuota;
            }
            toast(next == null ? '已恢复默认每日额度' : (isUnlimitedQuota(next) ? '已设置单号每日额度为不限' : `已设置每日额度为 ${next} 张`));
            if (onSaved) await onSaved();
          } catch (err) {
            restoreAcct(id, snap);
            toast(err.message || String(err), true);
            Tk.acctShared.render();
          }
          return;
        }
        box.replaceChildren(span, pen);
        Tk.acctShared.render();
      };
      inp.onkeydown = ev => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      };
      inp.onblur = () => finish(true);
      box.replaceChildren(inp);
      inp.focus();
      inp.select();
    };
    pen.onclick = edit;
    span.onclick = edit;
    box.append(span, pen);
    td.append(box);
    return td;
  }

  function buildContainerMap() {
    const map = new Map();
    for (const c of (Array.isArray(Tk.data?.allContainers) ? Tk.data.allContainers : [])) {
      if (c && c.id) map.set(c.id, c);
    }
    return map;
  }
  function buildToolbarActions({ f, shown, R, loginState, busyN, actWrap, openImportDialog, openLinkContainersDialog, deleteAccounts, defQuota = defaultDailyQuota, onQuotaChanged }) {
    const ls = loginState || {};
    const loginRunning = !!ls.running || busyN > 0;
    const stopLabel = ls.total > 0 ? X.acctStopLoginBtn(ls.done || 0, ls.total || 0) : `停止登录 (${busyN})`;
    const stopBtn = () => Tk.btn(stopLabel, gptDo('stopLogin', {}, X.acctLoginStopped), 'danger sm');

    const curDef = Math.max(1, Math.floor(Number(defQuota) || 4));
    const normVal = curDef >= 999 ? 999 : curDef;
    const quotaWrap = el('label', 'gpt-quota-ctrl');
    quotaWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;height:30px;margin:0;white-space:nowrap;font-size:12px;line-height:1';
    const quotaLbl = el('span', 'muted', '每日额度');
    quotaLbl.style.cssText = 'line-height:1;display:inline-flex;align-items:center';
    const quotaSel = el('select', 'sm');
    quotaSel.id = 'gpt-daily-quota';
    quotaSel.style.cssText = 'height:30px;min-height:30px;padding:0 24px 0 10px;line-height:28px;margin:0;box-sizing:border-box;width:auto;min-width:68px';
    quotaSel.title = '设置 ChatGPT 单号默认每日额度上限（同步修改 defaultDailyQuota）';
    const opts = [...DAILY_QUOTA_CHOICES];
    if (!opts.some(([v]) => v === normVal)) {
      opts.splice(opts.length - 1, 0, [normVal, String(normVal)]);
      opts.sort((a, b) => a[0] - b[0]);
    }
    for (const [val, label] of opts) {
      const opt = el('option', '', label);
      opt.value = String(val);
      quotaSel.append(opt);
    }
    quotaSel.value = String(normVal);
    quotaSel.onchange = async () => {
      const prevQuota = defaultDailyQuota;
      const prevSettings = Tk.data?.gptSettings ? { ...Tk.data.gptSettings } : null;
      const nextVal = Math.max(1, Math.min(999, Math.floor(Number(quotaSel.value) || 4)));
      defaultDailyQuota = nextVal;
      if (Tk.data) Tk.data.gptSettings = { ...(Tk.data.gptSettings || {}), defaultDailyQuota: nextVal };
      if (onQuotaChanged) onQuotaChanged(defaultDailyQuota);
      Tk.acctShared.render();
      try {
        const res = await gptCall('setSettings', { defaultDailyQuota: nextVal });
        defaultDailyQuota = Number(res?.defaultDailyQuota ?? nextVal) || nextVal;
        if (Tk.data) Tk.data.gptSettings = { ...(Tk.data.gptSettings || {}), ...(res || {}), defaultDailyQuota };
        toast(isUnlimitedQuota(defaultDailyQuota) ? '已将默认每日额度设为不限' : `已将默认每日额度设为 ${defaultDailyQuota} 张`);
        if (onQuotaChanged) onQuotaChanged(defaultDailyQuota);
        Tk.acctShared.render();
      } catch (e) {
        defaultDailyQuota = prevQuota;
        if (Tk.data) {
          if (prevSettings) Tk.data.gptSettings = prevSettings;
          else delete Tk.data.gptSettings;
        }
        if (onQuotaChanged) onQuotaChanged(defaultDailyQuota);
        Tk.acctShared.render();
        toast(e.message || String(e), true);
      }
    };
    quotaWrap.append(quotaLbl, quotaSel);
    actWrap.append(quotaWrap);

    if (f === 'all') {
      actWrap.append(Tk.btn(X.acctImportBtn, openImportDialog, 'primary sm'));
      if (typeof openLinkContainersDialog === 'function') {
        actWrap.append(Tk.btn('＋ 关联已有容器', openLinkContainersDialog, 'sm', '从已有容器关联到 ChatGPT'));
      }
      if (ls.running) actWrap.append(stopBtn());
    } else if (f === 'working') {
      if (loginRunning) actWrap.append(stopBtn());
    } else if (f === 'noCredits' || f === 'paused') {
      const recIds = shown.filter(([id]) => !R(id).busy).map(([id]) => id);
      if (ls.running) actWrap.append(stopBtn());
      if (recIds.length) {
        actWrap.append(Tk.btn(`全部恢复 (${recIds.length})`, async () => {
          const prevs = recIds.map(id => [id, snapshotAcct(id)]);
          for (const id of recIds) {
            const acct = ensureLocalAcct(id);
            Object.assign(acct, {
              enabled: true,
              status: acct.loggedIn ? 'ok' : 'unknown',
              cooldownUntil: 0,
              loginCooldownUntil: 0,
              error: '',
              note: ''
            });
          }
          Tk.acctShared.render();
          let okCount = 0;
          for (const [id, snap] of prevs) {
            try {
              await gptCall('resetAccount', { id });
              okCount++;
            } catch (_) {
              restoreAcct(id, snap);
            }
          }
          if (okCount < prevs.length) Tk.acctShared.render();
          toast(okCount === prevs.length ? `已恢复 ${okCount} 个账号` : `已恢复 ${okCount}/${prevs.length} 个账号`, okCount === 0);
        }, 'primary sm'));
      }
      if (f === 'paused' && shown.length) {
        actWrap.append(Tk.btn(`清空此分类 (${shown.length})`, () => deleteAccounts(shown, true), 'danger sm'));
      }
    } else if (f === 'signedOut' || f === 'loginFailed') {
      if (ls.running) actWrap.append(stopBtn());
      if (shown.length) {
        actWrap.append(Tk.btn(`清空此分类 (${shown.length})`, () => deleteAccounts(shown, true), 'danger sm'));
      }
    } else if (f === 'unusable') {
      const freeList = shown.filter(([id]) => !R(id).busy).map(([id]) => id);
      if (ls.running) actWrap.append(stopBtn());
      if (freeList.length) {
        actWrap.append(Tk.btn(`全部恢复 (${freeList.length})`, async () => {
          const prevs = freeList.map(id => [id, snapshotAcct(id)]);
          for (const id of freeList) {
            const acct = ensureLocalAcct(id);
            Object.assign(acct, {
              enabled: true,
              status: acct.loggedIn ? 'ok' : 'unknown',
              note: '',
              error: ''
            });
          }
          Tk.acctShared.render();
          let okCount = 0;
          for (const [id, snap] of prevs) {
            try {
              await gptCall('mark', { id, value: false });
              okCount++;
            } catch (_) {
              restoreAcct(id, snap);
            }
          }
          if (okCount < prevs.length) Tk.acctShared.render();
          toast(okCount === prevs.length ? `已恢复 ${okCount} 个账号` : `已恢复 ${okCount}/${prevs.length} 个账号`, okCount === 0);
        }, 'primary sm'));
      }
      if (shown.length) {
        actWrap.append(Tk.btn(`清空此分类 (${shown.length})`, () => deleteAccounts(shown, true), 'danger sm'));
      }
    } else if (f === 'off' && shown.length) {
      const shownIds = shown.map(([id]) => id);
      actWrap.append(
        Tk.btn(`全部恢复 (${shownIds.length})`, async () => {
          const prevs = shownIds.map(id => [id, snapshotAcct(id)]);
          for (const id of shownIds) {
            const acct = ensureLocalAcct(id);
            acct.enabled = true;
            if (acct.status === 'disabled') acct.status = acct.loggedIn ? 'ok' : 'unknown';
          }
          Tk.acctShared.render();
          try {
            await gptCall('enableAccounts', { ids: shownIds, enabled: true });
            toast(`已恢复 ${shownIds.length} 个账号`);
          } catch (e) {
            for (const [id, snap] of prevs) restoreAcct(id, snap);
            Tk.acctShared.render();
            toast(e.message || String(e), true);
          }
        }, 'primary sm'),
        Tk.btn(`清空此分类 (${shown.length})`, () => deleteAccounts(shown, true), 'danger sm')
      );
    }
  }

  async function renderGpt(seqArg) {
    const S = Tk.acctShared;
    if (S.getPlatId() !== 'gpt') return;
    const seq = seqArg ?? S.getRenderSeq?.();
    S.setHeader({ title: 'ChatGPT', help: 'ChatGPT 账号池（支持顶部统一设置每日默认额度及单号独立上限）' });

    const hasCachedAccounts = Boolean(Tk.data?.gptAccounts && typeof Tk.data.gptAccounts === 'object');
    let st = null;
    if (!hasCachedAccounts) {
      try {
        st = await gptCall('state');
      } catch (_) {}
      if (S.isStale?.(seq) || S.getPlatId() !== 'gpt') return;
      if (st && Tk.data) {
        if (st.accounts && typeof st.accounts === 'object') Tk.data.gptAccounts = st.accounts;
        if (st.settings && typeof st.settings === 'object') Tk.data.gptSettings = st.settings;
        if (st.login) Tk.data.gptLogin = st.login;
      }
    } else if (!Tk.data?.gptSettings && !settingsSyncedOnce && !settingsSyncing) {
      settingsSyncing = true;
      void (async () => {
        try {
          const res = await gptCall('getSettings');
          const gs = res?.settings || res;
          if (gs && typeof gs === 'object') {
            if (Tk.data) Tk.data.gptSettings = gs;
            const q = Number(gs.defaultDailyQuota);
            if (Number.isFinite(q) && q >= 1) {
              const nextQ = Math.max(1, Math.floor(q));
              if (nextQ !== defaultDailyQuota) {
                defaultDailyQuota = nextQ;
                if (S.getPlatId() === 'gpt') S.render();
              }
            }
          }
          settingsSyncedOnce = true;
        } catch (_) {
        } finally {
          settingsSyncing = false;
        }
      })();
    }

    const activeSettings = st?.settings || Tk.data?.gptSettings;
    if (activeSettings?.defaultDailyQuota != null && Number.isFinite(Number(activeSettings.defaultDailyQuota))) {
      defaultDailyQuota = Math.max(1, Math.floor(Number(activeSettings.defaultDailyQuota)));
    }
    const rawAccounts = (st?.accounts && typeof st.accounts === 'object')
      ? st.accounts
      : (Tk.data?.gptAccounts && typeof Tk.data.gptAccounts === 'object' ? Tk.data.gptAccounts : {});
    const R = id => rawAccounts[id] || {};
    const cMap = buildContainerMap();
    const baseMap = new Map();
    if (Array.isArray(Tk.data?.allContainers)) {
      for (const c of Tk.data.allContainers) {
        if (!c || !c.id) continue;
        if (Array.isArray(c.platforms) && !c.platforms.includes('gpt')) continue;
        baseMap.set(c.id, { ...c, id: c.id, name: c.name || c.id, email: c.email || '' });
      }
      for (const [id, a] of Object.entries(rawAccounts)) {
        if (!a) continue;
        const c = cMap.get(id);
        if (c) {
          if (Array.isArray(c.platforms) && !c.platforms.includes('gpt')) continue;
          if (!baseMap.has(id)) baseMap.set(id, { ...c, id, name: a.name || c.name || id, email: a.email || c.email || '' });
        }
      }
    } else {
      for (const [id, a] of Object.entries(Tk.data?.accounts || {})) {
        if (Array.isArray(a?.platforms) && !a.platforms.includes('gpt')) continue;
        baseMap.set(id, { id, name: a.name || id, email: a.email || '' });
      }
      for (const [id, a] of Object.entries(rawAccounts)) {
        if (a && !baseMap.has(id)) baseMap.set(id, { id, name: a.name || id, email: a.email || '' });
      }
    }
    const gptEntries = [...baseMap.entries()];
    const allUnfiltered = S.sortNewestFirst
      ? S.sortNewestFirst(gptEntries, ([id, a]) => ({ id, name: a.name, createdAt: a.createdAt, containerNo: a.containerNo }))
      : gptEntries.sort(([, a], [, b]) => Tk.natural(a.name, b.name));
    const linkedIds = allUnfiltered.map(([id]) => id);
    const all = allUnfiltered;

    const ls = st?.login || Tk.data.gptLogin || {};
    const cnt = { all: all.length, ready: 0, unchecked: 0, working: 0, noCredits: 0, paused: 0, signedOut: 0, loginFailed: 0, unusable: 0, off: 0 };
    for (const [id] of all) {
      const r = R(id);
      if (isPendingGptLogin(id, r, !!ls.running)) {
        const entry = gptLoggingIn.get(id);
        if (entry?.filter && cnt[entry.filter] !== undefined) { cnt[entry.filter]++; continue; }
      }
      cnt[gptBucket(r)]++;
    }
    if (gptFilter !== 'all' && !cnt[gptFilter]) gptFilter = 'all';
    const navSig = JSON.stringify([cnt, gptFilter]);
    if (navSig !== gptNavSig || !$('acct-stats').firstChild) {
      gptNavSig = navSig;
      const nav = $('acct-stats');
      nav.replaceChildren();
      for (const [k, name] of [
        ['all', '全部'],
        ['ready', '可用'],
        ['unchecked', '未检测'],
        ['working', '进行中'],
        ['noCredits', '额度用完'],
        ['paused', '冷却中'],
        ['signedOut', '未登录'],
        ['loginFailed', '登录失败'],
        ['unusable', '不能用'],
        ['off', '已停用']
      ]) {
        if (k !== 'all' && !cnt[k]) continue;
        nav.append(Tk.btn(`${name} ${cnt[k]}`, () => { gptFilter = k; S.render(); }, gptFilter === k ? 'on' : ''));
      }
    }

    const list = all.filter(([id]) => {
      if (gptFilter === 'all') return true;
      const r = R(id);
      if (isPendingGptLogin(id, r, !!ls.running)) {
        const entry = gptLoggingIn.get(id);
        if (entry && entry.filter === gptFilter) return true;
      }
      return gptBucket(r, defaultDailyQuota) === gptFilter;
    });
    const visibleList = list.filter(([, a]) => S.hit(a.name, a.email));
    const shownIds = visibleList.map(([id]) => id);
    const enabledShownCount = visibleList.filter(([id]) => isEnabled(R(id))).length;
    const { pageItems, isLargePool } = typeof S.paginate === 'function'
      ? S.paginate('gpt', gptFilter, list, visibleList, { nav: $('acct-stats') })
      : { pageItems: list, isLargePool: false };
    const table = $('account-table'), head = table.tHead, body = table.tBodies[0];
    if (table.dataset.kind !== 'gpt') {
      table.dataset.kind = 'gpt';
      table.style.tableLayout = 'fixed';
      head.replaceChildren();
      const hr = el('tr');
      {
        const allCb = el('input');
        allCb.type = 'checkbox';
        allCb.id = 'gpt-all';
        allCb.title = '全选参与生成';
        allCb.setAttribute('aria-label', '全选参与 ChatGPT 轮询');
        const chkTh = S.checkTh(allCb, '参与');
        chkTh.style.width = '68px';
        hr.append(chkTh);
      }
      for (const [h, w] of [['账号', 'clamp(250px,30%,380px)'], ['今日额度', '112px'], ['状态', ''], ['操作', '300px']]) {
        const th = el('th', '', h);
        th.scope = 'col';
        if (w) th.style.width = w;
        hr.append(th);
      }
      head.append(hr);
      body.replaceChildren();
      S.clearCaches();
    }
    {
      const allCb = $('gpt-all');
      if (allCb) {
        allCb.checked = visibleList.length > 0 && enabledShownCount === visibleList.length;
        allCb.indeterminate = enabledShownCount > 0 && enabledShownCount < visibleList.length;
        allCb.onchange = async () => {
          const want = allCb.checked;
          if (!shownIds.length) return;
          const prevs = shownIds.map(id => [id, snapshotAcct(id)]);
          for (const id of shownIds) {
            const acct = ensureLocalAcct(id);
            acct.enabled = want;
            if (want && acct.status === 'disabled') acct.status = acct.loggedIn ? 'ok' : 'unknown';
          }
          S.render();
          try {
            await gptCall('enableAccounts', { ids: shownIds, enabled: want });
          } catch (e) {
            for (const [id, snap] of prevs) restoreAcct(id, snap);
            S.render();
            toast(e.message || String(e), true);
          }
        };
      }
    }

    const liveIds = new Set(list.map(([id]) => id));
    for (const id of gptRows.keys()) if (!liveIds.has(id)) gptRows.delete(id);
    S.pruneRowCache?.(gptRows, pageItems, isLargePool, ([id]) => id);
    const f = gptFilter;
    const now = Date.now();
    if (!list.length) {
      for (const [, row] of gptRows) row.tr.remove();
      gptRows.clear();
      const tr = el('tr', 'acct-empty-row');
      const td = el('td', 'muted');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      if (allUnfiltered.length) {
        td.textContent = '无匹配 ChatGPT 账号';
      } else {
        const btnRow = el('div', 'row center wrap');
        btnRow.style.cssText = 'justify-content:center;gap:8px;margin-top:10px';
        btnRow.append(Tk.btn(X.acctImportBtn || '＋ 导入账号', S.openImportDialog, 'primary sm'));
        if (typeof S.openLinkContainersDialog === 'function') {
          btnRow.append(Tk.btn('＋ 关联已有容器', () => S.openLinkContainersDialog('gpt', { googleOnly: false, linkedIds }), 'sm'));
        }
        td.append(el('div', '', '暂无 ChatGPT 账号'), btnRow);
      }
      tr.append(td);
      body.replaceChildren(tr);
    } else if (isLargePool && !pageItems.length) {
      const tr = el('tr', 'acct-search-empty-row');
      const td = el('td', 'muted', '无匹配账号');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center;padding:24px';
      tr.append(td);
      body.replaceChildren(tr);
    } else {
      if (body.querySelector('.acct-empty-row')) body.replaceChildren();
      const rows = [];
      for (const [id, a] of pageItems) {
        const r = R(id), b = gptBucket(r, defaultDailyQuota), on = isEnabled(r);
        const pendingLogin = isPendingGptLogin(id, r, !!ls.running);
        const cMeta = cMap.get(id);
        const email = a.email || cMeta?.email || r.email || '';
        const cdUntil = Math.max(r.cooldownUntil || 0, r.loginCooldownUntil || 0);
        const cdBucket = cdUntil > now ? Math.ceil((cdUntil - now) / 1000) : 0;
        const sig = JSON.stringify([a.name, email, r.dailyUsed, r.dailyQuota, r.effectiveQuota, defaultDailyQuota, r.status, r.loggedIn, on, cdBucket, r.note, r.error, r.busy, pendingLogin, f]);
        let row = gptRows.get(id);
        if (!row || row.sig !== sig) {
          const refocusCb = Boolean(row?.checkbox && document.activeElement === row.checkbox);
          const tr = el('tr');
          tr.dataset.searchText = `${a.name || ''} ${email || ''}`.toLowerCase();
          const cb = el('input');
          cb.type = 'checkbox';
          cb.checked = on;
          cb.title = '勾选后参与 ChatGPT 任务队列轮询';
          cb.setAttribute('aria-label', '参与轮询：' + (a.name || a.label || id));
          cb.onchange = async () => {
            const want = cb.checked;
            const snap = snapshotAcct(id);
            const acct = ensureLocalAcct(id, a);
            acct.enabled = want;
            if (want && acct.status === 'disabled') acct.status = acct.loggedIn ? 'ok' : 'unknown';
            cb.checked = want;
            S.render();
            try {
              await gptCall('setAccountEnabled', { id, enabled: want });
            } catch (e) {
              restoreAcct(id, snap);
              S.render();
              toast(e.message || String(e), true);
            }
          };
          const td0 = el('td');
          td0.append(cb);
          tr.append(td0);
          const nameTd = S.nameCell(a.name, S.mailOf({ ...a, email }), a.name, v => S.renameAcct(id, v));
          tr.append(nameTd);
          tr.append(quotaCell(id, r, defaultDailyQuota));

          const eff = effQuotaOf(r, defaultDailyQuota);
          const used = S.int(r.dailyUsed);
          const isCooling = cdUntil > now;
          const [text, cls] = pendingLogin
            ? ['登录中…', 'ok']
            : b === 'working'
              ? [(r.loggingIn || r.status === 'loggingIn' || /登录|授权|验证|跳转/.test(r.note || '')) ? (r.note || '登录中…') : '进行中', 'ok']
              : b === 'loginFailed' || b === 'unusable' || b === 'paused' || r.status === 'attention'
                ? [(isCooling && (r.loggedIn || r.status === 'ok') ? `冷却·${Tk.hhmm ? Tk.hhmm(cdUntil) : fmtCountdown(cdUntil)} 恢复` : gptReason(r)), b === 'paused' ? 'wait' : 'bad']
                : b === 'off'
                  ? ['已停用', '']
                  : b === 'unchecked'
                    ? ['未检测', '']
                    : (r.loggedIn || r.status === 'ok')
                      ? (isCooling
                          ? [`冷却·${Tk.hhmm ? Tk.hhmm(cdUntil) : fmtCountdown(cdUntil)} 恢复`, 'wait']
                          : (eff > 0 && !isUnlimitedQuota(eff) && used >= eff ? ['额度用完', 'wait'] : ['可用', 'ok']))
                      : ['未登录', 'bad'];
          const canJump = (f === 'all' || f === 'ready') && !pendingLogin && b !== 'working' && (cls === 'bad' || cls === 'wait');
          const stTd = S.fixCell(el('td', 'acct-status ' + cls + (canJump ? ' is-jump' : ''), text));
          const baseTip = r.note || r.error || '';
          if (canJump) {
            stTd.title = (baseTip ? `${baseTip} · ` : '') + '点击切至对应异常分类处理';
            stTd.onclick = () => { gptFilter = b; S.render(); };
          } else if (baseTip) {
            stTd.title = baseTip;
          }
          tr.append(stTd);

          const openBtn = b === 'working'
            ? { label: '查看', onClick: gptDo('show', { id }), title: '切换到当前正在运行的标签页' }
            : { label: '打开', onClick: gptDo('openAccount', { id }), title: '手动启动该账号容器并打开 ChatGPT 网页' };
          const checkBtn = {
            label: '检测',
            disabled: b === 'working',
            title: '仅检测这一条 ChatGPT 登录状态；若未登录自动触发单号自动登录',
            onClick: async ev => {
              const btn = ev?.currentTarget;
              if (btn) btn.disabled = true;
              toast(`正在检测 ${a.name}…`);
              try {
                const res = await gptCall('checkAccount', { id });
                if (res?.busy) {
                  toast(`${a.name} 正在工作中，稍后再测`);
                } else if (res?.loggedIn) {
                  toast(`${a.name}：已登录${res.email ? `（${res.email}）` : ''}`);
                } else if (res?.status !== 'bad') {
                  toast(`${a.name}：未登录，正在触发单号自动登录…`);
                  await gptLoginRun([id]);
                } else {
                  toast(`${a.name}：${res?.error || '不能用'}`, true);
                }
                await Tk.refresh();
              } catch (e) {
                toast(e.message || String(e), true);
              } finally {
                if (btn) btn.disabled = false;
              }
            }
          };
          const unlinkBtn = {
            label: '移出',
            danger: true,
            title: '仅移出当前平台，保留容器与其他平台数据',
            onClick: async () => {
              const snap = snapshotAcct(id);
              const container = Array.isArray(Tk.data?.allContainers)
                ? Tk.data.allContainers.find(c => c && c.id === id)
                : null;
              const prevPlatforms = Array.isArray(container?.platforms) ? [...container.platforms] : null;
              if (Tk.data?.gptAccounts) delete Tk.data.gptAccounts[id];
              if (container && Array.isArray(container.platforms)) {
                container.platforms = container.platforms.filter(p => p !== 'gpt');
              }
              const cachedRow = gptRows.get(id);
              if (cachedRow) {
                cachedRow.tr.remove();
                gptRows.delete(id);
              }
              S.render();
              try {
                await Tk.engine('account.unlinkPlatform', { ids: [id], platformId: 'gpt' });
                toast(`已将「${a.name || id}」移出 ChatGPT（容器与其他平台数据保留）`);
              } catch (e) {
                restoreAcct(id, snap);
                if (container && prevPlatforms !== null) container.platforms = prevPlatforms;
                gptRows.delete(id);
                S.render();
                toast('移出失败：' + (e.message || e), true);
              }
            }
          };

          const manualLoginBtn = {
            label: '手动登录',
            title: '在前台打开该账号的 ChatGPT 网页手动登录',
            onClick: gptDo('openAccount', { id })
          };
          const primary = [];
          const opDisabled = pendingLogin;
          const disableBtn = {
            label: '停用',
            cls: 'muted',
            disabled: opDisabled,
            title: '停用该账号并停止参与轮询',
            onClick: () => gptOptimistic(
              id,
              a,
              acct => { acct.enabled = false; },
              'setAccountEnabled',
              { id, enabled: false },
              `${a.name} 已停用`
            )
          };
          if (b !== 'working') {
            if (f === 'noCredits' || f === 'paused') {
              primary.push(
                openBtn,
                {
                  label: '解除冷却',
                  cls: 'hi',
                  title: '解除冷却/重置异常状态并恢复参与轮询',
                  onClick: () => gptOptimistic(
                    id,
                    a,
                    acct => {
                      acct.enabled = true;
                      acct.status = acct.loggedIn ? 'ok' : 'unknown';
                      acct.cooldownUntil = 0;
                      acct.loginCooldownUntil = 0;
                      acct.error = '';
                      acct.note = '';
                    },
                    'resetAccount',
                    { id },
                    `${a.name} 已解除冷却并恢复可用`
                  )
                },
                checkBtn,
                unlinkBtn
              );
            } else if (f === 'off' || f === 'unusable') {
              primary.push(
                openBtn,
                f === 'off'
                  ? {
                      label: '恢复',
                      cls: 'hi',
                      title: '恢复该账号参与 ChatGPT 轮询',
                      onClick: () => gptOptimistic(
                        id,
                        a,
                        acct => {
                          acct.enabled = true;
                          if (acct.status === 'disabled') acct.status = acct.loggedIn ? 'ok' : 'unknown';
                        },
                        'setAccountEnabled',
                        { id, enabled: true },
                        `${a.name} 已恢复可用`
                      )
                    }
                  : {
                      label: '恢复',
                      cls: 'hi',
                      title: '解除不能用标记并恢复可用',
                      onClick: () => gptOptimistic(
                        id,
                        a,
                        acct => {
                          acct.enabled = true;
                          acct.status = acct.loggedIn ? 'ok' : 'unknown';
                          acct.note = '';
                          acct.error = '';
                        },
                        'mark',
                        { id, value: false },
                        `${a.name} 已恢复可用`
                      )
                    },
                unlinkBtn
              );
            } else if (b === 'loginFailed' || f === 'loginFailed') {
              primary.push(
                {
                  label: '重新登录',
                  cls: 'hi',
                  disabled: opDisabled,
                  title: '清除失败/冷却标记并立即重新自动登录',
                  onClick: () => triggerGptLogin([{ id, acct: a, r }], { isRelogin: true, cMap })
                },
                manualLoginBtn,
                checkBtn,
                disableBtn,
                { ...unlinkBtn, disabled: opDisabled }
              );
            } else if (b === 'signedOut' || b === 'unchecked' || f === 'signedOut') {
              primary.push(
                {
                  label: '自动登录',
                  cls: 'hi',
                  disabled: opDisabled,
                  title: '触发单号自动登录（未保存密码时将打开登录页）',
                  onClick: () => triggerGptLogin([{ id, acct: a, r }], { isRelogin: false, cMap })
                },
                manualLoginBtn,
                checkBtn,
                disableBtn,
                { ...unlinkBtn, disabled: opDisabled }
              );
            } else {
              primary.push(openBtn, checkBtn, disableBtn, unlinkBtn);
            }
          } else {
            primary.push(openBtn, checkBtn);
          }
          tr.append(S.actionCell({ primary, menu: [] }));

          if (row) {
            if (row.tr.parentNode === body) body.replaceChild(tr, row.tr);
            if (refocusCb) {
              try { cb.focus({ preventScroll: true }); } catch (_) {}
            }
          }
          row = { tr, sig, checkbox: cb };
          gptRows.set(id, row);
        }
        if (row.checkbox) row.checkbox.checked = on;
        if (typeof S.setSearchText === 'function') S.setSearchText(row.tr, a.name, email, id);
        else row.tr.dataset.searchText = [a.name, email, id].filter(Boolean).join(' ').toLowerCase();
        row.tr.hidden = isLargePool ? false : !S.hit(a.name, email);
        rows.push(row.tr);
      }
      if (typeof S.mountRows === 'function') {
        S.mountRows(body, rows, 5);
      } else {
        const frag = document.createDocumentFragment();
        for (const tr of rows) frag.append(tr);
        body.replaceChildren(frag);
      }
    }

    const enabledTotal = all.filter(([id]) => isEnabled(R(id))).length;
    let hasUnlimited = false;
    const remSum = all.reduce((n, [id]) => {
      const r = R(id);
      const bkt = gptBucket(r, defaultDailyQuota);
      if (!isEnabled(r) || bkt !== 'ready') return n;
      const eff = effQuotaOf(r, defaultDailyQuota);
      if (isUnlimitedQuota(eff)) { hasUnlimited = true; return n; }
      return n + Math.max(0, eff - S.int(r.dailyUsed));
    }, 0);
    $('credit-total').textContent = `已选 ${enabledTotal} · 可用 ${cnt.ready} · 剩余额度 ${hasUnlimited ? '不限' : remSum + ' 张'}`;
    const busyN = cnt.working;
    const actSig = JSON.stringify([f, cnt, busyN, ls.running, ls.done, ls.total, enabledTotal, remSum, defaultDailyQuota, gptLoggingIn.size, linkedIds, shownIds]);
    S.renderActions(actSig, actWrap => {
      buildToolbarActions({
        f,
        shown: visibleList,
        R,
        loginState: ls,
        busyN,
        actWrap,
        openImportDialog: S.openImportDialog,
        openLinkContainersDialog: typeof S.openLinkContainersDialog === 'function'
          ? () => S.openLinkContainersDialog('gpt', { googleOnly: false, linkedIds })
          : null,
        deleteAccounts: S.deleteAccounts,
        defQuota: defaultDailyQuota,
        onQuotaChanged: v => { defaultDailyQuota = v; }
      });
    });
  }

  Tk.acctModules = Tk.acctModules || {};
  Tk.acctModules.gpt = {
    render: renderGpt,
    onEnter: () => { gptFilter = 'all'; gptNavSig = ''; },
    buildToolbarActions,
    gptBucket,
    evict: id => { gptRows.delete(id); gptLoggingIn.delete(id); },
    clearCache: () => { gptRows.clear(); gptLoggingIn.clear(); gptNavSig = ''; }
  };
})();
