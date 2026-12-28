/* 新建任务外壳：顶部单行平台栏与各平台新建模块（Flow［免费视频 / 付费0点 / 图片］/ Vids / Dreamina / Muse［视频 / 生图］/ HeyGen / RunningHub / Colab / ChatGPT）路由调度。
 * 各平台实现位于 src/platforms/<platform>/create.js，统一挂载在 Tk.createModules 上。 */
(() => {
  'use strict';
  const { $ } = Tk;
  Tk.createModules = Tk.createModules || {};

  const RH_ON = globalThis.BAM_FEATURES?.runninghub !== false;
  const RH_FREE_ON = globalThis.BAM_FEATURES?.runninghubFree !== false;
  const DOLA_ON = globalThis.BAM_FEATURES?.dola !== false;
  const HF_ON = globalThis.BAM_FEATURES?.higgsfield !== false;
  const DM_ON = globalThis.BAM_FEATURES?.dreamina !== false;
  const VIDS_ON = globalThis.BAM_FEATURES?.vids !== false;
  const rawPlat = () => Tk.store.get('createPlat', 'flow');
  const activePlat = () => {
    const p = rawPlat();
    if (p === 'muses_image') return 'muses';
    if (
      p === 'nanobanana'
      || p === 'arena'
      || (!DOLA_ON && p === 'dola')
      || (!HF_ON && p === 'higgsfield')
      || (!DM_ON && p === 'dreamina')
      || (!VIDS_ON && p === 'vids')
      || (!RH_ON && p === 'runninghub')
    ) return 'flow';
    return p;
  };
  const flowSub = () => {
    if (rawPlat() === 'nanobanana') return 'image';
    return Tk.store.get('flowCreateSub', 'video') === 'image' ? 'image' : 'video';
  };
  const flowTier = () => (Tk.store.get('flowCreateTier', 'free') === 'paid' ? 'paid' : 'free');
  const musesSub = () => {
    if (rawPlat() === 'muses_image') return 'image';
    return Tk.store.get('musesCreateSub', 'video') === 'image' ? 'image' : 'video';
  };
  const rhSub = () => (!RH_FREE_ON ? 'credits' : (Tk.store.get('rhCreateSub', 'free') === 'credits' ? 'credits' : 'free'));
  const isRh = () => RH_ON && activePlat() === 'runninghub';
  const isColab = () => activePlat() === 'colab';
  const isDola = () => DOLA_ON && !isRh() && activePlat() === 'dola';
  const isGpt = () => !isRh() && activePlat() === 'gpt';
  const isHf = () => HF_ON && !isRh() && activePlat() === 'higgsfield';
  const isDm = () => DM_ON && !isRh() && activePlat() === 'dreamina';
  const isMuses = () => !isRh() && activePlat() === 'muses';
  const isMusesVideo = () => isMuses() && musesSub() === 'video';
  const isMusesImage = () => isMuses() && musesSub() === 'image';
  const isHeyGen = () => !isRh() && activePlat() === 'heygen';
  const isVids = () => VIDS_ON && !isRh() && activePlat() === 'vids';
  const isFlow = () => !isRh() && !isColab() && !isDola() && !isGpt() && !isHf() && !isDm() && !isMuses() && !isHeyGen() && !isVids();
  const isNb = () => isFlow() && flowSub() === 'image';
  const flowMod = () => Tk.createModules.flow;

  function activePlatTitle() {
    if (isVids()) return 'Vids';
    if (isDm()) return 'Dreamina';
    if (isMuses()) return 'Muse';
    if (isHeyGen()) return 'HeyGen';
    if (isRh()) return 'RunningHub';
    if (isColab()) return 'Colab';
    if (isGpt()) return 'ChatGPT';
    if (isDola()) return 'Dola';
    if (isHf()) return 'Higgsfield';
    return 'Flow';
  }

  function renderFlowSubbar() {
    const bar = $('flow-subbar');
    if (!bar) return;
    if (!isFlow()) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const curSub = flowSub();
    const curTier = curSub === 'image' ? 'free' : flowTier();
    const sig = `${curSub}:${curTier}`;
    if (bar.dataset.sig === sig && bar.children.length === 3) return;
    bar.dataset.sig = sig;
    bar.replaceChildren(
      Tk.btn('免费视频', () => {
        if (rawPlat() === 'nanobanana') Tk.store.set('createPlat', 'flow');
        Tk.store.set('flowCreateSub', 'video');
        Tk.store.set('flowCreateTier', 'free');
        showPlat();
      }, curSub === 'video' && curTier === 'free' ? 'on' : ''),
      Tk.btn('付费0点', () => {
        if (rawPlat() === 'nanobanana') Tk.store.set('createPlat', 'flow');
        Tk.store.set('flowCreateSub', 'video');
        Tk.store.set('flowCreateTier', 'paid');
        showPlat();
      }, curSub === 'video' && curTier === 'paid' ? 'on' : ''),
      Tk.btn('图片', () => {
        if (rawPlat() === 'nanobanana') Tk.store.set('createPlat', 'flow');
        Tk.store.set('flowCreateSub', 'image');
        Tk.store.set('flowCreateTier', 'free');
        showPlat();
      }, curSub === 'image' ? 'on' : '')
    );
  }

  function renderMusesSubbar() {
    const bar = $('muses-subbar');
    if (!bar) return;
    if (!isMuses()) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const cur = musesSub();
    if (bar.dataset.sig === cur && bar.children.length === 2) return;
    bar.dataset.sig = cur;
    bar.replaceChildren(
      Tk.btn('视频', () => {
        if (rawPlat() === 'muses_image') Tk.store.set('createPlat', 'muses');
        Tk.store.set('musesCreateSub', 'video');
        showPlat();
      }, cur === 'video' ? 'on' : ''),
      Tk.btn('生图', () => {
        if (rawPlat() === 'muses_image') Tk.store.set('createPlat', 'muses');
        Tk.store.set('musesCreateSub', 'image');
        showPlat();
      }, cur === 'image' ? 'on' : '')
    );
  }

  function renderRhSubbar() {
    const bar = $('rh-subbar');
    if (!bar) return;
    if (!isRh() || !RH_FREE_ON) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const cur = rhSub();
    if (bar.dataset.sig === cur && bar.children.length === 2) return;
    bar.dataset.sig = cur;
    bar.replaceChildren(
      Tk.btn('免费', () => {
        Tk.store.set('rhCreateSub', 'free');
        showPlat();
      }, cur === 'free' ? 'on' : ''),
      Tk.btn('积分', () => {
        Tk.store.set('rhCreateSub', 'credits');
        showPlat();
      }, cur === 'credits' ? 'on' : '')
    );
  }

  function showPlat() {
    if (Tk.closePopovers) Tk.closePopovers();
    const rh = isRh(), dola = isDola(), gpt = isGpt(), colab = isColab(), hf = isHf(), dm = isDm(), musesVid = isMusesVideo(), musesImg = isMusesImage(), heygen = isHeyGen(), vids = isVids(), nb = isNb();
    const titleEl = $('create-pane-title');
    if (titleEl) {
      const nextTitle = activePlatTitle();
      if (titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;
    }
    renderFlowSubbar();
    renderMusesSubbar();
    renderRhSubbar();
    if ($('rh-create')) $('rh-create').hidden = !rh;
    if ($('dola-create')) $('dola-create').hidden = !dola;
    if ($('gpt-create')) $('gpt-create').hidden = !gpt;
    if ($('colab-create')) $('colab-create').hidden = !colab;
    if ($('higgsfield-create')) $('higgsfield-create').hidden = !hf;
    if ($('dreamina-create')) $('dreamina-create').hidden = !dm;
    if ($('muses-create')) $('muses-create').hidden = !musesVid;
    if ($('muses-image-create')) $('muses-image-create').hidden = !musesImg;
    if ($('heygen-create')) $('heygen-create').hidden = !heygen;
    if ($('vids-create')) $('vids-create').hidden = true;
    if ($('nanobanana-create')) $('nanobanana-create').hidden = !nb;
    const flowGrid = document.querySelector('#tab-create > .create-grid');
    if (flowGrid) flowGrid.hidden = rh || dola || gpt || colab || hf || dm || musesVid || musesImg || heygen || nb;

    if (rh && Tk.renderRhCreate) Tk.renderRhCreate();
    else if (dola && Tk.renderDolaCreate) Tk.renderDolaCreate();
    else if (gpt && Tk.renderGptCreate) Tk.renderGptCreate();
    else if (colab && Tk.renderColabCreate) Tk.renderColabCreate(true);
    else if (hf && Tk.renderHfCreate) Tk.renderHfCreate();
    else if (dm && Tk.renderDmCreate) Tk.renderDmCreate();
    else if (musesVid && Tk.renderMusesCreate) Tk.renderMusesCreate(true);
    else if (musesImg && Tk.renderMusesImageCreate) Tk.renderMusesImageCreate(true);
    else if (heygen && Tk.renderHeyGenCreate) Tk.renderHeyGenCreate(true);
    else if (vids && flowMod()) {
      if (flowMod().getPlatform?.() !== 'vids' && flowMod().setPlatform) {
        Promise.resolve(flowMod().setPlatform('vids')).catch(e => Tk.toast(e.message || String(e), true));
      } else if (flowMod().renderAll) flowMod().renderAll();
    } else if (nb && Tk.renderNbCreate) Tk.renderNbCreate();
    else if (flowMod()) {
      if (flowMod().getPlatform?.() !== 'flow' && flowMod().setPlatform) {
        Promise.resolve(flowMod().setPlatform('flow')).catch(e => Tk.toast(e.message || String(e), true));
      } else if (flowMod().renderAll) flowMod().renderAll();
    }
  }

  function createPlatformItems() {
    return [
      { id: 'flow', name: 'Flow', on: () => isFlow() },
      ...(VIDS_ON ? [{ id: 'vids', name: 'Vids', on: () => isVids() }] : []),
      { id: 'gpt', name: 'ChatGPT', on: () => isGpt() },
      ...(DM_ON ? [{ id: 'dreamina', name: 'Dreamina', on: () => isDm() }] : []),
      { id: 'muses', name: 'Muse', on: () => isMuses() },
      { id: 'heygen', name: 'HeyGen', on: () => isHeyGen() },
      ...(RH_ON ? [{ id: 'runninghub', name: 'RunningHub', on: () => isRh() }] : []),
      { id: 'colab', name: 'Colab', on: () => isColab() },
      ...(DOLA_ON ? [{ id: 'dola', name: 'Dola', on: () => isDola() }] : []),
      ...(HF_ON ? [{ id: 'higgsfield', name: 'Higgsfield', on: () => isHf() }] : [])
    ];
  }

  const PLAT_ICONS = {
    flow: 'icons/platforms/flow.png',
    vids: 'icons/platforms/vids.png',
    gpt: 'icons/platforms/gpt.png',
    dreamina: 'icons/platforms/dreamina.png',
    muses: 'icons/platforms/muses.png',
    muses_image: 'icons/platforms/muses.png',
    heygen: 'icons/platforms/heygen.png',
    runninghub: 'icons/platforms/runninghub.png',
    colab: 'icons/platforms/colab.png'
  };
  const SQ_ICONS = new Set(['flow', 'dreamina', 'runninghub', 'gpt']);

  function renderPlatforms() {
    const pl = $('platforms'); if (!pl) return;
    pl.replaceChildren();
    for (const item of createPlatformItems()) {
      const b = Tk.btn('', () => {
        if (item.on()) return;
        Tk.store.set('createPlat', item.id);
        renderPlatforms();
      }, item.on() ? 'on' : '');
      b.dataset.plat = item.id;
      const iconSrc = PLAT_ICONS[item.id];
      if (iconSrc) {
        const img = Tk.el('img', 'plat-ico' + (SQ_ICONS.has(item.id) ? ' plat-ico-sq' : ''));
        img.src = iconSrc;
        img.alt = '';
        img.width = 16;
        img.height = 16;
        img.style.width = '16px';
        img.style.height = '16px';
        b.append(img);
        b.style.gap = '6px';
      }
      b.append(Tk.el('span', '', item.name));
      pl.append(b);
    }
    showPlat();
  }

  Tk.createShell = { isRh, isDola, isGpt, isColab, isHf, isDm, isMuses, isMusesVideo, isMusesImage, isHeyGen, isVids, isNb, isFlow, flowSub, flowTier, musesSub, rhSub, renderFlowSubbar, renderMusesSubbar, renderRhSubbar, renderPlatforms, showPlat };
  Tk.showRhCreate = sub => {
    if (!RH_ON) return;
    Tk.store.set('createPlat', 'runninghub');
    if (!RH_FREE_ON) Tk.store.set('rhCreateSub', 'credits');
    else if (sub === 'free' || sub === 'credits') Tk.store.set('rhCreateSub', sub);
    renderPlatforms();
  };
  Tk.showDolaCreate = () => { if (!DOLA_ON) return; Tk.store.set('createPlat', 'dola'); renderPlatforms(); };
  Tk.showGptCreate = () => { Tk.store.set('createPlat', 'gpt'); renderPlatforms(); };
  Tk.showColabCreate = () => { Tk.store.set('createPlat', 'colab'); renderPlatforms(); };
  Tk.showHfCreate = () => { if (!HF_ON) return; Tk.store.set('createPlat', 'higgsfield'); renderPlatforms(); };
  Tk.showDreaminaCreate = () => { if (!DM_ON) return; Tk.store.set('createPlat', 'dreamina'); renderPlatforms(); };
  Tk.showMusesCreate = () => { Tk.store.set('createPlat', 'muses'); Tk.store.set('musesCreateSub', 'video'); renderPlatforms(); };
  Tk.showMusesImageCreate = () => { Tk.store.set('createPlat', 'muses'); Tk.store.set('musesCreateSub', 'image'); renderPlatforms(); };
  Tk.showHeyGenCreate = () => { Tk.store.set('createPlat', 'heygen'); renderPlatforms(); };
  Tk.showVidsCreate = () => { if (!VIDS_ON) return; Tk.store.set('createPlat', 'vids'); renderPlatforms(); };
  Tk.showNbCreate = () => { Tk.store.set('createPlat', 'flow'); Tk.store.set('flowCreateSub', 'image'); Tk.store.set('flowCreateTier', 'free'); renderPlatforms(); };

  Tk.renderCreate = () => {
    if (((isFlow() && !isNb()) || isVids()) && flowMod()?.renderSummary) flowMod().renderSummary();
    if (isDola() && Tk.refreshDolaSide) Tk.refreshDolaSide();
    if (isGpt() && Tk.refreshGptSide) Tk.refreshGptSide();
    if (isColab() && Tk.renderColabCreate) Tk.renderColabCreate(false);
    if (isHf() && Tk.refreshHfSide) Tk.refreshHfSide();
    if (isDm() && Tk.refreshDmSide) Tk.refreshDmSide();
    if (isMusesVideo() && Tk.renderMusesCreate) Tk.renderMusesCreate(false);
    if (isMusesImage() && Tk.renderMusesImageCreate) Tk.renderMusesImageCreate(false);
    if (isHeyGen() && Tk.renderHeyGenCreate) Tk.renderHeyGenCreate(false);
    if (isNb() && Tk.refreshNbSummary) Tk.refreshNbSummary();
  };

  if (flowMod()?.redo) Tk.vidsRedo = flowMod().redo;

  Tk.initCreate = async () => {
    if (flowMod()?.init) await flowMod().init();
    if (flowMod()?.redo) Tk.vidsRedo = flowMod().redo;
    renderPlatforms();
  };
})();
