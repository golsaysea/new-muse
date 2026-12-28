'use strict';
const engine=BAMEngine.createEngine(browser);
engine.connect();
const flowDiagnose=BAMFlowDiagnose.createFlowDiagnose(browser);
flowDiagnose.connect();
const flowRunner=BAMFlowRunner.createFlowRunner(browser);
flowRunner.connect();
let cloudDeliverRef=null,museBridgeRef=null;
const cloudDeliverProxy=(t,url,extra)=>cloudDeliverRef?cloudDeliverRef(t,url,extra):Promise.resolve(null);
const getDefaultDeliveryModeProxy=()=>{try{const mb=(museBridgeRef&&typeof museBridgeRef.getDefaultDeliveryMode==='function')?museBridgeRef.getDefaultDeliveryMode():'';if(mb==='both')return 'both';if(gdriveRef&&typeof gdriveRef.isConfigured==='function'&&gdriveRef.isConfigured())return 'both';if(mb&&(!museBridgeRef?.isConfigured||museBridgeRef.isConfigured()))return mb;return '';}catch(_){return '';}};
const flowTasks=BAMFlowTasks.createFlowTasks(browser,flowRunner,{cloudDeliver:cloudDeliverProxy,getDefaultDeliveryMode:getDefaultDeliveryModeProxy});
flowTasks.connect();
const flowPaidTasks=globalThis.BAMFlowPaidTasks?globalThis.BAMFlowPaidTasks.createFlowPaidTasks(browser,flowRunner,{
  DB:globalThis.BAMFlowDB,
  engine,
  flowTasks,
  flowLogin:globalThis.BAMFlowLogin,
  cloudDeliver:cloudDeliverProxy,
  getDefaultDeliveryMode:getDefaultDeliveryModeProxy,
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'flow-paid-task',platform:'flow_paid'});}catch(_){}}
}):null;
if(flowPaidTasks){if(flowPaidTasks.connect)flowPaidTasks.connect();else flowPaidTasks.load().catch(()=>{});}
const vidsTasks=globalThis.BAMVidsTasks?globalThis.BAMVidsTasks.createVidsTasks({
  api:browser,
  db:globalThis.BAMFlowDB,
  engine,
  flowTasks,
  flowLogin:globalThis.BAMFlowLogin,
  cloudDeliver:cloudDeliverProxy,
  getDefaultDeliveryMode:getDefaultDeliveryModeProxy,
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'vids-task',platform:'vids'});}catch(_){}}
}):null;
if(vidsTasks)vidsTasks.load().catch(()=>{});
if (flowTasks?.sharedPool?.registerWake) {
  flowTasks.sharedPool.registerWake(() => { try { vidsTasks?.pump?.()?.catch?.(() => {}); } catch (_) {} });
}
const nbRunner=globalThis.BAMNanoBananaRunner?globalThis.BAMNanoBananaRunner.createNanoBananaRunner(browser):null;
if(nbRunner)nbRunner.connect();
const nbTasks=globalThis.BAMNanoBananaTasks&&nbRunner?globalThis.BAMNanoBananaTasks.createNanoBananaTasks(browser,nbRunner,flowTasks.sharedPool,{db:globalThis.BAMFlowDB,cloudDeliver:cloudDeliverProxy,getDefaultDeliveryMode:getDefaultDeliveryModeProxy}):null;
if(nbTasks)nbTasks.connect();
const gptRunner=globalThis.BAMGptRunner?globalThis.BAMGptRunner.createGptRunner(browser):null;
if(gptRunner)gptRunner.connect?.();
const gptTasks=globalThis.BAMGptTasks&&gptRunner?globalThis.BAMGptTasks.createGptTasks(browser,gptRunner,flowTasks.sharedPool,{db:globalThis.BAMFlowDB,cloudDeliver:cloudDeliverProxy,getDefaultDeliveryMode:getDefaultDeliveryModeProxy}):null;
if(gptTasks)gptTasks.connect();
let runningHubRef=null,geminiRef=null,elevenLabsRef=null,dolaTasksRef=null,gdriveRef=null;
const keepassVault=globalThis.BAMKeePassVault?globalThis.BAMKeePassVault.createKeePassVault(browser,{
  db:globalThis.BAMFlowDB,
  engine,
  getFlowTasks:()=>flowTasks,
  getGemini:()=>geminiRef,
  getElevenLabs:()=>elevenLabsRef,
  getMuseBridge:()=>museBridgeRef,
  getGDrive:()=>gdriveRef,
  getDolaTasks:()=>dolaTasksRef,
  getRunningHub:()=>runningHubRef
}):null;
globalThis.__bamKeePassVaultInstance=keepassVault;
const runningHub=BAMRunningHub.createRunningHub(browser,flowTasks);
runningHubRef=runningHub;
const RH_ON=globalThis.BAM_FEATURES?.runninghub!==false; // RunningHub 暂时下线：不启动后台、不接受指令（代码保留）
const RH_ACCT_ON=RH_ON||globalThis.BAM_FEATURES?.runninghubAccounts===true; // 账号池：RunningHub 账号与自动登录
const DOLA_ON=globalThis.BAM_FEATURES?.dola!==false; // Dola 全方位下架
const HF_ON=globalThis.BAM_FEATURES?.higgsfield!==false; // Higgsfield 一键下架总开关
const DM_ON=globalThis.BAM_FEATURES?.dreamina!==false; // Dreamina 总开关
if(RH_ACCT_ON)runningHub.connect();
const gemini=BAMGemini.createGemini(browser);
geminiRef=gemini;
gemini.connect?.();
const elevenLabs=globalThis.BAMElevenLabs?globalThis.BAMElevenLabs.createElevenLabs(browser):null;
elevenLabsRef=elevenLabs;
elevenLabs?.connect?.();
const backup=BAMBackup.createBackup(browser,{engine,flowTasks,runningHub,gemini});
let dolaTasks=null;
const rhTasks=globalThis.BAMRhTasks.createTasks(browser, {
  accounts: () => runningHub.dispatch({op:'state'}), gemini,
  cloudDeliver: cloudDeliverProxy,
  getDefaultDeliveryMode: getDefaultDeliveryModeProxy,
  setPoints: (id, b) => runningHub.dispatch({op:'setPoints', id, points: b.points, wallet: b.wallet}),
  concurrency: () => flowTasks.concurrency(),
  flowActive: () => (flowTasks.activeCount ? flowTasks.activeCount() : 0) + (dolaTasks ? dolaTasks.activeCount() : 0),
  log: (lvl, msg) => { try { flowTasks.dispatch({op:'log', lvl, msg:'RunningHub 任务 | '+msg, where:'runninghub-task', platform:'runninghub'}); } catch (_) { /* log only */ } }
});
if(RH_ON)rhTasks.connect();
if(DOLA_ON&&globalThis.BAMDolaTasks){
  dolaTasks=globalThis.BAMDolaTasks.createDolaTasks({
    api: browser,
    db: globalThis.BAMFlowDB,
    engine,
    flowTasks,
    getRhActiveCount: () => (RH_ON && rhTasks.activeCount ? rhTasks.activeCount() : 0),
    cloudDeliver: cloudDeliverProxy,
    getDefaultDeliveryMode: getDefaultDeliveryModeProxy,
    log: (lvl, msg, extra) => { try { flowTasks.dispatch({op:'log', lvl, msg, where:'dola-task', platform:'system', ...(extra||{})}); } catch (_) {} }
  });
  dolaTasksRef=dolaTasks;
  dolaTasks.load().catch(()=>{});
}
// Colab · H3多参考：一个运行时按队列逐条生成，队列空了立刻删除运行时
const colabTasks=globalThis.BAMColabTasks.createColabTasks(browser,{
  gemini,
  cloudDeliver: cloudDeliverProxy,
  getDefaultDeliveryMode: getDefaultDeliveryModeProxy,
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'colab-task',platform:'colab'});}catch(_){/* log only */}}
});
colabTasks.connect();
const hfWeb=(HF_ON&&globalThis.BAMHiggsfieldWeb)?globalThis.BAMHiggsfieldWeb.createHiggsfieldWeb(browser,{
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'higgsfield-web',platform:'higgsfield'});}catch(_){/* log only */}}
}):null;
const hfTasks=(HF_ON&&globalThis.BAMHiggsfieldTasks)?globalThis.BAMHiggsfieldTasks.createHiggsfieldTasks(browser,{
  db: globalThis.BAMFlowDB,
  web: hfWeb,
  gemini,
  cloudDeliver: cloudDeliverProxy,
  getDefaultDeliveryMode: getDefaultDeliveryModeProxy,
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'higgsfield-task',platform:'higgsfield'});}catch(_){/* log only */}}
}):null;
if(hfTasks)hfTasks.connect?.();
const dmWeb=(DM_ON&&globalThis.BAMDreaminaWeb)?globalThis.BAMDreaminaWeb.createDreaminaWeb(browser,{
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'dreamina-web',platform:'dreamina'});}catch(_){/* log only */}}
}):null;
const dmTasks=(DM_ON&&globalThis.BAMDreaminaTasks)?globalThis.BAMDreaminaTasks.createDreaminaTasks(browser,{
  db: globalThis.BAMFlowDB,
  web: dmWeb,
  gemini,
  sharedPool: flowTasks.sharedPool,
  cloudDeliver: cloudDeliverProxy,
  getDefaultDeliveryMode: getDefaultDeliveryModeProxy,
  log:(lvl,msg)=>{try{flowTasks.dispatch({op:'log',lvl,msg,where:'dreamina-task',platform:'dreamina'});}catch(_){/* log only */}}
}):null;
if(dmTasks)dmTasks.connect?.();
if (globalThis.BAMFlowLogin?.installGoogleInterstitialSkipper) {
  globalThis.BAMFlowLogin.installGoogleInterstitialSkipper(
    browser,
    msg => { try { flowTasks.dispatch({ op: 'log', lvl: 'info', where: 'google-skip', platform: 'system', msg }); } catch (_) {} },
    async (id, reason, detail) => {
      // A verification wall reached from Gmail (continue=mail.google.com) says nothing about Flow / Dola / RunningHub: never disable accounts for it.
      if (/continue=https?:\/\/mail\.google\.com/i.test(String(detail || ''))) return false;
      let marked = false;
      try { const r = await flowTasks.dispatch({ op: 'markUnusable', id, value: true, note: reason, auto: true, url: detail }); if (r) marked = true; } catch (_) {}
      try { if (dolaTasks) await dolaTasks.markAccountUnusable(id, true, reason, { onlyExisting: true, auto: true }); } catch (_) {}
      try { if (RH_ACCT_ON) await runningHub.dispatch({ op: 'mark', id, value: true, note: reason, auto: true }); } catch (_) {}
      return marked;
    }
  );
}

let musesTasksRef = null;
let musesImageTasksRef = null;
let heygenTasksRef = null;
async function rawCombinedTasks() {
  const db = globalThis.BAMFlowDB;
  const [flow, flowPaid, vids, rh, dola, colab, nb, gpt, hf, dm, muses, musesImage, heygen] = await Promise.all([
    (db.allTasksView ? db.allTasksView() : db.allTasks()).catch(() => []),
    flowPaidTasks ? Promise.resolve().then(() => flowPaidTasks.listTasks()).catch(() => []) : Promise.resolve([]),
    vidsTasks ? Promise.resolve().then(() => vidsTasks.listTasks()).catch(() => []) : Promise.resolve([]),
    RH_ON ? (db.allRhTasksView ? db.allRhTasksView() : db.allRhTasks()).catch(() => []) : Promise.resolve([]),
    (DOLA_ON && dolaTasks) ? (dolaTasks.listTasks ? dolaTasks.listTasks() : (db.allDolaTasksView ? db.allDolaTasksView() : db.allDolaTasks())).then(ts => (ts || []).map(mapDolaTaskForUi)).catch(() => []) : Promise.resolve([]),
    (db.allColabTasksView ? db.allColabTasksView() : db.allColabTasks()).catch(() => []),
    (db.allNbTasksView ? db.allNbTasksView() : (db.allNbTasks ? db.allNbTasks() : Promise.resolve([]))).catch(() => []),
    (db.allGptTasksView ? db.allGptTasksView() : (db.allGptTasks ? db.allGptTasks() : Promise.resolve([]))).catch(() => []),
    (HF_ON && db.allHiggsfieldTasksView) ? db.allHiggsfieldTasksView().catch(() => []) : ((HF_ON && db.allHiggsfieldTasks) ? db.allHiggsfieldTasks().catch(() => []) : Promise.resolve([])),
    (DM_ON && db.allDreaminaTasksView) ? db.allDreaminaTasksView().catch(() => []) : ((DM_ON && db.allDreaminaTasks) ? db.allDreaminaTasks().catch(() => []) : Promise.resolve([])),
    musesTasksRef ? musesTasksRef.getState({ tasksOnly: true }).then(s => s?.tasks || []).catch(() => []) : Promise.resolve([]),
    musesImageTasksRef ? musesImageTasksRef.getState().then(s => s?.tasks || []).catch(() => []) : Promise.resolve([]),
    heygenTasksRef ? heygenTasksRef.getState().then(s => s?.tasks || []).catch(() => []) : Promise.resolve([])
  ]);
  return [...flow, ...flowPaid, ...vids, ...rh, ...dola, ...colab, ...nb, ...gpt, ...hf, ...dm, ...muses, ...musesImage, ...heygen];
}

let aiControlRef = null;
let longTasksRef = null;

function hasUnsavedCreateDraft() {
  try {
    const views = browser.extension?.getViews?.({ type: 'tab' }) || [];
    for (const v of views) {
      try {
        if (typeof v?.Tk?.hasUnsavedDraft === 'function' && v.Tk.hasUnsavedDraft()) return true;
      } catch (_) {}
    }
  } catch (_) {}
  return false;
}

const museBridge = globalThis.BAMMuseBridge ? globalThis.BAMMuseBridge.createMuseBridge(browser, {
  db: globalThis.BAMFlowDB,
  getRouteHandler: () => (aiControlRef ? aiControlRef.routeRequest : null),
  isDriveConfigured: () => !!(gdriveRef && typeof gdriveRef.isConfigured === 'function' && gdriveRef.isConfigured()),
  hasActiveTasks: () => !!(flowTasks.activeCount() > 0 || (flowPaidTasks && flowPaidTasks.activeCount ? flowPaidTasks.activeCount() > 0 : false) || (vidsTasks && vidsTasks.activeCount ? vidsTasks.activeCount() > 0 : false) || (nbTasks ? nbTasks.activeCount() > 0 : false) || (gptTasks ? gptTasks.activeCount() > 0 : false) || (rhTasks && rhTasks.activeCount() > 0) || (DOLA_ON && dolaTasks && dolaTasks.activeCount() > 0) || (HF_ON && hfTasks && hfTasks.activeCount ? hfTasks.activeCount() > 0 : false) || (DM_ON && dmTasks && dmTasks.activeCount ? dmTasks.activeCount() > 0 : false) || (musesTasksRef && musesTasksRef.activeCount ? musesTasksRef.activeCount() > 0 : false) || (musesImageTasksRef && musesImageTasksRef.activeCount ? musesImageTasksRef.activeCount() > 0 : false) || (heygenTasksRef && heygenTasksRef.activeCount ? heygenTasksRef.activeCount() > 0 : false)),
  isIdleForUpdate: async () => {
    const all = await rawCombinedTasks();
    if (all.some(t => ['queued', 'running', 'preparing', 'submitting', 'accepted', 'generating', 'downloading', 'resume'].includes(t.status))) {
      return false;
    }
    if (longTasksRef) {
      const ltState = await longTasksRef.dispatch({ op: 'state' }).catch(() => null);
      if ((ltState?.jobs || []).some(j => ['running', 'pending', 'waiting_healing'].includes(j.status))) return false;
    }
    if (keepassVault && typeof keepassVault.isUnlocked === 'function' && keepassVault.isUnlocked()) {
      return false;
    }
    if (globalThis.BAMVault && !globalThis.BAMVault.isLocked() && typeof globalThis.BAMVault.isPasswordMode === 'function' && globalThis.BAMVault.isPasswordMode()) {
      return false;
    }
    if (hasUnsavedCreateDraft()) {
      return false;
    }
    return true;
  },
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muse-bridge', platform: 'muses' }); } catch (_) {} }
}) : null;
museBridgeRef = museBridge;

let museTeamRef = null;
let museRealtimeBusRef = null;
const isAccountBusyInMcp = accountId => {
  try {
    if (museRealtimeBusRef && typeof museRealtimeBusRef.isAccountBusyInMcp === 'function') {
      return Boolean(museRealtimeBusRef.isAccountBusyInMcp(accountId));
    }
    if (museTeamRef && typeof museTeamRef.isAccountBusyInMcp === 'function') {
      return Boolean(museTeamRef.isAccountBusyInMcp(accountId));
    }
    const innerBus = museTeamRef?.realtimeBus || museTeamRef?.getRealtimeBus?.();
    if (innerBus && typeof innerBus.isAccountBusyInMcp === 'function') {
      return Boolean(innerBus.isAccountBusyInMcp(accountId));
    }
  } catch (_) {}
  return false;
};

const museWeb = globalThis.BAMMuseWeb ? globalThis.BAMMuseWeb.createMuseWeb(browser, {
  engine,
  ...(globalThis.BAMMuseRealtimeBus ? { isAccountBusyInMcp } : {}),
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muse-web', platform: 'muses' }); } catch (_) {} }
}) : null;
if (museWeb) {
  setTimeout(() => { museWeb.warmup(2).catch(() => {}); }, 2500);
}

const museKnock = globalThis.BAMMuseKnock ? globalThis.BAMMuseKnock.createMuseKnock(browser, {
  museWeb,
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muse-knock', platform: 'muses' }); } catch (_) {} }
}) : null;

const museTeam = globalThis.BAMMuseTeam ? globalThis.BAMMuseTeam.createMuseTeam(browser, {
  museWeb,
  museKnock,
  museBridge,
  getFlowTasks: () => rawCombinedTasks(),
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muse-team', platform: 'muses' }); } catch (_) {} }
}) : null;
museTeamRef = museTeam;
if (globalThis.BAMMuseRealtimeBus) {
  museRealtimeBusRef = museTeam?.realtimeBus
    || (typeof museTeam?.getRealtimeBus === 'function' ? museTeam.getRealtimeBus() : null)
    || null;
  if (!museRealtimeBusRef && museTeam && typeof museTeam.isAccountBusyInMcp === 'function') {
    museRealtimeBusRef = {
      isAccountBusyInMcp: accountId => Boolean(museTeam.isAccountBusyInMcp(accountId)),
      markMcpCallStart: (...args) => museTeam.markMcpCallStart?.(...args),
      markMcpCallEnd: (...args) => museTeam.markMcpCallEnd?.(...args),
      talkToAgent: (...args) => museTeam.talkToAgent?.(...args),
      onReceipt: (...args) => museTeam.onReceipt?.(...args)
    };
  }
  if (!museRealtimeBusRef && typeof globalThis.BAMMuseRealtimeBus.createRealtimeBus === 'function') {
    museRealtimeBusRef = globalThis.BAMMuseRealtimeBus.createRealtimeBus({
      museWeb,
      log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muse-realtime-bus', platform: 'muses' }); } catch (_) {} }
    });
  }
  if (museWeb && typeof museWeb.setIsAccountBusyInMcp === 'function') {
    museWeb.setIsAccountBusyInMcp(isAccountBusyInMcp);
  }
  if (museWeb && typeof museWeb.setRealtimeBus === 'function' && museRealtimeBusRef) {
    museWeb.setRealtimeBus(museRealtimeBusRef);
  }
}

const gdrive = globalThis.BAMGDrive ? globalThis.BAMGDrive.createGDrive(browser, {
  db: globalThis.BAMFlowDB,
  listAllTasks: rawCombinedTasks,
  getMuseBridge: () => museBridge,
  onAutoSendToReview: video => museTeam?.dispatch?.({ op: 'registerReviewVideo', video }),
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'gdrive', platform: 'gdrive' }); } catch (_) {} }
}) : null;
gdriveRef = gdrive;
if (gdrive) {
  cloudDeliverRef = (t, url, extra) => gdrive.deliverRemoteUrl(t, url, extra);
  gdrive.connect();
}
keepassVault?.wireRuntimeApiHooks?.();

const getDefaultDeliveryMode = () => {
  const mode = getDefaultDeliveryModeProxy();
  return mode || 'local';
};
const isDriveAutoUpload = () => { try { return !!gdriveRef?.isConfigured?.(); } catch (_) { return false; } };

const musesTasks = globalThis.BAMMusesTasks ? globalThis.BAMMusesTasks.createMusesTasks(browser, {
  museWeb,
  db: globalThis.BAMFlowDB,
  sharedPool: flowTasks.sharedPool,
  cloudDeliver: cloudDeliverProxy,
  globalBusy: () => flowTasks.sharedPool.globalBusyCount(),
  globalCap: () => (flowTasks.sharedPool.cap ? flowTasks.sharedPool.cap() : (flowTasks.sharedPool.getSettings().concurrency || 10)),
  getDefaultDeliveryMode,
  isDriveAutoUpload,
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muses-tasks', platform: 'muses' }); } catch (_) {} }
}) : null;
musesTasksRef = musesTasks;
if (musesTasks) musesTasks.connect?.();
globalThis.BAMMusesPump = () => { try { musesTasks?.pump?.(); } catch (_) {} };
if (flowTasks?.sharedPool?.registerWake) {
  flowTasks.sharedPool.registerWake(() => { try { musesTasks?.pump?.(); } catch (_) {} });
}

const musesImageTasks = globalThis.BAMMusesImageTasks?.createMusesImageTasks?.(browser, {
  museWeb,
  db: globalThis.BAMFlowDB,
  sharedPool: flowTasks.sharedPool,
  cloudDeliver: cloudDeliverProxy,
  globalBusy: () => flowTasks.sharedPool.globalBusyCount(),
  globalCap: () => flowTasks.sharedPool.cap(),
  getDefaultDeliveryMode,
  isDriveAutoUpload,
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'muses-image-tasks', platform: 'muses_image' }); } catch (_) {} }
}) || null;
musesImageTasksRef = musesImageTasks;
if (musesImageTasks) musesImageTasks.connect?.();
globalThis.BAMMusesImagePump = () => { try { musesImageTasks?.pump?.(); } catch (_) {} };
if (flowTasks?.sharedPool?.registerWake) {
  flowTasks.sharedPool.registerWake(() => { try { musesImageTasks?.pump?.(); } catch (_) {} });
}

const heygenWeb = globalThis.BAMHeyGenWeb?.createHeyGenWeb?.(browser, {
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'heygen-web', platform: 'heygen' }); } catch (_) {} }
}) || null;
const heygenTasks = globalThis.BAMHeyGenTasks?.createHeyGenTasks?.(browser, {
  heygenWeb,
  db: globalThis.BAMFlowDB,
  sharedPool: flowTasks.sharedPool,
  cloudDeliver: cloudDeliverProxy,
  globalBusy: () => flowTasks.sharedPool.globalBusyCount(),
  globalCap: () => flowTasks.sharedPool.cap(),
  getDefaultDeliveryMode,
  isDriveAutoUpload,
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'heygen-tasks', platform: 'heygen' }); } catch (_) {} }
}) || null;
heygenTasksRef = heygenTasks;
if (heygenTasks) heygenTasks.connect?.();
globalThis.BAMHeyGenPump = () => { try { heygenTasks?.pump?.(); } catch (_) {} };
if (flowTasks?.sharedPool?.registerWake) {
  flowTasks.sharedPool.registerWake(() => { try { heygenTasks?.pump?.(); } catch (_) {} });
}

function mapDolaTaskForUi(t) {
  return {
    ...t,
    file: t.filePath || t.file || '',
    lastLog: t.note || '',
    stage: t.note || '',
    account: t.accountId || '',
    segNo: t.segIndex || 1,
    startedAt: t.submitAttemptedAt || t.createdAt || 0,
    doneAt: t.completedAt || 0
  };
}

async function showDolaTab(accountId) {
  let cid = String(accountId || '').trim();
  if (cid.startsWith('dola_') && dolaTasks) {
    const st = await dolaTasks.getState().catch(() => null);
    const hit = (st?.tasks || []).find(x => x.id === cid);
    if (hit?.accountId) cid = hit.accountId;
  }
  if (!cid) throw Error('缺少账号容器 ID');
  const tabs = await browser.tabs.query({ cookieStoreId: cid });
  const existing =
    tabs.find(t => /^https:\/\/([a-z0-9-]+\.)?dola\.com\//i.test(t.url || '')) ||
    tabs.find(t => /^https:\/\/(accounts|gds|myaccount)\.google\.com\//i.test(t.url || ''));
  if (existing) {
    if (browser.tabs.show) await browser.tabs.show([existing.id]).catch(() => {});
    await browser.tabs.update(existing.id, { active: true });
    await browser.windows.update(existing.windowId, { focused: true }).catch(() => {});
    return existing.id;
  }
  const w = await browser.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  const t = await browser.tabs.create({ url: 'https://www.dola.com/chat/', cookieStoreId: cid, active: true, ...(w ? { windowId: w.id } : {}) });
  await browser.windows.update(t.windowId, { focused: true }).catch(() => {});
  return t.id;
}

async function dolaDispatch(msg) {
  if (!DOLA_ON || !dolaTasks) throw Error('Dola 已下架');
  const op = msg.op;
  if (op === 'state') return dolaTasks.getState();
  if (op === 'login' || op === 'acquire') return dolaTasks.loginAccounts(msg.ids || (msg.id ? [msg.id] : []));
  if (op === 'points') return dolaTasks.refreshAccountPoints(msg.ids || (msg.id ? [msg.id] : []));
  if (op === 'stop') return dolaTasks.stopLogin();
  if (op === 'mark') return dolaTasks.markAccountUnusable(msg.id, !!msg.value, msg.note, msg.opts);
  if (op === 'checkAccount') return dolaTasks.checkAccountHealth(msg.id);
  if (op === 'checkAccounts') return dolaTasks.checkAccounts(msg.ids || (msg.id ? [msg.id] : []));
  if (op === 'quota') return dolaTasks.getAccountQuota(msg.id);
  if (op === 'enableAccount') return dolaTasks.toggleAccount(msg.id, msg.enabled);
  if (op === 'enableAccounts') {
    for (const id of (msg.ids || [])) await dolaTasks.toggleAccount(id, msg.enabled);
    return { ok: true };
  }
  if (op === 'resolved') return dolaTasks.markAccountFixed(msg.id);
  if (op === 'openFix' || op === 'show' || op === 'open') return showDolaTab(msg.id);
  if (op === 'addAccount') return dolaTasks.addAccount(msg);
  if (op === 'deleteAccount') return dolaTasks.deleteAccount(msg.id);
  if (op === 'rest') return dolaTasks.handleRest(msg.method, msg.path, msg.body, msg.query);
  throw Error('未知的 Dola 操作：' + op);
}

let lastTaskMutationAt = Date.now();
let lastIdleGlobalScanAt = 0;
let tasksVersion = 1;
let hadActiveTasksForVersion = false;
const UNFINISHED_TASK_STATUSES = new Set(['queued', 'running', 'resume', 'downloading', 'preparing', 'submitting', 'accepted', 'generating', 'processing', 'unknown']);
const READ_ONLY_TASK_OPS = new Set(['state', 'summary', 'accountsState', 'tasksState', 'logs', 'runInfo', 'previewUrl', 'getState', 'getSettings', 'getAccounts', 'getConfig', 'buildDiagnosticReport', 'submitErrorFeedback', 'fetchAdminFeedback']);
function bumpTasksVersion() {
  tasksVersion += 1;
  lastTaskMutationAt = Date.now();
  try { scheduleAutoReviewPump?.(); } catch (_) {}
  try { scheduleGdriveScan?.(); } catch (_) {}
  try { scheduleDelayedStorageSlim?.(); } catch (_) {}
  return tasksVersion;
}
function slimUiTask(t) {
  if (!t || typeof t !== 'object') return t;
  const { log, submissionHistory, baselineMediaIds, payload, assets, audioAsset, ...rest } = t;
  if (Array.isArray(assets)) {
    rest.assets = assets
      .map(a => (a && typeof a === 'object' ? { slot: a.slot, imageId: a.imageId, id: a.id, name: a.name } : null))
      .filter(Boolean);
  }
  return rest;
}
function getColabActiveTaskCount() {
  if (typeof globalThis.BAMColabActiveCount === 'function') {
    return Math.max(0, Number(globalThis.BAMColabActiveCount()) || 0);
  }
  if (colabTasks && typeof colabTasks.activeCount === 'function') {
    return Math.max(0, Number(colabTasks.activeCount()) || 0);
  }
  return 0;
}
function getOtherPlatformsActiveCount() {
  return (flowPaidTasks?.activeCount?.() || 0)
    + (vidsTasks?.activeCount?.() || 0)
    + (RH_ON && rhTasks?.activeCount ? rhTasks.activeCount() : 0)
    + (DOLA_ON && dolaTasks?.activeCount ? dolaTasks.activeCount() : 0)
    + (nbTasks?.activeCount?.() || 0)
    + (gptTasks?.activeCount?.() || 0)
    + (HF_ON && hfTasks?.activeCount ? hfTasks.activeCount() : 0)
    + (DM_ON && dmTasks?.activeCount ? dmTasks.activeCount() : 0)
    + (musesTasks?.activeCount?.() || 0)
    + (musesImageTasks?.activeCount?.() || 0)
    + (heygenTasks?.activeCount?.() || 0)
    + getColabActiveTaskCount();
}
function getAccurateActiveTaskCount() {
  const sched = globalThis.BAMGlobalScheduler;
  const colabActive = getColabActiveTaskCount();
  if (sched && typeof sched.getActiveTaskCount === 'function') {
    const schedTasks = Math.max(0, Number(sched.getActiveTaskCount()) || 0);
    const diag = typeof sched.getDiagnostics === 'function' ? sched.getDiagnostics() : null;
    const colabByPlat = diag?.byPlatform?.colab;
    const schedColab = Number(typeof colabByPlat === 'object' ? (colabByPlat?.task ?? colabByPlat?.active ?? 0) : colabByPlat) || 0;
    const extraColab = Math.max(0, colabActive - schedColab);
    if (schedTasks > 0 || extraColab > 0) {
      return schedTasks + extraColab;
    }
  }
  const flowOwn = flowTasks.activeCount ? flowTasks.activeCount() : 0;
  return flowOwn + getOtherPlatformsActiveCount();
}
function buildContainersProjection(sharedContainers, sharedPrefs, runningStoreIds, { flowAccounts, gptAccounts, extraAccountLists, coordEmails: passedCoordEmails, schedDiag } = {}) {
  const M = globalThis.BAMModel;
  const platReg = globalThis.BAMPlatformRegistry;
  const sched = globalThis.BAMGlobalScheduler;
  const coordEmails = (passedCoordEmails && typeof passedCoordEmails === 'object')
    ? passedCoordEmails
    : (globalThis.BAMContainerCoordinator?.getAllKnownEmails?.() || {});
  const diag = schedDiag !== undefined ? schedDiag : (sched?.getDiagnostics?.() || null);
  const schedHasActiveLeases = diag
    ? Number(diag.activeLeaseCount || 0) > 0
    : Boolean(sched);
  const extraEmailById = new Map();
  for (const list of (extraAccountLists || [])) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item?.id && item?.email && !extraEmailById.has(item.id)) extraEmailById.set(item.id, item.email);
    }
  }
  const organized = M?.organize
    ? M.organize(sharedContainers || [], sharedPrefs || {})
    : { groups: [], items: [] };
  const sidebarGroups = (organized.groups || []).map(g => ({ id: g.id, name: g.name }));
  const groupNameById = new Map(sidebarGroups.map(g => [g.id, g.name]));
  const accountsMeta = sharedPrefs?.accounts || {};
  const allContainers = (organized.items || [])
    .filter(a => a && a.id && accountsMeta[a.id]?.recycled !== true)
    .map(a => {
      const id = a.id;
      const meta = accountsMeta[id] || {};
      const email = String(coordEmails[id] || meta.email || flowAccounts?.[id]?.email || gptAccounts?.[id]?.email || extraEmailById.get(id) || '').trim();
      const groupId = a.groupId || '_ungrouped';
      const groupName = groupNameById.get(groupId) || '未分组';
      const authType = (meta.authType === 'google' || meta.authType === 'third_party_email' || meta.authType === 'auto') ? meta.authType : 'auto';
      const resolvedAuth = platReg?.resolveAuthType
        ? platReg.resolveAuthType(id, { prefs: sharedPrefs, email, hasGoogleCookie: meta.hasGoogleCookie })
        : 'unknown';
      const effectiveAuthType = (resolvedAuth && resolvedAuth !== 'unknown')
        ? resolvedAuth
        : (authType === 'google' || authType === 'third_party_email'
          ? authType
          : (platReg?.inferAuthTypeFromEmail?.(email) || 'unknown'));
      let platforms;
      if (Array.isArray(meta.platforms)) {
        const seenP = new Set();
        platforms = meta.platforms
          .map(p => (platReg ? platReg.canonicalPlatform(p) : String(p || '').trim().toLowerCase()))
          .filter(p => p && !seenP.has(p) && seenP.add(p));
      } else if (platReg?.deriveLegacyPlatforms) {
        const rawGname = groupId === '_ungrouped' ? '' : groupName;
        platforms = platReg.deriveLegacyPlatforms(rawGname, a.name || a.label || '', effectiveAuthType);
      } else if (Array.isArray(flowAccounts?.[id]?.platforms)) {
        platforms = [...flowAccounts[id].platforms];
      } else {
        platforms = [];
      }
      const leaseKind = (schedHasActiveLeases && sched && typeof sched.getContainerLeaseKind === 'function')
        ? (sched.getContainerLeaseKind(id, email) || '')
        : '';
      const hasTaskBusyFn = Boolean(sched && typeof sched.isContainerBusyForTask === 'function');
      const schedBusy = schedHasActiveLeases
        ? (hasTaskBusyFn
          ? (typeof sched.getContainerLeaseKind === 'function'
            ? leaseKind === 'task'
            : Boolean(sched.isContainerBusyForTask(id, email)))
          : Boolean(sched && typeof sched.isContainerBusy === 'function' && sched.isContainerBusy(id, email)))
        : false;
      const busy = Boolean(
        schedBusy
        || (!hasTaskBusyFn && flowTasks.sharedPool?.isContainerBusy?.(id))
        || flowAccounts?.[id]?.busy
      );
      return {
        id,
        containerNo: M?.containerNoOf ? M.containerNoOf(id) : '',
        createdAt: Number(meta.createdAt) || 0,
        name: String(a.label || a.name || id),
        email,
        groupId,
        groupName,
        authType,
        effectiveAuthType,
        ...(typeof meta.hasGoogleCookie === 'boolean' ? { hasGoogleCookie: meta.hasGoogleCookie } : {}),
        ...(meta.detectedAuthType ? { detectedAuthType: meta.detectedAuthType } : {}),
        platforms,
        busy,
        leaseKind,
        running: runningStoreIds.has(id)
      };
    });
  return { allContainers, sidebarGroups };
}

function detectHostOsName() {
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Unknown';
}

function resolveFeedbackOrigin(customWorkerUrl = '') {
  const rawDefault = String(globalThis.BAMMcpBridge?.DEFAULT_UPDATE_FEED_URL || 'https://golsaysea.github.io/new-muse/releases/latest.json').trim();
  const raw = String(customWorkerUrl || '').trim() || rawDefault;
  const u = new URL(raw);
  if (u.protocol !== 'https:' && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(u.origin)) {
    throw Error('反馈地址必须使用 HTTPS');
  }
  return u.origin;
}

async function buildDiagnosticReportData(note = '') {
  const L = globalThis.BAMFlowLog;
  if (!L || typeof L.buildSanitizedDiagnosticReport !== 'function') {
    throw Error('诊断日志模块未就绪');
  }
  const [logRes, tasks, flowSt, flowPaidSt, vidsSt, gptAccts, colabSt, dmSt, musesSt, heygenSt, rhSt] = await Promise.all([
    flowTasks.dispatch({ op: 'logs' }).catch(() => ({ list: [] })),
    rawCombinedTasks().catch(() => []),
    flowTasks.dispatch({ op: 'state' }).catch(() => ({ accounts: {} })),
    flowPaidTasks ? flowPaidTasks.dispatch({ op: 'state' }).catch(() => ({ accounts: [] })) : Promise.resolve({ accounts: [] }),
    vidsTasks ? vidsTasks.getState().catch(() => ({ accounts: [] })) : Promise.resolve({ accounts: [] }),
    gptTasks ? gptTasks.dispatch({ op: 'getAccounts' }).catch(() => ({})) : Promise.resolve({}),
    colabTasks ? colabTasks.dispatch({ op: 'state' }).catch(() => ({ accounts: [] })) : Promise.resolve({ accounts: [] }),
    (DM_ON && dmTasks) ? dmTasks.dispatch({ op: 'state' }).catch(() => ({ accounts: [] })) : Promise.resolve({ accounts: [] }),
    musesTasks ? musesTasks.getState().catch(() => ({ accounts: [] })) : Promise.resolve({ accounts: [] }),
    heygenTasks ? heygenTasks.getState().catch(() => ({ accounts: [] })) : Promise.resolve({ accounts: [] }),
    (RH_ACCT_ON && runningHub) ? runningHub.dispatch({ op: 'state' }).catch(() => ({ accounts: {} })) : Promise.resolve({ accounts: {} })
  ]);
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  const ffVer = (ua.match(/Firefox\/([\d.]+)/) || [])[1] || '';
  const manifestVer = (() => { try { return browser.runtime.getManifest()?.version || ''; } catch (_) { return ''; } })();
  return L.buildSanitizedDiagnosticReport({
    appVersion: manifestVer,
    channel: globalThis.BAM_BUILD_CHANNEL || '',
    instanceMode: museBridge?.publicState?.()?.instanceMode || '',
    os: detectHostOsName(),
    firefox: ffVer,
    userAgent: ua,
    locale: typeof navigator !== 'undefined' ? String(navigator.language || '') : '',
    note: String(note || '').trim(),
    logs: Array.isArray(logRes?.list) ? logRes.list : [],
    tasks: Array.isArray(tasks) ? tasks : [],
    scheduler: globalThis.BAMGlobalScheduler?.getDiagnostics?.() || null,
    accountsByPlatform: {
      flow: flowSt?.accounts || {},
      flow_paid: flowPaidSt?.accounts || [],
      vids: vidsSt?.accounts || [],
      gpt: gptAccts || {},
      colab: colabSt?.accounts || [],
      dreamina: dmSt?.accounts || [],
      muses: musesSt?.accounts || [],
      heygen: heygenSt?.accounts || [],
      runninghub: rhSt?.accounts || {}
    }
  });
}

async function submitErrorFeedbackToCloud(msg = {}) {
  const report = await buildDiagnosticReportData(msg.note || '');
  const jsonStr = JSON.stringify(report);
  const sizeBytes = new TextEncoder().encode(jsonStr).byteLength;
  if (sizeBytes > 512 * 1024) {
    return { ok: false, status: 413, error: '诊断包超过 512 KB 上限', fallbackExport: true, report };
  }
  let targetOrigin = '';
  try {
    targetOrigin = resolveFeedbackOrigin(msg.workerUrl || '');
  } catch (e) {
    return { ok: false, status: 0, error: String(e?.message || e), fallbackExport: true, report };
  }
  try {
    const resp = await fetch(`${targetOrigin}/feedback/report`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: jsonStr,
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20000) : undefined
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data?.ok) {
      return {
        ok: true,
        uploaded: true,
        reportId: String(data.reportId || ''),
        receivedAt: Number(data.receivedAt || Date.now()),
        sizeBytes
      };
    }
    if (resp.status === 404 || resp.status === 405 || resp.status >= 500) {
      return {
        ok: false,
        fallbackExport: true,
        status: resp.status,
        error: data?.error || `HTTP ${resp.status}`,
        report
      };
    }
    return {
      ok: false,
      fallbackExport: false,
      status: resp.status,
      error: data?.error || `HTTP ${resp.status}`,
      report
    };
  } catch (err) {
    return {
      ok: false,
      fallbackExport: true,
      status: 0,
      error: String(err?.message || err || '网络不可达'),
      report
    };
  }
}

async function fetchAdminFeedbackFromCloud(msg = {}) {
  const token = String(msg.token || '').trim();
  if (!token) throw Error('需要管理员 RELEASE_PUBLISH_TOKEN');
  const targetOrigin = resolveFeedbackOrigin(msg.workerUrl || '');
  let endpoint = `${targetOrigin}/api/v1/admin/feedback`;
  let method = 'GET';
  if (msg.deleteId) {
    endpoint = `${targetOrigin}/api/v1/admin/feedback/${encodeURIComponent(String(msg.deleteId).trim())}`;
    method = 'DELETE';
  } else if (msg.id) {
    endpoint = `${targetOrigin}/api/v1/admin/feedback/${encodeURIComponent(String(msg.id).trim())}`;
  } else {
    const qs = new URLSearchParams();
    if (msg.limit != null) qs.set('limit', String(Math.max(1, Math.min(100, Number(msg.limit) || 20))));
    if (msg.platform) qs.set('platform', String(msg.platform).trim());
    if (msg.q) qs.set('q', String(msg.q).trim());
    const qsStr = qs.toString();
    if (qsStr) endpoint += `?${qsStr}`;
  }
  const resp = await fetch(endpoint, {
    method,
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json'
    },
    signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20000) : undefined
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data?.ok === false) {
    throw Error(data?.error || `HTTP ${resp.status}`);
  }
  return data;
}

async function taskDispatch(msg) {
  if (msg && msg.op && (typeof READ_ONLY_TASK_OPS === 'undefined' || !READ_ONLY_TASK_OPS.has(msg.op)) && typeof bumpTasksVersion === 'function') bumpTasksVersion();
  if (!RH_ON && String(msg.id || '').startsWith('rh-')) throw Error('RunningHub 已暂时下线');
  if (String(msg.id || '').startsWith('fp_')) {
    if (typeof flowPaidTasks === 'undefined' || !flowPaidTasks) throw Error('Flow 付费模块未初始化');
    return flowPaidTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('vids_')) {
    if (typeof vidsTasks === 'undefined' || !vidsTasks) throw Error('Google Vids 模块未初始化');
    return vidsTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('rh-')) return rhTasks.dispatch(msg);
  if (String(msg.id || '').startsWith('cb-')) return colabTasks.dispatch(msg);
  if (String(msg.id || '').startsWith('nb_')) {
    if (!nbTasks) throw Error('Nano Banana 模块未初始化');
    return nbTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('gpt_')) {
    if (!gptTasks) throw Error('ChatGPT 模块未初始化');
    return gptTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('hf_')) {
    if (typeof HF_ON === 'undefined' || !HF_ON || typeof hfTasks === 'undefined' || !hfTasks) throw Error('Higgsfield 已下架');
    return hfTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('dm_')) {
    if (typeof DM_ON === 'undefined' || !DM_ON || typeof dmTasks === 'undefined' || !dmTasks) throw Error('Dreamina 已下架');
    if (msg.op === 'show' || msg.op === 'open') {
      const t = await globalThis.BAMFlowDB?.getDreaminaTask?.(msg.id).catch(() => null);
      return dmTasks.dispatch({ ...msg, op: 'open', id: msg.account || t?.accountId || t?.account || msg.id });
    }
    return dmTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('muses_img_')) {
    if (typeof musesImageTasks === 'undefined' || !musesImageTasks) throw Error('Muse 生图模块未初始化');
    return musesImageTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('heygen_')) {
    if (typeof heygenTasks === 'undefined' || !heygenTasks) throw Error('HeyGen 模块未初始化');
    return heygenTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('muses_')) {
    if (typeof musesTasks === 'undefined' || !musesTasks) throw Error('Muses 模块未初始化');
    return musesTasks.dispatch(msg);
  }
  if (String(msg.id || '').startsWith('dola_')) {
    if (!DOLA_ON || !dolaTasks) throw Error('Dola 已下架');
    if (msg.op === 'retry' || msg.op === 'redownload') return dolaTasks.retryTask(msg.id, !!msg.force);
    if (msg.op === 'cancel') return dolaTasks.cancelTask(msg.id);
    if (msg.op === 'pause') return dolaTasks.pauseTask(msg.id);
    if (msg.op === 'unpause') return dolaTasks.unpauseTask(msg.id);
    if (msg.op === 'setPrompt') return dolaTasks.setTaskPrompt(msg.id, msg.prompt, !!msg.retry);
    if (msg.op === 'remove') return dolaTasks.removeTask(msg.id);
    if (msg.op === 'previewUrl') {
      const t = await globalThis.BAMFlowDB.getDolaTask(msg.id);
      return t?.videoUrl || '';
    }
    if (msg.op === 'show') {
      const t = await globalThis.BAMFlowDB.getDolaTask(msg.id);
      return showDolaTab(msg.account || t?.accountId || msg.id);
    }
    throw Error('未知的 Dola 任务操作：' + msg.op);
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && String(msg.productId || msg.batchId || '').startsWith('cb-')) {
    const pid = String(msg.productId || msg.batchId);
    const cb = await colabTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [] }));
    const list = (cb.tasks || []).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && t.status === 'failed');
    for (const t of list) await colabTasks.dispatch({ op: 'retry', id: t.id, force: !!msg.force }).catch(() => {});
    return { retried: list.length };
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && String(msg.productId || msg.batchId || '').startsWith('rh-')) {
    if (!RH_ON) throw Error('RunningHub 已暂时下线');
    const pid = String(msg.productId || msg.batchId);
    const rh = await rhTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [] }));
    const list = (rh.tasks || []).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && t.status === 'failed');
    for (const t of list) await rhTasks.dispatch({ op: 'retry', id: t.id, force: !!msg.force }).catch(() => {});
    return { retried: list.length };
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('nb_p_') || String(msg.productId || msg.batchId || '').startsWith('nb_b_'))) {
    if (!nbTasks) throw Error('Nano Banana 模块未初始化');
    return nbTasks.dispatch(msg);
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('gpt_p_') || String(msg.productId || msg.batchId || '').startsWith('gpt_b_'))) {
    if (!gptTasks) throw Error('ChatGPT 模块未初始化');
    return gptTasks.dispatch(msg);
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('hf_p_') || String(msg.productId || msg.batchId || '').startsWith('hf_b_') || String(msg.productId || msg.batchId || '').startsWith('hf_'))) {
    if (typeof HF_ON === 'undefined' || !HF_ON || typeof hfTasks === 'undefined' || !hfTasks) throw Error('Higgsfield 已下架');
    return hfTasks.dispatch(msg);
  }
  if ((msg.op === 'add' || msg.op === 'setRunning') && msg.platform === 'higgsfield') {
    if (typeof HF_ON === 'undefined' || !HF_ON || typeof hfTasks === 'undefined' || !hfTasks) throw Error('Higgsfield 已下架');
    return hfTasks.dispatch(msg);
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('dm_p_') || String(msg.productId || msg.batchId || '').startsWith('dm_b_') || String(msg.productId || msg.batchId || '').startsWith('dm_') || msg.platform === 'dreamina')) {
    if (typeof DM_ON === 'undefined' || !DM_ON || typeof dmTasks === 'undefined' || !dmTasks) throw Error('Dreamina 已下架');
    if (msg.op === 'retryBatch') return dmTasks.dispatch(msg);
    const pid = String(msg.productId || msg.batchId || '');
    const st = await dmTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [] }));
    const list = (st.tasks || []).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && ['failed', 'needs_review', 'unknown'].includes(t.status));
    for (const t of list) await dmTasks.dispatch({ op: 'retry', id: t.id, force: !!msg.force }).catch(() => {});
    return { retried: list.length };
  }
  if (msg.platform === 'dreamina' && ['add', 'setRunning', 'pause', 'unpause', 'retry', 'cancel', 'remove', 'setPrompt', 'open', 'show'].includes(msg.op)) {
    if (typeof DM_ON === 'undefined' || !DM_ON || typeof dmTasks === 'undefined' || !dmTasks) throw Error('Dreamina 已下架');
    if (msg.op === 'show' || msg.op === 'open') {
      const tid = String(msg.id || '');
      const t = tid.startsWith('dm_') ? await globalThis.BAMFlowDB?.getDreaminaTask?.(tid).catch(() => null) : null;
      return dmTasks.dispatch({ ...msg, op: 'open', id: msg.account || t?.accountId || t?.account || msg.id });
    }
    return dmTasks.dispatch(msg);
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('muses_img_') || msg.platform === 'muses_image' || msg.platform === 'muse_image')) {
    if (typeof musesImageTasks === 'undefined' || !musesImageTasks) throw Error('Muse 生图模块未初始化');
    const pid = String(msg.productId || msg.batchId || '');
    const st = await musesImageTasks.getState().catch(() => ({ tasks: [] }));
    const list = (st.tasks || []).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && ['failed', 'needs_review', 'unknown'].includes(t.status));
    for (const t of list) await musesImageTasks.dispatch({ op: 'retry', id: t.id, force: !!msg.force }).catch(() => {});
    return { retried: list.length };
  }
  if ((msg.platform === 'muses_image' || msg.platform === 'muse_image') && ['add', 'setRunning', 'retry', 'cancel', 'remove', 'delete', 'redo', 'redownload'].includes(msg.op)) {
    if (typeof musesImageTasks === 'undefined' || !musesImageTasks) throw Error('Muse 生图模块未初始化');
    return musesImageTasks.dispatch(msg);
  }
  if (msg.op === 'redo' && String(msg.of || '').startsWith('muses_img_')) {
    if (typeof musesImageTasks === 'undefined' || !musesImageTasks) throw Error('Muse 生图模块未初始化');
    return musesImageTasks.dispatch(msg);
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('heygen_') || msg.platform === 'heygen')) {
    if (typeof heygenTasks === 'undefined' || !heygenTasks) throw Error('HeyGen 模块未初始化');
    const pid = String(msg.productId || msg.batchId || '');
    const st = await heygenTasks.getState().catch(() => ({ tasks: [] }));
    const list = (st.tasks || []).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && ['failed', 'needs_review', 'unknown'].includes(t.status));
    for (const t of list) await heygenTasks.dispatch({ op: 'retry', id: t.id, force: !!msg.force }).catch(() => {});
    return { retried: list.length };
  }
  if (msg.platform === 'heygen' && ['add', 'setRunning', 'retry', 'cancel', 'remove', 'delete', 'redo', 'redownload', 'openAccount', 'closeAccount', 'check', 'checkAll', 'checkAccounts', 'enable', 'disable', 'enableAccount', 'enableAccounts', 'clearCooldown', 'resetQuota'].includes(msg.op)) {
    if (typeof heygenTasks === 'undefined' || !heygenTasks) throw Error('HeyGen 模块未初始化');
    if (msg.op === 'delete') return heygenTasks.dispatch({ ...msg, op: 'remove', id: msg.id });
    if (msg.op === 'redo') return heygenTasks.dispatch({ ...msg, id: msg.id || msg.of });
    return heygenTasks.dispatch(msg);
  }
  if (msg.op === 'redo' && String(msg.of || msg.id || '').startsWith('heygen_')) {
    if (typeof heygenTasks === 'undefined' || !heygenTasks) throw Error('HeyGen 模块未初始化');
    return heygenTasks.dispatch({ ...msg, id: msg.id || msg.of });
  }
  if ((msg.op === 'retryProduct' || msg.op === 'retryBatch') && (String(msg.productId || msg.batchId || '').startsWith('muses_') || msg.platform === 'muses' || msg.platform === 'muse')) {
    if (typeof musesTasks === 'undefined' || !musesTasks) throw Error('Muses 模块未初始化');
    const pid = String(msg.productId || msg.batchId || '');
    const st = await musesTasks.getState().catch(() => ({ tasks: [] }));
    const list = (st.tasks || []).filter(t => (t.productId === pid || t.batchId === pid || t.id === pid) && ['failed', 'needs_review', 'unknown'].includes(t.status));
    for (const t of list) await musesTasks.dispatch({ op: 'retry', id: t.id, force: !!msg.force }).catch(() => {});
    return { retried: list.length };
  }
  if ((msg.platform === 'muses' || msg.platform === 'muse') && ['add', 'setRunning', 'retry', 'remove', 'delete', 'redo', 'openAccount', 'closeAccount', 'checkAccounts', 'enableAccount', 'enableAccounts', 'clearCooldown'].includes(msg.op)) {
    if (typeof musesTasks === 'undefined' || !musesTasks) throw Error('Muses 模块未初始化');
    return musesTasks.dispatch(msg);
  }
  if (msg.op === 'redo' && String(msg.of || '').startsWith('muses_')) {
    if (typeof musesTasks === 'undefined' || !musesTasks) throw Error('Muses 模块未初始化');
    return musesTasks.dispatch(msg);
  }
  if ((msg.op === 'add' || msg.op === 'setRunning') && msg.platform === 'gpt') {
    if (!gptTasks) throw Error('ChatGPT 模块未初始化');
    return gptTasks.dispatch(msg);
  }
  if (msg.op === 'add' && msg.platform === 'nanobanana') {
    if (!nbTasks) throw Error('Nano Banana 模块未初始化');
    return nbTasks.dispatch(msg);
  }
  if (msg.op === 'add' && msg.platform === 'dola') {
    if (!DOLA_ON || !dolaTasks) throw Error('Dola 已下架');
    const now = Date.now();
    const batchId = `dola_b_${now}`;
    const items = [];
    const products = Array.isArray(msg.products) ? msg.products : [];
    products.forEach((p, pi) => {
      const pid = `dola_p_${now}_${pi}`;
      const pname = p.name || `任务${pi + 1}`;
      (p.segments || []).forEach((g, si) => {
        const refIds = Array.isArray(g.imageIds) && g.imageIds.length
          ? g.imageIds.filter(Boolean)
          : [g.imageId, g.endImageId].filter(Boolean);
        items.push({
          batchId,
          batchName: msg.batchName || 'Dola批次',
          productId: pid,
          productName: g.name || pname,
          segIndex: si + 1,
          prompt: g.prompt || '',
          model: g.model || msg.settings?.model || 'Seedance 2.0 Fast',
          duration: g.duration || msg.settings?.duration || '5秒',
          aspect: g.aspect || msg.settings?.aspect || '9:16',
          imageIds: refIds,
          imageName: g.imageName || (refIds.length ? `${refIds.length}张参考图` : '文生视频')
        });
      });
    });
    for (const r of (msg.redo || [])) {
      const orig = await globalThis.BAMFlowDB.getDolaTask(r.of).catch(() => null);
      const refIds = Array.isArray(r.imageIds) && r.imageIds.length
        ? r.imageIds.filter(Boolean)
        : [r.imageId, r.endImageId].filter(Boolean);
      items.push({
        batchId: orig?.batchId || batchId,
        batchName: orig?.batchName || msg.batchName || 'Dola批次',
        productId: orig?.productId || `dola_p_${now}`,
        productName: orig?.productName || r.productName || '重做任务',
        segIndex: orig?.segIndex || 1,
        version: (orig?.version || 1) + 1,
        prompt: r.prompt || orig?.prompt || '',
        model: r.model || orig?.model || msg.settings?.model || 'Seedance 2.0 Fast',
        duration: r.duration || orig?.duration || '5秒',
        aspect: r.aspect || orig?.aspect || '9:16',
        imageIds: refIds,
        imageName: r.imageName || orig?.imageName || (refIds.length ? `${refIds.length}张参考图` : '文生视频')
      });
    }
    const created = await dolaTasks.createTasks(items, { batchId, batchName: msg.batchName, model: msg.settings?.model, deliveryMode: msg.deliveryMode || '', remoteOwned: !!msg.remoteOwned });
    return { added: created.length, batchId, taskIds: created.map(t => t.id) };
  }
  if (msg.op === 'retryProduct' && String(msg.productId || '').startsWith('dola_')) {
    if (!DOLA_ON || !dolaTasks) throw Error('Dola 已下架');
    const st = await dolaTasks.getState();
    const list = st.tasks.filter(t => t.productId === msg.productId && ['failed', 'needs_review', 'unknown'].includes(t.status));
    for (const t of list) await dolaTasks.retryTask(t.id, !!msg.force);
    return { retried: list.length };
  }
  if (msg.op === 'retryBatch' && String(msg.batchId || '').startsWith('dola_')) {
    if (!DOLA_ON || !dolaTasks) throw Error('Dola 已下架');
    const st = await dolaTasks.getState();
    const list = st.tasks.filter(t => t.batchId === msg.batchId && ['failed', 'needs_review', 'unknown'].includes(t.status));
    for (const t of list) await dolaTasks.retryTask(t.id, !!msg.force);
    return { retried: list.length };
  }
  if (msg.op === 'runInfo') {
    const r = await flowTasks.dispatch(msg);
    return {
      ...(r && typeof r === 'object' ? r : {}),
      globalScheduler: globalThis.BAMGlobalScheduler?.getDiagnostics?.() || null
    };
  }
  if (msg.op === 'runStorageSlim') {
    return runStorageSlimMigration({ force: msg.force === true });
  }
  if (msg.op === 'buildDiagnosticReport') {
    const report = await buildDiagnosticReportData(msg.note || '');
    return { ok: true, report };
  }
  if (msg.op === 'submitErrorFeedback') {
    return submitErrorFeedbackToCloud(msg);
  }
  if (msg.op === 'fetchAdminFeedback') {
    return fetchAdminFeedbackFromCloud(msg);
  }
  if (msg.op === 'summary') {
    const flow = await flowTasks.dispatch({ op: 'state' });
    const flowUnfinished = (flow.tasks || []).filter(t => UNFINISHED_TASK_STATUSES.has(t.status)).length;
    const otherActive = getOtherPlatformsActiveCount();
    const unfinishedCount = flowUnfinished + otherActive;
    const running = Boolean(flow.settings?.running);
    return {
      settings: { ...(flow.settings || {}), running },
      availability: flow.availability || {},
      breaker: flow.breaker || null,
      concurrencyChoices: flow.concurrencyChoices || [2, 4, 6, 8, 10, 15],
      dailyCredits: flow.dailyCredits || 50,
      otherActive,
      activeCount: getAccurateActiveTaskCount(),
      unfinishedCount,
      softwareUpdate: museBridge ? (museBridge.publicState().softwareUpdate || null) : null,
      tasksVersion
    };
  }
  if (msg.op === 'accountsState') {
    const [sharedContainers, prefsStored, allTabs] = await Promise.all([
      browser.contextualIdentities.query({}).catch(() => []),
      browser.storage.local.get('bam_rebuild_prefs').catch(() => ({})),
      browser.tabs.query({}).catch(() => [])
    ]);
    const sharedPrefs = globalThis.BAMModel?.normalize
      ? globalThis.BAMModel.normalize(prefsStored?.bam_rebuild_prefs)
      : (prefsStored?.bam_rebuild_prefs || { groups: [], accounts: {} });
    const runningStoreIds = new Set();
    for (const t of (allTabs || [])) {
      if (t?.cookieStoreId) runningStoreIds.add(t.cookieStoreId);
    }
    const [flow, flowPaid, vids, rhAcct, dola, colab, gptAccts, hf, dm, muses, heygen, driveCfg] = await Promise.all([
      flowTasks.dispatch({ op: 'state' }),
      (typeof flowPaidTasks !== 'undefined' && flowPaidTasks) ? flowPaidTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, accounts: [], stats: null })) : Promise.resolve({ running: false, accounts: [], stats: null }),
      (typeof vidsTasks !== 'undefined' && vidsTasks) ? vidsTasks.getState().catch(() => ({ running: false, accounts: [], settings: { visibleTab: false }, stats: null })) : Promise.resolve({ running: false, accounts: [], settings: { visibleTab: false }, stats: null }),
      (RH_ACCT_ON && runningHub) ? runningHub.dispatch({ op: 'state' }).catch(() => ({ accounts: {}, running: [], waiting: [] })) : Promise.resolve({ accounts: {}, running: [], waiting: [] }),
      (DOLA_ON && dolaTasks) ? dolaTasks.getState().catch(() => ({ running: false, accounts: [], stats: null })) : Promise.resolve({ running: false, accounts: [], stats: null }),
      colabTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, accounts: [], settings: {}, session: null, error: '' })),
      gptTasks ? gptTasks.dispatch({ op: 'getAccounts' }).catch(() => ({})) : Promise.resolve({}),
      (typeof HF_ON !== 'undefined' && HF_ON && typeof hfTasks !== 'undefined' && hfTasks) ? hfTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, accounts: [], stats: null })) : Promise.resolve({ running: false, accounts: [], stats: null }),
      (typeof DM_ON !== 'undefined' && DM_ON && typeof dmTasks !== 'undefined' && dmTasks) ? dmTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, accounts: [], stats: null })) : Promise.resolve({ running: false, accounts: [], stats: null }),
      (typeof musesTasks !== 'undefined' && musesTasks) ? musesTasks.getState({ sharedContainers }).catch(() => ({ running: false, accounts: [], stats: null })) : Promise.resolve({ running: false, accounts: [], stats: null }),
      (typeof heygenTasks !== 'undefined' && heygenTasks) ? heygenTasks.getState().catch(() => ({ running: false, accounts: [], stats: null })) : Promise.resolve({ running: false, accounts: [], stats: null }),
      gdrive ? gdrive.publicConfig().catch(() => null) : Promise.resolve(null)
    ]);
    const schedDiag = globalThis.BAMGlobalScheduler?.getDiagnostics?.() || null;
    const { allContainers, sidebarGroups } = buildContainersProjection(sharedContainers, sharedPrefs, runningStoreIds, {
      flowAccounts: flow?.accounts,
      gptAccounts: gptAccts,
      extraAccountLists: [dola?.accounts, dm?.accounts, hf?.accounts, muses?.accounts, heygen?.accounts],
      schedDiag
    });
    const flowUnfinished = (flow.tasks || []).filter(t => UNFINISHED_TASK_STATUSES.has(t.status)).length;
    const otherActive = getOtherPlatformsActiveCount();
    const unfinishedCount = flowUnfinished + otherActive;
    const { tasks: _omitFlowTasks, ...flowWithoutTasks } = flow || {};
    return {
      ...flowWithoutTasks,
      allContainers,
      sidebarGroups,
      globalScheduler: schedDiag,
      flowPaid: { running: !!flowPaid.running, accounts: flowPaid.accounts || [], stats: flowPaid.stats || null },
      flowPaidAccounts: flowPaid.accounts || [],
      vidsAccounts: vids.accounts || [],
      vidsSettings: vids.settings || { visibleTab: false },
      rh: rhAcct || { accounts: {}, running: [], waiting: [] },
      gdrive: driveCfg,
      softwareUpdate: museBridge ? (museBridge.publicState().softwareUpdate || null) : null,
      colab: { settings: colab.settings, accounts: colab.accounts, session: colab.session, sessions: colab.sessions, error: colab.error },
      gptAccounts: gptAccts || {},
      hfAccounts: hf.accounts || [],
      hfStats: hf.stats || null,
      dmAccounts: dm.accounts || [],
      dmStats: dm.stats || null,
      muses: { running: !!muses.running, accounts: muses.accounts || [], stats: muses.stats || null },
      musesAccounts: muses.accounts || [],
      musesStats: muses.stats || null,
      heygen: { running: !!heygen.running, accounts: heygen.accounts || [], stats: heygen.stats || null },
      heygenAccounts: heygen.accounts || [],
      heygenStats: heygen.stats || null,
      dolaAccounts: dola.accounts || [],
      dolaLoginRunning: dola.loginRunning || [],
      dolaLoginWaiting: dola.loginWaiting || [],
      dolaStats: dola.stats || null,
      otherActive,
      activeCount: getAccurateActiveTaskCount(),
      unfinishedCount,
      settings: {
        ...(flow.settings || {}),
        running: Boolean(flow.settings?.running)
      }
    };
  }
  if (msg.op === 'tasksState') {
    const activeNow = hasAnyActiveGenerationTask();
    if (activeNow) {
      hadActiveTasksForVersion = true;
      tasksVersion += 1;
    } else if (hadActiveTasksForVersion) {
      hadActiveTasksForVersion = false;
      tasksVersion += 1;
    }
    if (msg.sinceVersion != null && Number(msg.sinceVersion) === tasksVersion) {
      return { unchanged: true, tasksVersion };
    }
    const [flow, flowPaid, vids, rh, dola, colab, nb, gpt, hf, dm, muses, musesImage, heygen, driveCfg] = await Promise.all([
      flowTasks.dispatch({ op: 'state' }),
      (typeof flowPaidTasks !== 'undefined' && flowPaidTasks) ? flowPaidTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [], running: false })) : Promise.resolve({ tasks: [], running: false }),
      (typeof vidsTasks !== 'undefined' && vidsTasks) ? vidsTasks.getState().catch(() => ({ tasks: [], running: false })) : Promise.resolve({ tasks: [], running: false }),
      RH_ON ? rhTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [], running: false })) : Promise.resolve({ tasks: [], running: false }),
      (DOLA_ON && dolaTasks) ? dolaTasks.getState().catch(() => ({ tasks: [], running: false })) : Promise.resolve({ tasks: [], running: false }),
      colabTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [], running: false })),
      nbTasks ? nbTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      gptTasks ? gptTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      (typeof HF_ON !== 'undefined' && HF_ON && typeof hfTasks !== 'undefined' && hfTasks) ? hfTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      (typeof DM_ON !== 'undefined' && DM_ON && typeof dmTasks !== 'undefined' && dmTasks) ? dmTasks.dispatch({ op: 'state' }).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      (typeof musesTasks !== 'undefined' && musesTasks) ? musesTasks.getState({ tasksOnly: true }).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      (typeof musesImageTasks !== 'undefined' && musesImageTasks) ? musesImageTasks.getState().catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      (typeof heygenTasks !== 'undefined' && heygenTasks) ? heygenTasks.getState().catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      gdrive ? gdrive.publicConfig().catch(() => null) : Promise.resolve(null)
    ]);
    const dolaUiTasks = (dola.tasks || []).map(mapDolaTaskForUi);
    const dolaActive = dolaUiTasks.some(t => !['completed', 'done', 'failed'].includes(t.status));
    const mergedTasks = [
      ...(flow.tasks || []),
      ...(flowPaid.tasks || []),
      ...(vids.tasks || []),
      ...(rh.tasks || []),
      ...dolaUiTasks,
      ...(colab.tasks || []),
      ...(nb.tasks || []),
      ...(gpt.tasks || []),
      ...(hf.tasks || []),
      ...(dm.tasks || []),
      ...(muses.tasks || []),
      ...(musesImage.tasks || []),
      ...(heygen.tasks || [])
    ].map(slimUiTask);
    const tasks = gdrive ? gdrive.decorateTasks(mergedTasks) : mergedTasks;
    const unfinishedCount = tasks.filter(t => UNFINISHED_TASK_STATUSES.has(t.status)).length;
    return {
      unchanged: false,
      tasksVersion,
      tasks,
      unfinishedCount,
      availability: flow.availability || {},
      breaker: flow.breaker || null,
      concurrencyChoices: flow.concurrencyChoices || [2, 4, 6, 8, 10, 15],
      dailyCredits: flow.dailyCredits || 50,
      gdrive: driveCfg,
      softwareUpdate: museBridge ? (museBridge.publicState().softwareUpdate || null) : null,
      globalScheduler: globalThis.BAMGlobalScheduler?.getDiagnostics?.() || null,
      rhRunning: !!rh.running,
      nbRunning: !!nb.running,
      gptRunning: !!gpt.running,
      hfRunning: !!hf.running,
      dmRunning: !!dm.running,
      musesRunning: !!muses.running,
      musesImageRunning: !!musesImage.running,
      heygenRunning: !!heygen.running,
      dolaRunning: !!dola.running,
      settings: {
        ...(flow.settings || {}),
        running: Boolean(flow.settings?.running)
      }
    };
  }
  if (msg.op === 'state') {
    const [sharedContainers, prefsStored, allTabs] = await Promise.all([
      browser.contextualIdentities.query({}).catch(() => []),
      browser.storage.local.get('bam_rebuild_prefs').catch(() => ({})),
      browser.tabs.query({}).catch(() => [])
    ]);
    const sharedPrefs = globalThis.BAMModel?.normalize
      ? globalThis.BAMModel.normalize(prefsStored?.bam_rebuild_prefs)
      : (prefsStored?.bam_rebuild_prefs || { groups: [], accounts: {} });
    const runningStoreIds = new Set();
    for (const t of (allTabs || [])) {
      if (t?.cookieStoreId) runningStoreIds.add(t.cookieStoreId);
    }
    const [flow, flowPaid, vids, rh, rhAcct, dola, colab, nb, gpt, hf, dm, muses, musesImage, heygen, driveCfg] = await Promise.all([
      flowTasks.dispatch(msg),
      (typeof flowPaidTasks !== 'undefined' && flowPaidTasks) ? flowPaidTasks.dispatch({ op: 'state' }).catch(() => ({ tasks: [], running: false, accounts: [], stats: null })) : Promise.resolve({ tasks: [], running: false, accounts: [], stats: null }),
      (typeof vidsTasks !== 'undefined' && vidsTasks) ? vidsTasks.getState().catch(() => ({ tasks: [], running: false, accounts: [], settings: { visibleTab: false }, stats: null })) : Promise.resolve({ tasks: [], running: false, accounts: [], settings: { visibleTab: false }, stats: null }),
      RH_ON ? rhTasks.dispatch({op:'state'}) : Promise.resolve({tasks:[], running:false}),
      (RH_ACCT_ON && runningHub) ? runningHub.dispatch({ op: 'state' }).catch(() => ({ accounts: {}, running: [], waiting: [] })) : Promise.resolve({ accounts: {}, running: [], waiting: [] }),
      (DOLA_ON && dolaTasks) ? dolaTasks.getState().catch(e => { console.warn('Dola 状态读取失败', e); return { tasks: [], running: false, accounts: [], stats: null }; }) : Promise.resolve({ tasks: [], running: false, accounts: [], stats: null }),
      colabTasks.dispatch({op:'state'}).catch(e => { console.warn('Colab 状态读取失败', e); return { tasks: [], running: false, accounts: [], settings: {}, session: null, error: '' }; }),
      nbTasks ? nbTasks.dispatch({op:'state'}).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      gptTasks ? gptTasks.dispatch({op:'state'}).catch(() => ({ running: false, tasks: [] })) : Promise.resolve({ running: false, tasks: [] }),
      (typeof HF_ON !== 'undefined' && HF_ON && typeof hfTasks !== 'undefined' && hfTasks) ? hfTasks.dispatch({op:'state'}).catch(() => ({ running: false, tasks: [], accounts: [], stats: null })) : Promise.resolve({ running: false, tasks: [], accounts: [], stats: null }),
      (typeof DM_ON !== 'undefined' && DM_ON && typeof dmTasks !== 'undefined' && dmTasks) ? dmTasks.dispatch({op:'state'}).catch(() => ({ running: false, tasks: [], accounts: [], stats: null })) : Promise.resolve({ running: false, tasks: [], accounts: [], stats: null }),
      (typeof musesTasks !== 'undefined' && musesTasks) ? musesTasks.getState({ sharedContainers }).catch(() => ({ running: false, tasks: [], accounts: [], stats: null })) : Promise.resolve({ running: false, tasks: [], accounts: [], stats: null }),
      (typeof musesImageTasks !== 'undefined' && musesImageTasks) ? musesImageTasks.getState().catch(() => ({ running: false, tasks: [], stats: null })) : Promise.resolve({ running: false, tasks: [], stats: null }),
      (typeof heygenTasks !== 'undefined' && heygenTasks) ? heygenTasks.getState().catch(() => ({ running: false, tasks: [], accounts: [], stats: null })) : Promise.resolve({ running: false, tasks: [], accounts: [], stats: null }),
      gdrive ? gdrive.publicConfig().catch(() => null) : Promise.resolve(null)
    ]);
    const schedDiag = globalThis.BAMGlobalScheduler?.getDiagnostics?.() || null;
    const { allContainers, sidebarGroups } = buildContainersProjection(sharedContainers, sharedPrefs, runningStoreIds, {
      flowAccounts: flow?.accounts,
      gptAccounts: gpt?.accounts,
      extraAccountLists: [dola?.accounts, dm?.accounts, hf?.accounts, muses?.accounts, heygen?.accounts],
      schedDiag
    });
    const dolaUiTasks = dola.tasks.map(mapDolaTaskForUi);
    const dolaActive = dolaUiTasks.some(t => !['completed', 'done', 'failed'].includes(t.status));
    const mergedTasks = [...flow.tasks, ...(flowPaid.tasks || []), ...(vids.tasks || []), ...rh.tasks, ...dolaUiTasks, ...colab.tasks, ...(nb.tasks || []), ...(gpt.tasks || []), ...(hf.tasks || []), ...(dm.tasks || []), ...(muses.tasks || []), ...(musesImage.tasks || []), ...(heygen.tasks || [])].map(slimUiTask);
    const decoratedTasks = gdrive ? gdrive.decorateTasks(mergedTasks) : mergedTasks;
    const unfinishedCount = decoratedTasks.filter(t => UNFINISHED_TASK_STATUSES.has(t.status)).length;
    return {
      ...flow,
      tasks: decoratedTasks,
      tasksVersion,
      unfinishedCount,
      allContainers,
      sidebarGroups,
      globalScheduler: schedDiag,
      flowPaid,
      flowPaidAccounts: flowPaid.accounts || [],
      vidsAccounts: vids.accounts || [],
      vidsSettings: vids.settings || { visibleTab: false },
      rh: rhAcct || { accounts: {}, running: [], waiting: [] },
      gdrive: driveCfg,
      softwareUpdate: museBridge ? (museBridge.publicState().softwareUpdate || null) : null,
      colab: { settings: colab.settings, accounts: colab.accounts, session: colab.session, sessions: colab.sessions, error: colab.error },
      rhRunning: rh.running,
      nbRunning: !!nb.running,
      gptRunning: !!gpt.running,
      gptAccounts: gpt.accounts || {},
      gptLogin: gpt.login || null,
      hfRunning: !!hf.running,
      hfAccounts: hf.accounts || [],
      hfStats: hf.stats || null,
      dmRunning: !!dm.running,
      dmAccounts: dm.accounts || [],
      dmStats: dm.stats || null,
      muses,
      musesRunning: !!muses.running,
      musesAccounts: muses.accounts || [],
      musesStats: muses.stats || null,
      musesImage,
      musesImageRunning: !!musesImage.running,
      musesImageStats: musesImage.stats || null,
      heygen,
      heygenRunning: !!heygen.running,
      heygenAccounts: heygen.accounts || [],
      heygenStats: heygen.stats || null,
      dolaRunning: dola.running,
      dolaAccounts: dola.accounts,
      dolaLoginRunning: dola.loginRunning || [],
      dolaLoginWaiting: dola.loginWaiting || [],
      dolaStats: dola.stats,
      activeCount: getAccurateActiveTaskCount(),
      settings: {
        ...flow.settings,
        running: Boolean(flow.settings?.running)
      }
    };
  }
  if (msg.op === 'setRunning') {
    const wantRunning = !!msg.running;
    if (!wantRunning) {
      try { globalThis.BAMGlobalScheduler?.notifyPause?.(); } catch (_) {}
      try { globalThis.BAMGlobalScheduler?.wakeWaiters?.('pause'); } catch (_) {}
    }
    const fanout = [
      (typeof flowPaidTasks !== 'undefined' && flowPaidTasks) ? Promise.resolve().then(() => flowPaidTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      (typeof vidsTasks !== 'undefined' && vidsTasks) ? Promise.resolve().then(() => vidsTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      RH_ON ? Promise.resolve().then(() => rhTasks.dispatch(msg)) : null,
      (DOLA_ON && dolaTasks) ? Promise.resolve().then(() => dolaTasks.setRunning(wantRunning)) : null,
      Promise.resolve().then(() => colabTasks.dispatch({ op: 'setRunning', running: wantRunning })),
      nbTasks ? Promise.resolve().then(() => nbTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      gptTasks ? Promise.resolve().then(() => gptTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      (typeof HF_ON !== 'undefined' && HF_ON && typeof hfTasks !== 'undefined' && hfTasks) ? Promise.resolve().then(() => hfTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      (typeof DM_ON !== 'undefined' && DM_ON && typeof dmTasks !== 'undefined' && dmTasks) ? Promise.resolve().then(() => dmTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      (typeof musesTasks !== 'undefined' && musesTasks) ? Promise.resolve().then(() => musesTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      (typeof musesImageTasks !== 'undefined' && musesImageTasks) ? Promise.resolve().then(() => musesImageTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null,
      (typeof heygenTasks !== 'undefined' && heygenTasks) ? Promise.resolve().then(() => heygenTasks.dispatch({ op: 'setRunning', running: wantRunning })) : null
    ];
    if (!wantRunning) {
      // Immediately stop all background login/check queues on pause (<100ms SLA)
      fanout.push(
        Promise.resolve().then(() => flowTasks.dispatch({ op: 'stopLogin' })),
        (RH_ACCT_ON && runningHub) ? Promise.resolve().then(() => runningHub.dispatch({ op: 'stop' })) : null,
        (DOLA_ON && dolaTasks?.stopLogin) ? Promise.resolve().then(() => dolaTasks.stopLogin()) : null,
        (typeof flowPaidTasks !== 'undefined' && flowPaidTasks) ? Promise.resolve().then(() => flowPaidTasks.dispatch({ op: 'stopLogin' })) : null,
        (typeof vidsTasks !== 'undefined' && vidsTasks) ? Promise.resolve().then(() => vidsTasks.dispatch({ op: 'stopLogin' })) : null,
        gptTasks ? Promise.resolve().then(() => gptTasks.dispatch({ op: 'stopLogin' })) : null,
        (typeof DM_ON !== 'undefined' && DM_ON && typeof dmTasks !== 'undefined' && dmTasks) ? Promise.resolve().then(() => dmTasks.dispatch({ op: 'stopLogin' })) : null,
        (typeof HF_ON !== 'undefined' && HF_ON && typeof hfTasks !== 'undefined' && hfTasks) ? Promise.resolve().then(() => hfTasks.dispatch({ op: 'stopLogin' })) : null,
        (typeof musesTasks !== 'undefined' && musesTasks) ? Promise.resolve().then(() => musesTasks.dispatch({ op: 'stopLogin' })) : null,
        (typeof heygenTasks !== 'undefined' && heygenTasks) ? Promise.resolve().then(() => heygenTasks.dispatch({ op: 'stopLogin' })) : null
      );
    }
    const flowPromise = Promise.resolve().then(() => flowTasks.dispatch(msg));
    await Promise.allSettled([flowPromise, ...fanout.filter(Boolean)]);
    return await flowPromise;
  }
  if (['clearDone', 'clearAll'].includes(msg.op)) {
    const command = { op: msg.op, force: !!msg.force };
    // Each engine owns its stop rules and shared assets. Use one batch purge per engine.
    const engines = new Map([
      ['flow', flowTasks],
      ['flow_paid', typeof flowPaidTasks !== 'undefined' && flowPaidTasks],
      ['vids', typeof vidsTasks !== 'undefined' && vidsTasks],
      ['colab', colabTasks],
      ['runninghub', RH_ON && rhTasks],
      ['nanobanana', nbTasks],
      ['gpt', gptTasks],
      ['dola', DOLA_ON && dolaTasks],
      ['higgsfield', typeof HF_ON !== 'undefined' && HF_ON && typeof hfTasks !== 'undefined' && hfTasks],
      ['dreamina', typeof DM_ON !== 'undefined' && DM_ON && typeof dmTasks !== 'undefined' && dmTasks],
      ['muses', typeof musesTasks !== 'undefined' && musesTasks],
      ['muses_image', typeof musesImageTasks !== 'undefined' && musesImageTasks],
      ['heygen', typeof heygenTasks !== 'undefined' && heygenTasks]
    ]);
    const targetPlatform = msg.platform === 'muse' ? 'muses' : (msg.platform === 'muse_image' ? 'muses_image' : msg.platform);
    if (targetPlatform === 'higgsfield' && typeof HF_ON !== 'undefined' && !HF_ON) throw Error('Higgsfield 已下架');
    if (targetPlatform === 'dreamina' && typeof DM_ON !== 'undefined' && !DM_ON) throw Error('Dreamina 已下架');
    if (targetPlatform && !engines.get(targetPlatform)) throw Error('该平台未启用，未清空任务');
    let deleted = 0;
    const failed = [];
    for (const [platform, engine] of engines) {
      if (!engine || (targetPlatform && platform !== targetPlatform)) continue;
      try {
        const result = platform === 'dola' ? await engine[msg.op]() : await engine.dispatch({ ...command });
        deleted += Number(typeof result === 'number' ? result : result?.deleted || 0);
      } catch (err) {
        failed.push(platform + '：' + err.message);
      }
    }
    if (failed.length) throw Error('已清空 ' + deleted + ' 条，部分平台未完成：' + failed.join('；'));
    return { deleted };
  }
  return flowTasks.dispatch(msg);
}

// Task page: one pinned tab that stays open. Extension reloads close extension
// pages, so it is reopened on start unless the user closed it.
const TASKS_URL=browser.runtime.getURL('tasks.html');
const CONSOLE_MARK='bam.console';
const urlOf=t=>(t.url||'').split(/[?#]/)[0];
let consoleOpTail=Promise.resolve();
const knownConsoleIds=new Set();
// A console tab restored by Firefox before this add-on started is an empty page (it belongs to the previous run): no live page of ours in it.
const consoleAlive=tabId=>{try{return browser.extension.getViews({type:'tab',tabId}).length>0;}catch(_){return true;}};
const markOf=async t=>{try{return !!(await browser.sessions.getTabValue(t.id,CONSOLE_MARK));}catch(_){return false;}};
// 浏览器重启时恢复出来、还没加载的控制台标签，地址可能还是 about:blank，所以也认带控制台标记的、
// 或「置顶 + 空白地址 + 标题是控制台」的标签（以前没认出来，每次重启或点控制台按钮又新开一个，越积越多，都在转圈）。
const isConsoleTab=async t=>{
  const hit=urlOf(t)===TASKS_URL||(t.pinned&&(await markOf(t)||(t.title==='控制台'&&(urlOf(t)==='about:blank'||/^moz-extension:\/\/[^/]+\/tasks\.html$/.test(urlOf(t))))));
  if(hit&&t.id!=null)knownConsoleIds.add(t.id);
  return hit;
};
async function consoleTabs(){const out=[];for(const t of await browser.tabs.query({}))if(await isConsoleTab(t))out.push(t);return out;}
function openTasksPage(win,focus,targetTab='',focusContainerId=''){
  const job=consoleOpTail.catch(()=>{}).then(async()=>{
    if(targetTab){
      await browser.storage.local.set({bam_pending_tab:{tab:targetTab,containerId:focusContainerId||'',at:Date.now()}}).catch(()=>{});
    }
    const found=await consoleTabs();
    const open=found.find(t=>urlOf(t)===TASKS_URL&&t.active)||found.find(t=>urlOf(t)===TASKS_URL)||found[0];
    const extra=found.filter(t=>t!==open).map(t=>t.id);
    if(extra.length){extra.forEach(id=>knownConsoleIds.delete(id));await browser.tabs.remove(extra).catch(()=>{});}
    if(open){
      knownConsoleIds.add(open.id);
      if(urlOf(open)!==TASKS_URL)await browser.tabs.update(open.id,{url:TASKS_URL}).catch(()=>{});
      else if(!consoleAlive(open.id))await browser.tabs.reload(open.id).catch(()=>{});
      browser.tabs.update(open.id,{autoDiscardable:false}).catch(()=>{});
      if(focus){await browser.tabs.update(open.id,{active:true});await browser.windows.update(open.windowId,{focused:true}).catch(()=>{});}
      if(targetTab)browser.runtime.sendMessage({event:'bam.switchTab',tab:targetTab,containerId:focusContainerId||''}).catch(()=>{});
      return open.id;
    }
    const w=win??(await browser.windows.getLastFocused({windowTypes:['normal']}).catch(()=>null))?.id;
    const tab=await browser.tabs.create({windowId:w,url:TASKS_URL,pinned:true,active:!!focus,index:0});
    knownConsoleIds.add(tab.id);
    browser.tabs.update(tab.id,{autoDiscardable:false}).catch(()=>{});
    browser.sessions.setTabValue(tab.id,CONSOLE_MARK,1).catch(()=>{});
    await browser.storage.local.set({bam_tasks_page:true});
    return tab.id;
  });
  consoleOpTail=job.catch(()=>{});
  return job;
}
browser.tabs.onUpdated.addListener((id,ch,tab)=>{
  if((ch.url||ch.pinned||ch.title)&&(urlOf(tab)===TASKS_URL||(tab.pinned&&tab.title==='控制台')))knownConsoleIds.add(id);
});
browser.tabs.onRemoved.addListener(async(id,info)=>{
  if(info.isWindowClosing||!knownConsoleIds.delete(id))return;
  const left=(await consoleTabs()).length>0;
  if(!left)await browser.storage.local.set({bam_tasks_page:false});
});
// Only ONE console tab. Firefox restores pinned tabs a little after start (and the add-on can be reloaded while they
// exist), so a console opened too early used to be added next to the restored one, a new one every start; the extra
// ones never loaded (spinning dots at the left of the tab strip). Check a few times after start: keep one, close the rest.
async function oneConsoleTab(openIfNone){
  const job=consoleOpTail.catch(()=>{}).then(async()=>{
    const tabs=await browser.tabs.query({});
    // Website titles are untrusted; never close a third-party pinned tab based on its title.
    const all=[];for(const t of tabs)if(await isConsoleTab(t))all.push(t);
    // 旧版留下的控制台：插件换成正式安装后内部地址变了，旧的置顶控制台指向已不存在的地址，永远在转圈。只关这种置顶的旧控制台。
    const ours=browser.runtime.getURL('');
    const dead=tabs.filter(t=>t.pinned&&/^moz-extension:\/\/[^/]+\/tasks\.html(?:[?#]|$)/.test(t.url||'')&&!(t.url||'').startsWith(ours)).map(t=>t.id);
    if(dead.length){await browser.tabs.remove(dead).catch(()=>{});try{flowTasks.dispatch({op:'log',lvl:'warn',msg:`关闭了 ${dead.length} 个旧版留下的控制台标签`,where:'oneConsoleTab'});}catch(_){}}
    if(!all.length){
      if(openIfNone){
        const orphanBlank=tabs.find(t=>t.pinned&&t.index===0&&(!t.cookieStoreId||t.cookieStoreId==='firefox-default')&&(!t.url||urlOf(t)==='about:blank'));
        if(orphanBlank&&orphanBlank.id!=null){
          knownConsoleIds.add(orphanBlank.id);
          await browser.tabs.update(orphanBlank.id,{url:TASKS_URL,autoDiscardable:false}).catch(()=>{});
          browser.sessions.setTabValue(orphanBlank.id,CONSOLE_MARK,1).catch(()=>{});
          await browser.storage.local.set({bam_tasks_page:true});
          return;
        }
        const w=(await browser.windows.getLastFocused({windowTypes:['normal']}).catch(()=>null))?.id;
        const tab=await browser.tabs.create({windowId:w,url:TASKS_URL,pinned:true,active:false,index:0});
        knownConsoleIds.add(tab.id);
        browser.tabs.update(tab.id,{autoDiscardable:false}).catch(()=>{});
        browser.sessions.setTabValue(tab.id,CONSOLE_MARK,1).catch(()=>{});
        await browser.storage.local.set({bam_tasks_page:true});
      }
      return;
    }
    const real=t=>urlOf(t)===TASKS_URL;
    const keep=all.find(t=>t.active&&real(t))||all.find(t=>real(t)&&t.status==='complete'&&!t.discarded)||all.find(real)||all[0];
    knownConsoleIds.add(keep.id);
    browser.tabs.update(keep.id,{autoDiscardable:false}).catch(()=>{});
    browser.sessions.setTabValue(keep.id,CONSOLE_MARK,1).catch(()=>{});
    const extra=all.filter(t=>t.id!==keep.id).map(t=>t.id);
    if(extra.length){extra.forEach(id=>knownConsoleIds.delete(id));await browser.tabs.remove(extra).catch(()=>{});try{flowTasks.dispatch({op:'log',lvl:'warn',msg:`关闭了 ${extra.length} 个重复的控制台标签`,where:'oneConsoleTab'});}catch(_){}}
    if(!real(keep))await browser.tabs.update(keep.id,{url:TASKS_URL}).catch(()=>{});
    else if(keep.discarded||keep.status!=='complete'||!consoleAlive(keep.id))await browser.tabs.reload(keep.id).catch(()=>{});
  });
  consoleOpTail=job.catch(()=>{});
  return job;
}
browser.storage.local.get('bam_tasks_page').then(()=>{
  // Startup console cleanup only (dedup stale/duplicate restored console tabs; NEVER auto-open tasks.html on startup — opens on-demand when user clicks console icon).
  consoleTabs().catch(()=>{});
  for(const ms of [3000,15000]){
    const tm=setTimeout(()=>oneConsoleTab(false).catch(()=>{}),ms);
    tm?.unref?.();
  }
});
const longTasks = globalThis.BAMLongTasks ? globalThis.BAMLongTasks.createLongTasks(browser, {
  db: globalThis.BAMFlowDB,
  listAllTasks: rawCombinedTasks,
  getDefaultDeliveryMode: () => getDefaultDeliveryModeProxy() || 'cloud',
  shouldScanGlobal: () => {
    const anyActive = hasAnyActiveGenerationTask();
    if (anyActive) {
      lastTaskMutationAt = Date.now();
      return true;
    }
    if (lastIdleGlobalScanAt < lastTaskMutationAt) {
      lastIdleGlobalScanAt = Date.now();
      return true;
    }
    return false;
  },
  gdrive,
  colabTasks,
  taskDispatch,
  submitBatch: body => (aiControlRef ? aiControlRef.handleSubmitBatch(body) : Promise.reject(Error('AI 控制模块未初始化'))),
  accountAction: body => (aiControlRef ? aiControlRef.handleAccountAction(body) : Promise.reject(Error('AI 控制模块未初始化'))),
  log: (lvl, msg) => { try { flowTasks.dispatch({ op: 'log', lvl, msg, where: 'long-tasks', platform: 'system' }); } catch (_) {} }
}) : null;
longTasksRef = longTasks;

const yPermissions = globalThis.BAMYPermissions ? globalThis.BAMYPermissions.createPermissionManager(browser) : null;
const yCookieInterop = globalThis.BAMYCookieInterop ? globalThis.BAMYCookieInterop.createCookieInterop(browser, {
  engine,
  permissions: yPermissions,
  flowTasks
}) : null;
globalThis.BAMYPermissionsRuntime = yPermissions;
globalThis.BAMYCookieInteropRuntime = yCookieInterop;

const aiControl = globalThis.BAMAiControl ? globalThis.BAMAiControl.createAiControl(browser, {
  db: globalThis.BAMFlowDB,
  engine,
  flowTasks,
  flowPaidTasks,
  vidsTasks,
  nbTasks,
  gptTasks,
  colabTasks,
  dolaTasks,
  hfTasks,
  dmTasks,
  musesTasks,
  musesImageTasks,
  heygenTasks,
  rhTasks,
  runningHub,
  gemini,
  elevenLabs,
  gdrive,
  museBridge,
  museWeb,
  museTeam,
  yPermissions,
  yCookieInterop,
  realtimeBus: museRealtimeBusRef,
  museRealtimeBus: museRealtimeBusRef,
  openWorkbenchPage: win => openWorkbenchPage(win),
  longTasks,
  taskDispatch,
  dolaDispatch
}) : null;
aiControlRef = aiControl;
if (aiControl) aiControl.connect();
if (longTasks) longTasks.connect();
if (museBridge) museBridge.connect();

const WORKBENCH_URL = browser.runtime.getURL('workbench.html');
let workbenchOpTail = Promise.resolve();
function openWorkbenchPage(win) {
  const job = workbenchOpTail.catch(() => {}).then(async () => {
    const tabs = await browser.tabs.query({});
    const found = tabs.filter(t => urlOf(t) === WORKBENCH_URL);
    const open = found.find(t => t.active) || found[0];
    const extra = found.filter(t => t !== open).map(t => t.id);
    if (extra.length) await browser.tabs.remove(extra).catch(() => {});
    if (open) {
      if (open.hidden && browser.tabs.show) await browser.tabs.show([open.id]).catch(() => {});
      if (!open.pinned) await browser.tabs.update(open.id, { pinned: true }).catch(() => {});
      browser.tabs.update(open.id, { autoDiscardable: false }).catch(() => {});
      await browser.tabs.update(open.id, { active: true });
      await browser.windows.update(open.windowId, { focused: true }).catch(() => {});
      return open.id;
    }
    const w = win ?? (await browser.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null))?.id;
    const tab = await browser.tabs.create({ windowId: w, url: WORKBENCH_URL, pinned: true, active: true, index: 1 });
    browser.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return tab.id;
  });
  workbenchOpTail = job.catch(() => {});
  return job;
}

// Only the add-on's own pages (sidebar, console) may give orders; never a web page or a script running inside one.
// Non-async outer listener (F13 gate): ignores unrelated messages with `undefined` without hijacking MV2 sendMessage.
const ownPage=sender=>!!sender&&sender.id===browser.runtime.id&&String(sender.url||'').startsWith(browser.runtime.getURL(''));
const safeMuseTabSender=sender=>!!sender&&sender.id===browser.runtime.id&&sender.tab&&typeof sender.tab.id==='number'&&/^https:\/\/([a-z0-9-]+\.)?muse\.ai\//i.test(String(sender.url||sender.tab.url||''));
const MEMBERSHIP_ENGINE_OPS=new Set([
  'bam.account.setPlatforms',
  'bam.account.linkPlatform',
  'bam.account.unlinkPlatform',
  'bam.account.setAuthType',
  'bam.account.detectAuthTypes',
  'bam.account.move',
  'bam.account.rename',
  'bam.account.delete',
  'bam.account.restore',
  'bam.account.batchCreate',
  'bam.account.createVaultContainers',
  'bam.group.rename',
  'bam.group.remove'
]);
let acctRefreshPromise=null;
let acctRefreshAgain=false;
let lastMembershipRefreshAt=0;
let prefsRefreshTimer=null;
function triggerAccountRefreshes(){
  acctRefreshAgain=true;
  if(acctRefreshPromise)return acctRefreshPromise;
  acctRefreshPromise=(async()=>{
    while(acctRefreshAgain){
      acctRefreshAgain=false;
      const jobs=[];
      if(flowTasks?.dispatch)jobs.push(flowTasks.dispatch({op:'syncAccounts'}).catch(()=>{}));
      if(typeof flowPaidTasks!=='undefined'&&flowPaidTasks?.dispatch)jobs.push(flowPaidTasks.dispatch({op:'syncAccounts'}).catch(()=>{}));
      if(typeof heygenTasks!=='undefined'&&heygenTasks){
        if(typeof heygenTasks.syncContainers==='function')jobs.push(heygenTasks.syncContainers().catch(()=>{}));
        else if(typeof heygenTasks.getState==='function')jobs.push(heygenTasks.getState().catch(()=>{}));
      }
      if(typeof musesTasks!=='undefined'&&musesTasks?.getState)jobs.push(musesTasks.getState().catch(()=>{}));
      if(typeof gptTasks!=='undefined'&&gptTasks?.dispatch)jobs.push(gptTasks.dispatch({op:'getAccounts'}).catch(()=>{}));
      if(DM_ON&&typeof dmTasks!=='undefined'&&dmTasks?.dispatch)jobs.push(dmTasks.dispatch({op:'state'}).catch(()=>{}));
      if(HF_ON&&typeof hfTasks!=='undefined'&&hfTasks?.dispatch)jobs.push(hfTasks.dispatch({op:'state'}).catch(()=>{}));
      if(typeof colabTasks!=='undefined'&&colabTasks?.dispatch)jobs.push(colabTasks.dispatch({op:'state'}).catch(()=>{}));
      if(jobs.length)await Promise.allSettled(jobs);
      lastMembershipRefreshAt=Date.now();
      try{globalThis.BAMGlobalScheduler?.requestPump?.('accounts_membership_changed');}catch(_){}
    }
  })().finally(()=>{acctRefreshPromise=null;});
  return acctRefreshPromise;
}
function schedulePrefsMembershipRefresh(){
  clearTimeout(prefsRefreshTimer);
  prefsRefreshTimer=setTimeout(()=>{
    prefsRefreshTimer=null;
    if(Date.now()-lastMembershipRefreshAt<1500)return;
    void triggerAccountRefreshes().catch(()=>{});
    browser.runtime.sendMessage({event:'bam.accounts.membership.changed',reason:'prefs_changed',_bgForwarded:true}).catch(()=>{});
  },500);
  prefsRefreshTimer?.unref?.();
}
browser.runtime.onMessage.addListener((msg,sender) => {
  if(msg&&(msg.event==='bam.keepass.locked'||msg.event==='bam.vault.locked'||(msg.event==='bam.keepass.changed'&&(msg.locked===true||(keepassVault&&typeof keepassVault.isUnlocked==='function'&&!keepassVault.isUnlocked()))))&&ownPage(sender)){
    try{museBridge?.lockVaultSecrets?.();}catch(_){}
    return undefined;
  }
  if(msg&&msg.event==='bam.state.dirty'&&ownPage(sender)){
    if(msg.scope!=='accounts')bumpTasksVersion();
    return undefined;
  }
  if(msg&&(msg.event==='bam.flow.changed'||msg.event==='bam.muse.changed'||msg.event==='bam.dreamina.changed')&&ownPage(sender)){
    bumpTasksVersion();
    return undefined;
  }
  if(msg&&msg.event==='bam.accounts.membership.changed'&&ownPage(sender)){
    if(!msg._bgForwarded){
      lastMembershipRefreshAt=Date.now();
      void triggerAccountRefreshes().catch(()=>{});
      browser.runtime.sendMessage({...msg,_bgForwarded:true}).catch(()=>{});
    }
    return undefined;
  }
  if(!msg||typeof msg.type!=='string'||!msg.type.startsWith('bam.'))return undefined;
  if(msg.type==='bam.museTab.event'){
    if(safeMuseTabSender(sender)&&msg.kind==='user_active'&&sender.tab?.cookieStoreId){
      try{museWeb?.recordUserActive?.(sender.tab.cookieStoreId);}catch(_){}
    }
    return undefined;
  }
  return (async () => {
    try {
      if(msg.type==='bam.museHud'&&safeMuseTabSender(sender)){
        if(msg.op==='bindCloudMcp'){
          if(!museBridge)return {ok:false,error:'云网关模块未初始化'};
          const pub=typeof museBridge.publicState==='function'?museBridge.publicState():{};
          if(!pub?.workerUrl)return {ok:false,error:'尚未配置火云 MCP 网关，请先在控制台「设置 → 远程 AI 连接」完成配置'};
          const promptRes=await museBridge.dispatch({op:'connectorPrompt'}).catch(()=>null);
          const copyText=String(promptRes?.prompt||promptRes?.mcpUrl||`${pub.workerUrl}/mcp`).trim();
          if(copyText&&typeof navigator!=='undefined'&&navigator.clipboard?.writeText){
            await navigator.clipboard.writeText(copyText).catch(()=>{});
          }
          return {
            ok:true,
            workerUrl:String(pub.workerUrl||''),
            mcpUrl:`${String(pub.workerUrl).replace(/\/+$/,'')}/mcp`,
            keyMask:String(pub.keyMask||'已就绪'),
            message:`✅ 已复制火云 MCP 连接配置（${pub.keyMask||'已就绪'}），直接粘贴即可完成绑定`
          };
        }
        return {ok:false,error:'未知的 HUD 操作'};
      }
      if(!ownPage(sender))return {ok:false,error:'拒绝：不是插件自己的页面'};
      if(msg.type==='bam.openTasks')return {ok:true,data:await openTasksPage(msg.win,true,msg.tab||'',msg.containerId||'')};
      if(msg.type==='bam.openWorkbench')return {ok:true,data:await openWorkbenchPage(msg.win)};
      if(msg.type==='bam.uiSettings'){
        if(msg.op==='set'||msg.op==='setGlobalUiSettings')return {ok:true,data:await globalThis.BAMSetGlobalUiSettings(msg)};
        return {ok:true,data:await globalThis.BAMGetGlobalUiSettings()};
      }
      if(msg.type==='bam.yPermissions'){
        if(!yPermissions)return {ok:false,error:'权限管理模块未初始化'};
        return {ok:true,data:await yPermissions.dispatch(msg)};
      }
      if(msg.type==='bam.yCookies'){
        if(!yCookieInterop)return {ok:false,error:'Cookie 互导模块未初始化'};
        return {ok:true,data:await yCookieInterop.dispatch(msg)};
      }
      if(msg.type==='bam.workbench'){
        if(msg.op==='getGlobalUiSettings')return {ok:true,data:await globalThis.BAMGetGlobalUiSettings()};
        if(msg.op==='setGlobalUiSettings')return {ok:true,data:await globalThis.BAMSetGlobalUiSettings(msg)};
        if(!museTeam)return {ok:false,error:'审片台模块未初始化'};
        return {ok:true,data:await museTeam.dispatch(msg)};
      }
      if(msg.type==='bam.keepass'){
        if(!keepassVault)return {ok:false,error:'密码库模块未初始化'};
        const res=await keepassVault.dispatch(msg);
        if(msg.op==='lock'){
          try{museBridge?.lockVaultSecrets?.();}catch(_){}
        }
        return {ok:true,data:res};
      }
      if(msg.type==='bam.flowTasks')return {ok:true,data:await taskDispatch(msg)};
      if(msg.type==='bam.flowPaid'){if(!flowPaidTasks)return {ok:false,error:'Flow 付费模块未初始化'};if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await flowPaidTasks.dispatch(msg)};}
      if(msg.type==='bam.vids'){if(!vidsTasks)return {ok:false,error:'Google Vids 模块未初始化'};if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await vidsTasks.dispatch(msg)};}
      if(msg.type==='bam.nbTasks'){if(!nbTasks)return {ok:false,error:'Nano Banana 模块未初始化'};if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await nbTasks.dispatch(msg)};}
      if(msg.type==='bam.gpt'){if(!gptTasks)return {ok:false,error:'ChatGPT 模块未初始化'};if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await gptTasks.dispatch(msg)};}
      if(msg.type==='bam.gdrive'){if(!gdrive)return {ok:false,error:'Google 网盘模块未初始化'};return {ok:true,data:await gdrive.dispatch(msg)};}
      if(msg.type==='bam.museBridge'){
        if(!museBridge)return {ok:false,error:'云网关模块未初始化'};
        const res=await museBridge.dispatch(msg);
        if(museTeam&&(msg.op==='saveConfig'||msg.op==='test'||msg.op==='connect')&&res?.ok!==false){
          museTeam.invalidateCloudCache?.();
          void museTeam.dispatch({op:'syncCloudVideos'}).then(()=>browser.runtime.sendMessage({event:'bam.workbench.changed',reason:'cloud_unlocked'}).catch(()=>{})).catch(()=>{});
        }
        return {ok:true,data:res};
      }
      if(msg.type==='bam.longTasks'){if(!longTasks)return {ok:false,error:'长任务看护模块未初始化'};return {ok:true,data:await longTasks.dispatch(msg)};}
      if(msg.type==='bam.aiControl'){
        if(msg.op==='getGlobalUiSettings')return {ok:true,data:await globalThis.BAMGetGlobalUiSettings()};
        if(msg.op==='setGlobalUiSettings')return {ok:true,data:await globalThis.BAMSetGlobalUiSettings(msg)};
        if(!aiControl)return {ok:false,error:'AI 控制模块未初始化'};
        return {ok:true,data:await aiControl.dispatch(msg)};
      }
      if(!DOLA_ON&&(msg.type==='bam.dola'||msg.type==='bam.dolaRest'))return {ok:false,error:'Dola 已下架'};
      if(msg.type==='bam.dola'){if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await dolaDispatch(msg)};}
      if(msg.type==='bam.dolaRest'){if(msg.method&&msg.method!=='GET')bumpTasksVersion();return {ok:true,data:await dolaTasks.handleRest(msg.method,msg.path,msg.body,msg.query)};}
      if(!RH_ON&&msg.type==='bam.rhTasks')return {ok:false,error:'RunningHub 任务提交已暂时下线'};
      if(!RH_ACCT_ON&&msg.type==='bam.rh')return {ok:false,error:'RunningHub 已暂时下线'};
      if(msg.type==='bam.rhTasks'){if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await rhTasks.dispatch(msg)};}
      if(msg.type==='bam.rh')return {ok:true,data:await runningHub.dispatch(msg)};
      if(msg.type==='bam.colab'){if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await colabTasks.dispatch(msg)};}
      if(!HF_ON&&msg.type==='bam.higgsfield')return {ok:false,error:'Higgsfield 已下架'};
      if(msg.type==='bam.higgsfield'){if(!hfTasks)return {ok:false,error:'Higgsfield 模块未初始化'};if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await hfTasks.dispatch(msg)};}
      if(!DM_ON&&msg.type==='bam.dreamina')return {ok:false,error:'Dreamina 已下架'};
      if(msg.type==='bam.dreamina'){if(!dmTasks)return {ok:false,error:'Dreamina 模块未初始化'};if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();return {ok:true,data:await dmTasks.dispatch(msg)};}
      if(msg.type==='bam.muses'){
        if(msg.op==='getGlobalUiSettings')return {ok:true,data:await globalThis.BAMGetGlobalUiSettings()};
        if(msg.op==='setGlobalUiSettings')return {ok:true,data:await globalThis.BAMSetGlobalUiSettings(msg)};
        if(!musesTasks)return {ok:false,error:'Muses 模块未初始化'};
        if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();
        return {ok:true,data:await musesTasks.dispatch(msg)};
      }
      if(msg.type==='bam.musesImage'){
        if(!musesImageTasks)return {ok:false,error:'Muse 生图模块未初始化'};
        if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();
        return {ok:true,data:await musesImageTasks.dispatch(msg)};
      }
      if(msg.type==='bam.heygen'){
        if(!heygenTasks)return {ok:false,error:'HeyGen 模块未初始化'};
        if(msg.op&&!READ_ONLY_TASK_OPS.has(msg.op))bumpTasksVersion();
        return {ok:true,data:await heygenTasks.dispatch(msg)};
      }
      if(msg.type==='bam.gemini')return {ok:true,data:await gemini.dispatch(msg)};
      if(msg.type==='bam.elevenlabs')return {ok:true,data:elevenLabs?await elevenLabs.dispatch(msg):null};
      if(msg.type==='bam.vault'){
        const res=await BAMVault.dispatch(msg);
        if(msg.op==='lock'){
          try{museBridge?.lockVaultSecrets?.();}catch(_){}
        }
        if(museTeam&&(msg.op==='unlock'||msg.op==='setPassword')&&res?.ok!==false){
          museTeam.invalidateCloudCache?.();
          void museTeam.dispatch({op:'syncCloudVideos'}).then(()=>browser.runtime.sendMessage({event:'bam.workbench.changed',reason:'cloud_unlocked'}).catch(()=>{})).catch(()=>{});
        }
        return {ok:true,data:res};
      }
      if(msg.type==='bam.backup')return {ok:true,data:await backup.dispatch(msg)};
      if(msg.type==='bam.flowDiagnose')return {ok:true,data:await flowDiagnose.run(msg.win,msg.deep===true)};
      if(msg.type==='bam.accounts.membership.changed'){
        await triggerAccountRefreshes();
        browser.runtime.sendMessage({
          event:'bam.accounts.membership.changed',
          ...(msg.platformId?{platformId:msg.platformId}:{}),
          ...(Array.isArray(msg.ids)?{ids:msg.ids}:{}),
          reason:String(msg.reason||'manual'),
          _bgForwarded:true
        }).catch(()=>{});
        return {ok:true,data:{refreshed:true}};
      }
      const preGroupName=(keepassVault&&(msg.type==='bam.group.rename'||msg.type==='bam.group.remove')&&msg.id&&typeof engine.getGroupName==='function')
        ?engine.getGroupName(msg.id):'';
      let dispatchMsg={...msg,type:msg.type.slice(4)};
      if(msg.type==='bam.account.delete'&&!msg.permanent&&!Array.isArray(msg.softIds)){
        const reqIds=Array.isArray(msg.ids)?msg.ids.map(x=>String(x||'').trim()).filter(Boolean):[];
        if(reqIds.length){
          const softSet=new Set();
          try{
            const bound=keepassVault&&typeof keepassVault.getBoundContainerIds==='function'?keepassVault.getBoundContainerIds():[];
            if(Array.isArray(bound)){
              const boundSet=new Set(bound.map(x=>String(x||'').trim()).filter(Boolean));
              for(const id of reqIds)if(boundSet.has(id))softSet.add(id);
            }
          }catch(_){}
          try{
            const emailMap=flowTasks&&typeof flowTasks.getEmailMap==='function'?await flowTasks.getEmailMap():null;
            if(emailMap&&typeof emailMap==='object'){
              for(const id of reqIds)if(emailMap[id])softSet.add(id);
            }
          }catch(_){}
          if(softSet.size)dispatchMsg.softIds=[...softSet];
        }
      }
      const isMembershipOp=MEMBERSHIP_ENGINE_OPS.has(msg.type);
      if(isMembershipOp){
        lastMembershipRefreshAt=Date.now();
        dispatchMsg._skipEmitMembership=true;
      }
      const data=await engine.dispatch(dispatchMsg);
      if(keepassVault){
        if(msg.type==='bam.account.rename'&&msg.id&&msg.label&&msg._fromVault!==true){
          await keepassVault.onContainerRenamed(msg.id,String(msg.label).trim()).catch(()=>{});
        }else if(msg.type==='bam.account.delete'&&Array.isArray(data?.deleted)&&data.deleted.length&&typeof keepassVault.onContainersDeleted==='function'){
          const vaultSync=await keepassVault.onContainersDeleted(data.deleted).catch(()=>null);
          if(vaultSync)data.vaultSync=vaultSync;
        }else if(msg.type==='bam.group.create'&&msg.name&&typeof keepassVault.onSidebarGroupCreated==='function'){
          keepassVault.onSidebarGroupCreated(String(msg.name).trim()).catch(()=>{});
        }else if(msg.type==='bam.group.rename'&&preGroupName&&msg.name&&typeof keepassVault.onSidebarGroupRenamed==='function'){
          keepassVault.onSidebarGroupRenamed(preGroupName,String(msg.name).trim()).catch(()=>{});
        }else if(msg.type==='bam.group.remove'&&preGroupName&&typeof keepassVault.onSidebarGroupRemoved==='function'){
          keepassVault.onSidebarGroupRemoved(preGroupName).catch(()=>{});
        }else if(msg.type==='bam.account.move'&&Array.isArray(msg.ids)&&msg.ids.length&&typeof keepassVault.onSidebarAccountsMoved==='function'){
          const targetName=typeof engine.getGroupName==='function'?engine.getGroupName(msg.groupId):'';
          keepassVault.onSidebarAccountsMoved(msg.ids,targetName).catch(()=>{});
        }else if((msg.type==='bam.group.move'||msg.type==='bam.group.reorder')&&typeof engine.getGroupOrder==='function'&&typeof keepassVault.onSidebarGroupsReordered==='function'){
          keepassVault.onSidebarGroupsReordered(engine.getGroupOrder()).catch(()=>{});
        }
      }
      if(isMembershipOp){
        if(msg.type==='bam.account.detectAuthTypes'&&!data?.changed){
          return {ok:true,data};
        }
        await triggerAccountRefreshes().catch(()=>{});
        browser.runtime.sendMessage({
          event:'bam.accounts.membership.changed',
          reason:dispatchMsg.type,
          ...(msg.platformId?{platformId:msg.platformId}:{}),
          _bgForwarded:true
        }).catch(()=>{});
      }
      return {ok:true,data};
    } catch(err){
      return {ok:false,error:String(err?.message||err)};
    }
  })();
});
globalThis.__bamMainReady=true; // boot-guard.js stops answering: the real listener above is now registered
browser.runtime.sendMessage({event:'bam.changed',win:null}).catch(()=>{});
engine.ready.then(()=>browser.runtime.sendMessage({event:'bam.changed',win:null}).catch(()=>{})).catch(()=>{});
browser.browserAction.onClicked.addListener(() => browser.sidebarAction.open().catch(()=>{}));
// Show only the viewed account's tabs in the top strip, always (nobody has to switch it on).
// The engine still turns it off by itself on a non-account page; it is switched on again at the next account tab.
const autoTimers=new Map();
let topFilterCached=null;
// 设置 → 浏览器 → “顶部标签只显示当前账号” (on unless switched off).
const topFilterOn=async()=>{
  if(topFilterCached!==null)return topFilterCached;
  try{topFilterCached=(await browser.storage.local.get('topFilter')).topFilter!==false;}catch(_){topFilterCached=true;}
  return topFilterCached;
};
browser.storage.onChanged.addListener((ch,area)=>{
  if(area==='local'&&ch.bam_rebuild_prefs){
    schedulePrefsMembershipRefresh();
  }
  if(area==='local'&&ch.topFilter){
    topFilterCached=ch.topFilter.newValue!==false;
    browser.windows.getAll({windowTypes:['normal']}).then(ws=>ws.forEach(w=>autoFilter(w.id))).catch(()=>{});
  }
  if(area==='local'&&ch.bam_sidebar_cred_auto_close){
    sidebarCredAutoClose=ch.bam_sidebar_cred_auto_close.newValue!==false;
  }
  if(area==='local'&&ch.bam_auto_send_to_review){
    const wasOn=ch.bam_auto_send_to_review.oldValue===true||globalAutoSendToReview;
    const nextOn=ch.bam_auto_send_to_review.newValue===true;
    if(nextOn&&!wasOn){
      autoReviewToggleReady=(async()=>{
        await ensureAutoReviewReady();
        await seedExistingDoneTasksToAutoReviewed();
        globalAutoSendToReview=true;
      })().catch(()=>{ globalAutoSendToReview=true; });
    }else{
      globalAutoSendToReview=nextOn;
    }
  }
});

// Global UI settings & Local-First Auto-Send-To-Review completion watcher
const AUTO_REVIEWED_IDS_KEY='bam_auto_reviewed_ids_v1';
const AUTO_REVIEWED_SEEDED_KEY='bam_auto_reviewed_ids_seeded_v1';
const AUTO_REVIEWED_CAP=2000;
let globalAutoSendToReview=false;
let sidebarCredAutoClose=true;
let globalUiSettingsLoaded=false;
let globalUiSettingsPromise=null;
let autoReviewedIds=new Set();
let autoReviewedLoaded=false;
let autoReviewedLoadPromise=null;
let autoReviewToggleReady=Promise.resolve();
let autoReviewSweepRunning=false;
let autoReviewSweepAgain=false;
let lastAutoReviewSweepAt=0;
let hadActiveOnAutoReviewTick=false;
const autoReviewInFlight=new Set();

async function ensureGlobalUiSettingsLoaded(){
  if(globalUiSettingsLoaded)return;
  if(globalUiSettingsPromise)return globalUiSettingsPromise;
  globalUiSettingsPromise=(async()=>{
    try{
      const stored=await browser.storage.local.get(['bam_auto_send_to_review','bam_sidebar_cred_auto_close']);
      globalAutoSendToReview=stored?.bam_auto_send_to_review===true;
      sidebarCredAutoClose=stored?.bam_sidebar_cred_auto_close!==false;
    }catch(_){
      globalAutoSendToReview=false;
      sidebarCredAutoClose=true;
    }
    globalUiSettingsLoaded=true;
  })();
  try{await globalUiSettingsPromise;}finally{if(!globalUiSettingsLoaded)globalUiSettingsPromise=null;}
}

async function persistAutoReviewedIds(extra={}){
  let arr=[...autoReviewedIds];
  if(arr.length>AUTO_REVIEWED_CAP){
    arr=arr.slice(-AUTO_REVIEWED_CAP);
    autoReviewedIds=new Set(arr);
  }
  try{
    await browser.storage.local.set({[AUTO_REVIEWED_IDS_KEY]:arr,...extra});
  }catch(_){}
}

async function seedExistingDoneTasksToAutoReviewed(){
  try{
    const all=await rawCombinedTasks();
    for(const t of all){
      if(t&&t.id&&(t.status==='done'||t.status==='completed')){
        autoReviewedIds.add(t.id);
      }
    }
    await persistAutoReviewedIds({[AUTO_REVIEWED_SEEDED_KEY]:true});
  }catch(_){}
}

async function ensureAutoReviewReady(){
  await ensureGlobalUiSettingsLoaded();
  if(autoReviewedLoaded)return;
  if(autoReviewedLoadPromise)return autoReviewedLoadPromise;
  autoReviewedLoadPromise=(async()=>{
    let seeded=false;
    try{
      const stored=await browser.storage.local.get([AUTO_REVIEWED_IDS_KEY,AUTO_REVIEWED_SEEDED_KEY]);
      const rawIds=stored?.[AUTO_REVIEWED_IDS_KEY];
      if(Array.isArray(rawIds)){
        autoReviewedIds=new Set(rawIds.slice(-AUTO_REVIEWED_CAP).map(x=>String(x||'')).filter(Boolean));
      }
      seeded=stored?.[AUTO_REVIEWED_SEEDED_KEY]===true;
    }catch(_){}
    if(!seeded){
      await seedExistingDoneTasksToAutoReviewed();
    }
    autoReviewedLoaded=true;
  })();
  try{await autoReviewedLoadPromise;}finally{if(!autoReviewedLoaded)autoReviewedLoadPromise=null;}
}

globalThis.BAMGetGlobalUiSettings=async()=>{
  await ensureGlobalUiSettingsLoaded();
  return {autoSendToReview:globalAutoSendToReview,sidebarCredAutoClose};
};

globalThis.BAMSetGlobalUiSettings=async(patch={})=>{
  await ensureAutoReviewReady();
  const toSave={};
  if(patch.autoSendToReview!==undefined){
    const nextOn=patch.autoSendToReview===true;
    if(nextOn&&!globalAutoSendToReview){
      autoReviewToggleReady=(async()=>{
        await seedExistingDoneTasksToAutoReviewed();
        globalAutoSendToReview=true;
      })().catch(()=>{ globalAutoSendToReview=true; });
      await autoReviewToggleReady;
    }else{
      globalAutoSendToReview=nextOn;
    }
    toSave.bam_auto_send_to_review=nextOn;
  }
  if(patch.sidebarCredAutoClose!==undefined){
    sidebarCredAutoClose=patch.sidebarCredAutoClose!==false;
    toSave.bam_sidebar_cred_auto_close=sidebarCredAutoClose;
  }
  if(Object.keys(toSave).length){
    await browser.storage.local.set(toSave).catch(()=>{});
  }
  return {autoSendToReview:globalAutoSendToReview,sidebarCredAutoClose};
};

function formatAutoReviewYyyyMmDd(ts){
  const d=new Date(Number(ts)||Date.now());
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function formatAutoReviewMmDd(ts){
  const d=new Date(Number(ts)||Date.now());
  return `${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function cleanAutoReviewSeg(raw,fallback='default'){
  let v=String(raw??'')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_')
    .replace(/^[\s.]+|[\s.]+$/g,'')
    .slice(0,60)
    .replace(/[\s.]+$/g,'');
  if(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(v))v='_'+v;
  return v||fallback;
}

function guessAutoReviewExt(url,task){
  const m=/\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(String(url||''));
  if(m&&/^(mp4|webm|mov|mkv|png|jpe?g|webp|gif|mp3|wav)$/i.test(m[1]))return '.'+m[1].toLowerCase();
  if(task?.platform==='nanobanana'||task?.platform==='gpt'||task?.platform==='muses_image')return '.png';
  return '.mp4';
}

function isAbsoluteLocalPath(p){
  const s=String(p||'').trim();
  return /^[a-zA-Z]:[\\/]/.test(s)||s.startsWith('\\\\')||s.startsWith('/');
}

async function waitAutoReviewDownload(dlId,timeoutMs=180000){
  if(!browser.downloads?.search)return '';
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    const list=await browser.downloads.search({id:dlId}).catch(()=>[]);
    const d=Array.isArray(list)?list[0]:list;
    if(d?.state==='complete'&&d.exists!==false&&d.filename)return String(d.filename).trim();
    if(d?.state==='interrupted')return '';
    await new Promise(r=>{const tm=setTimeout(r,350);tm?.unref?.();});
  }
  return '';
}

async function autoSendTaskToReview(t){
  let localPath=String(t.file||t.filePath||t.localFile||'').trim();
  if(t.downloadId!=null&&(!localPath||!isAbsoluteLocalPath(localPath))&&browser.downloads?.search){
    const items=await browser.downloads.search({id:Number(t.downloadId)}).catch(()=>[]);
    const d=Array.isArray(items)?items[0]:items;
    if(d?.filename)localPath=String(d.filename).trim();
  }
  const httpUrl=String(t.cloudVideoUrl||t.videoUrl||t.outputUrl||'').trim();
  if(!localPath&&/^https?:\/\//i.test(httpUrl)&&browser.downloads?.download){
    const yyyyMmDd=formatAutoReviewYyyyMmDd(t.doneAt||t.completedAt||Date.now());
    const safeBatch=cleanAutoReviewSeg(t.batchName||t.productName||'默认批次','默认批次');
    const seq=String(t.seq||t.segNo||t.segIndex||1).padStart(2,'0');
    const safeName=cleanAutoReviewSeg(t.name||t.productName||t.id,'video');
    const plat=cleanAutoReviewSeg(t.platform||'flow','flow');
    const ext=guessAutoReviewExt(httpUrl,t);
    const filename=`FlowVideos/${yyyyMmDd}/${safeBatch}/${seq}_${safeName}_${plat}${ext}`;
    const dlId=await browser.downloads.download({
      url:httpUrl,
      filename,
      conflictAction:'uniquify',
      saveAs:false
    }).catch(()=>null);
    if(dlId!=null){
      const resolved=await waitAutoReviewDownload(dlId);
      if(resolved)localPath=resolved;
    }
  }
  const cloudVideoUrl=String(t.driveViewUrl||t.cloudVideoUrl||t.videoUrl||t.outputUrl||'').trim();
  if(!localPath&&!cloudVideoUrl)return;
  const mmDd=formatAutoReviewMmDd(t.doneAt||t.completedAt||Date.now());
  const batch=`${mmDd} · ${t.batchName||t.productName||'默认批次'}`;
  const slot=t.productId
    ?`seg${t.segNo||t.segIndex||1}_c${t.copy||1}_v${t.version||1}`
    :String(t.name||t.productName||t.id);
  await museTeam?.dispatch?.({
    op:'sendToReview',
    batch,
    slot,
    stageType:'raw',
    consoleTaskId:t.id,
    localPath,
    cloudVideoUrl,
    platform:t.platform||'flow',
    originAccountId:t.accountId||t.account||'',
    title:t.name||t.productName||t.id,
    prompt:t.prompt||''
  });
}

function hasAnyActiveGenerationTask(){
  return (flowTasks.activeCount?flowTasks.activeCount()>0:false)
    ||(flowPaidTasks&&flowPaidTasks.activeCount?flowPaidTasks.activeCount()>0:false)
    ||(vidsTasks&&vidsTasks.activeCount?vidsTasks.activeCount()>0:false)
    ||(nbTasks?nbTasks.activeCount()>0:false)
    ||(gptTasks?gptTasks.activeCount()>0:false)
    ||(dolaTasks?dolaTasks.activeCount()>0:false)
    ||(RH_ON&&rhTasks.activeCount?rhTasks.activeCount()>0:false)
    ||(HF_ON&&hfTasks&&hfTasks.activeCount?hfTasks.activeCount()>0:false)
    ||(DM_ON&&dmTasks&&dmTasks.activeCount?dmTasks.activeCount()>0:false)
    ||(musesTasks&&musesTasks.activeCount?musesTasks.activeCount()>0:false)
    ||(musesImageTasks&&musesImageTasks.activeCount?musesImageTasks.activeCount()>0:false)
    ||(heygenTasks&&heygenTasks.activeCount?heygenTasks.activeCount()>0:false)
    ||(getColabActiveTaskCount()>0);
}

async function sweepAutoSendToReview(){
  await autoReviewToggleReady;
  await ensureAutoReviewReady();
  if(!museTeam?.dispatch)return;
  if(autoReviewSweepRunning){
    autoReviewSweepAgain=true;
    return;
  }
  autoReviewSweepRunning=true;
  lastAutoReviewSweepAt=Date.now();
  try{
    const all=await rawCombinedTasks();
    for(const t of all){
      if(!t||!t.id)continue;
      if(t.status!=='done'&&t.status!=='completed')continue;
      if(autoReviewedIds.has(t.id)||autoReviewInFlight.has(t.id))continue;
      const wantReview=t.autoSendToReview===true||(t.autoSendToReview!==false&&globalAutoSendToReview);
      if(!wantReview)continue;
      autoReviewInFlight.add(t.id);
      autoReviewedIds.add(t.id);
      await persistAutoReviewedIds();
      try{
        await autoSendTaskToReview(t);
      }catch(err){
        try{flowTasks.dispatch({op:'log',lvl:'warn',where:'auto-review',msg:`自动送审失败 (${t.name||t.id}): ${err?.message||err}`});}catch(_){}
      }finally{
        autoReviewInFlight.delete(t.id);
      }
    }
  }finally{
    autoReviewSweepRunning=false;
    if(autoReviewSweepAgain){
      autoReviewSweepAgain=false;
      void sweepAutoSendToReview();
    }
  }
}

void ensureAutoReviewReady().catch(()=>{});
// Idle Zero-Timer Sleep: auto-review sweep timer runs ONLY while active tasks exist and clears immediately when idle.
let autoReviewSweepTimer=null;
let gdriveKickTimer=null;
let delayedStorageSlimTimer=null;
function scheduleGdriveScan(){
  if(!gdrive?.scanNow||gdriveKickTimer)return;
  gdriveKickTimer=setTimeout(()=>{
    gdriveKickTimer=null;
    void gdrive.scanNow().catch(()=>{});
  },600);
  gdriveKickTimer?.unref?.();
}
function stopAutoReviewSweepTimer(){
  if(autoReviewSweepTimer){
    clearInterval(autoReviewSweepTimer);
    autoReviewSweepTimer=null;
  }
}
function tickAutoReviewSweep(){
  const anyActive=hasAnyActiveGenerationTask();
  if(anyActive){
    hadActiveOnAutoReviewTick=true;
    void sweepAutoSendToReview().catch(()=>{});
    return;
  }
  if(hadActiveOnAutoReviewTick||lastAutoReviewSweepAt<lastTaskMutationAt){
    hadActiveOnAutoReviewTick=false;
    void sweepAutoSendToReview().catch(()=>{});
  }
  stopAutoReviewSweepTimer();
}
function scheduleAutoReviewPump(){
  const anyActive=hasAnyActiveGenerationTask();
  if(anyActive){
    hadActiveOnAutoReviewTick=true;
    if(!autoReviewSweepTimer){
      autoReviewSweepTimer=setInterval(tickAutoReviewSweep,2500);
      autoReviewSweepTimer?.unref?.();
    }
    return;
  }
  if(hadActiveOnAutoReviewTick||lastAutoReviewSweepAt<lastTaskMutationAt){
    hadActiveOnAutoReviewTick=false;
    void sweepAutoSendToReview().catch(()=>{});
  }
  stopAutoReviewSweepTimer();
}

// Idempotent storage slimming migration (bam_storage_slim_v1) + delayed post-completion auto-slim
const STORAGE_SLIM_KEY='bam_storage_slim_v1';
let storageSlimInFlight=null;
async function runStorageSlimMigration({force=false}={}){
  if(storageSlimInFlight)return storageSlimInFlight;
  storageSlimInFlight=(async()=>{
    const stored=await browser.storage.local.get(STORAGE_SLIM_KEY).catch(()=>({}));
    if(!force&&stored?.[STORAGE_SLIM_KEY]?.done===true){
      return {ok:true,skipped:true,alreadyDone:true,prev:stored[STORAGE_SLIM_KEY]};
    }
    let cacheDeleted=false;
    try{
      if(typeof caches!=='undefined'&&typeof caches.delete==='function'){
        cacheDeleted=await caches.delete('bam_wb_video_cache_v1').catch(()=>false);
      }
    }catch(_){}
    try{localStorage.removeItem('bam_wb_video_lru_v1');}catch(_){}
    const dbStats=globalThis.BAMFlowDB?.slimCompletedTaskMedia
      ? await globalThis.BAMFlowDB.slimCompletedTaskMedia().catch(e=>({ok:false,error:String(e?.message||e)}))
      : {ok:false,skipped:true};
    let rhStats=null;
    try{
      if(RH_ON&&rhTasks){
        if(typeof rhTasks.slimCompletedMedia==='function'){
          rhStats=await rhTasks.slimCompletedMedia().catch(e=>({ok:false,error:String(e?.message||e)}));
        }else if(typeof rhTasks.dispatch==='function'){
          rhStats=await rhTasks.dispatch({op:'slimStorage'}).catch(e=>({ok:false,error:String(e?.message||e)}));
        }
      }
    }catch(_){}
    try{globalThis._imgBlobCache?.clear?.();}catch(_){}
    try{await globalThis.BAMFlowDB?.clearMemoryCaches?.();}catch(_){}
    const record={
      done:true,
      version:1,
      at:Date.now(),
      cacheDeleted,
      dbStats,
      ...(rhStats?{rhStats}:{})
    };
    await browser.storage.local.set({[STORAGE_SLIM_KEY]:record}).catch(()=>{});
    return {ok:true,...record};
  })().finally(()=>{storageSlimInFlight=null;});
  return storageSlimInFlight;
}
globalThis.BAMRunStorageSlimV1=runStorageSlimMigration;
function scheduleDelayedStorageSlim(){
  if(delayedStorageSlimTimer)return;
  // Delay auto-slim after new completions settle (2h + 5m), never using an idle setInterval
  delayedStorageSlimTimer=setTimeout(()=>{
    delayedStorageSlimTimer=null;
    if(!hasAnyActiveGenerationTask()){
      void runStorageSlimMigration({force:true}).catch(()=>{});
    }
  },2*60*60*1000+5*60*1000);
  delayedStorageSlimTimer?.unref?.();
}
const bootStorageSlimTimer=setTimeout(()=>{
  void runStorageSlimMigration({force:false}).catch(()=>{});
},12000);
bootStorageSlimTimer?.unref?.();
const SIDEBAR_BOOT_ID=Date.now().toString(36);
const lastSidebarHealAt=new Map();
async function ensureSidebarPanelsAlive(targetWinId=null){
  if(!browser.sidebarAction?.setPanel||typeof browser.extension?.getViews!=='function')return;
  const wins=targetWinId!=null
    ?[await browser.windows.get(targetWinId).catch(()=>null)].filter(Boolean)
    :await browser.windows.getAll({windowTypes:['normal']}).catch(()=>[]);
  for(const w of wins){
    if(!w||w.type!=='normal'||w.id==null)continue;
    const nowMs=Date.now();
    if(nowMs-(lastSidebarHealAt.get(w.id)||0)<2500)continue;
    let open=true;
    if(typeof browser.sidebarAction.isOpen==='function'){
      open=await browser.sidebarAction.isOpen({windowId:w.id}).catch(()=>false);
    }
    if(!open)continue;
    let alive=false;
    try{alive=browser.extension.getViews({type:'sidebar',windowId:w.id}).length>0;}catch(_){alive=true;}
    if(alive)continue;
    lastSidebarHealAt.set(w.id,nowMs);
    const freshUrl=browser.runtime.getURL(`sidebar.html?b=${SIDEBAR_BOOT_ID}_${nowMs.toString(36)}`);
    await browser.sidebarAction.setPanel({windowId:w.id,panel:freshUrl}).catch(()=>{});
  }
}
for(const ms of [350,1500,4500,12000]){
  const tm=setTimeout(()=>ensureSidebarPanelsAlive().catch(()=>{}),ms);
  tm?.unref?.();
}
browser.windows.onRemoved.addListener(win=>{clearTimeout(autoTimers.get(win));autoTimers.delete(win);lastSidebarHealAt.delete(win);});
function autoFilter(win){
  if(win==null||win<0)return;
  clearTimeout(autoTimers.get(win));
  autoTimers.set(win,setTimeout(async()=>{
    autoTimers.delete(win);
    try{
      await engine.ready;
      const wInfo=await browser.windows.get(win).catch(()=>null);
      if(!wInfo||wInfo.type!=='normal')return;
      if(!(await topFilterOn())){if(engine.state(win).filter)await engine.toggleFilter(win,false);return;}
      if(!engine.state(win).filter)await engine.toggleFilter(win,true);
    }catch(_){/* not an account tab: nothing to filter */}
  },100));
}
browser.tabs.onActivated.addListener(i=>autoFilter(i.windowId));
browser.tabs.onCreated.addListener(t=>autoFilter(t.windowId));
browser.windows.onFocusChanged.addListener(w=>{
  autoFilter(w);
  if(w!=null&&w>=0)ensureSidebarPanelsAlive(w).catch(()=>{});
});
for(const ms of [500,3000])setTimeout(()=>browser.windows.getAll({windowTypes:['normal']}).then(ws=>ws.forEach(w=>autoFilter(w.id))).catch(()=>{}),ms);

if (browser.webRequest?.onBeforeSendHeaders?.addListener) {
  const oauthHeaderEnc = new TextEncoder();
  browser.webRequest.onBeforeSendHeaders.addListener(
    async d => {
      try {
        if (!d?.url || !d.cookieStoreId || !/^firefox-container-\d+$/.test(d.cookieStoreId)) {
          return {};
        }
        const reqUrl = new URL(d.url);
        if (reqUrl.pathname !== '/oauth/authorize') return {};
        if (typeof museBridge?.getCredentials !== 'function') return {};
        const creds = await museBridge.getCredentials().catch(() => null);
        if (!creds?.workerUrl) return {};
        const workerOrigin = new URL(creds.workerUrl).origin;
        if (reqUrl.origin !== workerOrigin) return {};
        const secret = String(creds.apiKey || creds.museToken || creds.bridgeSecret || '').trim();
        if (!secret) return {};
        const keyHashBuf = await crypto.subtle.digest('SHA-256', oauthHeaderEnc.encode(secret));
        const keyHash = Array.from(new Uint8Array(keyHashBuf), b => b.toString(16).padStart(2, '0')).join('');
        const ts = String(Date.now());
        const hmacKey = await crypto.subtle.importKey(
          'raw',
          oauthHeaderEnc.encode(keyHash),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign']
        );
        const sigBuf = await crypto.subtle.sign(
          'HMAC',
          hmacKey,
          oauthHeaderEnc.encode(`${d.cookieStoreId}:${ts}`)
        );
        const sig = Array.from(new Uint8Array(sigBuf), b => b.toString(16).padStart(2, '0')).join('');
        const filtered = (d.requestHeaders || []).filter(h => {
          const n = String(h?.name || '').toLowerCase();
          return n !== 'x-bam-oauth-container'
            && n !== 'x-bam-oauth-ts'
            && n !== 'x-bam-oauth-keyhash'
            && n !== 'x-bam-oauth-sig';
        });
        filtered.push(
          { name: 'X-BAM-OAuth-Container', value: d.cookieStoreId },
          { name: 'X-BAM-OAuth-Ts', value: ts },
          { name: 'X-BAM-OAuth-KeyHash', value: keyHash },
          { name: 'X-BAM-OAuth-Sig', value: sig }
        );
        return { requestHeaders: filtered };
      } catch (_) {
        return {};
      }
    },
    {
      urls: ['https://*.workers.dev/oauth/authorize*', 'https://*/oauth/authorize*'],
      types: ['main_frame', 'sub_frame']
    },
    ['blocking', 'requestHeaders']
  );
}

// 严格拦截发往阿里 DNS 及中国大陆 DoH 的请求
if (browser.webRequest?.onBeforeRequest?.addListener) {
  browser.webRequest.onBeforeRequest.addListener(
    () => ({ cancel: true }),
    {
      urls: [
        '*://*.alidns.com/*',
        '*://223.5.5.5/*',
        '*://223.6.6.6/*',
        '*://doh.pub/*',
        '*://dns.pub/*',
        '*://dot.pub/*',
        '*://*.dnspod.cn/*',
        '*://119.29.29.29/*',
        '*://114.114.114.114/*',
        '*://180.76.76.76/*',
        '*://1.12.12.12/*',
        '*://120.53.53.53/*',
        '*://doh.360.cn/*',
        '*://*.rubyfish.cn/*'
      ]
    },
    ['blocking']
  );
}
