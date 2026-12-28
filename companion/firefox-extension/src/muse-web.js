/* Muse (https://muse.ai/) 多容器协同池与流式对话引擎（模块化无损组装门面）
 *
 * 子模块加载顺序（见 manifest.json）：
 * 1. src/muse-page-inject.js (BAMMusePageInject)
 * 2. src/muse-chat-web.js   (BAMMuseChatWeb)
 * 3. src/muse-video-web.js  (BAMMuseVideoWeb)
 * 4. src/muse-image-web.js  (BAMMuseImageWeb)
 * 5. src/muse-web.js        (BAMMuseWeb 组装入口)
 */
(root => {
  'use strict';

  if (typeof require === 'function') {
    if (!root.BAMMusePageInject) require('./muse-page-inject.js');
    if (!root.BAMMuseChatWeb) require('./muse-chat-web.js');
    if (!root.BAMMuseVideoWeb) require('./muse-video-web.js');
    if (!root.BAMMuseImageWeb) require('./muse-image-web.js');
  }

  const getPageInject = () => root.BAMMusePageInject || {};
  const getChatMod = () => root.BAMMuseChatWeb || {};
  const getVideoMod = () => root.BAMMuseVideoWeb || {};
  const getImageMod = () => root.BAMMuseImageWeb || {};

  function createMuseWeb(api, deps = {}) {
    const pageInject = getPageInject();
    const chatMod = getChatMod();
    const videoMod = getVideoMod();
    const imageMod = getImageMod();

    if (typeof chatMod.createMuseChatCore !== 'function') {
      throw Error('BAMMuseChatWeb.createMuseChatCore 未加载');
    }
    if (typeof videoMod.createMuseVideoWeb !== 'function') {
      throw Error('BAMMuseVideoWeb.createMuseVideoWeb 未加载');
    }
    if (typeof imageMod.createMuseImageWeb !== 'function') {
      throw Error('BAMMuseImageWeb.createMuseImageWeb 未加载');
    }

    const chatCore = chatMod.createMuseChatCore(api, deps, pageInject);
    const videoWeb = videoMod.createMuseVideoWeb(chatCore.sharedCtx);
    const imageWeb = imageMod.createMuseImageWeb({
      ...chatCore.sharedCtx,
      isValidMuseFilesUrl: videoWeb.isValidMuseFilesUrl || videoMod.isValidMuseFilesUrl,
      extractFirstMuseFilesUrl: videoWeb.extractFirstMuseFilesUrl || videoMod.extractFirstMuseFilesUrl
    });

    return {
      ...chatCore.publicApi,
      buildMusesTextToImagePrompt: imageMod.buildMusesTextToImagePrompt,
      buildMusesImageEditPrompt: imageMod.buildMusesImageEditPrompt,
      salvageMusesBlobVideoInTab: videoWeb.salvageMusesBlobVideoInTab,
      runMusesVideoJob: videoWeb.runMusesVideoJob,
      runMusesImageJob: imageWeb.runMusesImageJob
    };
  }

  const chatMod = getChatMod();
  const videoMod = getVideoMod();
  const imageMod = getImageMod();

  root.BAMMuseWeb = {
    createMuseWeb,
    normZh: chatMod.normZh,
    isGenuineMuseOverload: chatMod.isGenuineMuseOverload,
    isGenuineMuseRateLimit: chatMod.isGenuineMuseRateLimit,
    buildMusesTextToImagePrompt: imageMod.buildMusesTextToImagePrompt,
    buildMusesImageEditPrompt: imageMod.buildMusesImageEditPrompt,
    normalizeMusesDuration: videoMod.normalizeMusesDuration,
    normalizeMusesAspect: videoMod.normalizeMusesAspect,
    isValidMuseFilesUrl: videoMod.isValidMuseFilesUrl,
    extractFirstMuseFilesUrl: videoMod.extractFirstMuseFilesUrl,
    buildMusesVideoPrompt: videoMod.buildMusesVideoPrompt,
    normalizeMusesImageAspect: imageMod.normalizeMusesImageAspect,
    detectImageMagicBytes: imageMod.detectImageMagicBytes,
    decodeBase64ToUint8: imageMod.decodeBase64ToUint8,
    encodeUint8ToBase64: imageMod.encodeUint8ToBase64,
    parseServerQuotaResetAt: chatMod.parseServerQuotaResetAt
  };
})(typeof globalThis === 'object' ? globalThis : this);
