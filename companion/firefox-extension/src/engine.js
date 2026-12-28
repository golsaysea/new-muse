/* Firefox tabs are the truth. Window queues coordinate every browser operation;
 * session-bound visibility markers are managed only by visibility.js. */
(function(root){
'use strict';
const M=root.BAMModel;
const SKIP_VAULT_GROUPS=new Set(['','根目录','默认分组','未分组']);
const GOOGLE_AUTH_COOKIE_NAMES=new Set([
  'SID','SAPISID','__Secure-1PSID','__Secure-3PSID',
  '__Secure-1PAPISID','__Secure-3PAPISID',
  'HSID','SSID','LSID','__Host-1PLSID','__Host-3PLSID'
]);
const DETECT_AUTH_TTL_MS=5*60*1000;
function createEngine(api){
  let prefs=M.normalize({}),ready,globalWarning='';
  const workspaces=new Map(),windowLocks=new Map(),prefsLock=new Map();
  const lastViewed=new Map(),eventVersions=new Map(),lastViewedVersion=new Map(),intents=new Map();
  const batches=new Map();
  // Event-derived predecessors, scoped to each window; never a UI-selected account.
  const activeTabs=new Map(),predecessors=new Map();
  const ordinaryCreates=new Set(),ordinaryTabs=new Set();
  const hiddenWorkers=new Set();
  const deletingIds=new Set();
  const visibility=root.BAMVisibility.createVisibility(api);
  const discarder=typeof root.BAMVisibility.createIdleTabDiscarder==='function'
    ?root.BAMVisibility.createIdleTabDiscarder(api,{
      isProtectedTab:tab=>Boolean(tab&&deletingIds.has(tab.cookieStoreId))
    })
    :null;
  const syncDiscarderTabs=async()=>{
    if(!discarder)return;
    try{
      const allTabs=await api.tabs.query({});
      discarder.syncTabs(allTabs);
    }catch(_){}
  };
  const isFlowPaidGroupName=name=>{
    const reg=PR();
    if(reg&&typeof reg.isFlowPaidGroupName==='function')return reg.isFlowPaidGroupName(name);
    return /flow[\s_-]*(付费|paid)|(付费|paid)[\s_-]*flow/i.test(String(name||'').trim());
  };
  const EXPLICIT_GROUP_PLATFORM_PATTERNS=[
    [/\bmuses?\b/i,'muses'],
    [/\bheygen\b/i,'heygen'],
    [/\bdreamina\b|即梦/i,'dreamina'],
    [/\bcolab\b/i,'colab'],
    [/\bhiggsfield\b/i,'higgsfield'],
    [/\bvids\b/i,'vids'],
    [/\b(?:chatgpt|gpt)\b/i,'gpt'],
    [/\bdola\b/i,'dola'],
    [/\brunninghub\b/i,'runninghub'],
    [/^flow(?:\s*(?:免费|free))?$/i,'flow']
  ];
  const autoPlatformsForGroupName=(groupName,authType='unknown')=>{
    const g=String(groupName||'').trim();
    if(!g||SKIP_VAULT_GROUPS.has(g)||/^google$/i.test(g))return [];
    const reg=PR();
    let raw=[];
    if(isFlowPaidGroupName(g)){
      raw=['flow_paid'];
    }else{
      if(reg&&typeof reg.deriveLegacyPlatforms==='function'){
        const sentinel=reg.deriveLegacyPlatforms('__bam_generic_group__','',authType);
        const derived=reg.deriveLegacyPlatforms(g,'',authType);
        if(Array.isArray(derived)&&JSON.stringify(derived)!==JSON.stringify(sentinel)){
          raw=derived;
        }
      }
      if(!raw.length){
        for(const [re,pid] of EXPLICIT_GROUP_PLATFORM_PATTERNS){
          if(re.test(g)){raw=[pid];break;}
        }
      }
    }
    const seenP=new Set(),out=[];
    for(const p of raw){
      const pid=reg?reg.canonicalPlatform(p):String(p||'').trim().toLowerCase();
      if(!pid||seenP.has(pid))continue;
      seenP.add(pid);
      if(!reg||reg.isEligible(authType,pid))out.push(pid);
    }
    return out;
  };
  const ensureFlowPaidPlatformOnAccount=(prefsObj,cid,knownEmailsMap)=>{
    const cur=prefsObj.accounts[cid]||{};
    if(cur.recycled===true)return false;
    const reg=PR();
    const email=(knownEmailsMap&&knownEmailsMap[cid])||cur.email||'';
    const effAuth=reg&&typeof reg.resolveAuthType==='function'
      ?reg.resolveAuthType(cid,{prefs:prefsObj,email,hasGoogleCookie:cur.hasGoogleCookie})
      :'unknown';
    if(reg&&typeof reg.isEligible==='function'&&!reg.isEligible(effAuth,'flow_paid'))return false;
    const prevPlats=Array.isArray(cur.platforms)
      ?cur.platforms.map(p=>reg?reg.canonicalPlatform(p):String(p||'').trim().toLowerCase()).filter(Boolean)
      :[];
    if(prevPlats.includes('flow_paid')&&cur.platformsMigratedV1===true)return false;
    const nextPlats=prevPlats.includes('flow_paid')?prevPlats:[...prevPlats,'flow_paid'];
    prefsObj.accounts[cid]={...cur,platforms:nextPlats,platformsMigratedV1:true};
    return true;
  };
  const key=(win,id)=>`${win}:${id}`;
  const message=e=>String(e?.message||e);
  const uniqueIds=ids=>[...new Set(Array.isArray(ids)?ids:[])];
  const PR=()=>root.BAMPlatformRegistry;
  const getKnownEmails=()=>{try{return root.BAMContainerCoordinator?.getAllKnownEmails?.()||{};}catch(_){return {};}};
  function emitMembershipChanged(extra){api.runtime.sendMessage({event:'bam.accounts.membership.changed',...(extra||{})}).catch(()=>{});}
  const state=win=>{if(!workspaces.has(win))workspaces.set(win,{filter:false,targetId:null,error:''});return workspaces.get(win);};
  const serialize=(map,k,fn)=>{
    const job=(map.get(k)||Promise.resolve()).catch(()=>{}).then(fn);
    const marker=job.catch(()=>{});map.set(k,marker);
    marker.finally(()=>{if(map.get(k)===marker)map.delete(k);});return job;
  };
  const getTabs=win=>api.tabs.query({windowId:win});
  const getContainers=()=>api.contextualIdentities.query({});
  const isConsole=t=>!!(t&&(/\/(?:tasks|workbench)\.html(\b|#|\?|$)/.test(t.url||'')||(t.pinned&&(t.title==='控制台'||/^审片台/.test(t.title||'')))));
  const assertId=(id,cs)=>{if(deletingIds.has(id))throw Error('账号正在删除，请稍候');if(prefs.accounts?.[id]?.recycled===true)throw Error('账号已在回收站，请先还原');if(!cs.some(c=>c.cookieStoreId===id))throw Error('账号容器不存在或已删除');};
  const emptyBatch=()=>({running:false,paused:false,cancel:false,done:0,total:0,failures:[],skipped:new Set()});
  const batchState=win=>{if(!batches.has(win))batches.set(win,emptyBatch());return batches.get(win);};
  function emit(win){api.runtime.sendMessage({event:'bam.changed',win}).catch(()=>{});}
  const pendingNotifications=new Set();let notifyTimer;
  function notify(win){
    pendingNotifications.add(win);
    if(notifyTimer)return; // Bounded coalescing, not starvation under continuous updates.
    notifyTimer=setTimeout(()=>{notifyTimer=null;
      if(pendingNotifications.has(null))emit(null);else for(const w of pendingNotifications)emit(w);
      pendingNotifications.clear();
    },80);
  }
  const pendingTabStates=new Set();let tabStateTimer=null;
  const consoleTabState=new Map();
  function notifyTabState(win){
    if(win==null)return;
    pendingTabStates.add(win);
    if(tabStateTimer)return;
    tabStateTimer=setTimeout(async()=>{
      tabStateTimer=null;
      const wins=[...pendingTabStates];
      pendingTabStates.clear();
      for(const w of wins){
        try{
          const tabs=await getTabs(w);
          await resolveHiddenWorkers(tabs);
          const countsByStore={},runningByStore={};
          let activeAccountId=null;
          for(const t of tabs){
            const sid=t.cookieStoreId;
            if(!sid||sid==='firefox-default'||sid==='firefox-private')continue;
            if(prefs.accounts?.[sid]?.recycled===true)continue;
            runningByStore[sid]=true;
            if(!(t.hidden&&(hiddenWorkers.has(t.id)||!visibility.owned(t.id)))){
              countsByStore[sid]=(countsByStore[sid]||0)+1;
            }else if(!(sid in countsByStore)){
              countsByStore[sid]=0;
            }
            if(t.active)activeAccountId=sid;
          }
          await api.runtime.sendMessage({event:'bam.tabState',win:w,activeAccountId,countsByStore,runningByStore});
        }catch(_){}
      }
    },50);
    tabStateTimer?.unref?.();
  }
  function remember(tab,seq=eventVersions.get(tab.windowId)||0){
    const k=key(tab.windowId,tab.cookieStoreId);
    if(seq>=(lastViewedVersion.get(k)||0)){lastViewedVersion.set(k,seq);lastViewed.set(k,tab.id);}
  }
  async function createOrdinaryBlank(win,active){
    ordinaryCreates.add(win);
    try{
      const tab=await api.tabs.create({windowId:win,cookieStoreId:'firefox-default',url:'about:blank',active});
      ordinaryTabs.add(tab.id);
      return tab;
    }finally{ordinaryCreates.delete(win);}
  }
  // Firefox may close the window (including hidden worker tabs) when its last
  // visible tab is removed. Make a survivor visible BEFORE any removal.
  async function ensureWindowSurvivor(win,removingIds,closingAccountId){
    const ws=state(win);
    if(ws.filter&&ws.targetId===closingAccountId){
      ws.filter=false;ws.targetId=null;
      await visibility.restore(win);
    }
    const live=await getTabs(win);
    if(!live.some(t=>!removingIds.has(t.id)&&!t.hidden)){
      await visibility.restore(win);
      if(!(await getTabs(win)).some(t=>!removingIds.has(t.id)&&!t.hidden)){
        await createOrdinaryBlank(win,false);
      }
    }
  }
  async function load(){
    const stored=await api.storage.local.get(['bam_rebuild_prefs','bam_rebuild_hidden']);
    prefs=M.normalize(stored.bam_rebuild_prefs);
    let prefsDirty=false;
    // 2026-11-04: the browser manager is the main product; its default page is empty (a new tab), not Flow. Once.
    if(!prefs.homeUrlCleared1){if(prefs.homeUrl==='https://flow.google.com/')prefs.homeUrl='';prefs.homeUrlCleared1=true;prefsDirty=true;}
    const cs=await getContainers().catch(()=>[]);
    for(const c of cs){
      if(!c?.cookieStoreId)continue;
      if(!prefs.accounts[c.cookieStoreId]?.vaultUid){
        prefs.accounts[c.cookieStoreId]={...(prefs.accounts[c.cookieStoreId]||{}),vaultUid:M.uid()};
        prefsDirty=true;
      }
    }
    const reg=PR();
    if(reg&&typeof reg.migrateLegacyGroupsOnce==='function'){
      const mig=reg.migrateLegacyGroupsOnce(prefs,cs,getKnownEmails());
      if(mig&&mig.changed)prefsDirty=true;
    }
    if(prefsDirty)await api.storage.local.set({bam_rebuild_prefs:prefs}).catch(()=>{});
    if(Object.values(stored.bam_rebuild_hidden||{}).some(ids=>Array.isArray(ids)&&ids.length))
      globalWarning='检测到旧版数字标签恢复记录，无法核实归属；请先从 Firefox 标签列表检查旧版隐藏标签。新版本不会按旧 ID 自动恢复。';
    const tabs=await api.tabs.query({}).catch(()=>[]);
    for(const tab of tabs.filter(t=>t.active)){
      remember(tab,0);
      if(!activeTabs.has(tab.windowId))activeTabs.set(tab.windowId,tab.id);
    }
    const seenWins=new Set();
    for(const win of new Set(tabs.map(t=>t.windowId))){
      seenWins.add(win);
      try{await visibility.restore(win);}catch(e){state(win).error=message(e);}
    }
    // Catch any session-restored window that appeared while earlier windows were restoring.
    for(const win of new Set((await api.tabs.query({}).catch(()=>[])).map(t=>t.windowId))){
      if(seenWins.has(win))continue;
      try{await visibility.restore(win);}catch(e){state(win).error=message(e);}
    }
    await syncDiscarderTabs();
  }
  async function resolveHiddenWorkers(tabs){
    for(const t of tabs)if(!t.hidden)hiddenWorkers.delete(t.id);
    const probe=tabs.filter(t=>t.hidden&&!visibility.owned(t.id)&&!hiddenWorkers.has(t.id));
    if(probe.length&&api.sessions?.getTabValue){
      await Promise.all(probe.map(async t=>{
        const mark=await api.sessions.getTabValue(t.id,'bamWorker').catch(()=>null);
        if(mark)hiddenWorkers.add(t.id);
      }));
    }
    return hiddenWorkers;
  }
  async function snapshot(win,opts={}){
    await ensureReady();
    const [cs,tabs]=await Promise.all([getContainers(),getTabs(win)]);
    await resolveHiddenWorkers(tabs);
    const slimSidebar=opts?.slimSidebar===true;
    const reg=slimSidebar?null:PR();
    const knownEmails=slimSidebar?null:getKnownEmails();
    if(!slimSidebar&&reg&&typeof reg.migrateLegacyGroupsOnce==='function'){
      const needsMig=cs.some(c=>c?.cookieStoreId&&prefs.accounts?.[c.cookieStoreId]?.platformsMigratedV1!==true);
      if(needsMig){
        await serialize(prefsLock,'prefs',async()=>{
          const next=M.normalize(prefs);
          const mig=reg.migrateLegacyGroupsOnce(next,cs,knownEmails);
          if(mig&&mig.changed){
            await api.storage.local.set({bam_rebuild_prefs:next}).catch(()=>{});
            prefs=next;
          }
        });
      }
    }
    const organized=M.organize(cs,prefs),actual=tabs.find(t=>t.active),ws=state(win);
    const byStore=new Map();for(const t of tabs){if(!byStore.has(t.cookieStoreId))byStore.set(t.cookieStoreId,[]);byStore.get(t.cookieStoreId).push(t);}
    const isRecycled=id=>prefs.accounts?.[id]?.recycled===true;
    const groupNameById=slimSidebar?null:new Map(organized.groups.map(g=>[g.id,g.id===M.UNGROUPED?'':g.name]));
    const membershipFields=slimSidebar
      ?a=>{
        const meta=prefs.accounts?.[a.id]||{};
        return {
          ...(meta.authType?{authType:meta.authType}:{}),
          ...(Array.isArray(meta.platforms)?{platforms:meta.platforms}:{})
        };
      }
      :a=>{
        const meta=prefs.accounts?.[a.id]||{};
        const authType=(meta.authType==='google'||meta.authType==='third_party_email'||meta.authType==='auto')?meta.authType:'auto';
        const email=knownEmails[a.id]||meta.email||'';
        const effectiveAuthType=reg&&typeof reg.resolveAuthType==='function'
          ?reg.resolveAuthType(a.id,{prefs,email,hasGoogleCookie:meta.hasGoogleCookie})
          :'unknown';
        let platforms;
        if(Array.isArray(meta.platforms)){
          const seenP=new Set();
          platforms=meta.platforms.map(p=>reg?reg.canonicalPlatform(p):String(p||'').trim().toLowerCase()).filter(p=>p&&!seenP.has(p)&&seenP.add(p));
        }else if(reg&&typeof reg.deriveLegacyPlatforms==='function'){
          platforms=reg.deriveLegacyPlatforms(groupNameById.get(a.groupId)||'',a.name||a.label||'',effectiveAuthType);
        }else{
          platforms=[];
        }
        return {
          authType,
          effectiveAuthType,
          platforms,
          ...(typeof meta.hasGoogleCookie==='boolean'?{hasGoogleCookie:meta.hasGoogleCookie}:{}),
          ...(meta.detectedAuthType?{detectedAuthType:meta.detectedAuthType}:{})
        };
      };
    const accounts=organized.items.filter(a=>!isRecycled(a.id)).map(a=>{
      const ts=byStore.get(a.id)||[],current=actual?.cookieStoreId===a.id;
      const userTs=ts.filter(t=>!(t.hidden&&(hiddenWorkers.has(t.id)||!visibility.owned(t.id))));
      return {...a,...membershipFields(a),running:ts.length>0,count:userTs.length,current,activeTabId:ts.find(t=>t.active)?.id??null,
        pinnedCount:userTs.filter(t=>t.pinned).length,status:current?'当前查看':ts.length?'后台运行':'未启动'};
    });
    const recycledAccounts=opts?.skipRecycled===true?[]:organized.items.filter(a=>isRecycled(a.id)).map(a=>{
      const meta=prefs.accounts?.[a.id]||{};
      return {...a,...membershipFields(a),recycled:true,recycledAt:meta.recycledAt||0,prevGroupId:meta.prevGroupId||'',running:false,count:0,current:false,activeTabId:null,pinnedCount:0,status:'已移入回收站'};
    });
    const {skipped,...b}=batchState(win);
    return {groups:organized.groups,accounts,recycledAccounts,total:accounts.length,
      actualAccountId:cs.some(c=>c.cookieStoreId===actual?.cookieStoreId&&!isRecycled(c.cookieStoreId))?actual.cookieStoreId:null,
      filter:ws.filter,filteredAccountId:ws.targetId,hiddenCount:visibility.count(tabs),
      warning:globalWarning,error:ws.error,pendingRecovery:visibility.pending(tabs),
      batch:{...b,failures:[...b.failures]},homeUrl:prefs.homeUrl,urlPresets:prefs.urlPresets.map(p=>({...p})),interval:prefs.interval};
  }
  async function setPrefs(action){
    await ready;
    return serialize(prefsLock,'prefs',async()=>{
      const next=M.normalize(prefs);const result=await action(next);
      await api.storage.local.set({bam_rebuild_prefs:next});prefs=next;
      notify(null);return result??true;
    });
  }
  function lastTarget(win,id,tabs){
    const all=tabs.filter(t=>t.cookieStoreId===id);
    const user=all.filter(t=>!(t.hidden&&hiddenWorkers.has(t.id)));
    const eligible=user.length?user:all;
    return eligible.find(t=>t.active)||eligible.find(t=>t.id===lastViewed.get(key(win,id)))||
      eligible.toSorted((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0))[0]||null;
  }
  // Called only while holding this window's queue. It never activates a tab.
  async function reconcile(win,prefetched){
    const ws=state(win);
    if(!ws.filter)return;
    let tabs=prefetched?.tabs,cs=prefetched?.containers;
    if(!tabs||!cs){
      const [fetchedTabs,fetchedCs]=await Promise.all([
        tabs?Promise.resolve(tabs):getTabs(win),
        cs?Promise.resolve(cs):getContainers()
      ]);
      tabs=fetchedTabs;cs=fetchedCs;
    }
    const active=tabs.find(t=>t.active);
    if(isConsole(active)){
      ws.targetId='__console__';
      await visibility.hide(win,active.cookieStoreId);
      await syncDiscarderTabs();
      return;
    }
    if(!active||!cs.some(c=>c.cookieStoreId===active.cookieStoreId&&prefs.accounts?.[c.cookieStoreId]?.recycled!==true)){
      ws.filter=false;ws.targetId=null;
      await visibility.restore(win);
      await syncDiscarderTabs();
      return;
    }
    ws.targetId=active.cookieStoreId;
    await visibility.restore(win,t=>t.cookieStoreId===active.cookieStoreId);
    await visibility.hide(win,active.cookieStoreId);
    await syncDiscarderTabs();
  }
  function inWindow(win,action,opts){
    return serialize(windowLocks,win,async()=>{
      await ready;
      const ws=state(win);
      const prevFilter=ws.filter,prevError=ws.error;
      let failed=false;
      try{return await action();}
      catch(e){failed=true;ws.error=message(e);throw e;}
      finally{
        if(opts?.tabStateOnly&&!failed&&ws.filter===prevFilter&&ws.error===prevError){
          notifyTabState(win);
        }else{
          notify(win);
        }
      }
    });
  }
  function view(win,id){
    const token=(intents.get(win)||0)+1;intents.set(win,token);
    return inWindow(win,async()=>{
      if(intents.get(win)!==token)return {superseded:true};
      const [containers,tabs]=await Promise.all([getContainers(),getTabs(win)]);
      assertId(id,containers);
      const active=tabs.find(t=>t.active);
      await resolveHiddenWorkers(tabs);
      if(active)remember(active);
      const target=lastTarget(win,id,tabs);
      if(!target)throw Error('账号未启动，请先点启动按钮');
      await visibility.restore(win,t=>t.cookieStoreId===id);
      if(intents.get(win)!==token)return {superseded:true};
      const fresh=await api.tabs.get(target.id);
      if(fresh.windowId!==win||fresh.cookieStoreId!==id)throw Error('网页已移至其他窗口，请刷新后重试');
      // Flow task worker tabs are hidden by this extension; viewing an account shows them.
      if(fresh.hidden){
        try{await api.tabs.show([fresh.id]);}catch(_){}
        const again=await api.tabs.get(fresh.id).catch(()=>null);
        if(again?.hidden)throw Error('这个标签被其他扩展隐藏，无法显示，请在 Firefox 标签列表里检查');
      }
      if(!fresh.active)await api.tabs.update(fresh.id,{active:true});
      const nextTabs=tabs.map(t=>t.id===fresh.id?{...t,active:true,hidden:false}:(t.active?{...t,active:false}:t));
      const actual=nextTabs.find(t=>t.active)||fresh;
      if(actual)remember(actual);
      await reconcile(win,{tabs:nextTabs,containers});state(win).error='';return {tabId:fresh.id};
    },{tabStateOnly:true});
  }
  function start(win,id){return inWindow(win,async()=>{
    const [containers,tabs]=await Promise.all([getContainers(),getTabs(win)]);
    assertId(id,containers);
    const existing=lastTarget(win,id,tabs);
    if(existing){state(win).error='';return {tabId:existing.id,created:false};}
    const tab=await api.tabs.create({windowId:win,cookieStoreId:id,...(prefs.homeUrl?{url:M.safeUrl(prefs.homeUrl)}:{}),active:false});
    await reconcile(win,{containers});state(win).error='';return {tabId:tab.id,created:true};
  },{tabStateOnly:true});}
  function close(win,id){
    batchState(win).skipped.add(id); // A pending batch must not reopen a deliberately closed account.
    return inWindow(win,async()=>{
      const tabs=(await getTabs(win)).filter(t=>t.cookieStoreId===id&&!t.pinned);
      const failures=[];let closed=0;
      const ws=state(win);
      if(tabs.length){
        try{
          await ensureWindowSurvivor(win,new Set(tabs.map(t=>t.id)),id);
        }catch(e){
          ws.error='已停止关闭：'+message(e);
          return {closed:0,failures:[ws.error],pinnedOnly:false};
        }
      }
      for(const tab of tabs){
        let failure;
        try{await api.tabs.remove(tab.id);}catch(e){failure=e;}
        if((await getTabs(win)).some(t=>t.id===tab.id))failures.push(`${tab.id}: ${failure?message(failure):'网页未关闭'}`);
        else{closed++;visibility.removed(tab.id);}
      }
      lastViewed.delete(key(win,id));
      lastViewedVersion.delete(key(win,id));
      const remaining=await getTabs(win);
      if(ws.filter&&ws.targetId===id&&!remaining.some(t=>t.cookieStoreId===id)){
        ws.filter=false;ws.targetId=null;
        try{await visibility.restore(win);}catch(e){failures.push(message(e));}
      }else{try{await reconcile(win);}catch(e){failures.push(message(e));}}
      ws.error=failures.length?failures.join('；'):'';
      return {closed,failures,pinnedOnly:!tabs.length&&remaining.some(t=>t.cookieStoreId===id&&t.pinned)};
    },{tabStateOnly:true});
  }
  function openUrl(win,id,url,batch){return inWindow(win,async()=>{
    if(batch&&(batch.cancel||batch.skipped.has(id)))return {skipped:true};
    const containers=await getContainers();
    assertId(id,containers);const target=url?M.safeUrl(url):null; // no address: a new empty tab
    const existing=target&&(await getTabs(win)).find(t=>t.cookieStoreId===id&&t.url===target);
    if(existing){state(win).error='';return {tabId:existing.id,reused:true};}
    const tab=await api.tabs.create({windowId:win,cookieStoreId:id,...(target?{url:target}:{}),active:false});
    await reconcile(win,{containers});state(win).error='';return {tabId:tab.id,reused:false};
  },{tabStateOnly:true});}
  function toggleFilter(win,enabled){return inWindow(win,async()=>{
    const ws=state(win);
    if(!enabled){
      ws.filter=false;ws.targetId=null; // Stop new hides even if recovery needs retry.
      await visibility.restore(win);await syncDiscarderTabs();ws.error='';return {enabled:false};
    }
    const [tabs,cs]=await Promise.all([getTabs(win),getContainers()]);const active=tabs.find(t=>t.active);
    if(!active||(!isConsole(active)&&!cs.some(c=>c.cookieStoreId===active.cookieStoreId)))return {enabled:false,waiting:true}; // not an account/console page yet: switched on at the next account tab, no error
    ws.filter=true;
    try{await reconcile(win,{tabs,containers:cs});ws.error='';}
    catch(e){
      ws.filter=false;ws.targetId=null;
      try{await visibility.restore(win);}catch(recovery){throw Error(`${message(e)}；${message(recovery)}`);}
      throw e;
    }
    return {enabled:ws.filter};
  });}
  const restoreAll=win=>toggleFilter(win,false);
  async function deletePreview(ids){
    await ready;
    const wanted=uniqueIds(ids),cs=await getContainers(),tabs=await api.tabs.query({});
    if(!wanted.length)throw Error('请先选择账号');
    const accounts=wanted.map(id=>{
      assertId(id,cs);const c=cs.find(c=>c.cookieStoreId===id),owned=tabs.filter(t=>t.cookieStoreId===id);
      return {id,label:prefs.accounts[id]?.label||c.name,tabCount:owned.length,pinnedCount:owned.filter(t=>t.pinned).length};
    });
    return {accounts,tabCount:accounts.reduce((n,a)=>n+a.tabCount,0),pinnedCount:accounts.reduce((n,a)=>n+a.pinnedCount,0),windowCount:new Set(tabs.filter(t=>wanted.includes(t.cookieStoreId)).map(t=>t.windowId)).size};
  }
  async function deleteAccounts(ids,confirmed,opts={}){
    await ready;
    if(confirmed!==true)throw Error('删除账号需要明确确认');
    const wanted=uniqueIds(ids);if(!wanted.length)throw Error('请先选择账号');
    if(wanted.some(id=>deletingIds.has(id)))throw Error('所选账号正在删除，请稍候');
    const permanent=Boolean(opts&&opts.permanent);
    const hasExplicitSoftIds=Array.isArray(opts?.softIds);
    const softSet=new Set(hasExplicitSoftIds?opts.softIds.map(x=>String(x||'').trim()).filter(Boolean):[]);
    if(!permanent&&!hasExplicitSoftIds){
      try{
        const vaultBound=root.__bamKeePassVaultInstance?.getBoundContainerIds?.();
        if(Array.isArray(vaultBound)){for(const cid of vaultBound)if(cid)softSet.add(cid);}
      }catch(_){}
    }
    for(const id of wanted){deletingIds.add(id);for(const batch of batches.values())batch.skipped.add(id);}
    const deleted=[],hardDeleted=[],softDeleted=[],failures=[];let closed=0;
    try{
      // Drain already-started creates/views in every window. New operations on
      // these containers are rejected until deletion finishes.
      await Promise.all([...windowLocks.values()]);
      for(const id of wanted){
        try{
          const meta=prefs.accounts?.[id];
          const isSoft=!permanent&&(softSet.has(id)||Boolean(meta?.hasAccount||meta?.email||meta?.vaultUuid));
          if(!(await getContainers()).some(c=>c.cookieStoreId===id)){
            if(permanent&&meta?.recycled===true){hardDeleted.push(id);deleted.push(id);continue;}
            throw Error('账号容器不存在或已删除');
          }
          const tabs=(await api.tabs.query({})).filter(t=>t.cookieStoreId===id);
          const windows=new Set([...tabs.map(t=>t.windowId),...[...workspaces].filter(([,ws])=>ws.targetId===id).map(([win])=>win)]);
          // Restore unrelated hidden tabs before destructive removal. A failed
          // recovery aborts deletion of this container, retaining its metadata.
          for(const win of windows)await inWindow(win,async()=>{
            const ws=state(win);if(ws.targetId===id){ws.filter=false;ws.targetId=null;await visibility.restore(win);}
          });
          for(const win of windows)await inWindow(win,async()=>{
            const owned=(await getTabs(win)).filter(t=>t.cookieStoreId===id);
            if(!owned.length)return;
            await ensureWindowSurvivor(win,new Set(owned.map(t=>t.id)),id);
            for(const tab of owned){
              let failure;try{await api.tabs.remove(tab.id);}catch(e){failure=e;}
              if((await api.tabs.query({})).some(t=>t.id===tab.id))throw Error(`网页 ${tab.id} 未关闭，已停止删除：${failure?message(failure):'请检查网页关闭提示'}`);
              closed++;visibility.removed(tab.id);
            }
          });
          if((await api.tabs.query({})).some(t=>t.cookieStoreId===id))throw Error('账号出现新网页，请检查后重试删除');
          if(isSoft){
            softDeleted.push(id);
            deleted.push(id);
          }else{
            await api.contextualIdentities.remove(id);
            if((await getContainers()).some(c=>c.cookieStoreId===id))throw Error('Firefox 未删除此容器');
            hardDeleted.push(id);
            deleted.push(id);
          }
          for(const k of lastViewed.keys())if(k.endsWith(`:${id}`)){lastViewed.delete(k);lastViewedVersion.delete(k);}
        }catch(e){failures.push(`${id}: ${message(e)}`);}
      }
      if(hardDeleted.length||softDeleted.length){
        const now=Date.now();
        try{
          await setPrefs(p=>{
            for(const id of hardDeleted)delete p.accounts[id];
            for(const id of softDeleted){
              const cur=p.accounts[id]||{};
              p.accounts[id]={...cur,recycled:true,recycledAt:now,prevGroupId:cur.recycled===true?(cur.prevGroupId||''):(cur.groupId||''),groupId:''};
            }
          });
        }catch(e){
          failures.push(`容器已删除，但本地别名/分组记录清理失败：${message(e)}`);
        }
      }
      return {deleted,softDeleted,closed,failures};
    }finally{for(const id of wanted)deletingIds.delete(id);notify(null);}
  }
  async function restoreAccounts(ids){
    await ensureReady();
    const wanted=uniqueIds(ids).map(x=>String(x||'').trim()).filter(Boolean);
    if(!wanted.length)return {restored:[],missing:[]};
    const cs=await getContainers();
    const liveIds=new Set(cs.map(c=>c.cookieStoreId));
    const restored=[],missing=[];
    await setPrefs(p=>{
      const groupIds=new Set((p.groups||[]).map(g=>g.id));
      for(const id of wanted){
        if(!liveIds.has(id)){missing.push(id);continue;}
        const cur=p.accounts[id];
        if(!cur||cur.recycled!==true){
          if(cur&&('recycled' in cur||'recycledAt' in cur||'prevGroupId' in cur)){
            delete cur.recycled;delete cur.recycledAt;delete cur.prevGroupId;
          }
          continue;
        }
        const nextMeta={...cur};
        const prevGid=typeof nextMeta.prevGroupId==='string'?nextMeta.prevGroupId:'';
        nextMeta.groupId=(prevGid&&groupIds.has(prevGid))?prevGid:'';
        delete nextMeta.recycled;
        delete nextMeta.recycledAt;
        delete nextMeta.prevGroupId;
        p.accounts[id]=nextMeta;
        restored.push(id);
      }
    });
    return {restored,missing};
  }
  // 重命名直接改火狐容器自己的名字（侧栏、账号池、任务记录、火狐标签上的容器名都用它，处处一致）；
  // 只有拿不到容器接口时才退回到只存一个本地显示名。
  const renameAccount=async(id,label)=>{
    const name=String(label||'').trim().slice(0,60);
    if(!name)throw Error('请输入账号名称');
    await ensureReady();
    return serialize(prefsLock,'prefs',async()=>{
      if(api.contextualIdentities.update){
        await api.contextualIdentities.update(id,{name});
        const next=M.normalize(prefs);
        if(next.accounts[id]&&'label' in next.accounts[id])delete next.accounts[id].label;
        await api.storage.local.set({bam_rebuild_prefs:next});
        prefs=next;
        notify(null);
        return true;
      }
      const next=M.normalize(prefs);
      next.accounts[id]={...(next.accounts[id]||{}),label:name};
      await api.storage.local.set({bam_rebuild_prefs:next});
      prefs=next;
      notify(null);
      return true;
    });
  };
  // 旧版侧栏改名只存了本地显示名，账号池看不到。启动时把它们一次性写进容器名字，之后两边一致。
  async function migrateLabels(){
    if(!api.contextualIdentities.update)return;
    const todo=Object.entries(prefs.accounts||{}).filter(([,m])=>m&&typeof m.label==='string'&&m.label.trim());
    if(!todo.length)return;
    const cs=await getContainers(),have=new Map(cs.map(c=>[c.cookieStoreId,c]));
    const done=[];
    for(const [id,m] of todo){
      const c=have.get(id);if(!c)continue;
      try{if(c.name!==m.label.trim())await api.contextualIdentities.update(id,{name:m.label.trim().slice(0,60)});done.push(id);}catch(_){}
    }
    if(done.length)await setPrefs(p=>{for(const id of done)if(p.accounts[id])delete p.accounts[id].label;});
  }
  const createGroup=name=>setPrefs(p=>{
    const n=String(name||'').trim();if(!n)throw Error('请输入分组名称');
    if(p.groups.some(g=>g.name===n))throw Error('分组名称已存在');p.groups.push({id:M.id(),name:n});
  });
  const renameGroup=async(id,name)=>{
    const linkedIds=[];
    const res=await setPrefs(p=>{
      if(id===M.UNGROUPED)throw Error('未分组不能重命名');
      const g=p.groups.find(x=>x.id===id),n=String(name||'').trim();
      if(!g)throw Error('找不到分组');if(!n)throw Error('请输入分组名称');
      if(p.groups.some(x=>x.id!==id&&x.name===n))throw Error('分组名称已存在');
      g.name=n;
      if(isFlowPaidGroupName(n)){
        const knownEmails=getKnownEmails();
        for(const [cid,meta] of Object.entries(p.accounts||{})){
          if(meta&&meta.groupId===id&&ensureFlowPaidPlatformOnAccount(p,cid,knownEmails)){
            linkedIds.push(cid);
          }
        }
      }
    });
    if(linkedIds.length)emitMembershipChanged({action:'linkPlatform',platformId:'flow_paid',ids:linkedIds});
    return res;
  };
  const removeGroup=id=>setPrefs(p=>{if(id===M.UNGROUPED)throw Error('未分组不能删除');p.groups=p.groups.filter(g=>g.id!==id);for(const a of Object.values(p.accounts))if(a.groupId===id)a.groupId=M.UNGROUPED;});
  const moveAccounts=async(ids,groupId,beforeId)=>{
    const linkedIds=[];
    const res=await setPrefs(async p=>{
      const data=M.organize(await getContainers(),p);
      const targetGroup=data.groups.find(g=>g.id===groupId);
      if(!targetGroup)throw Error('目标分组不存在');
      const wanted=new Set(uniqueIds(ids)),valid=data.items.filter(a=>wanted.has(a.id)&&p.accounts?.[a.id]?.recycled!==true).map(a=>a.id);
      if(!valid.length)throw Error('没有有效账号');
      if(valid.some(id=>deletingIds.has(id)))throw Error('账号正在删除，请稍候');
      if(beforeId&&(!data.items.some(a=>a.id===beforeId&&a.groupId===groupId)||wanted.has(beforeId)))throw Error('拖拽目标已改变，请重试');
      const prevHasFp=new Map(valid.map(cid=>[cid,Array.isArray(p.accounts?.[cid]?.platforms)&&p.accounts[cid].platforms.includes('flow_paid')]));
      Object.assign(p,M.rearrange(p,valid,groupId,beforeId,data.items));
      if(isFlowPaidGroupName(targetGroup.name)){
        const knownEmails=getKnownEmails();
        for(const cid of valid){
          ensureFlowPaidPlatformOnAccount(p,cid,knownEmails);
          if(!prevHasFp.get(cid)&&Array.isArray(p.accounts?.[cid]?.platforms)&&p.accounts[cid].platforms.includes('flow_paid')){
            linkedIds.push(cid);
          }
        }
      }
    });
    if(linkedIds.length)emitMembershipChanged({action:'linkPlatform',platformId:'flow_paid',ids:linkedIds});
    return res;
  };
  const reorderGroups=ids=>setPrefs(p=>{
    const orderList=uniqueIds(ids),seen=new Set(orderList),byId=new Map(p.groups.map(g=>[g.id,g]));
    p.groups=orderList.filter(id=>byId.has(id)).map(id=>byId.get(id)).concat(p.groups.filter(g=>!seen.has(g.id)));
  });
  const moveGroup=(id,beforeId)=>setPrefs(p=>{
    if(!p.groups.some(g=>g.id===id))throw Error('分组已删除');
    if(beforeId===id)return;
    if(beforeId&&!p.groups.some(g=>g.id===beforeId))throw Error('拖拽目标已改变，请重试');
    const group=p.groups.find(g=>g.id===id);p.groups=p.groups.filter(g=>g.id!==id);
    p.groups.splice(beforeId?p.groups.findIndex(g=>g.id===beforeId):p.groups.length,0,group);
  });
  async function createAccounts(groupId,count,prefix){
    await ready;
    let autoPlats=[];
    const res=await serialize(prefsLock,'prefs',async()=>{
      const targetGroup=prefs.groups.find(g=>g.id===groupId);
      if(groupId!==M.UNGROUPED&&!targetGroup)throw Error('目标分组不存在');
      autoPlats=targetGroup?autoPlatformsForGroupName(targetGroup.name,'unknown'):[];
      count=Math.max(1,Math.min(100,Math.floor(Number(count)||1)));
      const basePrefix=String(prefix||'账号').trim().slice(0,40)||'账号';
      const used=new Set((await getContainers()).map(c=>c.name)),made=[],failures=[];
      let maxOrder=-1;
      for(const meta of Object.values(prefs.accounts||{}))if(meta?.groupId===groupId&&Number.isFinite(meta.order)&&meta.order>maxOrder)maxOrder=meta.order;
      const baseOrder=Math.max(Date.now(),maxOrder+1);
      const next=M.normalize(prefs);
      let n=1;
      for(let i=0;i<count;i++){
        let name;do{name=`${basePrefix}${n++}`;}while(used.has(name));used.add(name);
        try{
          const c=await api.contextualIdentities.create({name,color:M.colors[(used.size-1)%M.colors.length],icon:'circle'});made.push(c.cookieStoreId);
          const prevCreatedAt=Number(next.accounts[c.cookieStoreId]?.createdAt);
          const createdAt=Number.isFinite(prevCreatedAt)&&prevCreatedAt>0?prevCreatedAt:Date.now();
          next.accounts[c.cookieStoreId]={groupId,order:baseOrder+i,vaultUid:M.uid(),createdAt,platforms:[...autoPlats],platformsMigratedV1:true};
        }catch(e){failures.push(`已创建 ${made.length} 个容器；创建或分组保存未完成：${message(e)}`);break;}
      }
      if(made.length){
        try{
          await api.storage.local.set({bam_rebuild_prefs:next});
          prefs=next;
        }catch(e){
          failures.push(`已创建 ${made.length} 个容器；分组保存未完成：${message(e)}`);
        }
      }
      notify(null);return {created:made.length,ids:made,failures};
    });
    if(autoPlats.length&&res.ids.length){
      for(const pid of autoPlats)emitMembershipChanged({action:'linkPlatform',platformId:pid,ids:res.ids});
    }
    return res;
  }
  async function createVaultContainers(specs){
    await ready;
    const list=Array.isArray(specs)?specs.slice(0,2000):[];
    if(!list.length)return {created:0,items:[],failures:[]};
    const CHUNK_SIZE=200;
    const items=[],failures=[],autoLinkedByPlat=new Map();
    let fallbackIdx=1;
    let aborted=false;
    const reg=PR();
    for(let offset=0;offset<list.length&&!aborted;offset+=CHUNK_SIZE){
      const chunk=list.slice(offset,offset+CHUNK_SIZE);
      await serialize(prefsLock,'prefs',async()=>{
        const next=M.normalize(prefs);
        const groupByName=new Map(next.groups.map(g=>[g.name,g.id]));
        const maxOrderByGroup=new Map();
        for(const meta of Object.values(next.accounts||{})){
          const gid=meta?.groupId||M.UNGROUPED;
          if(Number.isFinite(meta?.order)&&meta.order>(maxOrderByGroup.get(gid)??-1))maxOrderByGroup.set(gid,meta.order);
        }
        const used=new Set((await getContainers()).map(c=>c.name));
        let touchedGroups=false,createdInChunk=0;
        for(let i=0;i<chunk.length;i++){
          const spec=chunk[i]&&typeof chunk[i]==='object'?chunk[i]:{};
          const rawGroup=String(spec.groupName||'').replace(/^根目录\/+/,'').trim().slice(0,60);
          let groupId=M.UNGROUPED;
          if(!SKIP_VAULT_GROUPS.has(rawGroup)){
            groupId=groupByName.get(rawGroup);
            if(!groupId){
              groupId=M.id();
              next.groups.push({id:groupId,name:rawGroup});
              groupByName.set(rawGroup,groupId);
              touchedGroups=true;
            }
          }
          const rawTitle=String(spec.title||'').trim().slice(0,60);
          let name;
          if(rawTitle){
            if(!used.has(rawTitle)){
              name=rawTitle;
            }else{
              let suffix=2;
              do{
                const tail=` (${suffix++})`;
                name=rawTitle.slice(0,Math.max(1,60-tail.length))+tail;
              }while(used.has(name));
            }
          }else{
            do{name=`账号${fallbackIdx++}`;}while(used.has(name));
          }
          used.add(name);
          try{
            const c=await api.contextualIdentities.create({name,color:M.colors[(used.size-1)%M.colors.length],icon:'circle'});
            const nextOrder=Math.max(Date.now(),(maxOrderByGroup.get(groupId)??-1)+1);
            maxOrderByGroup.set(groupId,nextOrder);
            const vaultUid=M.uid();
            const containerNo=M.containerNoOf(c.cookieStoreId);
            const prevCreatedAt=Number(next.accounts[c.cookieStoreId]?.createdAt);
            const createdAt=Number.isFinite(prevCreatedAt)&&prevCreatedAt>0?prevCreatedAt:Date.now();
            const specAuth=spec.authType||(spec.email&&reg?reg.inferAuthTypeFromEmail(spec.email):'unknown');
            const platforms=autoPlatformsForGroupName(rawGroup,specAuth);
            for(const pid of platforms){
              if(!autoLinkedByPlat.has(pid))autoLinkedByPlat.set(pid,[]);
              autoLinkedByPlat.get(pid).push(c.cookieStoreId);
            }
            next.accounts[c.cookieStoreId]={groupId,order:nextOrder,vaultUid,createdAt,platforms,platformsMigratedV1:true};
            items.push({id:c.cookieStoreId,containerNo,vaultUid,label:c.name||name,groupId});
            createdInChunk++;
          }catch(e){
            failures.push(`已创建 ${items.length} 个容器；后续创建失败：${message(e)}`);
            aborted=true;
            break;
          }
        }
        if(createdInChunk>0||touchedGroups){
          await api.storage.local.set({bam_rebuild_prefs:next});
          prefs=next;
        }
      });
      // Release prefsLock and yield between batches so main thread never blocks >= 50ms
      if(!aborted&&offset+CHUNK_SIZE<list.length){
        await new Promise(r=>setTimeout(r,0));
      }
    }
    notify(null);
    for(const [pid,ids] of autoLinkedByPlat.entries()){
      if(ids.length)emitMembershipChanged({action:'linkPlatform',platformId:pid,ids});
    }
    return {created:items.length,items,failures};
  }
  function getGroupName(id){
    if(!id||id===M.UNGROUPED)return '';
    const g=(prefs?.groups||[]).find(x=>x.id===id);
    return g?String(g.name||''):'';
  }
  function getGroupOrder(){
    return (prefs?.groups||[]).filter(g=>g&&g.id!==M.UNGROUPED&&g.name).map(g=>String(g.name).trim()).filter(Boolean);
  }
  async function syncVaultGroup(msg){
    await ready;
    const action=String(msg?.action||'');
    const cleanName=s=>String(s||'').replace(/^根目录\/+/,'').trim().slice(0,60);
    const isSkip=n=>SKIP_VAULT_GROUPS.has(n)||/^API\s*密钥/i.test(n)||/^(回收站|Recycle Bin)$/i.test(n);
    return serialize(prefsLock,'prefs',async()=>{
      const next=M.normalize(prefs);
      let changed=false;
      const findGroup=name=>{
        if(!name)return null;
        return next.groups.find(g=>g.name===name)||next.groups.find(g=>g.name.toLowerCase()===name.toLowerCase())||null;
      };
      if(action==='create'){
        const n=cleanName(msg.name);
        if(!isSkip(n)&&!findGroup(n)){next.groups.push({id:M.id(),name:n});changed=true;}
      }else if(action==='rename'){
        const oldN=cleanName(msg.oldName),newN=cleanName(msg.newName);
        if(!isSkip(oldN)&&!isSkip(newN)&&oldN!==newN){
          const gOld=findGroup(oldN);
          if(gOld){
            const gNew=findGroup(newN);
            if(gNew&&gNew.id!==gOld.id){
              for(const a of Object.values(next.accounts||{}))if(a&&a.groupId===gOld.id)a.groupId=gNew.id;
              next.groups=next.groups.filter(g=>g.id!==gOld.id);
            }else{
              gOld.name=newN;
            }
            changed=true;
          }
        }
      }else if(action==='remove'){
        const n=cleanName(msg.name);
        if(!isSkip(n)){
          const g=findGroup(n);
          if(g){
            next.groups=next.groups.filter(x=>x.id!==g.id);
            for(const a of Object.values(next.accounts||{}))if(a&&a.groupId===g.id)a.groupId=M.UNGROUPED;
            changed=true;
          }
        }
      }else if(action==='moveAccounts'){
        const ids=uniqueIds(msg.ids||[]);
        if(ids.length){
          const n=cleanName(msg.groupName);
          const isExplicitUngroup=!n||n==='未分组'||n==='根目录'||n==='默认分组';
          if(isExplicitUngroup||!isSkip(n)){
            let targetGid=M.UNGROUPED;
            if(!isExplicitUngroup){
              let g=findGroup(n);
              if(!g){g={id:M.id(),name:n};next.groups.push(g);changed=true;}
              targetGid=g.id;
            }
            const cs=new Set((await getContainers()).map(c=>c.cookieStoreId));
            let maxOrder=-1;
            for(const meta of Object.values(next.accounts||{}))if(meta?.groupId===targetGid&&Number.isFinite(meta.order)&&meta.order>maxOrder)maxOrder=meta.order;
            const baseOrder=Math.max(Date.now(),maxOrder+1);
            let idx=0;
            const autoFp=!isExplicitUngroup&&isFlowPaidGroupName(n);
            const knownEmails=autoFp?getKnownEmails():null;
            for(const cid of ids){
              if(!cs.has(cid))continue;
              const cur=next.accounts[cid]||{};
              if(cur.recycled===true)continue;
              if(cur.groupId!==targetGid){
                next.accounts[cid]={...cur,groupId:targetGid,order:baseOrder+(idx++)};
                changed=true;
              }
              if(autoFp&&ensureFlowPaidPlatformOnAccount(next,cid,knownEmails)){
                changed=true;
              }
            }
          }
        }
      }else if(action==='reorder'){
        const wantNames=(Array.isArray(msg.names)?msg.names:[]).map(cleanName).filter(n=>!isSkip(n));
        if(wantNames.length){
          const ungrouped=next.groups.find(g=>g.id===M.UNGROUPED);
          const custom=next.groups.filter(g=>g.id!==M.UNGROUPED);
          const used=new Set(),ordered=[];
          for(const wn of wantNames){
            const hit=custom.find(g=>!used.has(g.id)&&(g.name===wn||g.name.toLowerCase()===wn.toLowerCase()));
            if(hit){used.add(hit.id);ordered.push(hit);}
          }
          for(const g of custom)if(!used.has(g.id))ordered.push(g);
          const nextGroups=ungrouped?[...ordered,ungrouped]:ordered;
          if(nextGroups.length===next.groups.length&&nextGroups.some((g,i)=>g.id!==next.groups[i].id)){
            next.groups=nextGroups;
            changed=true;
          }
        }
      }else if(action==='alignAll'){
        const wantNames=(Array.isArray(msg.names)?msg.names:[]).map(cleanName).filter(n=>!isSkip(n));
        for(const wn of wantNames){
          if(!findGroup(wn)){next.groups.push({id:M.id(),name:wn});changed=true;}
        }
        if(wantNames.length){
          const ungrouped=next.groups.find(g=>g.id===M.UNGROUPED);
          const custom=next.groups.filter(g=>g.id!==M.UNGROUPED);
          const used=new Set(),ordered=[];
          for(const wn of wantNames){
            const hit=custom.find(g=>!used.has(g.id)&&(g.name===wn||g.name.toLowerCase()===wn.toLowerCase()));
            if(hit){used.add(hit.id);ordered.push(hit);}
          }
          for(const g of custom)if(!used.has(g.id))ordered.push(g);
          const nextGroups=ungrouped?[...ordered,ungrouped]:ordered;
          if(nextGroups.length===next.groups.length&&nextGroups.some((g,i)=>g.id!==next.groups[i].id)){
            next.groups=nextGroups;
            changed=true;
          }
        }
        const moves=Array.isArray(msg.accountMoves)?msg.accountMoves:[];
        if(moves.length){
          const cs=new Set((await getContainers()).map(c=>c.cookieStoreId));
          const maxOrderByGroup=new Map();
          for(const meta of Object.values(next.accounts||{})){
            const gid=meta?.groupId||M.UNGROUPED;
            if(Number.isFinite(meta?.order)&&meta.order>(maxOrderByGroup.get(gid)??-1))maxOrderByGroup.set(gid,meta.order);
          }
          for(const mv of moves){
            const ids=uniqueIds(mv?.ids||[]);
            if(!ids.length)continue;
            const n=cleanName(mv?.groupName);
            let targetGid=M.UNGROUPED;
            if(!isSkip(n)){
              let g=findGroup(n);
              if(!g){g={id:M.id(),name:n};next.groups.push(g);changed=true;}
              targetGid=g.id;
            }
            const autoFp=!isSkip(n)&&isFlowPaidGroupName(n);
            const knownEmails=autoFp?getKnownEmails():null;
            for(const cid of ids){
              if(!cs.has(cid))continue;
              const cur=next.accounts[cid]||{};
              if(cur.recycled===true)continue;
              if(cur.groupId!==targetGid){
                const ord=Math.max(Date.now(),(maxOrderByGroup.get(targetGid)??-1)+1);
                maxOrderByGroup.set(targetGid,ord);
                next.accounts[cid]={...cur,groupId:targetGid,order:ord};
                changed=true;
              }
              if(autoFp&&ensureFlowPaidPlatformOnAccount(next,cid,knownEmails)){
                changed=true;
              }
            }
          }
        }
      }
      if(changed){
        await api.storage.local.set({bam_rebuild_prefs:next});
        prefs=next;
        notify(null);
      }
      return {ok:true,changed};
    });
  }
  async function setAccountPlatforms(ids,platforms,opts={}){
    await ensureReady();
    const reg=PR();
    const wanted=uniqueIds(ids).map(x=>String(x||'').trim()).filter(Boolean);
    if(!wanted.length)return {ok:true,updated:[],skipped:[]};
    const cs=await getContainers();
    const liveIds=new Set(cs.map(c=>c.cookieStoreId));
    const knownEmails=getKnownEmails();
    const seenP=new Set();
    const canonicalList=(Array.isArray(platforms)?platforms:[])
      .map(p=>reg?reg.canonicalPlatform(p):String(p||'').trim().toLowerCase())
      .filter(p=>p&&!seenP.has(p)&&seenP.add(p));
    const updated=[],skipped=[];
    await setPrefs(p=>{
      if(reg&&typeof reg.migrateLegacyGroupsOnce==='function')reg.migrateLegacyGroupsOnce(p,cs,knownEmails);
      for(const cid of wanted){
        if(!liveIds.has(cid)||deletingIds.has(cid))continue;
        const cur=p.accounts[cid]||{};
        const email=knownEmails[cid]||cur.email||'';
        const effectiveAuth=reg?reg.resolveAuthType(cid,{prefs:p,email,hasGoogleCookie:cur.hasGoogleCookie}):'unknown';
        const allowed=[];
        let hadSkipped=false;
        for(const pid of canonicalList){
          if(!reg||reg.isEligible(effectiveAuth,pid))allowed.push(pid);
          else hadSkipped=true;
        }
        p.accounts[cid]={...cur,platforms:allowed,platformsMigratedV1:true};
        updated.push(cid);
        if(hadSkipped)skipped.push(cid);
      }
    });
    if(updated.length&&!opts?.skipEmitMembership)emitMembershipChanged({action:'setPlatforms',ids:updated});
    return {ok:true,updated,skipped};
  }
  async function linkAccountPlatform(ids,platformId,opts={}){
    await ensureReady();
    const reg=PR();
    const target=reg?reg.canonicalPlatform(platformId):String(platformId||'').trim().toLowerCase();
    if(!target)throw Error('无效的平台标识');
    const wanted=uniqueIds(ids).map(x=>String(x||'').trim()).filter(Boolean);
    if(!wanted.length)return {ok:true,platformId:target,linked:[],skipped:[]};
    const cs=await getContainers();
    const liveIds=new Set(cs.map(c=>c.cookieStoreId));
    const knownEmails=getKnownEmails();
    const linked=[],skipped=[];
    await setPrefs(p=>{
      if(reg&&typeof reg.migrateLegacyGroupsOnce==='function')reg.migrateLegacyGroupsOnce(p,cs,knownEmails);
      for(const cid of wanted){
        if(!liveIds.has(cid)||deletingIds.has(cid))continue;
        const cur=p.accounts[cid]||{};
        if(cur.recycled===true)continue;
        const email=knownEmails[cid]||cur.email||'';
        const effectiveAuth=reg?reg.resolveAuthType(cid,{prefs:p,email,hasGoogleCookie:cur.hasGoogleCookie}):'unknown';
        if(reg&&!reg.isEligible(effectiveAuth,target)){
          skipped.push(cid);
          continue;
        }
        const prev=Array.isArray(cur.platforms)?cur.platforms.map(x=>reg?reg.canonicalPlatform(x):x):[];
        const nextList=prev.includes(target)?prev:[...prev,target];
        p.accounts[cid]={...cur,platforms:nextList,platformsMigratedV1:true};
        linked.push(cid);
      }
    });
    if(linked.length&&!opts?.skipEmitMembership)emitMembershipChanged({action:'linkPlatform',platformId:target,ids:linked});
    return {ok:true,platformId:target,linked,skipped};
  }
  async function unlinkAccountPlatform(ids,platformId,opts={}){
    await ensureReady();
    const reg=PR();
    const target=reg?reg.canonicalPlatform(platformId):String(platformId||'').trim().toLowerCase();
    if(!target)throw Error('无效的平台标识');
    const wanted=uniqueIds(ids).map(x=>String(x||'').trim()).filter(Boolean);
    if(!wanted.length)return {ok:true,platformId:target,unlinked:[]};
    const cs=await getContainers();
    const liveIds=new Set(cs.map(c=>c.cookieStoreId));
    const knownEmails=getKnownEmails();
    const unlinked=[];
    await setPrefs(p=>{
      if(reg&&typeof reg.migrateLegacyGroupsOnce==='function')reg.migrateLegacyGroupsOnce(p,cs,knownEmails);
      for(const cid of wanted){
        if(!liveIds.has(cid)||deletingIds.has(cid))continue;
        const cur=p.accounts[cid]||{};
        const prev=Array.isArray(cur.platforms)?cur.platforms:[];
        const nextList=prev.filter(x=>(reg?reg.canonicalPlatform(x):String(x||'').trim().toLowerCase())!==target);
        p.accounts[cid]={...cur,platforms:nextList,platformsMigratedV1:true};
        unlinked.push(cid);
      }
    });
    if(unlinked.length&&!opts?.skipEmitMembership)emitMembershipChanged({action:'unlinkPlatform',platformId:target,ids:unlinked});
    return {ok:true,platformId:target,unlinked};
  }
  async function setAccountAuthType(ids,authType,opts={}){
    await ensureReady();
    const reg=PR();
    const normalized=String(authType||'').trim();
    if(!['auto','google','third_party_email'].includes(normalized))throw Error('无效的账号类型');
    const wanted=uniqueIds(ids).map(x=>String(x||'').trim()).filter(Boolean);
    if(!wanted.length)return {ok:true,authType:normalized,updated:[]};
    const cs=await getContainers();
    const liveIds=new Set(cs.map(c=>c.cookieStoreId));
    const knownEmails=getKnownEmails();
    const updated=[];
    await setPrefs(p=>{
      if(reg&&typeof reg.migrateLegacyGroupsOnce==='function')reg.migrateLegacyGroupsOnce(p,cs,knownEmails);
      for(const cid of wanted){
        if(!liveIds.has(cid)||deletingIds.has(cid))continue;
        const cur=p.accounts[cid]||{};
        const nextMeta={...cur,authType:normalized};
        if(normalized==='third_party_email'&&Array.isArray(nextMeta.platforms)&&reg){
          nextMeta.platforms=nextMeta.platforms.filter(pid=>reg.isEligible('third_party_email',pid));
        }
        p.accounts[cid]=nextMeta;
        updated.push(cid);
      }
    });
    if(updated.length&&!opts?.skipEmitMembership)emitMembershipChanged({action:'setAuthType',authType:normalized,ids:updated});
    return {ok:true,authType:normalized,updated};
  }
  const detectedAtMem=new Map();
  const detectInFlight=new Map();
  function detectAccountAuthTypes(ids,opts={}){
    const staleOnly=opts?.staleOnly===true;
    const normalizedIds=Array.isArray(ids)&&ids.length
      ?uniqueIds(ids).map(x=>String(x||'').trim()).filter(Boolean)
      :null;
    const flightKey=normalizedIds
      ?`ids:${[...normalizedIds].sort().join(',')}:${staleOnly?'1':'0'}`
      :(staleOnly?'__all_stale__':'__all__');
    if(detectInFlight.has(flightKey))return detectInFlight.get(flightKey);
    if(!normalizedIds&&detectInFlight.has('__all__'))return detectInFlight.get('__all__');
    const job=(async()=>{
      await ensureReady();
      const reg=PR();
      const cs=await getContainers();
      const liveIds=new Set(cs.map(c=>c.cookieStoreId));
      let targets=normalizedIds
        ?normalizedIds.filter(cid=>liveIds.has(cid))
        :cs.map(c=>c.cookieStoreId).filter(cid=>cid&&prefs.accounts?.[cid]?.recycled!==true);
      const nowMs=Date.now();
      let knownEmails=null;
      if(staleOnly){
        knownEmails=getKnownEmails();
        targets=targets.filter(cid=>{
          const lastAt=detectedAtMem.get(cid)||0;
          if(lastAt&&(nowMs-lastAt)<DETECT_AUTH_TTL_MS)return false;
          const meta=prefs.accounts?.[cid]||{};
          if(typeof meta.hasGoogleCookie==='boolean')return false;
          if(meta.authType==='google'||meta.authType==='third_party_email')return false;
          const inferred=reg?reg.inferAuthTypeFromEmail(String(knownEmails[cid]||meta.email||'').trim()):'unknown';
          return inferred==='unknown';
        });
        if(!targets.length)return {ok:true,results:{},detectedGoogle:[],changed:false,updated:[]};
      }
      const cookieResults=new Map();
      const chunkSize=16;
      for(let i=0;i<targets.length;i+=chunkSize){
        const chunk=targets.slice(i,i+chunkSize);
        await Promise.all(chunk.map(async cid=>{
          const hasCookie=reg&&typeof reg.detectGoogleCookie==='function'
            ?await reg.detectGoogleCookie(cid,api)
            :false;
          cookieResults.set(cid,Boolean(hasCookie));
          detectedAtMem.set(cid,Date.now());
        }));
        if(targets.length>32&&i+chunkSize<targets.length){
          await new Promise(r=>setTimeout(r,15));
        }
      }
      if(!knownEmails)knownEmails=getKnownEmails();
      const results={},detectedGoogle=[],changedIds=[];
      const patches=new Map();
      for(const cid of targets){
        const cur=prefs.accounts?.[cid]||{};
        const hasGoogleCookie=cookieResults.get(cid)===true;
        const email=String(knownEmails[cid]||cur.email||'').trim();
        let detectedAuthType;
        if(hasGoogleCookie){
          detectedAuthType='google';
        }else if(email){
          detectedAuthType=reg?reg.inferAuthTypeFromEmail(email):'unknown';
        }else if(cur.detectedAuthType==='third_party_email'||(cur.detectedAuthType==='google'&&!cur.hasGoogleCookie)){
          detectedAuthType=cur.detectedAuthType;
        }else{
          detectedAuthType='unknown';
        }
        if(cur.hasGoogleCookie!==hasGoogleCookie||cur.detectedAuthType!==detectedAuthType){
          patches.set(cid,{hasGoogleCookie,detectedAuthType});
          changedIds.push(cid);
        }
        const nextMeta={...cur,hasGoogleCookie,detectedAuthType};
        const effectiveAuthType=reg
          ?reg.resolveAuthType(cid,{prefs:{accounts:{[cid]:nextMeta}},email,hasGoogleCookie})
          :'unknown';
        if(hasGoogleCookie)detectedGoogle.push(cid);
        results[cid]={hasGoogleCookie,authType:cur.authType||'auto',effectiveAuthType,detectedAuthType};
      }
      if(patches.size){
        await serialize(prefsLock,'prefs',async()=>{
          const next=M.normalize(prefs);
          for(const [cid,patch] of patches.entries()){
            const cur=next.accounts[cid]||{};
            next.accounts[cid]={...cur,hasGoogleCookie:patch.hasGoogleCookie,detectedAuthType:patch.detectedAuthType};
          }
          await api.storage.local.set({bam_rebuild_prefs:next});
          prefs=next;
        });
        if(!opts?.skipEmitMembership)emitMembershipChanged({action:'detectAuthTypes',ids:changedIds});
      }
      return {ok:true,results,detectedGoogle,changed:changedIds.length>0,updated:changedIds};
    })().finally(()=>{
      if(detectInFlight.get(flightKey)===job)detectInFlight.delete(flightKey);
    });
    detectInFlight.set(flightKey,job);
    return job;
  }
  const saveSettings=settings=>setPrefs(p=>{
    if(settings.homeUrl!==undefined){const old=p.homeUrl;p.homeUrl=String(settings.homeUrl||'').trim()?M.safeUrl(settings.homeUrl):'';const preset=old&&p.urlPresets.find(x=>x.url===old);if(preset&&p.homeUrl)preset.url=p.homeUrl;}
    if(settings.interval!==undefined)p.interval=Math.max(0,Math.min(5000,Number(settings.interval)||0));
  });
  async function batchOpen(win,ids,url,interval){
    await ready;const batch=batchState(win);
    if(batch.running)throw Error('此窗口已有批量操作在执行');
    ids=uniqueIds(ids);Object.assign(batch,emptyBatch(),{running:true,total:ids.length});
    interval=Math.max(0,Math.min(5000,Number(interval)||0));notify(win);
    (async()=>{
      for(const id of ids){
        if(batch.cancel)break;
        while(batch.paused&&!batch.cancel)await new Promise(r=>setTimeout(r,50));
        if(batch.cancel)break;
        if(!batch.skipped.has(id))try{await openUrl(win,id,url,batch);}catch(e){batch.failures.push(`${id}: ${message(e)}`);}
        batch.done++;notify(win);
        if(!batch.cancel&&interval>0)await new Promise(r=>setTimeout(r,interval));
      }
    })().catch(e=>batch.failures.push(message(e))).finally(()=>{batch.running=false;batch.paused=false;notify(win);});
    return {queued:ids.length};
  }
  function batchControl(win,action){const b=batchState(win);
    if(!['pause','resume','cancel'].includes(action))throw Error('未知队列操作');
    if(action==='pause')b.paused=true;if(action==='resume')b.paused=false;if(action==='cancel')b.cancel=true;
    notify(win);return true;
  }
  function eventWork(win,action,opts){return inWindow(win,action,opts).catch(()=>{});}
  async function onActivated(info){
    const previous=activeTabs.get(info.windowId);
    if(previous!==info.tabId){predecessors.set(info.tabId,info.previousTabId??previous);activeTabs.set(info.windowId,info.tabId);}
    const seq=(eventVersions.get(info.windowId)||0)+1;eventVersions.set(info.windowId,seq);
    await ready;
    try{
      const tab=await api.tabs.get(info.tabId);
      if(tab.windowId===info.windowId){remember(tab,seq);consoleTabState.set(tab.id,isConsole(tab));}
    }
    catch(_){notifyTabState(info.windowId);return;}
    // Always reconcile the latest actual tab, even when an older event was delayed.
    await eventWork(info.windowId,()=>reconcile(info.windowId),{tabStateOnly:true});
  }
  const blankNewTab=t=>t&&!t.incognito&&!t.pinned&&t.cookieStoreId==='firefox-default'&&['about:newtab','about:blank'].includes(t.url)&&t.openerTabId==null;
  function onCreated(tab){
    const current=activeTabs.get(tab.windowId);
    const previous=current===tab.id?predecessors.get(tab.id):current;
    const ordinary=ordinaryCreates.has(tab.windowId)||ordinaryTabs.has(tab.id);
    return eventWork(tab.windowId,async()=>{
    if(!ordinary&&blankNewTab(tab)&&previous!=null){
      const source=await api.tabs.get(previous).catch(()=>null);
      let original=await api.tabs.get(tab.id).catch(()=>null);
      if(source&&source.windowId===tab.windowId&&original?.active&&blankNewTab(original)&&!deletingIds.has(source.cookieStoreId)&&prefs.accounts?.[source.cookieStoreId]?.recycled!==true&&(await getContainers()).some(c=>c.cookieStoreId===source.cookieStoreId)){
        const replacement=await api.tabs.create({windowId:tab.windowId,cookieStoreId:source.cookieStoreId,active:false,...(Number.isInteger(original.index)?{index:original.index}:{}),openerTabId:source.id});
        // Never discard a page if the user navigated or switched away during creation.
        original=await api.tabs.get(tab.id).catch(()=>null);
        if(original?.active&&blankNewTab(original)){
          try{await api.tabs.update(replacement.id,{active:true});}
          catch(error){
            const unused=await api.tabs.get(replacement.id).catch(()=>null);
            if(unused&&!unused.active&&['about:blank','about:newtab'].includes(unused.url))await api.tabs.remove(replacement.id);
            throw error;
          }
          const last=await api.tabs.get(tab.id).catch(()=>null);
          if(blankNewTab(last))await api.tabs.remove(tab.id);
          await reconcile(tab.windowId);return;
        }
        const unused=await api.tabs.get(replacement.id).catch(()=>null);
        if(unused&&!unused.active&&['about:blank','about:newtab'].includes(unused.url))await api.tabs.remove(replacement.id);
      }
    }
    await visibility.inspect(tab.id);
    if(!state(tab.windowId).filter)await visibility.restore(tab.windowId,t=>t.id===tab.id);
    else await reconcile(tab.windowId);
  },{tabStateOnly:true});}
  function onRemoved(id,info){
    ordinaryTabs.delete(id);
    hiddenWorkers.delete(id);
    predecessors.delete(id);
    consoleTabState.delete(id);
    if(activeTabs.get(info.windowId)===id)activeTabs.delete(info.windowId);
    visibility.removed(id);
    if(discarder){
      discarder.onTabRemoved(id);
      if(discarder.isRunning())void syncDiscarderTabs();
    }
    for(const [k,v] of lastViewed)if(v===id){lastViewed.delete(k);lastViewedVersion.delete(k);}
    if(info.isWindowClosing){notify(info.windowId);return;}
    return eventWork(info.windowId,()=>reconcile(info.windowId),{tabStateOnly:true});
  }
  function onUpdated(id,change,tab){
    if(discarder&&tab){
      if(change.hidden===true&&!tab.discarded)discarder.onHiddenTabObserved(tab);
      else if(change.hidden===false||change.discarded===true){
        discarder.onTabVisibleOrDiscarded(id);
        if(discarder.isRunning())void syncDiscarderTabs();
      }
    }
    // Our own successful hides already updated their markers. Do not enqueue
    // another full filter pass or notification for every hidden tab in a large window.
    if(Object.keys(change).length===1&&change.hidden===true)return;
    if(['hidden','pinned','sharingState','cookieStoreId'].some(k=>k in change))
      return eventWork(tab.windowId,async()=>{await visibility.inspect(id);await reconcile(tab.windowId);},{tabStateOnly:true});
    if(tab?.active&&('url' in change||(tab.pinned&&'title' in change))){
      const nowConsole=isConsole(tab);
      const prevConsole=consoleTabState.get(id);
      consoleTabState.set(id,nowConsole);
      const ws=state(tab.windowId);
      const wasConsoleTarget=ws.targetId==='__console__';
      if(ws.filter&&(nowConsole!==Boolean(prevConsole)||nowConsole!==wasConsoleTarget))
        return eventWork(tab.windowId,()=>reconcile(tab.windowId),{tabStateOnly:true});
      return;
    }
    if(change?.status==='complete'&&tab&&!tab.active&&!tab.hidden&&!tab.pinned&&state(tab.windowId).filter&&tab.cookieStoreId!==state(tab.windowId).targetId)
      return eventWork(tab.windowId,()=>reconcile(tab.windowId),{tabStateOnly:true});
  }
  function onAttached(id,info){return eventWork(info.newWindowId,async()=>{
    await visibility.inspect(id);
    if(state(info.newWindowId).filter)await reconcile(info.newWindowId);
    else await visibility.restore(info.newWindowId,t=>t.id===id);
  },{tabStateOnly:true});}
  function onDetached(id,info){
    predecessors.delete(id);
    if(activeTabs.get(info.oldWindowId)===id)activeTabs.delete(info.oldWindowId);
    for(const [k,v] of lastViewed)if(v===id&&k.startsWith(`${info.oldWindowId}:`)){lastViewed.delete(k);lastViewedVersion.delete(k);}
    return eventWork(info.oldWindowId,()=>reconcile(info.oldWindowId),{tabStateOnly:true});
  }
  function onWindowRemoved(win){
    const b=batches.get(win);if(b)b.cancel=true;batches.delete(win);
    // Drop state only after queued work; never delete a live moved tab's marker.
    serialize(windowLocks,win,()=>{
      workspaces.delete(win);intents.delete(win);eventVersions.delete(win);
      activeTabs.delete(win);
      for(const k of lastViewed.keys())if(k.startsWith(`${win}:`)){lastViewed.delete(k);lastViewedVersion.delete(k);}
    });
  }
  async function dispatch(msg){
    await ready;const {type,win,id}=msg;
    const skipEmitMembership=msg._skipEmitMembership===true;
    if(type==='snapshot')return snapshot(win,{skipRecycled:msg.skipRecycled===true,slimSidebar:msg.slimSidebar===true});
    if(type==='tab.newDefault')return createOrdinaryBlank(win,true);
    if(type==='account.start')return start(win,id);
    if(type==='account.view')return view(win,id);
    if(type==='account.close')return close(win,id);
    if(type==='account.deletePreview')return deletePreview(msg.ids);
    if(type==='account.delete')return deleteAccounts(msg.ids,msg.confirmed,{permanent:msg.permanent===true,softIds:msg.softIds});
    if(type==='account.restore')return restoreAccounts(msg.ids);
    if(type==='account.rename')return renameAccount(id,msg.label);
    if(type==='account.setPlatforms')return setAccountPlatforms(Array.isArray(msg.ids)?msg.ids:(id?[id]:[]),msg.platforms,{skipEmitMembership});
    if(type==='account.linkPlatform')return linkAccountPlatform(Array.isArray(msg.ids)?msg.ids:(id?[id]:[]),msg.platformId,{skipEmitMembership});
    if(type==='account.unlinkPlatform')return unlinkAccountPlatform(Array.isArray(msg.ids)?msg.ids:(id?[id]:[]),msg.platformId,{skipEmitMembership});
    if(type==='account.setAuthType')return setAccountAuthType(Array.isArray(msg.ids)?msg.ids:(id?[id]:[]),msg.authType,{skipEmitMembership});
    if(type==='account.detectAuthTypes')return detectAccountAuthTypes(Array.isArray(msg.ids)?msg.ids:(id?[id]:null),{staleOnly:msg.staleOnly===true,skipEmitMembership});
    if(type==='group.create')return createGroup(msg.name);
    if(type==='group.rename')return renameGroup(id,msg.name);
    if(type==='group.remove')return removeGroup(id);
    if(type==='account.move')return moveAccounts(msg.ids,msg.groupId,msg.beforeId);
    if(type==='group.reorder')return reorderGroups(msg.ids);
    if(type==='group.move')return moveGroup(id,msg.beforeId);
    if(type==='account.batchCreate')return createAccounts(msg.groupId,msg.count,msg.prefix);
    if(type==='account.createVaultContainers')return createVaultContainers(msg.specs);
    if(type==='vault.syncGroup')return syncVaultGroup(msg);
    if(type==='presets.save')return setPrefs(p=>{
      if(!Array.isArray(msg.presets)||!msg.presets.length||msg.presets.length>50)throw Error('请保留 1–50 个网址预设');
      const ids=new Set(),names=new Set(),urls=new Set();
      const presets=msg.presets.map(x=>{
        const id=String(x.id||'').trim(),name=String(x.name||'').trim(),raw=String(x.url||'').trim();
        if(!id||ids.has(id)||!name||name.length>40||names.has(name))throw Error('预设名称不能为空或重复，最多 40 字');
        if(/^[a-z][a-z0-9+.-]*:/i.test(raw)&&!/^https?:\/\//i.test(raw))throw Error('请输入 http / https 网页地址');
        let url;try{url=M.safeUrl(raw);}catch{throw Error('请输入有效的网址');}
        if(new URL(url).username||new URL(url).password)throw Error('网址不能包含用户名或密码');
        if(urls.has(url))throw Error('网址已存在');
        ids.add(id);names.add(name);urls.add(url);return {id,name,url};
      });
      const chosen=presets.find(x=>x.id===msg.defaultId);
      p.urlPresets=presets;p.homeUrl=chosen?chosen.url:'';
    });
    if(type==='settings.save')return saveSettings(msg.settings);
    if(type==='filter.toggle')return toggleFilter(win,msg.enabled);
    if(type==='filter.restore')return restoreAll(win);
    if(type==='batch.open')return batchOpen(win,msg.ids,(msg.url||prefs.homeUrl)?M.safeUrl(msg.url||prefs.homeUrl):'',msg.interval??prefs.interval);
    if(type==='batch.control')return batchControl(win,msg.action);
    if(type==='batch.close'){
      const failures=[];let total=0;
      for(const account of uniqueIds(msg.ids)){try{const r=await close(win,account);total+=r.closed;failures.push(...r.failures);}catch(e){failures.push(`${account}: ${message(e)}`);}}
      return {closed:total,failures};
    }
    throw Error('未知操作');
  }
  const pendingUidCids=new Set();
  let uidDebounceTimer=null;
  function ensureContainerVaultUid(cid){
    if(!cid||deletingIds.has(cid))return;
    pendingUidCids.add(cid);
    if(uidDebounceTimer)return;
    uidDebounceTimer=setTimeout(()=>{
      uidDebounceTimer=null;
      const batch=[...pendingUidCids];
      pendingUidCids.clear();
      if(!batch.length)return;
      serialize(prefsLock,'prefs',async()=>{
        await ensureReady();
        const cs=await getContainers().catch(()=>[]);
        const liveIds=new Set(cs.map(c=>c.cookieStoreId));
        const next=M.normalize(prefs);
        let dirty=false;
        for(const id of batch){
          if(deletingIds.has(id)||!liveIds.has(id))continue;
          const cur=next.accounts[id]||{};
          const hasUid=Boolean(cur.vaultUid);
          const hasCreated=Number.isFinite(Number(cur.createdAt))&&Number(cur.createdAt)>0;
          if(hasUid&&hasCreated)continue;
          next.accounts[id]={...cur,...(hasUid?{}:{vaultUid:M.uid()}),...(hasCreated?{}:{createdAt:Date.now()})};
          dirty=true;
        }
        if(dirty){
          await api.storage.local.set({bam_rebuild_prefs:next});
          prefs=next;
          notify(null);
        }
      }).catch(()=>{});
    },50);
  }
  function pruneRemovedContainerMeta(cid){
    if(!cid||deletingIds.has(cid))return;
    serialize(prefsLock,'prefs',async()=>{
      await ensureReady();
      if(deletingIds.has(cid)||!prefs.accounts[cid])return;
      const next=M.normalize(prefs);
      if(!next.accounts[cid])return;
      delete next.accounts[cid];
      await api.storage.local.set({bam_rebuild_prefs:next});
      prefs=next;
      notify(null);
    }).catch(()=>{});
  }
  const pendingCookieDetectCids=new Set();
  let cookieDetectTimer=null;
  function scheduleCookieDetect(cid){
    if(!cid||deletingIds.has(cid))return;
    pendingCookieDetectCids.add(cid);
    clearTimeout(cookieDetectTimer);
    cookieDetectTimer=setTimeout(()=>{
      cookieDetectTimer=null;
      const batch=[...pendingCookieDetectCids];
      pendingCookieDetectCids.clear();
      if(!batch.length)return;
      detectAccountAuthTypes(batch,{staleOnly:false}).catch(()=>{});
    },400);
    cookieDetectTimer?.unref?.();
  }
  function connect(){
    api.tabs.onActivated.addListener(onActivated);api.tabs.onCreated.addListener(onCreated);
    api.tabs.onRemoved.addListener(onRemoved);api.tabs.onUpdated.addListener(onUpdated);
    api.tabs.onDetached.addListener(onDetached);api.tabs.onAttached.addListener(onAttached);
    api.windows.onRemoved.addListener(onWindowRemoved);
    api.contextualIdentities.onCreated.addListener(info=>{
      const cid=info?.contextualIdentity?.cookieStoreId||info?.cookieStoreId;
      if(cid)ensureContainerVaultUid(cid);
      for(const win of workspaces.keys())eventWork(win,()=>reconcile(win));notify(null);
    });
    api.contextualIdentities.onRemoved.addListener(info=>{
      const cid=info?.contextualIdentity?.cookieStoreId||info?.cookieStoreId;
      if(cid)pruneRemovedContainerMeta(cid);
      for(const win of workspaces.keys())eventWork(win,()=>reconcile(win));notify(null);
    });
    api.contextualIdentities.onUpdated.addListener(()=>{
      for(const win of workspaces.keys())eventWork(win,()=>reconcile(win));notify(null);
    });
    if(api.cookies?.onChanged?.addListener){
      api.cookies.onChanged.addListener(info=>{
        const c=info?.cookie;
        const storeId=String(c?.storeId||'');
        if(!storeId||storeId==='firefox-default'||storeId==='firefox-private')return;
        const dom=String(c?.domain||'').toLowerCase().replace(/^\./,'');
        if(dom!=='google.com'&&!dom.endsWith('.google.com'))return;
        if(!GOOGLE_AUTH_COOKIE_NAMES.has(String(c?.name||'')))return;
        const curHasCookie=prefs.accounts?.[storeId]?.hasGoogleCookie;
        if((!info?.removed&&curHasCookie===true)||(info?.removed&&curHasCookie===false))return;
        scheduleCookieDetect(storeId);
      });
    }
  }
  function ensureReady(){
    if(!ready){
      ready=load().catch(e=>{ready=null;throw e;});
    }
    return ready;
  }
  ensureReady().then(()=>migrateLabels()).catch(()=>{});
  return {get ready(){return ensureReady();},snapshot,dispatch,connect,restoreAll,restoreAccounts,view,start,close,toggleFilter,openUrl,getGroupName,getGroupOrder,
    onActivated,onCreated,onRemoved,onUpdated,onAttached,onDetached,state,discarder};
}
root.BAMEngine={createEngine};
})(typeof globalThis==='object'?globalThis:this);
