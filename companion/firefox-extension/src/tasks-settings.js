/* 设置页（控制台右上角设置图标）。一列分组卡片；设置项全部来自下面的 SECTIONS 清单，
 * 以后加设置只要在清单里加一条：{ type: 'number' | 'switch' | 'select' | 'action' | 'info', label, ... }。 */
(() => {
  'use strict';
  const { el, btn, toast } = Tk;
  const mf = (() => { try { return browser.runtime.getManifest(); } catch (_) { return { version: '' }; } })();
  const ffVersion = () => (navigator.userAgent.match(/Firefox\/([\d.]+)/) || [])[1] || '';
  let snap = null; // engine snapshot (batch-open interval etc.), read when the page opens
  let aiInfo = { online: false, url: globalThis.BAM_AI_ORIGIN || 'http://127.0.0.1:19774', token: '', mcpScriptPath: '' };
  let museCfg = { enabled: true, configured: false, connected: false, isDefaultGateway: false, workerUrl: '', mcpUrl: '', apiKeyPreview: '', defaultDeliveryMode: 'cloud', r2Available: false, lastError: '' };
  let ltCfg = { autoHealGlobal: true, maxAutoRetries: 2, autoStartColab: false };
  let gptCfg = { defaultDailyQuota: 10, enableNudge: true };
  const gptCall = async (op, p = {}) => { const r = await sendBg({ type: 'bam.gpt', op, ...p }); if (!r?.ok) throw Error(r?.error || 'ChatGPT 模块未响应'); return r.data; };
  const sendBg = msg => (Tk.sendBg ? Tk.sendBg(msg) : browser.runtime.sendMessage(msg));
  const aiCall = async (op, p = {}) => { const r = await sendBg({ type: 'bam.aiControl', op, ...p }); if (!r?.ok) throw Error(r?.error || 'AI 控制后台未响应'); return r.data; };
  const museCall = async (op, p = {}) => { const r = await sendBg({ type: 'bam.museBridge', op, ...p }); if (!r?.ok) throw Error(r?.error || '私人云桥接未响应'); return r.data; };
  const ltCall = async (op, p = {}) => { const r = await sendBg({ type: 'bam.longTasks', op, ...p }); if (!r?.ok) throw Error(r?.error || '长任务模块未响应'); return r.data; };
  const yPermCall = async (op, p = {}) => { const r = await sendBg({ type: 'bam.yPermissions', op, ...p }); if (!r?.ok) throw Error(r?.error || '权限管理模块未响应'); return r.data; };
  let yPermPolicy = {
    defaultLanguage: 'en',
    allowListAccounts: true,
    allowImportAccounts: true,
    allowCookieSync: false,
    allowDispatchTasks: true,
    autoClearClipboardAfterCookieOp: true,
    protectedContainers: [],
    autoApproveEnabled: false,
    hardDangerLocked: true,
    domainMode: 'whitelist_only',
    domainWhitelist: [],
    domainBlacklist: []
  };
  let yPermAuditCount = 0;
  const saveYPermPatch = async patch => {
    const prev = { ...yPermPolicy };
    yPermPolicy = { ...yPermPolicy, ...patch };
    try {
      const res = await yPermCall('save', { patch });
      if (res?.policy) yPermPolicy = res.policy;
    } catch (e) {
      yPermPolicy = prev;
      throw e;
    }
  };
  const topFilter = async () => { try { return (await browser.storage.local.get('topFilter')).topFilter !== false; } catch (_) { return true; } };
  const loadSettingFlags = async () => { try { return await browser.storage.local.get(['bam_auto_send_to_review', 'bam_sidebar_cred_auto_close']); } catch (_) { return {}; } };
  let topOn = true;
  let autoSendToReviewOn = false;
  let credAutoCloseOn = true;
  let adminPublishUnlocked = (() => { try { return sessionStorage.getItem('bam_admin_publish') === '1'; } catch (_) { return false; } })();
  let adminVerAltClicks = 0;
  let adminVerLastClickAt = 0;
  const SECTIONS = [
    { id: 'look', title: '外观', items: [
      { type: 'theme', label: '主题', note: '控制台和侧栏一起换' }
    ] },
    { id: 'y_permissions', title: '🛡️ 权限管理与 New-muse 联动 (-Y 专版)', items: [
      { type: 'choice', label: '默认创作语系 (-Y 独立配置)',
        choices: [['en', 'English（美加英澳市场 · 默认）'], ['zh', '简体中文']],
        note: '用于区分团队不同语系工作流，-Y 专版默认面向英语语系创作',
        get: () => yPermPolicy.defaultLanguage || 'en',
        set: async v => { await saveYPermPatch({ defaultLanguage: v }); toast('已保存默认语系'); } },
      { type: 'switch', label: '自动审批总开关（安全模式）',
        note: '默认关闭；付款、删除、公开发布、改密码等高危动作永远硬锁死人工确认',
        get: () => !!yPermPolicy.autoApproveEnabled,
        set: async v => { await saveYPermPatch({ autoApproveEnabled: !!v }); } },
      { type: 'choice', label: '域名防火墙策略',
        choices: [['whitelist_only', '仅允许白名单域名（推荐）'], ['mixed', '白名单优先 + 黑名单拦截'], ['blacklist_only', '仅拦截黑名单']],
        get: () => yPermPolicy.domainMode || 'whitelist_only',
        set: async v => { await saveYPermPatch({ domainMode: v }); } },
      { type: 'text', label: '允许的域名白名单（逗号分隔）', wide: true, placeholder: 'muse.ai, labs.google, chatgpt.com',
        get: () => (yPermPolicy.domainWhitelist || []).join(', '),
        set: async v => {
          const list = String(v || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
          await saveYPermPatch({ domainWhitelist: list });
          toast(`已更新域名白名单（${list.length} 项）`);
        } },
      { type: 'text', label: '禁止的域名黑名单（逗号分隔）', wide: true, placeholder: 'example-bad.com',
        get: () => (yPermPolicy.domainBlacklist || []).join(', '),
        set: async v => {
          const list = String(v || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
          await saveYPermPatch({ domainBlacklist: list });
          toast(`已更新域名黑名单（${list.length} 项）`);
        } },
      { type: 'switch', label: '允许 New-muse 读取本机账号容器清单',
        note: '仅限本机 127.0.0.1 + Bearer Token 鉴权通道',
        get: () => yPermPolicy.allowListAccounts !== false,
        set: async v => { await saveYPermPatch({ allowListAccounts: !!v }); } },
      { type: 'switch', label: '允许 New-muse 推送/新建账号容器',
        note: '已在侧边栏加锁的「受保护主号容器」永不被外部覆写',
        get: () => yPermPolicy.allowImportAccounts !== false,
        set: async v => { await saveYPermPatch({ allowImportAccounts: !!v }); } },
      { type: 'switch', label: '允许本机接口同步单容器 Cookies（高敏权限）',
        note: '默认关闭；开启后 New-muse 才可在用户勾选确认时双向同步目标域名登录态 Cookie',
        get: () => !!yPermPolicy.allowCookieSync,
        set: async v => { await saveYPermPatch({ allowCookieSync: !!v }); } },
      { type: 'switch', label: '允许 New-muse 免费 Muse 员工派发批量出图/视频任务',
        get: () => yPermPolicy.allowDispatchTasks !== false,
        set: async v => { await saveYPermPatch({ allowDispatchTasks: !!v }); } },
      { type: 'switch', label: 'Cookie 导入完成后自动覆写并清空系统剪贴板',
        note: '阅后即焚保护：防止敏感 Cookie 残留在系统剪贴板',
        get: () => yPermPolicy.autoClearClipboardAfterCookieOp !== false,
        set: async v => { await saveYPermPatch({ autoClearClipboardAfterCookieOp: !!v }); } },
      { type: 'action', label: '权限审计日志与受保护主号',
        value: () => `受保护主号 ${(yPermPolicy.protectedContainers || []).length} 个 · 审计记录 ${yPermAuditCount} 条`,
        buttons: () => [
          { label: '查看最近审计', run: async () => {
            const res = await yPermCall('audit', { limit: 30 });
            const lines = (res?.entries || []).map(x => `${new Date(x.at).toLocaleTimeString()} [${x.outcome}] ${x.actor} ${x.action} ${x.detail || ''}`).join('\n') || '暂无审计记录';
            await Tk.ask(lines, '关闭', false);
          } },
          { label: '清空审计日志', danger: true, run: async () => {
            if (await Tk.ask('确认清空全部权限审计记录？', '清空', true)) {
              await yPermCall('clearAudit');
              yPermAuditCount = 0;
              patchSettingsDom();
              toast('已清空权限审计记录');
            }
          } }
        ] }
    ] },
    { id: 'general', title: '账号与网页', items: [
      { type: 'text', label: '默认网址', placeholder: 'https://', wide: true,
        get: () => (snap && snap.homeUrl) || '',
        set: async v => { await Tk.engine('settings.save', { settings: { homeUrl: v } }); if (snap) snap.homeUrl = v; } },
      { type: 'number', label: '批量打开间隔', unit: '毫秒', min: 0, max: 5000, step: 50,
        get: () => (snap && snap.interval) ?? 0,
        set: async v => { await Tk.engine('settings.save', { settings: { interval: v } }); if (snap) snap.interval = v; } },
      { type: 'switch', label: '顶部标签只显示当前账号',
        get: () => topOn,
        set: async v => {
          const prev = topOn;
          topOn = !!v;
          try {
            await browser.storage.local.set({ topFilter: topOn });
          } catch (e) {
            topOn = prev;
            throw e;
          }
        } },
      { type: 'switch', label: '侧边栏密码框操作完自动关闭',
        note: '复制账号/密码/验证码或自动填入完成后自动收起密码卡片（默认开启）',
        get: () => credAutoCloseOn,
        set: async v => {
          const prev = credAutoCloseOn;
          credAutoCloseOn = !!v;
          try {
            await browser.storage.local.set({ bam_sidebar_cred_auto_close: credAutoCloseOn });
          } catch (e) {
            credAutoCloseOn = prev;
            throw e;
          }
        } }
    ] },
    // Everything that only concerns Flow, together.
    { id: 'flow', title: 'Flow', items: [
      { type: 'choice', label: '新建任务样式', choices: [['card', '卡片'], ['table', '表格']],
        note: () => Tk.store.get('createView', 'card') === 'table' ? '一行一个片段，适合粘贴 Excel' : '一个任务一张卡片，片段在卡片里',
        get: () => Tk.store.get('createView', 'card'),
        set: v => { Tk.store.set('createView', v); Tk.createDirty = true; } },
      { type: 'choice', label: '分文件夹', choices: [['batch', '每批一个'], ['task', '每个任务一个']],
        note: () => Tk.data.settings.folderMode === 'task' ? '例：批次名 / 21 / 21-1.mp4' : '例：批次名 / 21-1.mp4',
        get: () => Tk.data.settings.folderMode === 'task' ? 'task' : 'batch',
        set: async v => {
          const prev = Tk.data?.settings?.folderMode;
          if (Tk.data?.settings) Tk.data.settings.folderMode = v;
          patchItemByKey('flow:分文件夹');
          try {
            await Tk.call('setFolderMode', { value: v });
          } catch (e) {
            if (Tk.data?.settings) Tk.data.settings.folderMode = prev;
            throw e;
          }
        } }
    ] },
    { id: 'gpt', title: 'ChatGPT', items: [
      { type: 'number', label: '单号每日默认额度', unit: '张', min: 1, max: 999, step: 1,
        note: '未单独设置上限的账号默认按此额度轮询（自然日自动清零）',
        get: () => Number(gptCfg.defaultDailyQuota ?? 10),
        set: async v => { gptCfg = await gptCall('setSettings', { defaultDailyQuota: Math.max(1, Math.round(Number(v) || 10)) }); } },
      { type: 'switch', label: '非图片回复自动追发纠偏',
        note: '遇到 ChatGPT 纯文字/反问回复时，先在原对话追发 1 次强制生图指令，仍无图再换号重试',
        get: () => gptCfg.enableNudge !== false,
        set: async v => {
          const prev = gptCfg.enableNudge;
          gptCfg = { ...gptCfg, enableNudge: !!v };
          try {
            gptCfg = await gptCall('setSettings', { enableNudge: !!v });
          } catch (e) {
            gptCfg = { ...gptCfg, enableNudge: prev };
            throw e;
          }
        } }
    ] },
    // One place for where every platform saves: single download root organized by task.
    { id: 'files', title: '保存位置', items: [
      { type: 'action', label: '保存文件夹', value: () => saveDir || Tk.data.settings.downloadDir || '火狐默认的下载文件夹', button: '更改…', run: pickSaveDir },
      { type: 'action', label: '打开保存文件夹', button: '打开', run: () => browser.downloads.showDefaultFolder() },
      { type: 'switch', label: '生成完成后自动送审',
        note: '默认关闭；开启后所有平台新生成的视频自动下载落盘并送入审片台',
        get: () => autoSendToReviewOn,
        set: async v => {
          const prev = autoSendToReviewOn;
          autoSendToReviewOn = !!v;
          try {
            await browser.storage.local.set({ bam_auto_send_to_review: autoSendToReviewOn });
          } catch (e) {
            autoSendToReviewOn = prev;
            throw e;
          }
        } }
    ] },
    { id: 'net_ai', title: '远程 AI 连接', items: [
      { type: 'action', label: '云端 AI / 远程 MCP 连接',
        value: () => museSummaryText(),
        note: () => museCfg.workerUrl
          ? '已与审片台共用云端服务器 · 临时成片 45 分钟 / 审片视频 72 小时自动清理'
          : '登录一次 Cloudflare 即可免费开通 · 与审片台共用云端服务器（临时成片 45 分钟 / 审片视频 72 小时自动清理）',
        buttons: () => museCfg.workerUrl
          ? [
              { label: '一键复制连接码', primary: true, run: () => copyMuseAllInOne() },
              { label: '重新检测', run: async () => {
                try {
                  await museCall('test');
                  museCfg = await museCall('state');
                  syncMuseTrackers();
                  patchSettingsDom();
                  toast('私人云网关连接正常！');
                } catch (e) {
                  museCfg = await museCall('state').catch(() => museCfg);
                  syncMuseTrackers();
                  patchSettingsDom();
                  throw e;
                }
              } },
              { label: '重新部署网关（保留密钥）', title: '一键重新部署远程 MCP 与审片台云端服务（保留原密钥）', run: () => oneClickCloudflareSetup() }
            ]
          : [
              { label: '一键免费开通', primary: true, run: () => oneClickCloudflareSetup() }
            ] },
      { type: 'action', label: '本机 AI 直连 (Antigravity MCP)',
        value: () => antigravityStatusText(),
        button: '一键绑定本机 AI', run: () => registerAntigravityMcp() },
      { type: 'choice', label: '远程任务视频交付方式',
        choices: [['cloud', '云端直达（推荐）'], ['both', '云端+本地双存'], ['local', '仅存本地']],
        note: () => museCfg.defaultDeliveryMode === 'cloud'
          ? '推荐：生成完直接在云端中继交付，不占本机下载带宽'
          : museCfg.defaultDeliveryMode === 'both'
            ? '云端交付同时在本机保存副本'
            : '仅保存到本机文件夹',
        get: () => museCfg.defaultDeliveryMode || 'cloud',
        set: async v => {
          const prev = museCfg.defaultDeliveryMode;
          museCfg = { ...museCfg, defaultDeliveryMode: v };
          patchItemByKey('net_ai:远程任务视频交付方式');
          try {
            const saved = await museCall('saveConfig', { defaultDeliveryMode: v });
            if (saved) museCfg = saved;
            syncMuseTrackers();
          } catch (e) {
            museCfg = { ...museCfg, defaultDeliveryMode: prev };
            throw e;
          }
        } },
      { type: 'switch', label: '偶发失败自动重跑',
        note: '遇到网络抖动或下载中断自动重试（最多 2 次）',
        get: () => ltCfg.autoHealGlobal !== false,
        set: async v => {
          const prev = ltCfg.autoHealGlobal;
          ltCfg = { ...ltCfg, autoHealGlobal: !!v };
          try {
            ltCfg = await ltCall('saveConfig', { autoHealGlobal: !!v });
          } catch (e) {
            ltCfg = { ...ltCfg, autoHealGlobal: prev };
            throw e;
          }
        } }
    ] },
    { id: 'diag', title: '诊断与工具', items: [
      { type: 'action', label: '运行日志', button: '打开', run: () => Tk.showLog() },
      { type: 'action', label: '提交错误反馈', note: '自动脱敏打包错误日志与调度器快照直传火狐云，返回专属单号便于定位问题', button: '🚀 提交错误反馈', primary: true, run: () => (Tk.openFeedbackDialog ? Tk.openFeedbackDialog() : Tk.showLog({ openFeedback: true })) },
      { type: 'action', label: '收取云端用户反馈', note: '管理员专用：使用管理员发布令牌拉取火狐云脱敏用户报错单', button: '收取云端用户反馈', show: () => adminPublishUnlocked, run: () => openAdminFeedbackViewer() },
      { type: 'action', label: '导出日志文件', value: '下载 / FlowDiagnose', button: '导出', run: async () => { await Tk.call('exportLog'); toast('已导出到 下载/FlowDiagnose'); } },
      { type: 'action', label: '清空运行日志', button: '清空', danger: true, run: async () => { if (await Tk.ask('清空全部运行日志？', '清空', true)) { await Tk.call('clearLogs'); toast('已清空'); } } }
    ] },
    { id: 'about', title: '关于', items: [
      { type: 'info', label: '版本', value: () => mf.version, adminTrigger: true },
      { type: 'action', label: '更新日志', value: () => `v${mf.version || '1.14.0'} · 查看版本更新与安全加固记录`, button: '查看更新日志', run: () => Tk.showChangelog && Tk.showChangelog() },
      { type: 'info', label: '浏览器', value: () => 'Firefox ' + ffVersion() },
      { type: 'switch', label: '自动无感热更新',
        note: () => museCfg.instanceMode === 'test'
          ? '当前为「测试窗口」，已自动锁定本机测试代码（不会在后台自动被云端覆盖）'
          : '默认开启：启动及每 4 小时自动检测新版本；若有任务运行中、密码库处于已解锁状态或有未保存草稿，会自动暂缓并在控制台右上角提醒，空闲安全后再秒级无感热升级',
        get: () => museCfg.autoUpdate !== false,
        set: async v => {
          const prev = museCfg.autoUpdate;
          museCfg = { ...museCfg, autoUpdate: !!v };
          try {
            const saved = await museCall('saveConfig', { autoUpdate: !!v });
            if (saved) museCfg = saved;
            syncMuseTrackers();
          } catch (e) {
            museCfg = { ...museCfg, autoUpdate: prev };
            throw e;
          }
        } },
      { type: 'action', label: '云端自动更新',
        value: () => {
          const u = museCfg.softwareUpdate;
          if (u?.applying) return '🔄 正在校验 SHA-256 并执行本机无感热升级…';
          if (u?.lastApplyError) return `⚠️ 上次热升级未完成：${u.lastApplyError}`;
          if (u?.pendingIdleApply && u?.latest) return `⏳ 已就绪 v${u.latest.version}，正等待当前任务/已解锁密码库安全空闲后自动热升级`;
          if (u?.hasUpdate && u?.latest) {
            const kind = u.latest.isHotfixPatch ? `热修复补丁 v${u.latest.version}` : `新版本 v${u.latest.version}`;
            return `🟢 发现${kind}（${u.latest.notes || u.latest.filename || '可一键无感升级'}）`;
          }
          if (u?.latest) return `✅ 已是最新（云端 v${u.latest.version}）`;
          return '已接入官方与私人云双通道自动更新源';
        },
        buttons: () => {
          const u = museCfg.softwareUpdate;
          const fname = String(u?.latest?.filename || '').toLowerCase();
          const canHotXpi = !!(u?.hasUpdate && (!fname || fname.endsWith('.xpi')));
          return [
            { label: '检查更新', busyLabel: '检查中…', run: () => checkCloudSoftwareUpdate() },
            ...(canHotXpi ? [{ label: '立即无感升级', busyLabel: '升级中…', primary: true, run: () => applyCloudSoftwareUpdate() }] : []),
            ...(u?.latest ? [{ label: '下载更新包', busyLabel: '下载中…', run: () => downloadCloudSoftwareUpdate() }] : []),
            ...(museCfg.workerUrl && adminPublishUnlocked ? [{ label: '上传发布新版', run: () => publishCloudSoftwareUpdate() }] : [])
          ];
        } }
    ] }
  ];
  const val = v => (typeof v === 'function' ? v() : v);

  // A small form in the page's own dialog style; resolves with the values, or null when cancelled.
  function form(title, fields, okLabel, opts = {}) {
    return new Promise(resolve => {
      const mask = el('div', 'ask-mask'), box = el('div', 'ask-box'), row = el('div', 'ask-row');
      box.style.maxWidth = '420px';
      box.append(el('h2', '', title));
      if (opts.text) box.append(el('p', 'muted small', opts.text));
      const err = el('p', 'small'); err.style.color = 'var(--danger, var(--bad))'; err.style.minHeight = '1em';
      const inputs = fields.map(f => { const lab = el('label', 'field'); lab.append(el('span', '', f.label)); const i = el('input'); i.type = f.type || 'password'; i.autocomplete = f.autocomplete || (i.type === 'password' ? 'current-password' : 'off'); i.value = f.value || ''; if (f.placeholder) i.placeholder = f.placeholder; lab.append(i); box.append(lab); return i; });
      box.append(err);
      let settled = false;
      const onKey = e => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape' && !opts.noCancel) {
          e.preventDefault();
          if (opts.onCancel) opts.onCancel();
          done(null);
        }
      };
      const done = v => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        mask.remove();
        resolve(v);
      };
      const ok = btn(okLabel, async () => {
        const v = inputs.map(i => i.value);
        if (opts.check) { const m = opts.check(v); if (m) { err.textContent = m; return; } }
        if (opts.submit) { ok.disabled = true; try { await opts.submit(v); done(v); } catch (e) { err.textContent = e.message || String(e); ok.disabled = false; } return; }
        done(v);
      }, 'primary');
      if (!opts.noCancel) {
        row.append(btn(opts.cancelLabel || '取消', () => { if (opts.onCancel) opts.onCancel(); done(null); }));
        mask.addEventListener('click', e => { if (e.target === mask) { if (opts.onCancel) opts.onCancel(); done(null); } });
      }
      if (opts.extra) row.append(btn(opts.extra.label, () => { done(null); opts.extra.run(); }));
      row.append(ok); box.append(row); mask.append(box);
      document.addEventListener('keydown', onKey, true);
      document.body.append(mask);
      inputs.forEach(i => i.addEventListener('keydown', e => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); ok.click(); } }));
      setTimeout(() => (inputs[0] || ok).focus(), 30);
    });
  }
  Tk.form = form; // also used by the account pool
  // The bundled browser answers on 127.0.0.1:19773 (only to this add-on's own pages): read the folder, and choose it
  // with the system folder window — applied at once. Without it (plain Firefox): the old way, applied at the next start.
  let saveDir = '';
  const LOCAL = (globalThis.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773') + '/';
  const EXT_ORIG = (typeof browser !== 'undefined' && browser.runtime?.getURL ? browser.runtime.getURL('') : location.origin).replace(/\/+$/, '');
  const local = async (op, ms) => {
    const sep = op.includes('?') ? '&' : '?';
    const r = await fetch(LOCAL + op + sep + 'ext=' + encodeURIComponent(EXT_ORIG), {
      method: 'POST',
      headers: { 'X-BAM-Local': '1' },
      signal: ms ? AbortSignal.timeout(ms) : undefined
    });
    if (!r.ok) throw Error('HTTP ' + r.status);
    return await r.json();
  };
  let saveDirLoaded = false;
  let saveDirAt = 0;
  async function readSaveDir() {
    try { saveDir = (await local('getdir', 800)).dir || ''; } catch (_) { saveDir = ''; }
    saveDirLoaded = true;
    saveDirAt = Date.now();
  }
  async function copyMcpConfig() {
    let scriptPath = aiInfo.mcpScriptPath;
    if (!scriptPath) {
      try {
        const b = await aiCall('state');
        scriptPath = b?.mcpScriptPath;
      } catch (_) {}
    }
    if (!scriptPath) {
      const isWin = navigator.userAgent.includes('Windows');
      scriptPath = isWin
        ? '%LOCALAPPDATA%\\Programs\\火狐多账号管理器\\tools\\bam-mcp-server.cjs'
        : '/Applications/火狐多账号管理器.app/Contents/Resources/tools/bam-mcp-server.cjs';
    }
    const creds = await museCall('credentials').catch(() => null);
    const mcpServers = {
      'huohu-account-ai': {
        command: 'node',
        args: [scriptPath]
      }
    };
    if (creds?.mcpUrl && creds?.apiKey) {
      mcpServers['huohu-account-remote'] = {
        url: creds.mcpUrl,
        headers: {
          Authorization: `Bearer ${creds.apiKey}`
        }
      };
    }
    const snippet = JSON.stringify({ mcpServers }, null, 2);
    await navigator.clipboard.writeText(snippet);
    toast('已复制 Antigravity / Claude 配置 JSON（含本机与跨机两种模式）');
  }
  function museSummaryText() {
    if (museCfg.deploying) {
      return `🔵 正在自动开通 · ${museCfg.deployStatus || '请稍候…'}`;
    }
    if (!museCfg.workerUrl) {
      if (museCfg.lastError) return `🔴 上次开通未完成：${museCfg.lastError}`;
      return '⚪ 未开通';
    }
    if (museCfg.connected) {
      return `🟢 已连通（${museCfg.workerUrl.replace(/^https?:\/\//, '')}）`;
    }
    const inFirst20s = !!(museCfg.lastDeployedAt && (Date.now() - museCfg.lastDeployedAt < 20000));
    if (inFirst20s && (!museCfg.lastError || /NetworkError|Failed to fetch|Load failed|边缘节点就绪/i.test(museCfg.lastError))) {
      return '🟡 连接中 · 新域名部署中，正在等待边缘节点就绪…';
    }
    const hint = museCfg.lastError || '正在检测云端网关连接…';
    return `🟠 未连通 · ${hint}`;
  }
  async function openMuseBrowserSelfCheck() {
    ensureMuseDeployed();
    const base = String(museCfg.workerUrl || '').replace(/\/+$/, '');
    if (!base) throw Error('尚未部署私人云网关，请先点击「一键免费开通」');
    const healthUrl = `${base}/health`;
    await browser.tabs.create({ url: healthUrl, active: true });
    toast('已打开 /health 自检页：显示 {"ok":true} 即云端与网络正常；若报找不到服务器则为本机/代理 DNS 拦截');
  }
  function showNetTroubleshootGuide() {
    return form('网络连接极简排障手册（全球通用）', [], '我知道了', {
      noCancel: true,
      text: [
        '【软件已为您默认内置：开启 Cloudflare 安全 DNS (DoH) + 关闭 HTTP/3 + 开启 SOCKS5 远程代理解析】',
        '1. 点「浏览器自检」查看 /health：若显示 {"ok":true} 说明云端与火狐网络均正常；若显示找不到服务器 (NS_ERROR_UNKNOWN_HOST)，说明当前代理节点或路由器拦截了 workers.dev。',
        '2. 如使用代理软件：请切换可用节点，建议开启 TUN / 增强模式（或全局代理）后回到本页点「重新检测」（无需重启软件，自动清缓存变绿）。',
        '3. 若刚部署完系统底层缓存了旧空解析：Mac 终端执行 sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder ；Windows 命令行执行 ipconfig /flushdns 。'
      ].join('\n\n')
    });
  }
  function museEndpointInfoText() {
    if (!museCfg.workerUrl) return '部署私人云后自动生成专属连接码';
    const url = museCfg.mcpUrl || `${museCfg.workerUrl}/mcp`;
    const key = museCfg.apiKeyPreview ? `${museCfg.apiKeyPreview}（仅你本人持有）` : '正在初始化专属密钥…';
    return `服务地址：${url} · 专属密钥：${key}`;
  }
  function antigravityStatusText() {
    return aiInfo.online ? '🟢 本机已就绪（同电脑 AI 工具可直接控制）' : '⚪ 待启动自动就绪';
  }
  function ensureMuseDeployed() {
    if (museCfg?.deploying) {
      throw Error(`正在自动部署私人云（${museCfg.deployStatus || '请稍候'}），完成后会自动复制`);
    }
    if (!museCfg?.workerUrl && museCfg?.lastError) {
      throw Error(`上次部署失败：${museCfg.lastError}`);
    }
  }
  async function oneClickCloudflareSetup() {
    const curTab = await browser.tabs.getCurrent().catch(() => null);
    toast('正在打开 Cloudflare 官方授权页，点击 Allow 后将自动关页并完成部署…');
    try {
      const res = await museCall('provisionCloudflare', { callerTabId: curTab?.id || 0 });
      museCfg = res?.state || await museCall('state');
      await copyMuseAllInOne().catch(() => {});
      toast(res?.pendingPropagation
        ? '✅ 私人云已部署并复制连接码！新域名证书约 15～30 秒生效后自动变绿'
        : '✅ 私人云已连通，极简连接码已自动复制！');
      syncMuseTrackers();
      patchSettingsDom();
    } catch (e) {
      museCfg = await museCall('state').catch(() => museCfg);
      syncMuseTrackers();
      patchSettingsDom();
      toast('私人云部署未完成：' + (e?.message || e), true);
    }
  }
  async function tokenCloudflareSetup() {
    const v = await form('用 Cloudflare API Token 部署私人云', [
      { label: 'Cloudflare API Token（Edit Cloudflare Workers 模板权限）', type: 'password', value: '', placeholder: '粘贴 Cloudflare API Token' },
      { label: 'Worker 名称（选填，留空自动生成）', type: 'text', value: '', placeholder: 'huohu-mcp' }
    ], '开始自动部署', {
      text: '前往 Cloudflare 控制台 → My Profile → API Tokens → Create Token（选用 Edit Cloudflare Workers 模板）粘贴至此，软件会自动创建并绑定专属密钥（Token 用完不留存）。',
      check: x => (!x[0].trim() ? '请粘贴 Cloudflare API Token' : ''),
      submit: async x => {
        const res = await museCall('deployWithApiToken', { apiToken: x[0].trim(), workerName: x[1].trim() });
        museCfg = res?.state || await museCall('state');
      }
    });
    if (v) { toast('私人 Cloudflare 私人云部署完成！'); syncMuseTrackers(); patchSettingsDom(); }
  }
  async function copyMuseUrl() {
    ensureMuseDeployed();
    const creds = await museCall('credentials');
    await navigator.clipboard.writeText(creds.mcpUrl);
    toast('已复制 MCP 服务地址 (URL)');
  }
  async function copyMuseKey() {
    ensureMuseDeployed();
    const creds = await museCall('credentials');
    await navigator.clipboard.writeText(creds.apiKey);
    toast('已复制专属 API 密钥');
  }
  async function copyCrossMachineHttpUrl() {
    ensureMuseDeployed();
    const creds = await museCall('credentials');
    await navigator.clipboard.writeText(creds.mcpUrl);
    toast('已复制 MCP 服务地址 (URL)');
  }
  async function copyMuseAllInOne() {
    ensureMuseDeployed();
    const creds = await museCall('credentials');
    const mcpUrl = creds.mcpUrl;
    const apiKey = creds.apiKey;
    const lines = [
      '请连接我的「火狐多账户管理」远程 MCP 服务：',
      '名称：火狐多账户管理',
      `地址：${mcpUrl}`,
      `密钥：${apiKey}`
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    toast('已复制极简 AI 连接码');
  }
  async function registerAntigravityMcp() {
    try {
      toast('正在注册到本机 Antigravity…');
      let ok = false;
      try {
        const r = await local('registerantigravity', 2500);
        if (r?.ok) ok = true;
      } catch (_) {}
      if (!ok) {
        try {
          const r = await aiCall('registerAntigravity');
          if (r?.ok) ok = true;
        } catch (_) {}
      }
      if (ok) {
        toast('成功注册到本机 Antigravity！打开或新建会话即可使用 火狐多账号管理器');
      } else {
        await copyMcpConfig();
        toast('已复制 MCP 配置 JSON，请粘贴至 ~/.gemini/config/mcp_config.json');
      }
    } catch (e) {
      await copyMcpConfig();
      toast('已复制 MCP 配置 JSON，请粘贴至 ~/.gemini/config/mcp_config.json');
    }
  }
  async function resetMuseKey() {
    const v = await form('重置专属 API 密钥', [], '确认重置并复制', {
      text: '重置后当前 API 密钥将立即失效，已在 Claude / ChatGPT / 远程 AI 客户端绑定的连接器需要更新为新密钥。确定继续吗？',
      submit: async () => {
        const res = await museCall('resetKey');
        museCfg = res.state || await museCall('state');
        if (res.apiKey) await navigator.clipboard.writeText(res.apiKey).catch(() => {});
      }
    });
    if (v) { toast('已生成全新 API 密钥并复制到剪贴板'); syncMuseTrackers(); patchSettingsDom(); }
  }
  async function configureMuseBridge() {
    const v = await form('手动填写私人云网关地址', [
      { label: 'Cloudflare Worker 网关地址', type: 'text', value: museCfg.workerUrl || '', placeholder: 'https://your-worker.your-subdomain.workers.dev' },
      { label: '专属 API 密钥（可选，留空保持当前密钥）', type: 'password', value: '', placeholder: '留空使用当前生成密钥' }
    ], '保存并测试连接', {
      text: '填写您自己部署的 Cloudflare Worker 地址。若希望免命令自动创建，建议使用上方的「一键登录 Cloudflare 免费部署」。',
      check: x => (!x[0].trim() ? '请填写 Cloudflare Worker 网关地址' : ''),
      submit: async x => {
        const patch = { enabled: true, workerUrl: x[0].trim() };
        if (x[1].trim()) patch.apiKey = x[1].trim();
        museCfg = await museCall('saveConfig', patch);
        await museCall('test');
        museCfg = await museCall('state');
      }
    });
    if (v) { toast('私人云网关已保存并连通！'); syncMuseTrackers(); patchSettingsDom(); }
  }
  async function pickSaveDir() {
    let r = null;
    try { await local('getdir', 800); } catch (_) { return pickDownloadDir(); }
    r = await local('pickdir');
    if (!r || r.cancelled || !r.dir) return;
    saveDir = r.dir;
    saveDirLoaded = true;
    saveDirAt = Date.now();
    if (Tk.data?.settings) Tk.data.settings.downloadDir = r.dir;
    await Tk.call('setDownloadDir', { value: r.dir, applied: true });
    toast('已更改，之后的视频都保存到这里');
    patchSettingsDom();
  }
  // Choose any folder: the system "save" window opens for a small file; the folder it is saved in is the choice.
  async function pickDownloadDir() {
    const url = URL.createObjectURL(new Blob(['可以删除这个文件'], { type: 'text/plain' }));
    let id;
    try { id = await browser.downloads.download({ url, filename: '保存到这个文件夹.txt', saveAs: true, conflictAction: 'uniquify' }); }
    catch (e) { if (/cancel/i.test(String(e && e.message))) return; throw e; }
    finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
    let d;
    for (let i = 0; i < 100; i++) { [d] = await browser.downloads.search({ id }); if (d && d.state !== 'in_progress') break; await new Promise(r => setTimeout(r, 150)); }
    if (!d || d.state !== 'complete') return;
    const dir = d.filename.replace(/[\\/][^\\/]*$/, '');
    await browser.downloads.removeFile(id).catch(() => {}); await browser.downloads.erase({ id }).catch(() => {});
    saveDir = dir;
    saveDirLoaded = true;
    saveDirAt = Date.now();
    if (Tk.data?.settings) Tk.data.settings.downloadDir = dir;
    await Tk.call('setDownloadDir', { value: dir });
    toast('已设置，重启浏览器后生效');
    patchSettingsDom();
  }
  const guardBtn = (buttonEl, fn, busyLabel = '') => async (...a) => {
    if (buttonEl.disabled) return;
    const origText = buttonEl.textContent;
    buttonEl.disabled = true;
    if (busyLabel) buttonEl.textContent = busyLabel;
    try {
      await fn(...a);
    } catch (e) {
      toast(e?.message || String(e), true);
    } finally {
      if (buttonEl.isConnected) {
        buttonEl.disabled = false;
        if (busyLabel) buttonEl.textContent = origText;
      }
    }
  };

  const itemRefs = new Map();
  const secRefs = new Map();
  const itemKeyOf = (sec, it) => `${sec.id}:${it.label}`;
  let wasConnected = !!museCfg.connected;
  let lastMuseSig = '';
  function syncMuseTrackers() {
    lastMuseSig = museStateSig(museCfg);
    wasConnected = !!museCfg.connected;
  }

  function syncActionButtons(entry, it) {
    const btns = val(it.buttons);
    if (!entry.btnsEl || !Array.isArray(btns)) return;
    const sig = JSON.stringify(btns.map(b => [
      String(val(b.label) ?? ''),
      !!b.primary,
      !!b.danger,
      String(val(b.busyLabel || '') ?? ''),
      String(val(b.title || '') ?? '')
    ]));
    if (sig === entry.lastBtnsSig) return;
    entry.lastBtnsSig = sig;
    const nextEls = [];
    for (const b of btns) {
      const elBtn = btn(val(b.label), null, b.primary ? 'primary' : b.danger ? 'danger' : '', val(b.title || '') || '');
      elBtn.onclick = guardBtn(elBtn, b.run, val(b.busyLabel || ''));
      nextEls.push(elBtn);
    }
    entry.btnsEl.replaceChildren(...nextEls);
  }

  function syncSelectOptions(s, it, entry) {
    const rawOpts = val(it.options) || [];
    const parsed = rawOpts.map(o => Array.isArray(o)
      ? [String(o[0]), String(o[1])]
      : (o && typeof o === 'object'
        ? [String(o.value), String(o.label ?? o.text ?? o.value)]
        : [String(o), String(o) + (it.suffix || '')]));
    const sig = JSON.stringify(parsed);
    if (sig === entry.lastOptsSig) return;
    entry.lastOptsSig = sig;
    const frag = document.createDocumentFragment();
    for (const [optVal, optLbl] of parsed) {
      frag.append(Object.assign(el('option', '', optLbl), { value: optVal }));
    }
    s.replaceChildren(frag);
  }

  function control(it, entry) {
    const ariaLbl = String(it.ariaLabel || it.label || it.title || '').trim();
    if (it.type === 'number') {
      const i = el('input'); i.type = 'number'; i.min = it.min; i.max = it.max; i.step = it.step || 1;
      const initVal = String(it.get() ?? '');
      i.value = initVal;
      entry.lastSyncedVal = initVal;
      if (ariaLbl) i.setAttribute('aria-label', ariaLbl);
      entry.inputEl = i;
      i.oninput = () => { entry.dirty = true; };
      i.onblur = () => { if (!entry.inFlight && String(i.value) === String(entry.lastSyncedVal ?? '')) entry.dirty = false; };
      i.onchange = async () => {
        const clamped = Math.max(it.min, Math.min(it.max, Number(i.value) || 0));
        i.value = String(clamped);
        entry.inFlight = true;
        try {
          await it.set(clamped);
          entry.dirty = false;
          entry.lastSyncedVal = String(clamped);
          toast('已保存');
        } catch (e) {
          toast('保存失败：' + (e?.message || e), true);
        } finally {
          entry.inFlight = false;
        }
      };
      const w = el('div', 'set-num'); w.append(i); if (it.unit) w.append(el('span', 'muted', it.unit)); return w;
    }
    if (it.type === 'text') {
      const i = el('input'); i.type = 'text';
      const initVal = String(it.get() ?? '');
      i.value = initVal;
      entry.lastSyncedVal = initVal;
      i.placeholder = it.placeholder || '';
      if (ariaLbl) i.setAttribute('aria-label', ariaLbl);
      entry.inputEl = i;
      i.oninput = () => { entry.dirty = true; };
      i.onblur = () => { if (!entry.inFlight && String(i.value) === String(entry.lastSyncedVal ?? '')) entry.dirty = false; };
      i.onchange = async () => {
        const trimmed = i.value.trim();
        entry.inFlight = true;
        try {
          await it.set(trimmed);
          entry.dirty = false;
          entry.lastSyncedVal = i.value;
          toast('已保存');
        } catch (e) {
          toast('保存失败：' + (e?.message || e), true);
        } finally {
          entry.inFlight = false;
        }
      };
      const w = el('div', 'set-num set-text' + (it.wide ? ' wide' : '')); if (it.prefix) w.append(el('span', 'muted', it.prefix)); w.append(i); return w;
    }
    if (it.type === 'switch') {
      const lab = el('label', 'switch'), i = el('input'); i.type = 'checkbox'; i.checked = !!it.get();
      if (ariaLbl) i.setAttribute('aria-label', ariaLbl);
      entry.inputEl = i;
      i.onchange = async () => {
        const nextChecked = !!i.checked;
        const prevChecked = !nextChecked;
        entry.inFlight = true;
        try {
          await it.set(nextChecked);
          patchItem(entry);
          toast('已保存');
        } catch (e) {
          i.checked = prevChecked;
          patchItem(entry);
          toast('保存失败：' + (e?.message || e), true);
        } finally {
          entry.inFlight = false;
        }
      };
      lab.append(i, el('span', 'knob')); return lab;
    }
    if (it.type === 'select') {
      const s = el('select', 'set-sel');
      if (ariaLbl) s.setAttribute('aria-label', ariaLbl);
      entry.selEl = s;
      syncSelectOptions(s, it, entry);
      const initVal = String(it.get() ?? '');
      s.value = initVal;
      entry.lastSyncedVal = initVal;
      s.onchange = async () => {
        const prevVal = String(entry.lastSyncedVal ?? '');
        entry.inFlight = true;
        try {
          await it.set(Number(s.value));
          entry.dirty = false;
          entry.lastSyncedVal = s.value;
          toast('已保存');
        } catch (e) {
          s.value = prevVal;
          toast('保存失败：' + (e?.message || e), true);
        } finally {
          entry.inFlight = false;
        }
      };
      return s;
    }
    if (it.type === 'action') {
      if (it.buttons) {
        const box = el('div', 'set-btn-group');
        entry.btnsEl = box;
        syncActionButtons(entry, it);
        return box;
      }
      const singleBtn = btn(val(it.button), null, it.primary ? 'primary' : it.danger ? 'danger' : '');
      singleBtn.onclick = guardBtn(singleBtn, it.run, val(it.busyLabel || ''));
      entry.singleBtn = singleBtn;
      return singleBtn;
    }
    if (it.type === 'theme') {
      const T = window.BAMTheme, box = el('div', 'theme-pick');
      const SW = { default: ['#f4f6f9', '#ffffff', '#1f6feb'], studio: ['#1a1a1a', '#232323', '#4a8fe7'], deep: ['#161c27', '#1d2533', '#3fb5a5'], eye: ['#ebe3cd', '#f6f0e0', '#3d7a5a'] };
      entry.themeBtns = new Map();
      const cur = T ? T.get() : '';
      for (const [v, l] of T ? T.LIST : []) {
        const c = SW[v] || SW.default, sw = el('span', 'theme-sw');
        sw.style.background = c[0]; const card = el('i'); card.style.background = c[1]; const dot = el('b'); dot.style.background = c[2]; sw.append(card, dot);
        const b = btn('', () => {
          T.set(v);
          for (const [tv, tb] of entry.themeBtns) tb.classList.toggle('on', tv === v);
        }, 'theme-opt' + (cur === v ? ' on' : ''), l);
        b.append(sw, el('span', '', l));
        entry.themeBtns.set(v, b);
        box.append(b);
      }
      return box;
    }
    if (it.type === 'choice') {
      const box = el('div', 'chips');
      entry.choiceBtns = new Map();
      const cur = it.get();
      for (const [v, l] of it.choices) {
        const b = btn(l, async () => {
          if (entry.inFlight) return;
          const prevVal = it.get();
          if (prevVal === v) return;
          entry.inFlight = true;
          for (const [cv, cb] of entry.choiceBtns) cb.classList.toggle('on', cv === v);
          try {
            await it.set(v);
            patchItem(entry);
            toast('已保存');
          } catch (e) {
            for (const [cv, cb] of entry.choiceBtns) cb.classList.toggle('on', cv === prevVal);
            patchItem(entry);
            toast(e?.message || String(e), true);
          } finally {
            entry.inFlight = false;
          }
        }, cur === v ? 'on' : '');
        entry.choiceBtns.set(v, b);
        box.append(b);
      }
      return box;
    }
    const valSpan = el('span', 'set-val', String(val(it.value) ?? ''));
    entry.valEl = valSpan;
    return valSpan;
  }
  function row(sec, it) {
    const r = el('div', 'set-row'), left = el('div', 'set-lbl');
    left.append(el('div', '', it.label));
    const entry = {
      secId: sec.id,
      it,
      row: r,
      ctrl: null,
      noteEl: null,
      valEl: null,
      btnsEl: null,
      singleBtn: null,
      inputEl: null,
      selEl: null,
      choiceBtns: null,
      themeBtns: null,
      dirty: false,
      inFlight: false,
      lastBtnsSig: '',
      lastOptsSig: '',
      lastSyncedVal: undefined
    };
    if (it.note) {
      entry.noteEl = el('div', 'muted small', String(val(it.note) ?? ''));
      left.append(entry.noteEl);
    }
    if (it.type === 'action' && it.value !== undefined) {
      entry.valEl = el('div', 'muted small', String(val(it.value) ?? ''));
      left.append(entry.valEl);
    }
    if (it.adminTrigger) {
      r.addEventListener('click', e => {
        if (!e.altKey) return;
        const now = Date.now();
        adminVerAltClicks = (now - adminVerLastClickAt < 1800) ? (adminVerAltClicks + 1) : 1;
        adminVerLastClickAt = now;
        if (adminVerAltClicks >= 3) {
          adminVerAltClicks = 0;
          adminPublishUnlocked = !adminPublishUnlocked;
          try { sessionStorage.setItem('bam_admin_publish', adminPublishUnlocked ? '1' : '0'); } catch (_) {}
          toast(adminPublishUnlocked ? '🔧 已开启管理员发布入口' : '已隐藏管理员发布入口');
          patchSettingsDom();
        }
      });
    }
    entry.ctrl = control(it, entry);
    r.append(left, entry.ctrl);
    itemRefs.set(itemKeyOf(sec, it), entry);
    return r;
  }
  function patchItem(entry) {
    if (!entry) return;
    const it = entry.it;
    try {
      entry.row.hidden = !!(it.show && !it.show());
      if (entry.noteEl) {
        const nextNote = String(val(it.note) ?? '');
        if (entry.noteEl.textContent !== nextNote) entry.noteEl.textContent = nextNote;
      }
      if (it.type === 'action') {
        if (entry.valEl) {
          const nextVal = String(val(it.value) ?? '');
          if (entry.valEl.textContent !== nextVal) entry.valEl.textContent = nextVal;
        }
        if (entry.btnsEl) syncActionButtons(entry, it);
        else if (entry.singleBtn) {
          const nextLbl = String(val(it.button) ?? '');
          if (entry.singleBtn.textContent !== nextLbl) entry.singleBtn.textContent = nextLbl;
        }
      } else if (it.type === 'info') {
        if (entry.valEl) {
          const nextVal = String(val(it.value) ?? '');
          if (entry.valEl.textContent !== nextVal) entry.valEl.textContent = nextVal;
        }
      } else if (it.type === 'number' || it.type === 'text') {
        const i = entry.inputEl;
        if (i && document.activeElement !== i && !entry.dirty && !entry.inFlight) {
          const nextVal = String(it.get() ?? '');
          entry.lastSyncedVal = nextVal;
          if (i.value !== nextVal) i.value = nextVal;
        }
      } else if (it.type === 'switch') {
        const i = entry.inputEl;
        if (i && document.activeElement !== i && !entry.inFlight) {
          const nextChecked = !!it.get();
          if (i.checked !== nextChecked) i.checked = nextChecked;
        }
      } else if (it.type === 'select') {
        const s = entry.selEl;
        if (s && document.activeElement !== s && !entry.dirty && !entry.inFlight) {
          syncSelectOptions(s, it, entry);
          const nextVal = String(it.get() ?? '');
          entry.lastSyncedVal = nextVal;
          if (s.value !== nextVal) s.value = nextVal;
        }
      } else if (it.type === 'choice') {
        if (entry.choiceBtns && !entry.inFlight) {
          const cur = it.get();
          for (const [v, b] of entry.choiceBtns) b.classList.toggle('on', cur === v);
        }
      } else if (it.type === 'theme') {
        if (entry.themeBtns && window.BAMTheme) {
          const cur = window.BAMTheme.get();
          for (const [v, b] of entry.themeBtns) b.classList.toggle('on', cur === v);
        }
      }
    } catch (e) {
      console.warn('[设置] ' + it.label, e);
    }
  }
  function patchItemByKey(key) {
    const entry = itemRefs.get(key);
    if (entry) patchItem(entry);
  }
  function buildSettingsOnce(curBody) {
    if (!curBody) return;
    itemRefs.clear();
    secRefs.clear();
    const frag = document.createDocumentFragment();
    for (const sec of SECTIONS) {
      const card = el('section', 'card set-sec'); card.id = 'set-' + sec.id;
      card.hidden = !!(sec.show && !sec.show());
      card.append(el('h2', '', sec.title));
      for (const it of sec.items) {
        try {
          const r = row(sec, it);
          if (it.show && !it.show()) r.hidden = true;
          card.append(r);
        } catch (e) { console.warn('[设置] ' + it.label, e); } // 一项出错不连累整页
      }
      let det = null;
      if (Array.isArray(sec.more) && sec.more.length) {
        det = el('details', 'set-more');
        det.dataset.sec = sec.id;
        det.append(el('summary', '', sec.moreLabel || '高级选项'));
        const moreBody = el('div', 'set-more-body');
        for (const it of sec.more) {
          try {
            const r = row(sec, it);
            if (it.show && !it.show()) r.hidden = true;
            moreBody.append(r);
          } catch (e) { console.warn('[设置] ' + it.label, e); }
        }
        if (moreBody.childElementCount) {
          det.append(moreBody);
          card.append(det);
        }
      }
      secRefs.set(sec.id, { card, det, sec });
      frag.append(card);
    }
    curBody.replaceChildren(frag);
  }
  function patchSettingsDom() {
    for (const { card, sec } of secRefs.values()) {
      try { card.hidden = !!(sec.show && !sec.show()); } catch (_) {}
    }
    for (const entry of itemRefs.values()) patchItem(entry);
  }
  const museStateSig = m => JSON.stringify([
    !!m?.connected, !!m?.deploying, m?.deployStatus || '', m?.lastError || '',
    m?.workerUrl || '', m?.apiKeyPreview || '', m?.defaultDeliveryMode || '',
    m?.autoUpdate !== false, m?.instanceMode || '',
    m?.softwareUpdate?.hasUpdate || false, m?.softwareUpdate?.applying || false,
    m?.softwareUpdate?.pendingIdleApply || false, m?.softwareUpdate?.latest?.version || ''
  ]);
  lastMuseSig = museStateSig(museCfg);
  // 读设置用到的后台数据：每一样最多等 1.5 秒，后台忙或没回应也照样把设置页画出来（以前会一直空白）
  const soon = (p, ms = 1500) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Error('timeout')), ms))]);
  let settingsRenderJob = null, settingsRenderAgain = false, settingsRenderRefreshDir = false;
  Tk.renderSettings = (opts = {}) => {
    const body = document.getElementById('set-body');
    if (body && (!body.childElementCount || !secRefs.size)) {
      buildSettingsOnce(body);
    }
    if (opts?.refreshSaveDir) settingsRenderRefreshDir = true;
    settingsRenderAgain = true;
    if (settingsRenderJob) return settingsRenderJob;
    settingsRenderJob = (async () => {
      do {
        settingsRenderAgain = false;
        const needSaveDir = !saveDirLoaded || settingsRenderRefreshDir || (!opts?.fromPoll && (Date.now() - saveDirAt > 5000));
        settingsRenderRefreshDir = false;
        const curBody = document.getElementById('set-body');
        if (curBody && (!curBody.childElementCount || !secRefs.size)) {
          buildSettingsOnce(curBody);
        }
        const [s1, s3, s4, s6, s7, s8, s9, s10] = await Promise.allSettled([
          soon(Tk.engine('snapshot', { skipRecycled: true, slimSidebar: true })),
          soon(topFilter()),
          soon(aiCall('state', { cachedOnly: true })),
          soon(museCall('state')),
          soon(ltCall('getConfig')),
          soon(gptCall('getSettings')),
          soon(loadSettingFlags()),
          soon(yPermCall('get')),
          needSaveDir ? soon(readSaveDir(), 800) : Promise.resolve(saveDir)
        ]);
        if (s1.status === 'fulfilled' && s1.value) snap = s1.value;
        topOn = s3.status === 'fulfilled' ? s3.value : true;
        if (s4.status === 'fulfilled' && s4.value) aiInfo = s4.value;
        if (s6.status === 'fulfilled' && s6.value) museCfg = s6.value;
        const nextLtCfg = s7.status === 'fulfilled' ? (s7.value?.config || s7.value) : null;
        if (nextLtCfg && typeof nextLtCfg === 'object') ltCfg = nextLtCfg;
        if (s8.status === 'fulfilled' && s8.value?.settings) gptCfg = s8.value.settings;
        const flagRes = s9.status === 'fulfilled' && s9.value ? s9.value : {};
        if (s10.status === 'fulfilled' && s10.value?.policy) {
          yPermPolicy = s10.value.policy;
          yPermAuditCount = Number(s10.value.auditCount || 0);
        }
        autoSendToReviewOn = flagRes.bam_auto_send_to_review === true;
        credAutoCloseOn = flagRes.bam_sidebar_cred_auto_close !== false;
        syncMuseTrackers();
        if (curBody) patchSettingsDom();
      } while (settingsRenderAgain);
    })().finally(() => { settingsRenderJob = null; });
    return settingsRenderJob;
  };
  try {
    browser.runtime.onMessage.addListener((m, sender) => {
      if (sender && sender.tab) return;
      if (m?.event !== 'bam.muse.changed') return;
      const tab = document.getElementById('tab-settings');
      if (!tab || tab.hidden) return;
      if (document.querySelector('dialog[open], .mask, .ask-mask, .modal, .dlg')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      void (async () => {
        const latest = await museCall('state').catch(() => null);
        if (!latest) return;
        const nextSig = museStateSig(latest);
        if (nextSig === lastMuseSig) return;
        const prevConnected = wasConnected;
        lastMuseSig = nextSig;
        museCfg = latest;
        try {
          await Tk.renderSettings({ fromPoll: true });
          if (!prevConnected && museCfg.connected) toast('✅ 私人云已自动连通！');
          wasConnected = !!museCfg.connected;
        } catch (_) {}
      })();
    });
    let autoChecking = false;
    const pollTimer = setInterval(async () => {
      if (autoChecking) return;
      const tab = document.getElementById('tab-settings');
      if (!tab || tab.hidden) return;
      if (document.querySelector('dialog[open], .mask, .ask-mask, .modal, .dlg')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (!museCfg.deploying && !(museCfg.workerUrl && !museCfg.connected)) return;
      autoChecking = true;
      try {
        const fresh = await museCall('state').catch(() => null);
        if (!fresh) return;
        const recentlyDeployed = fresh.lastDeployedAt && (Date.now() - fresh.lastDeployedAt < 120000);
        if (!fresh.connected && !fresh.deploying && fresh.workerUrl && recentlyDeployed) {
          await museCall('test').catch(() => null);
        }
        const latest = await museCall('state').catch(() => fresh);
        if (latest.connected !== museCfg.connected || latest.deploying !== museCfg.deploying || latest.deployStatus !== museCfg.deployStatus || latest.lastError !== museCfg.lastError) {
          const turnedGreen = !wasConnected && !!latest.connected;
          wasConnected = !!latest.connected;
          await Tk.renderSettings({ fromPoll: true });
          if (turnedGreen) toast('✅ 私人云已自动连通！');
        }
      } finally {
        autoChecking = false;
      }
    }, 2500);
    if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
  } catch (_) {}
  async function checkCloudSoftwareUpdate() {
    try {
      const r = await museCall('checkSoftwareUpdate');
      museCfg = await museCall('state').catch(() => museCfg);
      syncMuseTrackers();
      patchSettingsDom();
      if (r.hasUpdate && r.latest) toast(`🟢 发现云端新版本 v${r.latest.version}，可点击「立即无感升级」`);
      else if (r.latest) toast(`当前已是最新版本（云端 v${r.latest.version}）`);
      else toast('云端暂未发布更新包');
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }
  async function applyCloudSoftwareUpdate() {
    try {
      const activeTasks = (Tk.data?.tasks || []).filter(t => ['queued', 'running', 'preparing', 'submitting', 'accepted', 'generating', 'downloading', 'resume'].includes(t.status)).length;
      let waitUntilIdle = false;
      if (activeTasks > 0) {
        const queueIdle = await Tk.ask(`当前有 ${activeTasks} 条生成任务正在运行或排队。\n\n建议选择「等空闲后自动升级」以免打断正在生成的视频（取消则放弃本次操作）。`, '等空闲后自动升级');
        if (!queueIdle) return;
        waitUntilIdle = true;
      }
      toast(waitUntilIdle ? '⏳ 已加入空闲等待队列，任务完成后将自动热升级…' : '正在下载更新包并校验 SHA-256，即将秒级无感热升级…');
      const r = await museCall('applySoftwareUpdate', { waitUntilIdle });
      museCfg = await museCall('state').catch(() => museCfg);
      syncMuseTrackers();
      patchSettingsDom();
      if (r?.skipped) {
        toast('当前已是最新版本，无需重复升级');
      } else {
        toast(`✅ 已无感升级至 v${r?.version || '最新版'}，正在热重载界面…`);
      }
    } catch (e) {
      museCfg = await museCall('state').catch(() => museCfg);
      syncMuseTrackers();
      patchSettingsDom();
      toast(e.message || String(e), true);
    }
  }
  async function downloadCloudSoftwareUpdate() {
    try {
      toast('正在从云端下载并校验 SHA-256…');
      const r = await museCall('downloadSoftwareUpdate');
      toast(`已校验并下载：${r.filename}（v${r.version}）`);
    } catch (e) {
      toast(e.message || String(e), true);
    }
  }
  async function publishCloudSoftwareUpdate() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.xpi,.exe,.zip';
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) return;
      const metaVals = await form('上传发布云端更新包', [
        { label: '本次发布的版本号', type: 'text', value: mf.version || '1.7.2', placeholder: '1.7.2' },
        { label: '更新说明（可选）', type: 'text', value: '', placeholder: '简要说明更新内容' }
      ], '校验并上传', {
        text: `已选文件：${file.name}`,
        check: x => (!x[0].trim() ? '请填写发布的版本号' : '')
      });
      if (!metaVals) return;
      const [ver, notes] = metaVals;
      try {
        toast('正在计算校验值并上传到云端…');
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        const step = 0x8000;
        for (let i = 0; i < bytes.length; i += step) {
          bin += String.fromCharCode(...bytes.subarray(i, i + step));
        }
        const dataBase64 = btoa(bin);
        const r = await museCall('publishSoftwareUpdate', {
          version: ver.trim(),
          filename: file.name,
          notes: (notes || '').trim(),
          dataBase64
        });
        museCfg = await museCall('state').catch(() => museCfg);
        syncMuseTrackers();
        patchSettingsDom();
        toast(`✅ 已发布 v${r.manifest?.version || ver.trim()} 到云端（${r.storageBackend || 'do-sqlite'}）`);
      } catch (e) {
        toast(e.message || String(e), true);
      }
    };
    inp.click();
  }
  async function openAdminFeedbackViewer() {
    let savedToken = '';
    try { savedToken = sessionStorage.getItem('bam_admin_feedback_token') || ''; } catch (_) {}
    if (!savedToken) {
      const vals = await form('收取云端用户反馈（管理员鉴权）', [
        { label: '管理员发布令牌', type: 'password', value: '', placeholder: '粘贴管理员发布令牌（仅当前标签页会话有效）' }
      ], '连接并收取', {
        text: '仅持专用云端发布口令的管理员可读取火狐云用户错误反馈（口令不会持久化写入磁盘）。',
        check: x => (!x[0].trim() ? '请填写管理员发布令牌' : '')
      });
      if (!vals) return;
      savedToken = vals[0].trim();
      try { sessionStorage.setItem('bam_admin_feedback_token', savedToken); } catch (_) {}
    }

    const mask = el('div', 'ask-mask');
    mask.dataset.modal = 'admin-feedback';
    const box = el('div', 'ask-box');
    box.style.maxWidth = '860px';
    box.style.maxHeight = '88dvh';
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.gap = '10px';
    box.style.overflow = 'hidden';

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

    const head = el('div', 'row wrap');
    head.style.flex = 'none';
    const title = el('h2', '', '📥 火狐云 · 用户错误反馈列表');
    title.style.margin = '0';
    const qInput = el('input');
    qInput.type = 'search';
    qInput.placeholder = '按单号/版本/备注搜索…';
    qInput.style.flex = '1 1 180px';
    qInput.style.margin = '0';
    const refreshBtn = btn('刷新', () => void loadList(), 'sm');
    const clearTokBtn = btn('更换 Token', () => {
      try { sessionStorage.removeItem('bam_admin_feedback_token'); } catch (_) {}
      close();
      void openAdminFeedbackViewer();
    }, 'sm ghost');
    const closeBtn = btn('关闭', close, 'sm');
    head.append(title, qInput, refreshBtn, clearTokBtn, closeBtn);

    const statusLine = el('div', 'small muted', '正在拉取云端反馈…');
    statusLine.style.flex = 'none';
    const listWrap = el('div');
    listWrap.style.flex = '1 1 auto';
    listWrap.style.minHeight = '160px';
    listWrap.style.overflowY = 'auto';
    listWrap.style.display = 'flex';
    listWrap.style.flexDirection = 'column';
    listWrap.style.gap = '8px';

    const detailPre = el('pre', 'mono small');
    detailPre.hidden = true;
    detailPre.style.maxHeight = '34dvh';
    detailPre.style.overflow = 'auto';
    detailPre.style.padding = '10px';
    detailPre.style.borderRadius = '8px';
    detailPre.style.background = 'var(--field)';
    detailPre.style.border = '1px solid var(--line2)';
    detailPre.style.margin = '0';
    detailPre.style.whiteSpace = 'pre-wrap';
    detailPre.style.wordBreak = 'break-word';

    async function loadList() {
      statusLine.textContent = '正在拉取云端反馈…';
      try {
        const res = await Tk.call('fetchAdminFeedback', {
          token: savedToken,
          limit: 30,
          q: qInput.value.trim()
        });
        const items = Array.isArray(res?.items) ? res.items : [];
        statusLine.textContent = `共拉取 ${items.length} 条反馈（按最新倒序，14 天自动过期）`;
        const frag = document.createDocumentFragment();
        if (!items.length) {
          frag.append(el('div', 'muted', '暂无匹配的用户错误反馈'));
        }
        for (const it of items) {
          const card = el('div', 'card');
          card.style.margin = '0';
          card.style.padding = '10px 12px';
          const top = el('div', 'row wrap');
          const idEl = el('strong', 'mono', '#' + (it.id || ''));
          const verTag = el('span', 'btag', `v${it.version || '?'} · ${it.os || '?'}`);
          const errTag = el('span', 'btag', `错误 ${Number(it.errorCount || 0)}`);
          const catTag = it.topCategory ? el('span', 'btag plat', it.topCategory) : null;
          const timeEl = el('span', 'muted small', it.createdAt ? new Date(it.createdAt).toLocaleString() : '');
          timeEl.style.margin = '0 0 0 auto';
          const viewBtn = btn('查看详情', async () => {
            viewBtn.disabled = true;
            try {
              const full = await Tk.call('fetchAdminFeedback', { token: savedToken, id: it.id });
              detailPre.hidden = false;
              detailPre.textContent = JSON.stringify(full?.item || full, null, 2);
            } catch (err) {
              toast(err?.message || String(err), true);
            } finally {
              if (viewBtn.isConnected) viewBtn.disabled = false;
            }
          }, 'sm');
          const delBtn = btn('删除', async () => {
            if (!await Tk.ask(`确认删除云端反馈 #${it.id}？`, '删除', true)) return;
            try {
              await Tk.call('fetchAdminFeedback', { token: savedToken, deleteId: it.id });
              toast(`已删除 #${it.id}`);
              void loadList();
            } catch (err) {
              toast(err?.message || String(err), true);
            }
          }, 'sm danger');
          top.append(idEl, verTag, errTag);
          if (catTag) top.append(catTag);
          top.append(timeEl, viewBtn, delBtn);
          card.append(top);
          if (it.note) {
            const noteEl = el('div', 'small', `用户备注：${it.note}`);
            noteEl.style.margin = '6px 0 0';
            card.append(noteEl);
          }
          frag.append(card);
        }
        listWrap.replaceChildren(frag);
      } catch (e) {
        statusLine.textContent = '拉取失败：' + (e?.message || e);
        toast(e?.message || String(e), true);
      }
    }

    qInput.onchange = () => void loadList();
    box.append(head, statusLine, listWrap, detailPre);
    mask.append(box);
    mask.addEventListener('click', ev => { if (ev.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask);
    void loadList();
  }
  Tk.settingsSections = SECTIONS; // for tests
})();
