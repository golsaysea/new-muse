/* Run log viewer & FireCloud error feedback dialog: multi-dimensional filtering, 2s auto-refresh,
 * per-line copy, sanitized diagnostic export, and one-click FireCloud feedback upload. */
(function () {
'use strict';
const Tk = window.Tk, X = Tk.X, $ = Tk.el;

const PLATFORM_LABELS = {
  all: '全部平台',
  flow: 'Flow',
  flow_paid: 'Flow 付费',
  vids: 'Google Vids',
  nanobanana: 'Nano Banana',
  muses: 'Muses 视频',
  muses_image: 'Muse 生图',
  gpt: 'ChatGPT',
  dreamina: 'Dreamina',
  heygen: 'HeyGen',
  higgsfield: 'Higgsfield',
  runninghub: 'RunningHub',
  colab: 'Colab',
  gdrive: 'Google 网盘',
  updater: '热更新',
  system: '系统/后台'
};

function downloadJsonLocally(report, prefix = 'huohu-diagnose') {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const filename = `${prefix}-${stamp}.json`;
  const jsonText = JSON.stringify(report || {}, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 30000);
  return filename;
}

Tk.exportDiagnosticReport = async (note = '') => {
  const res = await Tk.call('buildDiagnosticReport', { note });
  const report = res?.report || res;
  const filename = downloadJsonLocally(report, 'huohu-diagnose');
  Tk.toast(`已导出脱敏诊断包：${filename}`);
  return filename;
};

Tk.openFeedbackDialog = () => {
  const existing = document.querySelector('.ask-mask[data-modal="feedback"]');
  if (existing) existing.remove();

  const mask = $('div', 'ask-mask');
  mask.dataset.modal = 'feedback';
  const box = $('div', 'ask-box');
  box.style.maxWidth = '480px';

  let closed = false;
  const onKey = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    mask.remove();
  };

  const title = $('h2', '', '🚀 提交错误日志到火狐云');
  const privacy = $('div', 'small');
  privacy.style.padding = '8px 10px';
  privacy.style.borderRadius = '8px';
  privacy.style.background = 'var(--ok-soft, #e6f4ea)';
  privacy.style.color = 'var(--ok, #1a7f37)';
  privacy.style.border = '1px solid var(--ok-line, rgba(26,127,55,.36))';
  privacy.style.marginBottom = '12px';
  privacy.style.lineHeight = '1.5';
  privacy.textContent = '🔒 隐私保护：上传前自动抹除全部密码、API 密钥、Token、Cookie 与系统用户名路径，邮箱自动打码（ab***z@domain.com），仅包含脱敏错误日志、调度器快照与平台健康计数（≤ 512 KB，免登录直传）。';

  const field = $('label', 'field');
  field.append($('span', '', '遇到什么问题？（选填，如：Muse 下载慢 / 苹果点击无反应）'));
  const noteInput = $('textarea');
  noteInput.rows = 3;
  noteInput.maxLength = 1000;
  noteInput.placeholder = '遇到什么问题？（选填，如：Muse 下载慢 / 苹果点击无反应）';
  field.append(noteInput);

  const statusBox = $('div', 'small');
  statusBox.style.minHeight = '18px';
  statusBox.style.marginBottom = '10px';

  const actions = $('div', 'ask-row');
  const cancelBtn = Tk.btn('取消', close);
  const localExportBtn = Tk.btn('仅导出脱敏包', async () => {
    localExportBtn.disabled = true;
    try {
      await Tk.exportDiagnosticReport(noteInput.value.trim());
    } catch (e) {
      Tk.toast(e?.message || String(e), true);
    } finally {
      if (localExportBtn.isConnected) localExportBtn.disabled = false;
    }
  });
  const submitBtn = Tk.btn('🚀 立即提交', async () => {
    submitBtn.disabled = true;
    localExportBtn.disabled = true;
    submitBtn.textContent = '提交中…';
    statusBox.textContent = '';
    statusBox.style.color = 'var(--muted)';
    try {
      const res = await Tk.call('submitErrorFeedback', { note: noteInput.value.trim() });
      if (res?.ok && res?.reportId) {
        const receipt = '#' + res.reportId;
        const okCard = $('div');
        okCard.style.padding = '12px';
        okCard.style.borderRadius = '8px';
        okCard.style.background = 'var(--ok-soft, #e6f4ea)';
        okCard.style.border = '1px solid var(--ok-line, rgba(26,127,55,.36))';
        okCard.style.marginBottom = '12px';

        const okHead = $('div', '', '✅ 错误反馈已成功提交到火狐云！');
        okHead.style.fontWeight = '700';
        okHead.style.color = 'var(--ok, #1a7f37)';
        okHead.style.marginBottom = '6px';

        const idRow = $('div', 'row wrap');
        const idText = $('span', 'mono', `反馈单号：${receipt}`);
        idText.style.fontWeight = '700';
        idText.style.fontSize = '15px';
        const copyIdBtn = Tk.btn('复制单号', async () => {
          try {
            await navigator.clipboard.writeText(receipt);
            Tk.toast(`已复制单号 ${receipt}`);
          } catch (e) {
            Tk.toast(e?.message || String(e), true);
          }
        }, 'sm primary');
        idRow.append(idText, copyIdBtn);

        const tip = $('div', 'small muted', '把此单号发给开发者或 AI，即可秒级拉取脱敏日志定位问题（云端 14 天后自动过期清除）。');
        tip.style.margin = '6px 0 0';

        okCard.append(okHead, idRow, tip);
        const doneRow = $('div', 'ask-row');
        doneRow.append(Tk.btn('关闭', close, 'primary'));
        box.replaceChildren(title, okCard, doneRow);
        Tk.toast(`反馈已提交，单号 ${receipt}`);
        return;
      }

      if (res?.fallbackExport) {
        const fname = downloadJsonLocally(res.report || {}, 'huohu-feedback');
        statusBox.style.color = 'var(--warn, #9a5b00)';
        statusBox.textContent = `⚠️ 云端反馈接口暂未就绪（${res.error || '离线/404'}），已自动为您导出脱敏诊断包到本地：${fname}`;
        Tk.toast(`已自动导出脱敏诊断包：${fname}`);
      } else {
        statusBox.style.color = 'var(--bad, #c62828)';
        statusBox.textContent = `提交失败：${res?.error || '未知错误'}`;
      }
    } catch (e) {
      statusBox.style.color = 'var(--bad, #c62828)';
      statusBox.textContent = `提交异常：${e?.message || e}`;
    } finally {
      if (submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.textContent = '🚀 立即提交';
      }
      if (localExportBtn.isConnected) localExportBtn.disabled = false;
    }
  }, 'primary');

  actions.append(cancelBtn, localExportBtn, submitBtn);
  box.append(title, privacy, field, statusBox, actions);
  mask.append(box);
  mask.addEventListener('click', ev => { if (ev.target === mask) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(mask);
  setTimeout(() => noteInput.focus(), 30);
};

Tk.showLog = async (opts = {}) => {
  Tk.closePopovers?.();
  const existing = document.querySelector('.ask-mask[data-modal="log"]');
  if (existing) existing.remove();

  let data = await Tk.call('logs');
  const L = window.BAMFlowLog;
  const POLICY_CAT = L?.POLICY_CAT || '🛡️ 内容政策拦截（未伤账号）';

  const mask = $('div', 'ask-mask');
  mask.dataset.modal = 'log';
  const box = $('div', 'ask-box log-box');

  let closed = false;
  let autoRefreshTimer = null;
  let selectedCat = '';

  const stopAutoRefresh = () => {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  };
  const onKey = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    stopAutoRefresh();
    document.removeEventListener('keydown', onKey, true);
    mask.remove();
  };

  const head = $('div', 'log-head');
  const totalSpan = $('span', 'muted');
  const sel = $('select');
  sel.setAttribute('aria-label', '按日志级别筛选');
  for (const [v, t] of [
    ['all', X.logAll],
    ['warn', X.logWarn],
    ['error', X.logErr],
    ['policy', '🛡️ 仅政策拦截']
  ]) {
    const o = $('option');
    o.value = v;
    o.textContent = t;
    sel.append(o);
  }
  sel.value = 'warn';

  const platSel = $('select');
  platSel.setAttribute('aria-label', '按平台筛选');
  platSel.dataset.role = 'log-platform-filter';

  const q = $('input');
  q.type = 'search';
  q.placeholder = X.logSearch;
  q.setAttribute('aria-label', '搜索日志');

  const autoWrap = $('label', 'inline small');
  autoWrap.style.margin = '0';
  autoWrap.style.cursor = 'pointer';
  const autoCb = $('input');
  autoCb.type = 'checkbox';
  autoCb.style.width = 'auto';
  autoCb.setAttribute('aria-label', '2秒自动刷新');
  autoWrap.append(autoCb, $('span', '', '2s 实时刷新'));

  const sum = $('div', 'log-sum');
  const list = $('div', 'log-list');
  const bar = $('div', 'log-bar');

  const submitFeedbackBtn = Tk.btn('🚀 提交错误日志', () => Tk.openFeedbackDialog(), 'primary');
  const exportDiagBtn = Tk.btn('导出脱敏诊断包', async () => {
    exportDiagBtn.disabled = true;
    try {
      await Tk.exportDiagnosticReport();
    } catch (e) {
      Tk.toast(e?.message || String(e), true);
    } finally {
      if (exportDiagBtn.isConnected) exportDiagBtn.disabled = false;
    }
  });

  bar.append(
    Tk.btn(X.logCopy, async () => {
      try { await navigator.clipboard.writeText(await Tk.call('logText')); Tk.toast(X.logCopied); }
      catch (e) { Tk.toast(e.message, true); }
    }),
    Tk.btn(X.logSave, async () => {
      try { Tk.toast(X.logSaved(await Tk.call('exportLog'))); }
      catch (e) { Tk.toast(e.message, true); }
    }),
    exportDiagBtn,
    submitFeedbackBtn,
    Tk.btn(X.logClear, async () => {
      if (await Tk.ask(X.logClearAsk, X.logClear, true)) {
        await Tk.call('clearLogs');
        Tk.toast(X.logCleared);
        close();
      }
    }, 'danger'),
    Tk.btn(X.logClose, close)
  );

  head.append($('b', '', X.logTitle), totalSpan, sel, platSel, q, autoWrap);

  const platformOf = e => (e && e.platform) || (L?.inferPlatform ? L.inferPlatform(e) : 'system');
  const catOf = e => (e && e.cat) || (L?.classify ? L.classify(`${e?.msg || ''} ${e?.step || ''}`) : '其他');

  function rebuildPlatformOptions() {
    const prev = platSel.value || 'all';
    const counts = new Map();
    for (const e of (data.list || [])) {
      const p = platformOf(e);
      counts.set(p, (counts.get(p) || 0) + 1);
    }
    const knownOrder = L?.PLATFORMS || Object.keys(PLATFORM_LABELS).filter(k => k !== 'all');
    const frag = document.createDocumentFragment();
    const allOpt = $('option');
    allOpt.value = 'all';
    allOpt.textContent = `全部平台 (${(data.list || []).length})`;
    frag.append(allOpt);
    const seen = new Set(['all']);
    for (const p of [...knownOrder, ...counts.keys()]) {
      if (seen.has(p)) continue;
      seen.add(p);
      const cnt = counts.get(p) || 0;
      if (cnt === 0 && !knownOrder.includes(p)) continue;
      const o = $('option');
      o.value = p;
      const lbl = PLATFORM_LABELS[p] || p;
      o.textContent = cnt > 0 ? `${lbl} (${cnt})` : lbl;
      frag.append(o);
    }
    platSel.replaceChildren(frag);
    platSel.value = seen.has(prev) ? prev : 'all';
  }

  function rebuildSummary() {
    const rawList = data.list || [];
    const errs = rawList.filter(e => e.lvl === 'error').length;
    const warns = rawList.filter(e => e.lvl === 'warn').length;
    totalSpan.textContent = ' ' + X.logTotal(data.total ?? rawList.length, errs, warns);

    const frag = document.createDocumentFragment();
    frag.append($('div', 'muted small', X.logTop + '（点击筛选）'));
    const byCat = data.summary?.byCat || [];
    for (const [k, n] of byCat.slice(0, 10)) {
      const chip = $('button', 'btag' + (selectedCat === k ? ' on' : ''), `${k} × ${n}`);
      chip.type = 'button';
      chip.dataset.cat = k;
      chip.style.cursor = 'pointer';
      chip.style.border = selectedCat === k ? '1px solid var(--accent)' : '1px solid transparent';
      if (selectedCat === k) {
        chip.style.background = 'var(--accent-soft)';
        chip.style.color = 'var(--accent-fg, var(--accent))';
        chip.style.fontWeight = '600';
      }
      chip.onclick = () => {
        selectedCat = selectedCat === k ? '' : k;
        rebuildSummary();
        draw();
      };
      frag.append(chip);
    }
    if (selectedCat) {
      const clearChip = Tk.btn('✕ 清除类别筛选', () => {
        selectedCat = '';
        rebuildSummary();
        draw();
      }, 'sm ghost');
      frag.append(clearChip);
    }
    sum.replaceChildren(frag);
  }

  function draw() {
    const kw = q.value.trim().toLowerCase();
    const wantPlat = platSel.value || 'all';
    const wantLvl = sel.value || 'warn';

    const rows = (data.list || []).filter(e => {
      if (!e) return false;
      if (wantLvl === 'error' && e.lvl !== 'error') return false;
      if (wantLvl === 'warn' && e.lvl === 'info') return false;
      if (wantLvl === 'policy') {
        const isPol = Boolean(e.policy) || catOf(e) === POLICY_CAT;
        if (!isPol) return false;
      }
      if (wantPlat !== 'all' && platformOf(e) !== wantPlat) return false;
      if (selectedCat && catOf(e) !== selectedCat) return false;
      if (kw && !L.formatLine(e).toLowerCase().includes(kw)) return false;
      return true;
    }).slice(-400).reverse();

    const frag = document.createDocumentFragment();
    if (!rows.length) {
      frag.append($('div', 'muted', X.logNone));
    } else {
      for (const e of rows) {
        const lineText = L.formatLine(e);
        const rowEl = $('div', 'log-line ' + (e.lvl || 'info'));
        rowEl.style.display = 'flex';
        rowEl.style.alignItems = 'flex-start';
        rowEl.style.gap = '6px';
        const txtEl = $('span', '', lineText);
        txtEl.style.flex = '1 1 auto';
        txtEl.style.minWidth = '0';
        const copyOne = Tk.btn('复制', async () => {
          try {
            await navigator.clipboard.writeText(lineText);
            Tk.toast('已复制单条日志');
          } catch (err) {
            Tk.toast(err?.message || String(err), true);
          }
        }, 'sm ghost', '复制这一条日志');
        copyOne.style.flex = 'none';
        copyOne.style.padding = '0 6px';
        copyOne.style.fontSize = '11px';
        rowEl.append(txtEl, copyOne);
        frag.append(rowEl);
      }
    }
    list.replaceChildren(frag);
  }

  autoCb.onchange = () => {
    stopAutoRefresh();
    if (!autoCb.checked) return;
    autoRefreshTimer = setInterval(async () => {
      if (closed || document.hidden) return;
      try {
        const fresh = await Tk.call('logs');
        if (closed || !fresh) return;
        data = fresh;
        rebuildPlatformOptions();
        rebuildSummary();
        draw();
      } catch (_) {}
    }, 2000);
  };

  sel.onchange = draw;
  platSel.onchange = draw;
  q.oninput = draw;

  rebuildPlatformOptions();
  rebuildSummary();
  draw();

  box.append(head, sum, list, bar);
  mask.append(box);
  mask.addEventListener('click', ev => { if (ev.target === mask) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(mask);

  if (opts?.openFeedback) Tk.openFeedbackDialog();
};
})();
