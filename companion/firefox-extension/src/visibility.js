/* Recovery follows the tab's session, never a persisted numeric tab/window ID.
 * All marker/hide/show operations share one queue, including cross-window moves.
 * Includes the 4-Layer Zero-False-Positive Idle Hidden Tab Discarder. */
(function(root){
'use strict';
const MARKER='bam.hidden.v1';
const isOwnedPhase=p=>p==='owned'||p==='pending';

const DEFAULT_SWEEP_INTERVAL_MS=90_000;
const DEFAULT_IDLE_THRESHOLD_MS=600_000;
const DEFAULT_PROBE_TIMEOUT_MS=50;

// Read-only <50ms in-page micro-probe: confirms no Colab connected GPU/runtime,
// no active generation spinner/progress/stop button, no active file upload,
// and no unsent text draft before allowing browser.tabs.discard().
const MICRO_PROBE_CODE=`(function(){
  try{
    var isVis=function(el){
      if(!el)return false;
      if(el.offsetParent!==null)return true;
      var rects=el.getClientRects&&el.getClientRects();
      return Boolean(rects&&rects.length>0);
    };
    var host=String((location&&location.hostname)||'').toLowerCase();
    // 1. Colab connected runtime / GPU / TPU / running cell indicator
    if(host==='colab.research.google.com'||host.endsWith('.colab.research.google.com')){
      var colabBusySel='colab-usage-display,colab-connect-button[connected],paper-spinner-lite[active],.cell.running,.running-indicator,[aria-label*="RAM"],[aria-label*="Disk"],[aria-label*="GPU"],[aria-label*="TPU"]';
      var cb=document.querySelector(colabBusySel);
      if(cb)return {safe:false,reason:'colab_runtime_active'};
      var cBtn=document.querySelector('colab-connect-button');
      if(cBtn){
        var txt=String(cBtn.innerText||cBtn.textContent||'');
        if(cBtn.shadowRoot)txt+=' '+String(cBtn.shadowRoot.textContent||'');
        if(/\\b(?:RAM|Disk|GPU|TPU|Connected|Busy)\\b|已连接|正在运行/i.test(txt))return {safe:false,reason:'colab_runtime_active'};
      }
    }
    // 2. Active generation spinner / progressbar / stop button
    var prog=document.querySelectorAll('[role="progressbar"],progress,[aria-busy="true"],[data-state="generating"],svg.animate-spin,.spinner,[class*="loading-spinner"],[class*="generating"]');
    for(var i=0;i<prog.length;i++){
      var p=prog[i];
      if(!isVis(p))continue;
      if(p.tagName==='PROGRESS'&&Number(p.value)>=Number(p.max||100))continue;
      return {safe:false,reason:'generation_active'};
    }
    var btns=document.querySelectorAll('button,[role="button"]');
    for(var b=0;b<btns.length;b++){
      var btn=btns[b];
      if(!isVis(btn)||btn.disabled)continue;
      var lbl=String(btn.getAttribute('aria-label')||btn.getAttribute('data-testid')||'').trim();
      var btxt=String(btn.innerText||btn.textContent||'').trim();
      if(/(?:^|\\b)(?:stop(?:\\s+generating)?|cancel\\s+generat|abort\\s+generat)(?:\\b|$)|停止生成|取消生成/i.test(lbl+' '+btxt)){
        return {safe:false,reason:'stop_button_active'};
      }
    }
    // 3. Active file upload
    var files=document.querySelectorAll('input[type="file"]');
    for(var f=0;f<files.length;f++){
      if(files[f].files&&files[f].files.length>0)return {safe:false,reason:'file_upload_active'};
    }
    var upEls=document.querySelectorAll('[class*="uploading" i],[data-uploading="true"],[aria-label*="uploading" i]');
    for(var u=0;u<upEls.length;u++){
      if(isVis(upEls[u]))return {safe:false,reason:'file_upload_active'};
    }
    // 4. Unsent text draft (textarea / contenteditable)
    var tas=document.querySelectorAll('textarea');
    for(var t=0;t<tas.length;t++){
      var ta=tas[t];
      if(ta.disabled||ta.readOnly||!isVis(ta))continue;
      if(String(ta.value||'').trim().length>0)return {safe:false,reason:'unsent_draft'};
    }
    var ces=document.querySelectorAll('[contenteditable="true"],[contenteditable=""],[role="textbox"][contenteditable]');
    for(var c=0;c<ces.length;c++){
      var ce=ces[c];
      if(!isVis(ce)||ce.getAttribute('aria-readonly')==='true')continue;
      if(String(ce.innerText||ce.textContent||'').trim().length>0)return {safe:false,reason:'unsent_draft'};
    }
    return {safe:true};
  }catch(e){
    return {safe:false,reason:'probe_error'};
  }
})();`;

function unrefTimer(h){
  if(h&&typeof h.unref==='function'){try{h.unref();}catch(_){}}
  return h;
}

function isContainerTab(tab){
  const sid=tab&&typeof tab.cookieStoreId==='string'?tab.cookieStoreId:'';
  return Boolean(sid&&sid!=='firefox-default'&&sid!=='firefox-private');
}

function safeHostOf(url){
  try{return new URL(String(url||'')).hostname.toLowerCase();}catch(_){return '';}
}

function createIdleTabDiscarder(api,opts={}){
  const sweepIntervalMs=Number.isFinite(Number(opts.sweepIntervalMs))&&Number(opts.sweepIntervalMs)>0
    ?Math.max(10,Math.floor(Number(opts.sweepIntervalMs)))
    :DEFAULT_SWEEP_INTERVAL_MS;
  const idleThresholdMs=Number.isFinite(Number(opts.idleThresholdMs))&&Number(opts.idleThresholdMs)>=0
    ?Math.floor(Number(opts.idleThresholdMs))
    :DEFAULT_IDLE_THRESHOLD_MS;
  const probeTimeoutMs=Number.isFinite(Number(opts.probeTimeoutMs))&&Number(opts.probeTimeoutMs)>0
    ?Math.min(500,Math.floor(Number(opts.probeTimeoutMs)))
    :DEFAULT_PROBE_TIMEOUT_MS;
  const nowFn=typeof opts.now==='function'?opts.now:()=>Date.now();
  const isProtectedHook=typeof opts.isProtectedTab==='function'?opts.isProtectedTab:null;
  const getTabActiveGuard=()=>opts.tabActiveGuard||root.BAMTabActiveGuard||null;
  const getGlobalScheduler=()=>opts.globalScheduler||root.BAMGlobalScheduler||null;
  const getCoordinator=()=>opts.containerCoordinator||root.BAMContainerCoordinator||null;
  const getColabActiveAccounts=()=>{
    const fn=typeof opts.getColabActiveAccounts==='function'?opts.getColabActiveAccounts:root.BAMColabActiveAccounts;
    if(typeof fn!=='function')return new Set();
    try{
      const arr=fn();
      return new Set(Array.isArray(arr)?arr:[]);
    }catch(_){return new Set();}
  };
  const getColabActiveTabIds=()=>{
    const fn=typeof opts.getColabActiveTabIds==='function'?opts.getColabActiveTabIds:root.BAMColabActiveTabIds;
    if(typeof fn!=='function')return new Set();
    try{
      const arr=fn();
      return new Set(Array.isArray(arr)?arr:[]);
    }catch(_){return new Set();}
  };

  let sweepTimer=null;
  let sweeping=false;
  let destroyed=false;
  const hiddenSince=new Map();
  const stats={sweeps:0,discarded:0,orphansRemoved:0,skippedLayer1:0,skippedLayer2:0,skippedLayer3:0};

  function stop(){
    if(sweepTimer!==null){
      clearInterval(sweepTimer);
      sweepTimer=null;
    }
  }

  function ensureStarted(){
    if(destroyed||sweepTimer!==null)return;
    sweepTimer=unrefTimer(setInterval(()=>{
      void sweepNow().catch(()=>{});
    },sweepIntervalMs));
  }

  function onHiddenTabObserved(tab){
    if(destroyed||!tab)return;
    if(isContainerTab(tab)&&tab.hidden===true&&!tab.discarded){
      if(!hiddenSince.has(tab.id))hiddenSince.set(tab.id,nowFn());
      ensureStarted();
    }
  }

  function onTabVisibleOrDiscarded(tabId){
    hiddenSince.delete(tabId);
  }

  function onTabRemoved(tabId){
    hiddenSince.delete(tabId);
  }

  function syncTabs(tabs){
    if(destroyed||!Array.isArray(tabs))return;
    const now=nowFn();
    let hasHiddenCandidate=false;
    const liveHiddenIds=new Set();
    for(const t of tabs){
      if(isContainerTab(t)&&t.hidden===true&&!t.discarded){
        hasHiddenCandidate=true;
        liveHiddenIds.add(t.id);
        if(!hiddenSince.has(t.id))hiddenSince.set(t.id,now);
      }
    }
    for(const id of Array.from(hiddenSince.keys())){
      if(!liveHiddenIds.has(id))hiddenSince.delete(id);
    }
    if(hasHiddenCandidate)ensureStarted();
    else stop();
  }

  function isLayer2Protected(tab,colabAccounts,colabTabs){
    const tid=tab.id;
    const cid=tab.cookieStoreId;
    const guard=getTabActiveGuard();
    if(guard&&typeof guard.isActive==='function'&&guard.isActive(tid))return true;
    const sched=getGlobalScheduler();
    if(sched){
      if(typeof sched.isProtectedTab==='function'&&sched.isProtectedTab(tid))return true;
      if(typeof sched.isContainerBusy==='function'&&sched.isContainerBusy(cid))return true;
    }
    const coord=getCoordinator();
    if(coord){
      if(typeof coord.isTabBusy==='function'&&coord.isTabBusy(tid))return true;
      if(typeof coord.isContainerBusyAny==='function'&&coord.isContainerBusyAny(cid))return true;
    }
    if(colabAccounts&&colabAccounts.has(cid))return true;
    if(colabTabs&&colabTabs.has(tid))return true;
    if(isProtectedHook&&isProtectedHook(tab))return true;
    return false;
  }

  async function runLayer3Probe(tabId){
    if(!api||!api.tabs||typeof api.tabs.executeScript!=='function'){
      return {safe:false,reason:'no_executeScript'};
    }
    let timeoutHandle=null;
    try{
      const execPromise=Promise.resolve(api.tabs.executeScript(tabId,{code:MICRO_PROBE_CODE,runAt:'document_idle'}));
      const timeoutPromise=new Promise(resolve=>{
        timeoutHandle=setTimeout(()=>resolve({__timeout:true}),probeTimeoutMs);
      });
      const res=await Promise.race([execPromise,timeoutPromise]);
      if(timeoutHandle!==null){clearTimeout(timeoutHandle);timeoutHandle=null;}
      if(!res||res.__timeout)return {safe:false,reason:'probe_timeout'};
      const first=Array.isArray(res)?res[0]:res;
      if(first&&first.safe===true)return {safe:true};
      return {safe:false,reason:String(first?.reason||'probe_busy')};
    }catch(_){
      if(timeoutHandle!==null){clearTimeout(timeoutHandle);timeoutHandle=null;}
      return {safe:false,reason:'probe_throw'};
    }
  }

  async function getActiveDownloadsInfo(){
    const storeIds=new Set();
    const hosts=new Set();
    const tabIds=new Set();
    let anyUnattributed=false;
    if(!api||!api.downloads||typeof api.downloads.search!=='function'){
      return {storeIds,hosts,tabIds,anyUnattributed};
    }
    try{
      const list=await api.downloads.search({state:'in_progress'});
      if(Array.isArray(list)){
        for(const dl of list){
          if(!dl)continue;
          let matched=false;
          if(dl.cookieStoreId){storeIds.add(String(dl.cookieStoreId));matched=true;}
          if(Number.isInteger(dl.tabId)&&dl.tabId>=0){tabIds.add(dl.tabId);matched=true;}
          const h=safeHostOf(dl.url);
          if(h){hosts.add(h);matched=true;}
          if(!matched)anyUnattributed=true;
        }
      }
    }catch(_){}
    return {storeIds,hosts,tabIds,anyUnattributed};
  }

  async function sweepNow(){
    if(destroyed||sweeping||!api||!api.tabs||typeof api.tabs.query!=='function')return {discarded:0,orphansRemoved:0};
    sweeping=true;
    let discardedThisSweep=0;
    let orphansRemovedThisSweep=0;
    try{
      stats.sweeps+=1;
      const tabs=await api.tabs.query({}).catch(()=>[]);
      const hiddenContainerTabs=tabs.filter(t=>isContainerTab(t)&&t.hidden===true&&!t.discarded);
      if(hiddenContainerTabs.length===0){
        hiddenSince.clear();
        stop();
        return {discarded:0,orphansRemoved:0};
      }

      const now=nowFn();
      const liveHiddenIds=new Set(hiddenContainerTabs.map(t=>t.id));
      for(const id of Array.from(hiddenSince.keys())){
        if(!liveHiddenIds.has(id))hiddenSince.delete(id);
      }

      const dlInfo=await getActiveDownloadsInfo();
      const colabAccounts=getColabActiveAccounts();
      const colabTabs=getColabActiveTabIds();
      let remainingHidden=hiddenContainerTabs.length;

      for(const tab of hiddenContainerTabs){
        if(destroyed)break;
        if(!hiddenSince.has(tab.id))hiddenSince.set(tab.id,now);

        // Layer 1: Metadata & Fast Eligibility Filter
        const url=String(tab.url||'');
        const isBlank=url===''||url==='about:blank';
        const isRestrictedScheme=/^(?:moz-extension|chrome|resource|view-source):/i.test(url)||(/^about:/i.test(url)&&!isBlank);
        const isSharing=Boolean(tab.sharingState?.camera||tab.sharingState?.microphone||tab.sharingState?.screen);
        const tabHost=isBlank?'':safeHostOf(url);
        const isDownloading=dlInfo.anyUnattributed
          ||dlInfo.tabIds.has(tab.id)
          ||dlInfo.storeIds.has(tab.cookieStoreId)
          ||(tabHost&&dlInfo.hosts.has(tabHost));

        if(tab.active||tab.pinned||tab.status==='loading'||tab.audible||isSharing||isRestrictedScheme||isDownloading){
          stats.skippedLayer1+=1;
          continue;
        }

        const lastActiveAt=(Number.isFinite(Number(tab.lastAccessed))&&Number(tab.lastAccessed)>0)
          ?Number(tab.lastAccessed)
          :(hiddenSince.get(tab.id)||now);
        if((now-lastActiveAt)<idleThresholdMs){
          stats.skippedLayer1+=1;
          continue;
        }

        // Layer 2: Authoritative Extension Protection Check
        if(isLayer2Protected(tab,colabAccounts,colabTabs)){
          stats.skippedLayer2+=1;
          continue;
        }

        // Safe orphan hidden about:blank cleanup
        if(isBlank){
          const hasVisibleSurvivor=tabs.some(x=>x.windowId===tab.windowId&&x.id!==tab.id&&!x.hidden);
          if(hasVisibleSurvivor&&typeof api.tabs.remove==='function'){
            try{
              const fresh=typeof api.tabs.get==='function'?await api.tabs.get(tab.id).catch(()=>null):tab;
              if(fresh&&fresh.hidden&&!fresh.active&&(String(fresh.url||'')===''||fresh.url==='about:blank')&&!isLayer2Protected(fresh,getColabActiveAccounts(),getColabActiveTabIds())){
                await api.tabs.remove(tab.id);
                hiddenSince.delete(tab.id);
                stats.orphansRemoved+=1;
                orphansRemovedThisSweep+=1;
                remainingHidden-=1;
              }
            }catch(_){}
          }
          continue;
        }

        // Only probe http(s) pages
        if(!/^https?:\/\//i.test(url)){
          stats.skippedLayer1+=1;
          continue;
        }

        // Layer 3: <50ms Read-Only In-Page Micro-Probe (fail-closed)
        const probe=await runLayer3Probe(tab.id);
        if(!probe||probe.safe!==true){
          stats.skippedLayer3+=1;
          continue;
        }

        // Layer 4: Re-verify still hidden & unprotected, then autoDiscardable + discard
        try{
          const fresh=typeof api.tabs.get==='function'?await api.tabs.get(tab.id).catch(()=>null):tab;
          if(!fresh||!fresh.hidden||fresh.active||fresh.discarded||fresh.audible||fresh.status==='loading'){
            stats.skippedLayer1+=1;
            continue;
          }
          if(isLayer2Protected(fresh,getColabActiveAccounts(),getColabActiveTabIds())){
            stats.skippedLayer2+=1;
            continue;
          }
          if(typeof api.tabs.update==='function'){
            try{await api.tabs.update(tab.id,{autoDiscardable:true});}catch(_){}
          }
          if(typeof api.tabs.discard==='function'){
            await api.tabs.discard(tab.id);
            hiddenSince.delete(tab.id);
            stats.discarded+=1;
            discardedThisSweep+=1;
            remainingHidden-=1;
          }
        }catch(_){}
      }

      if(remainingHidden<=0){
        stop();
      }
      return {discarded:discardedThisSweep,orphansRemoved:orphansRemovedThisSweep};
    }finally{
      sweeping=false;
    }
  }

  function destroy(){
    destroyed=true;
    stop();
    hiddenSince.clear();
  }

  return {
    SWEEP_INTERVAL_MS:sweepIntervalMs,
    IDLE_THRESHOLD_MS:idleThresholdMs,
    PROBE_TIMEOUT_MS:probeTimeoutMs,
    sweepNow,
    syncTabs,
    onHiddenTabObserved,
    onTabVisibleOrDiscarded,
    onTabRemoved,
    isRunning:()=>sweepTimer!==null,
    getStats:()=>({...stats}),
    stop,
    destroy
  };
}

function createVisibility(api){
  const records=new Map();
  let tail=Promise.resolve();
  const serial=fn=>{const job=tail.catch(()=>{}).then(fn);tail=job.catch(()=>{});return job;};
  const message=e=>String(e?.message||e);
  const shared=t=>!!(t.sharingState?.camera||t.sharingState?.microphone||t.sharingState?.screen);
  const eligible=t=>!t.hidden&&!t.active&&!t.pinned&&!shared(t)&&t.status!=='loading';
  async function live(id){
    // A failed get is not proof that a tab closed. Confirm absence via query.
    try{return await api.tabs.get(id);}catch(e){
      if((await api.tabs.query({})).some(t=>t.id===id))throw e;
      records.delete(id);return null;
    }
  }
  async function release(id){
    // A tombstone is a single durable write. If it fails, never show this tab
    // again just because an earlier ownership record is still in memory.
    records.set(id,'release');
    try{await api.sessions.setTabValue(id,MARKER,{version:1,phase:'released'});records.delete(id);}
    catch(e){if(await live(id))throw e;}
  }
  async function adopt(tab){
    if(records.has(tab.id))return;
    const value=await api.sessions.getTabValue(tab.id,MARKER);
    if(value?.version===1&&isOwnedPhase(value.phase))records.set(tab.id,value.phase);
  }
  // A tab closed while we were working on it ("Invalid tab ID"): nothing to hide or restore any more, not an error.
  async function closedMeanwhile(e,id){return /invalid tab\b|no tab with id|tab.*closed/i.test(message(e))&&!(await live(id).catch(()=>null));}
  async function restoreTab(tab){
    const phase=records.get(tab.id);
    if(!phase)return false;
    if(phase==='release'||!tab.hidden){await release(tab.id);return false;}
    // A crash between hide and marker commit cannot be resolved safely. Keep
    // the pending marker and ask for native inspection rather than guessing.
    if(phase==='pending')throw Error(`标签 ${tab.id} 的隐藏归属尚未确认，请从 Firefox 标签列表手动检查`);
    let failure;
    try{await api.tabs.show([tab.id]);}catch(e){failure=e;}
    const after=await live(tab.id);
    if(!after)return false;
    if(after.hidden)throw Error(`标签 ${tab.id} 恢复失败，已保留恢复记录：${failure?message(failure):'标签仍隐藏'}`);
    await release(tab.id);return true;
  }
  function restore(win,predicate=()=>true){return serial(async()=>{
    let restored=0;const failures=[];
    const tabs=await api.tabs.query(win==null?{}:{windowId:win});
    for(const tab of tabs){
      if(!predicate(tab))continue;
      try{await adopt(tab);if(await restoreTab(tab))restored++;}
      catch(e){if(await closedMeanwhile(e,tab.id))continue;failures.push(message(e));}
    }
    if(failures.length)throw Error(failures.join('；'));
    return restored;
  });}
  function hide(win,targetId){return serial(async()=>{
    const failures=[];
    for(const candidate of await api.tabs.query({windowId:win})){
      if(candidate.cookieStoreId===targetId||!eligible(candidate))continue;
      try{
        const [active]=await api.tabs.query({windowId:win,active:true});
        if(active?.cookieStoreId!==targetId)break;
        let tab=await live(candidate.id);
        if(!tab||tab.windowId!==win||!eligible(tab))continue;
        await adopt(tab);
        // Resolve stale visible markers before making a new ownership claim.
        if(records.has(tab.id))await release(tab.id);
        await api.sessions.setTabValue(tab.id,MARKER,{version:1,phase:'pending'});
        records.set(tab.id,'pending');
        tab=await live(tab.id);
        if(!tab)continue;
        if(tab.windowId!==win||!eligible(tab)){await release(tab.id);continue;}
        // A newer native activation must not be undone by a stale filter pass.
        if((await api.tabs.query({windowId:win,active:true}))[0]?.cookieStoreId!==targetId){await release(tab.id);break;}
        let hidden;
        try{hidden=await api.tabs.hide([tab.id]);}
        catch(e){
          const after=await live(tab.id);
          if(after&&!after.hidden)await release(tab.id);
          throw e;
        }
        if(!(hidden||[]).includes(tab.id)){await release(tab.id);continue;}
        records.set(tab.id,'owned'); // Actual hide result is proof in this instance.
        try{await api.sessions.setTabValue(tab.id,MARKER,{version:1,phase:'owned'});}
        catch(e){
          // Compensate a failed durable commit; retain proof for retry if show fails.
          const after=await live(tab.id);
          if(after)await restoreTab(after);
          throw Error(`隐藏恢复标记保存失败，已尝试恢复标签：${message(e)}`);
        }
      }catch(e){if(await closedMeanwhile(e,candidate.id))continue;failures.push(message(e));}
    }
    if(failures.length)throw Error(failures.join('；'));
  });}
  function inspect(id){return serial(async()=>{
    const tab=await live(id);if(!tab)return;
    await adopt(tab);
    if(!tab.hidden&&records.has(id))await release(id);
  });}
  function owned(id){return isOwnedPhase(records.get(id));}
  function count(tabs){return tabs.filter(t=>t.hidden&&isOwnedPhase(records.get(t.id))).length;}
  function pending(tabs){return tabs.filter(t=>t.hidden&&records.get(t.id)==='pending').length;}
  function removed(id){records.delete(id);}
  return {restore,hide,inspect,owned,count,pending,removed};
}
root.BAMVisibility={createVisibility,createIdleTabDiscarder,MICRO_PROBE_CODE,MARKER};
if(typeof module==='object'&&module&&module.exports){
  module.exports=root.BAMVisibility;
}
})(typeof globalThis==='object'?globalThis:this);
