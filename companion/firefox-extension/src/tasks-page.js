/* Task page shell: top bar, tabs, state refresh. The tabs themselves are in tasks-create / -queue / -accounts. */
(() => {
  'use strict';
  const { $, el, X, call, toast } = Tk;
  const UNFINISHED = ['queued', 'running', 'resume', 'downloading', 'preparing', 'submitting', 'accepted', 'generating', 'unknown'];
  // Why nothing is moving (same wording as before, shown above every tab).
  function queueHint() {
    const v = Tk.data.availability || {};
    if (!v.queued) return '';
    if (!Tk.data.settings.running) return X.hintPaused(v.queued);
    const br = Tk.data.breaker;
    if (br && br.open && br.openUntil > Date.now()) {
      return `批量风控熔断冷却中：多个账号触发异常活动，已暂停派单至 ${Tk.hhmm(br.openUntil)}（建议切换代理 IP）`;
    }
    if (!v.enabled) return X.hintNoneEnabled;
    if (v.ready || v.working) return '';
    if (v.overAccountCap && typeof X.hintOverCap === 'function') {
      return X.hintOverCap(v.queued, v.need, v.healthyCount || v.noCredits || 0, v.maxHealthyCredits ?? v.maxCap ?? 50);
    }
    const why = [v.noCredits && X.whyNoCredits(v.noCredits, v.need, v.maxHealthyCredits), v.paused && X.whyPaused(v.paused), v.resting && `${v.resting} 个账号两次生成之间休息中`, v.signedOut && X.whySignedOut(v.signedOut), v.unusable && X.whyUnusable(v.unusable)].filter(Boolean).join('、');
    return X.hintNone(v.queued, why, v.nextAt ? Tk.hhmm(v.nextAt) : '');
  }
  function renderTop() {
    const d = Tk.data || {}, settings = d.settings || {}, tasks = d.tasks || [];
    const brOpen = Boolean(d.breaker?.open && d.breaker.openUntil > Date.now() && settings.running && d.availability?.queued);
    const hint = queueHint(), none = settings.running && (brOpen || hint.startsWith(X.hintNonePrefix));
    // The running-accounts status lives in the sidebar now; here only a problem is shown (no account can take tasks).
    $('run-state').textContent = brOpen ? '风控冷却中' : (none ? X.runNone : '');
    $('run-state').className = 'pill' + (none ? ' bad' : '');
    $('run-state').hidden = !none;
    $('toggle-run').textContent = settings.running ? X.pause : X.start;
    const gh = $('global-hint');
    gh.hidden = !hint;
    gh.classList.toggle('bad', brOpen || hint.startsWith(X.hintNonePrefix));
    if (brOpen && hint) {
      const clearBtn = el('button', 'sm', '立即恢复派单');
      clearBtn.type = 'button';
      clearBtn.style.marginLeft = '10px';
      clearBtn.onclick = async () => {
        clearBtn.disabled = true;
        try {
          await call('clearBreaker');
          await Tk.refresh();
          toast('已解除风控冷却，恢复派单');
        } catch (e) {
          toast(e.message || String(e), true);
          clearBtn.disabled = false;
        }
      };
      gh.replaceChildren(document.createTextNode(hint), clearBtn);
    } else {
      gh.textContent = hint;
    }
    const choices = d.concurrencyChoices || [2, 4, 6, 8, 10, 15];
    if ($('concurrency').options.length !== choices.length) $('concurrency').replaceChildren(...choices.map(n => Object.assign(el('option', '', String(n)), { value: String(n) })));
    $('concurrency').value = String(settings.concurrency || 10);
    const unfinished = typeof d.unfinishedCount === 'number'
      ? d.unfinishedCount
      : tasks.filter(t => UNFINISHED.includes(t.status)).length;
    const badge = { create: '', queue: unfinished ? String(unfinished) : '', accounts: '', vault: '' };
    for (const b of document.querySelectorAll('#tabs button')) b.querySelector('.badge').textContent = badge[b.dataset.tab] || '';
    const verEl = $('top-version');
    if (verEl) {
      let curVer = '';
      try { curVer = String(browser.runtime.getManifest()?.version || '').trim(); } catch (_) {}
      if (!curVer) curVer = String(window.BAMChangelogData?.latestVersion || '');
      if (curVer && verEl.dataset.ver !== curVer) {
        verEl.dataset.ver = curVer;
        verEl.replaceChildren(document.createTextNode('v' + curVer));
        verEl.title = '点击查看更新日志';
        verEl.setAttribute('aria-label', `版本 v${curVer}，点击查看更新日志`);
        let unread = false;
        try { unread = localStorage.getItem('bam_seen_changelog_ver') !== curVer; } catch (_) {}
        if (unread) {
          const dot = el('span', 'ver-dot');
          dot.title = '有新版本更新日志';
          dot.style.display = 'inline-block';
          dot.style.width = '7px';
          dot.style.height = '7px';
          dot.style.borderRadius = '50%';
          dot.style.background = 'var(--ok, #1a7f37)';
          dot.style.marginLeft = '5px';
          dot.style.verticalAlign = 'middle';
          verEl.append(dot);
        }
      }
    }
    const updBtn = $('top-update-btn');
    if (updBtn) {
      const su = d.softwareUpdate;
      if (su?.applying) {
        updBtn.hidden = false;
        updBtn.textContent = '🔄 升级中…';
      } else if (su?.hasUpdate && su?.latest) {
        updBtn.hidden = false;
        updBtn.textContent = su.latest.isHotfixPatch ? `🟢 新补丁 v${su.latest.version}` : `🟢 可升级 v${su.latest.version}`;
        updBtn.title = su.pendingIdleApply
          ? `v${su.latest.version} 已就绪（因密码库已解锁或有未保存任务暂缓自动刷新，点击查看或立即升级）`
          : `发现新版本 v${su.latest.version}，点击打开设置立即升级`;
      } else {
        updBtn.hidden = true;
      }
    }
  }
  // Every state request is numbered; a response older than the last local change is ignored,
  // so a refresh started before the user changed a setting cannot put the old value back.
  const EVENT_REFRESH_DEBOUNCE_MS = 400;
  const IDLE_ACCOUNTS_POLL_MS = 15000;
  let stateSeq = 0, changeSeq = 0, lastTasksVersion = 0;
  let refreshJob = null, refreshAgain = false, pendingRefreshOpts = null, lastRefreshStart = 0;
  let eventRefreshTimer = null, eventRefreshOpts = null, lastAccountsRefreshAt = 0;
  function mergeRefreshOpts(cur, next) {
    if (!cur) return { ...(next || {}) };
    const out = { ...cur };
    if (next?.force) out.force = true;
    if (next?.scope && out.scope && next.scope !== out.scope) {
      out.scope = undefined;
    } else if (next?.scope) {
      out.scope = next.scope;
    }
    return out;
  }
  function scheduleEventRefresh(opts = {}) {
    eventRefreshOpts = mergeRefreshOpts(eventRefreshOpts, opts);
    if (eventRefreshTimer) return;
    eventRefreshTimer = setTimeout(() => {
      eventRefreshTimer = null;
      const merged = eventRefreshOpts || {};
      eventRefreshOpts = null;
      void Tk.refresh(merged);
    }, EVENT_REFRESH_DEBOUNCE_MS);
  }
  Tk.refresh = (opts = {}) => {
    if (eventRefreshTimer) {
      clearTimeout(eventRefreshTimer);
      eventRefreshTimer = null;
      if (eventRefreshOpts) {
        opts = mergeRefreshOpts(eventRefreshOpts, opts);
        eventRefreshOpts = null;
      }
    }
    refreshAgain = true;
    pendingRefreshOpts = mergeRefreshOpts(pendingRefreshOpts, opts);
    if (refreshJob) return refreshJob;
    refreshJob = (async () => {
      let first = true;
      do {
        if (!first) {
          const waitMs = EVENT_REFRESH_DEBOUNCE_MS - (Date.now() - lastRefreshStart);
          if (waitMs > 10) await new Promise(r => setTimeout(r, waitMs));
        }
        first = false;
        refreshAgain = false;
        const curOpts = pendingRefreshOpts || {};
        pendingRefreshOpts = null;
        lastRefreshStart = Date.now();
        const mySeq = ++stateSeq;
        const tab = Tk.tab;
        const scope = curOpts.scope || (
          (tab === 'settings' || tab === 'vault') ? 'summary'
            : tab === 'queue' ? 'tasks'
            : (tab === 'accounts' || tab === 'create') ? 'accounts'
            : 'full'
        );
        if (scope === 'accounts' || scope === 'full') lastAccountsRefreshAt = lastRefreshStart;
        let next;
        try {
          if (scope === 'summary') {
            next = await call('summary');
          } else if (scope === 'accounts') {
            next = await call('accountsState');
          } else if (scope === 'tasks') {
            const req = (!curOpts.force && lastTasksVersion > 0) ? { sinceVersion: lastTasksVersion } : {};
            next = await call('tasksState', req);
          } else {
            next = await call('state');
          }
        } catch (e) {
          toast(X.readFailed(e.message), true);
          continue;
        }
        if (mySeq <= changeSeq) continue;
        if (scope === 'tasks' && next?.unchanged) {
          if (typeof next.tasksVersion === 'number') lastTasksVersion = next.tasksVersion;
          continue;
        }
        if ((scope === 'tasks' || scope === 'full') && typeof next?.tasksVersion === 'number') {
          lastTasksVersion = next.tasksVersion;
        }
        Tk.data = { ...(Tk.data || {}), ...(next || {}) };
        renderTop();
        if (scope === 'accounts' || scope === 'full') {
          if (Tk.tab === 'accounts' && Tk.renderAccounts) Tk.renderAccounts();
          if (Tk.tab === 'create' && Tk.renderCreate) Tk.renderCreate();
        }
        if (scope === 'tasks' || scope === 'full') {
          if (Tk.tab === 'queue' && Tk.renderQueue) Tk.renderQueue();
        }
      } while (refreshAgain);
    })().finally(() => { refreshJob = null; });
    return refreshJob;
  };
  Tk.onTab = name => {
    document.querySelector('main')?.setAttribute('data-active-tab', name);
    if (name === 'queue') {
      Tk.renderQueue();
      void Tk.refresh({ scope: 'tasks' });
    }
    if (name === 'accounts') {
      Tk.renderAccounts();
      void Tk.refresh({ scope: 'accounts' });
    }
    if (name === 'vault' && Tk.renderVault) Tk.renderVault();
    if (name === 'create' && Tk.renderCreate) {
      Tk.renderCreate();
      void Tk.refresh({ scope: 'accounts' });
    }
    if (name === 'settings') Tk.renderSettings();
  };

  function boot() {
    Tk.applyText();
    try { const top = document.querySelector('.top'), fit = () => document.documentElement.style.setProperty('--top-h', top.offsetHeight + 'px'); new ResizeObserver(fit).observe(top); fit(); } catch (_) { /* keep the default */ }
    const tabs = $('tabs');
    for (const [k, name] of [['create', X.tabCreate], ['queue', X.tabQueue], ['accounts', X.tabAccounts], ['vault', X.tabVault]]) {
      const b = Tk.btn(name, () => Tk.showTab(k)); b.dataset.tab = k; b.append(el('span', 'badge')); tabs.append(b);
    }
    $('toggle-run').onclick = async () => {
      const accts = Tk.data.accounts || {}, tasks = Tk.data.tasks || [], settings = Tk.data.settings || {};
      const dolaOn = globalThis.BAM_FEATURES?.dola !== false;
      const hfOn = globalThis.BAM_FEATURES?.higgsfield !== false;
      const dmOn = globalThis.BAM_FEATURES?.dreamina !== false;
      const hasEnabled = Object.values(accts).some(a => a && a.enabled)
        || (Tk.data.flowPaidAccounts || Tk.data.flowPaid?.accounts || []).some(a => a && a.enabled !== false)
        || (Tk.data.vidsAccounts || []).some(a => a && a.enabled !== false)
        || (dolaOn && (Tk.data.dolaAccounts || []).some(a => a && a.enabled))
        || Object.values(Tk.data.gptAccounts || {}).some(a => a && a.enabled !== false)
        || ((Tk.data.colab && Tk.data.colab.accounts) || []).some(a => a && a.enabled !== false)
        || (hfOn && (Tk.data.hfAccounts || []).some(a => a && a.enabled !== false))
        || (dmOn && (Tk.data.dmAccounts || []).some(a => a && a.enabled !== false))
        || (Tk.data.musesAccounts || Tk.data.muses?.accounts || []).some(a => a && a.enabled !== false)
        || (Tk.data.heygenAccounts || Tk.data.heygen?.accounts || []).some(a => a && a.enabled !== false);
      const queuedPlatforms = new Set([
        'runninghub', 'colab', 'gpt', 'flow_paid', 'vids', 'nanobanana', 'muses', 'muses_image', 'heygen',
        ...(dolaOn ? ['dola'] : []),
        ...(hfOn ? ['higgsfield'] : []),
        ...(dmOn ? ['dreamina'] : [])
      ]);
      if (!settings.running && !tasks.some(t => queuedPlatforms.has(t.platform) && t.status === 'queued') && !hasEnabled) return toast(X.needAccount, true);
      changeSeq = ++stateSeq; // discard any refresh already in flight
      await call('setRunning', { running: !settings.running }).catch(e => toast(e.message, true));
      void Tk.refresh({ force: true });
    };
    $('concurrency').onchange = async e => {
      changeSeq = ++stateSeq; // discard any refresh already in flight
      try { const s = await call('setConcurrency', { value: e.target.value }); toast(X.concurrencySaved(s.concurrency)); } catch (err) { toast(X.saveFailed(err.message), true); }
      void Tk.refresh();
    };
    $('gear').onclick = () => Tk.showTab('settings');
    const topVer = $('top-version');
    if (topVer) {
      topVer.onclick = () => {
        if (typeof Tk.showChangelog === 'function') Tk.showChangelog();
      };
    }
    const topUpd = $('top-update-btn');
    if (topUpd) {
      topUpd.onclick = () => {
        Tk.showTab('settings');
        setTimeout(() => document.getElementById('set-about')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      };
    }
    Tk.initQueue();
    Tk.showTab('create'); // opening the app always starts at "new task"
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender && sender.tab) return;
      if (!m || !m.event) return;
      if (m.event === 'bam.state.dirty') {
        const scope = String(m.scope || 'all');
        if (scope === 'accounts') {
          if (Tk.tab === 'accounts' || Tk.tab === 'create') scheduleEventRefresh({ scope: 'accounts' });
          return;
        }
        if (scope === 'tasks') {
          lastTasksVersion = 0;
          if (Tk.tab === 'queue') scheduleEventRefresh({ scope: 'tasks', force: true });
          else scheduleEventRefresh({ scope: 'summary' });
          return;
        }
        if (scope === 'summary') {
          scheduleEventRefresh({ scope: 'summary' });
          return;
        }
        lastTasksVersion = 0;
        scheduleEventRefresh({ force: true });
        return;
      }
      if (m.event === 'bam.accounts.membership.changed') {
        if (Tk.tab === 'accounts' || Tk.tab === 'create') scheduleEventRefresh({ scope: 'accounts' });
        return;
      }
      if (m.event === 'bam.flow.changed' || m.event === 'bam.muse.changed' || m.event === 'bam.dreamina.changed') {
        lastTasksVersion = 0;
        scheduleEventRefresh({ force: true });
      }
    });
    (async () => {
      try { await Tk.initCreate(); } catch (_) {}
      try { await call('syncAccounts'); } catch (_) {}
      await Tk.refresh({ force: true });
    })();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void Tk.refresh(); });
    setInterval(() => {
      if (document.hidden) return;
      const hasActiveTasks = typeof Tk.data?.unfinishedCount === 'number'
        ? Tk.data.unfinishedCount > 0
        : (Array.isArray(Tk.data?.tasks) && Tk.data.tasks.some(t => UNFINISHED.includes(t.status)));
      if ((Tk.tab === 'settings' || Tk.tab === 'vault') && !hasActiveTasks) return;
      if ((Tk.tab === 'create' || Tk.tab === 'accounts') && !hasActiveTasks) {
        if (Date.now() - lastAccountsRefreshAt < IDLE_ACCOUNTS_POLL_MS) return;
      }
      void Tk.refresh();
    }, 4000);
  }
  boot();
})();
