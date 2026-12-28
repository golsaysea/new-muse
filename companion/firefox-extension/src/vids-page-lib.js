/* Google Vids 页面助手：注入到 docs.google.com/videos 标签里，vids-submit.js 按 phase 调用。
 * 选择器与文案匹配全部集中在本文件：2026-12 中文 Google Vids 实测选择器为主，兼顾英文回退。
 * 策略：精确 DOM 选择器优先 + 中英文多语言匹配 + aria-label + role，可见性过滤，waitFor 轮询。
 * Content-script 沙箱：交给页面代码的对象在页面 compartment 创建（window.wrappedJSObject）。 */
(() => {
  'use strict';
  const LIB_VERSION = 35;
  if (window.__bamVidsLib && (window.__bamVidsLib.version || 0) >= LIB_VERSION) return;
  const W = window.wrappedJSObject || window;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const q = (s, root = document) => { try { return root.querySelector(s); } catch (_) { return null; } };
  const qa = (s, root = document) => { try { return [...root.querySelectorAll(s)]; } catch (_) { return []; } };
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = el => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    const st = getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity || 1) > 0;
  };
  async function waitFor(fn, ms, step = 300) {
    const end = Date.now() + ms;
    for (;;) {
      let v = null;
      try { v = fn(); } catch (_) {}
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  }
  // 元素文案：aria-label 优先（Google Docs 系界面图标按钮靠它），再拼可见文字与 title。
  const label = el => clean(`${el.getAttribute?.('aria-label') || ''} ${el.textContent || ''} ${el.getAttribute?.('title') || ''}`);
  const shortLabel = el => clean(el.getAttribute?.('aria-label') || el.textContent || el.getAttribute?.('title') || '');

  // 防误触硬黑名单（与 page-self-heal.js 一致）：严禁点付费/升级/订阅/充值/退出/删号与金额文案按钮。
  const FORBIDDEN_EN_RE = /\b(?:upgrade|subscribe|subscription|buy\s+now|checkout|billing|pricing|recharge|top[\s-]?up|sign\s*out|log\s*out|delete\s+(?:my\s+|your\s+)?account)\b/i;
  const FORBIDDEN_ZH_RE = /(?:开通会员|開通會員|升级|升級|充值|支付|退出登录|退出登入|永久删除|永久刪除|注销账号|註銷帳號|删除账号|刪除帳號)/;
  const FORBIDDEN_PRICE_RE = /(?:[$¥€£]\s*\d+|\d+(?:[.,]\d+)?\s*\/\s*(?:(?:mo|month|yr|year)\b|月|年))/i;
  function isForbiddenClickText(text) {
    if (text && typeof text === 'object' && ('textContent' in text || typeof text.getAttribute === 'function')) {
      const s = clean(`${text.getAttribute?.('aria-label') || ''} ${text.textContent || ''} ${text.getAttribute?.('title') || ''}`);
      return !!s && (FORBIDDEN_EN_RE.test(s) || FORBIDDEN_ZH_RE.test(s) || FORBIDDEN_PRICE_RE.test(s));
    }
    const s = clean(text);
    return !!s && (FORBIDDEN_EN_RE.test(s) || FORBIDDEN_ZH_RE.test(s) || FORBIDDEN_PRICE_RE.test(s));
  }

  // ---- 文案表（唯一维护点）----
  const TEXT = {
    createAiVideos: [/(?:制作|製作|创建|建立)\s*ai\s*(?:视频|影片)/i, /create\s+ai\s+videos?/i, /ai\s*(?:生成视频|產生影片)/i, /ai\s*動画を作成/i, /cr[ée]er\s+des\s+vid[ée]os?\s+ia/i, /tạo\s+video\s+ai/i, /ai\s*동영상\s*만들기/i, /ki-?videos?\s+erstellen/i, /crear\s+v[íi]deos?\s+de\s+ia/i],
    aiVideo: [/(?:生成|產生)\s*ai\s*(?:视频|影片)片段/i, /^ai\s*(?:视频|影片|動画)$/i, /^ai video$/i, /generate ai video( clip)?s?/i, /ai\s*動画クリップを生成/i, /vid[ée]o\s+ia/i],
    modeCreate: [/^(?:创建|建立|作成|cr[ée]er|tạo|만들기|erstellen|crear)$/i, /^create$/i, /^(?:文生视频|文字轉影片)$/, /^text to video$/i],
    modeAnimate: [/^(?:添加动画|新增動畫|动画|動畫|アニメーション化|アニメーション|animer|tạo hoạt ảnh|애니메이션|animieren|animar)$/i, /^animate$/i, /^(?:图生视频|圖片轉影片)$/, /^image to video$/i],
    modeModify: [/^(?:修改|編集|modifier|chỉnh sửa|수정)$/i, /^modify$/i, /^edit$/i],
    modeExtend: [/^(?:延续|延伸|拡張|prolonger|[ée]tendre|mở rộng|확장)$/i, /^extend$/i],
    generate: [/^(?:生成|產生|生成する|作成|g[ée]n[ée]rer|tạo|생성|generieren|generar)$/i, /^generate$/i, /^generate video$/i, /^(?:生成视频|產生影片|動画を生成)$/],
    insert: [/^(?:插入|插入片段|插入剪辑|插入视频|插入影片|挿入|シーンに挿入|ins[ée]rer|ch[èe]n|삽입|einf[üu]gen|insertar)$/i, /^insert(?:\s+clip)?$/i, /^insert (?:\w+\s+)?(?:into|to) (?:scene|video|vid|timeline)$/i, /^ins[ée]rer\b/i, /^插入(?:片段|视频|影片)?(?:到|至)?(?:场景|場景|视频|影片|时间轴|時間軸)$/, /^(?:添加|新增)(?:片段|视频|影片)?(?:到|至)?(?:场景|場景|视频|影片|时间轴|時間軸)$/, /^add (?:\w+\s+)?to (?:scene|video|vid|timeline)$/i],
    addImage: [/(?:添加图片|新增圖片|画像を追加|添加虚拟形象或素材|新增虛擬化身或素材|新增虛擬化身或元素|新增素材|新增元素|アバターや構成要素を追加|構成要素|素材|元素|上传图片|上傳圖片|上載圖片|上載|画像をアップロード|tải ảnh|thêm hình ảnh|이미지 추가|구성 요소|ajouter une image|ajouter un avatar|ingr[ée]dients?|[ée]l[ée]ments?|importer)/i, /\b(add|upload)\s+(an?\s+)?(image|ingredient|avatar|asset)s?\b/i, /^ingredients?$/i, /^参考图$/, /^upload$/i, /^(?:上传|上傳|上載|アップロード|tải lên|업로드|importer)$/i],
    uploadItem: [/(?:从计算机上传|从电脑上传|从设备上传|從電腦上傳|從電腦上載|從裝置上傳|從裝置上載|上傳檔案|上載檔案|パソコンからアップロード|デバイスからアップロード|画像をアップロード|写真をアップロード|ファイルを選択|上传|上傳|上載|アップロード|tải lên|업로드|importer)/i, /\bupload(\s+from\s+\w+)?\b/i],
    portraitStart: [/(?:创建竖屏视频|製作直向影片|製作直式影片|建立直向影片|建立直式影片|縦向きの動画を作成|纵向|縱向|直向|直式|打直|直度|縦向き|竖屏|豎屏)/i, /mode\s+portrait/i, /\b(?:portrait|retrato|verticale|potret|dikey|staand|pionowo)\b/i, /(?:แนวตั้ง|книжная)/i, /9\s*[:：]\s*16/],
    landscapeStart: [/(?:创建横屏视频|製作橫向影片|製作橫式影片|建立橫向影片|建立橫式影片|横向きの動画を作成|横向|橫向|橫式|打橫|橫度|横向き|横屏|橫屏)/i, /mode\s+paysage/i, /\b(?:landscape|paisagem|orizzontale|lanskap|yatay|liggend|poziomo)\b/i, /(?:แนวนอน|альбомная)/i, /16\s*[:：]\s*9/],
    portrait: [/(?:竖屏|豎屏|直向|直式|打直|直度|纵向|縱向|縦向き|portrait|dọc|세로|hochformat|vertical|verticale|retrato|potret|แนวตั้ง|dikey|staand|pionowo|книжная)/i, /9\s*[:：]\s*16/],
    landscape: [/(?:横屏|橫屏|橫向|橫式|打橫|橫度|横向|横向き|paysage|landscape|ngang|가로|querformat|horizontal|orizzontale|paisagem|lanskap|แนวนอน|yatay|liggend|poziomo|альбомная)/i, /16\s*[:：]\s*9/],
    square: [/^(?:方形|正方形|スクエア|carr[ée]|square)$/i, /^1\s*[:：]\s*1/],
    variantOne: [/^[×x✕]\s*1$/i, /^1\s*(?:个变体|個變體|つのバリエーション|variante|variants?|biến thể|개)$/i, /^1$/],
    omni: [/^(?:生成设置|產生設定|生成設定|生成設定：|param[èe]tres de g[ée]n[ée]ration)/i, /^generation settings/i, /\bomni\b/i],
    fileMenu: [/^(?:文件|檔案|ファイル|fichier|datei|archivo|tệp|파일)$/i, /^file$/i],
    download: [/^(?:下载|下載|ダウンロード|t[ée]l[ée]charger|herunterladen|descargar|tải xuống|다운로드)(?:\s*(?:视频|影片|mp4))?(?:\s+[a-z])?\s*[►▸▶]?$/i, /^download(?:\s+(?:video|mp4))?(?:\s+[a-z])?\s*[►▸▶]?$/i],
    mp4: [/mp4\s*(?:视频|影片)\s*\(\.mp4\)/i, /\bmp4\b/i, /\.mp4\b/i],
    shareExport: [/^(?:分享|共用|导出|匯出|partager|exporter)$/i, /^share$/i, /^export$/i],
    dismiss: [/^(?:同意|我同意|同意する|同意して続行|开启|開啟|有効にする|オンにする|我知道了|了解|关闭|關閉|閉じる|知道了|稍后|稍後|跳过|略過|スキップ|裁剪并保存|accepter|activer|j'ai compris|compris|fermer|ignorer|plus tard|đồng ý|bật|동의|사용|akzeptieren|aceptar)$/i, /^i\s*agree$/i, /^agree$/i, /^accept(?:\s+all)?$/i, /^ok$/i, /^turn\s*on$/i, /^enable$/i, /^got it$/i, /^ok,? got it$/i, /^dismiss$/i, /^close$/i, /^not now$/i, /^skip$/i, /^[×✕✖]$/],
    quota: [/quota|generation limit|limit reached|out of (credits|generations)|no (more )?(generations|credits) (left|remaining)|monthly limit|配[额額]已用完|您的配[额額][还還]剩\s*0\s*秒|0\s*seconds?\s*remaining|[额額]度(?:已|不)|已[达達].*上限|(?:生成|產生)次[数數].*用完|本月.*已用完/i],
    termsRefused: [/(?:该请求似乎违反了我们的条款|該請求似乎違反了我們的條款|违反了?我们的(?:条款|政策|服务条款)|違反了?我們的(?:條款|政策|服務條款)|试试问点别的吧|試試問點別的吧|violates?\s+our\s+(?:terms|polic(?:y|ies))|try\s+asking\s+something\s+else|REQUEST_REFUSED)/i],
    blocked: [
      /(?:该请求似乎违反了我们的条款|該請求似乎違反了我們的條款|违反了?我们的(?:条款|政策|服务条款)|違反了?我們的(?:條款|政策|服務條款)|试试问点别的吧|試試問點別的吧|violates?\s+our\s+(?:terms|polic(?:y|ies))|try\s+asking\s+something\s+else|REQUEST_REFUSED)/i,
      /content policy|policy violation|blocked|safety (filter|guideline)|can'?t generate|couldn'?t generate|审核|违规|无法生成|不能生成|被拦截/i
    ],
    failed: [/generation failed|failed to generate|something went wrong|that was unexpected|an error occurred|生成失败|生成失敗|产生失败|產生失敗|出错了|出錯了|出了点问题|出了點問題|这真是出乎意料|不好意思[！!，,\s]*(?:发生问题|發生問題)|发生问题|發生問題|发生错误|發生錯誤|请重试|請重試|请再试一次|請再試一次|try again|問題が発生しました|もう一度お試し|une erreur s'est produite|đã xảy ra lỗi|오류가 발생/i],
    retryGen: [/^(?:重试|重試|再试一次|再試一次|重新生成|请再次尝试生成|請再次嘗試生成|尝试重新生成|嘗試重新生成|try again|try generating again|retry|retry generation|regenerate|もう一度試す|もう一度お試しください|再試行|r[ée]essayer|thử lại|다시 시도|erneut versuchen|reintentar|volver a intentarlo)$/i],
    removeCard: [/^(?:移除|删除|刪除|remove|delete|削除|supprimer|xóa|삭제|entfernen|eliminar)$/i],
    generating: [/generating|creating your video|生成中|正在生成|请稍候|working on it/i],
    login: [/sign in|登录|登入/i]
  };

  const CLICKABLE = 'button, [role="button"], [role="menuitem"], [role="tab"], [role="option"], [role="radio"], a[href], input[type="button"], input[type="submit"], [aria-label]';
  function clickables(root = document, maxLen = 120) {
    const seen = new Set(), out = [];
    for (const el of qa(CLICKABLE, root)) {
      if (seen.has(el) || !visible(el)) continue;
      seen.add(el);
      const t = shortLabel(el);
      if (!t || t.length > maxLen) continue;
      out.push(el);
    }
    return out;
  }
  const disabled = el => !!el.disabled || el.getAttribute?.('aria-disabled') === 'true' || el.classList?.contains('disabled');
  // 文案规范化——小写、合并空白、去首尾标点及子菜单箭头，再与文案表全等/词边界模式匹配。
  const normLabel = t => clean(t).toLowerCase().replace(/^[\s·•:：\-—|/\\()（）\[\]►▸▶▾▼›»]+|[\s·•:：\-—|/\\()（）\[\]►▸▶▾▼›»]+$/g, '');
  // 按文案找可点击元素：规范化全等 > 词边界命中 > 组合文案命中（限长）；同分取文案最短的（避免点到大容器）。
  function findByText(patterns, { root = document, exclude = null, enabledOnly = false, allowForbidden = false } = {}) {
    let best = null, bestScore = -1;
    for (const el of clickables(root)) {
      if (exclude && exclude(el)) continue;
      if (enabledOnly && disabled(el)) continue;
      if (!allowForbidden && isForbiddenClickText(el)) continue;
      const t = shortLabel(el), nt = normLabel(t), full = label(el);
      let score = -1;
      for (const re of patterns) {
        if (re.test(nt)) score = Math.max(score, nt.length <= 24 ? 3 : 2);
        else if (t.length <= 40 && re.test(normLabel(full))) score = Math.max(score, 1);
      }
      if (score < 0) continue;
      const rank = score * 1000 - Math.min(t.length, 200);
      if (rank > bestScore) { bestScore = rank; best = el; }
    }
    return best;
  }
  function fire(el, type) {
    const target = el.wrappedJSObject || el;
    const ev = typeof cloneInto === 'function' && W.Event
      ? new W.Event(type, cloneInto({ bubbles: true, cancelable: true }, W))
      : new Event(type, { bubbles: true, cancelable: true });
    target.dispatchEvent(ev);
  }
  function mouseSeq(el, types) {
    const target = el.wrappedJSObject || el;
    const r = el.getBoundingClientRect();
    const rawInit = { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const init = typeof cloneInto === 'function' ? cloneInto(rawInit, W) : rawInit;
    for (const t of types) {
      try {
        const Ctor = (t.startsWith('pointer') && W.PointerEvent) ? W.PointerEvent : (W.MouseEvent || MouseEvent);
        target.dispatchEvent(new Ctor(t, init));
      } catch (_) {}
    }
  }
  async function clickEl(el) {
    if (!el || isForbiddenClickText(el)) return false;
    const target = el.wrappedJSObject || el;
    try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
    mouseSeq(el, ['pointerdown', 'mousedown', 'pointerup', 'mouseup']);
    try { target.click(); } catch (_) {
      try { el.click(); } catch (__) { mouseSeq(el, ['click']); }
    }
    await sleep(400);
    return true;
  }
  const escapeKey = () => {
    const t = document.activeElement || document.body;
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  };

  // 诊断脱敏：URL 只留域名+路径前段（去掉文档 ID/查询参数），文本去邮箱与长令牌并限长。
  const redactText = (t, max = 120) => clean(String(t || '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<邮箱>')
    .replace(/https?:\/\/[^\s]+/g, m => { try { const u = new URL(m); return u.hostname + u.pathname.split('/').slice(0, 3).join('/'); } catch (_) { return '<链接>'; } })
    .replace(/[A-Za-z0-9_-]{32,}/g, '<长串>')).slice(0, max);
  const redactUrl = u => { try { const x = new URL(u); return x.hostname + x.pathname.split('/').slice(0, 3).join('/'); } catch (_) { return ''; } };
  function buttonTexts(limit = 30) {
    const out = [], seen = new Set();
    for (const el of clickables()) {
      const t = shortLabel(el);
      if (t && !seen.has(t)) { seen.add(t); out.push(redactText(t, 40)); }
      if (out.length >= limit) break;
    }
    return out;
  }
  function diagnose() {
    return {
      url: redactUrl(location.href),
      title: redactText(document.title || '', 40),
      buttons: buttonTexts(30),
      inputs: qa('input, textarea, [contenteditable="true"], [role="textbox"], [role="slider"]').filter(visible).slice(0, 12)
        .map(el => `${el.localName}${el.type ? ':' + el.type : ''} ${redactText(el.getAttribute('aria-label') || el.getAttribute('placeholder') || '', 30)}`)
    };
  }
  function pageKind() {
    const u = location.href;
    if (/accounts\.google\.com|ServiceLogin/.test(u)) return 'login';
    if (/docs\.google\.com\/videos\/d\/[^/]+\/edit/.test(u)) return 'editor';
    if (/docs\.google\.com\/videos\/(create|u\/\d+\/create)/.test(u)) return 'create';
    if (/docs\.google\.com\/videos/.test(u)) return 'home';
    return 'other';
  }

  // 实时服务端配额探测：读取 QuotaInfoIconButton 的 aria-label 以及视频时长滑杆 disabled 状态。
  function detectServerQuota() {
    const quotaBtn = qa('button[class*="QuotaInfoIconButton"]').filter(visible)[0]
      || q('button[class*="QuotaInfoIconButton"]');
    const serverQuotaText = quotaBtn ? clean(quotaBtn.getAttribute('aria-label') || label(quotaBtn)) : '';
    let remainingSeconds = null;
    if (serverQuotaText) {
      const m = serverQuotaText.match(/(\d+)\s*(?:秒|seconds?|secs?|secondes?|sekunden?|segundos?|giây|초)/i)
        || serverQuotaText.match(/(?:还剩|還剩|尚餘|尚余|剩余|剩餘|残り|restantes?|left|remaining)\D{0,6}(\d+)/i);
      if (m) remainingSeconds = Number(m[1]);
    }
    const durSlider = qa('[role="slider"][aria-label="视频时长"], input[type="range"][aria-label="视频时长"], [role="slider"][aria-label*="duration" i], input[type="range"][aria-label*="duration" i], [role="slider"]', settingsDialog() || document).filter(visible)[0]
      || q('[role="slider"][aria-label="视频时长"], input[type="range"][aria-label="视频时长"]');
    const sliderDisabled = !!(durSlider && disabled(durSlider));
    const quotaExhausted = (remainingSeconds != null && remainingSeconds < 3)
      || /(?:还剩|還剩|尚餘|剩余|剩餘|残り)\s*[0-2]\s*秒|\b[0-2]\s*seconds?\s*(?:remaining|left)|配[额額]已用完|quota\s*(?:exhausted|exceeded|reached|0)/i.test(serverQuotaText)
      || sliderDisabled;
    const finalText = serverQuotaText || (sliderDisabled ? '视频时长滑杆已禁用（配额不足 3 秒）' : '');
    if (quotaExhausted && remainingSeconds == null) remainingSeconds = 0;
    return { quotaExhausted, remainingSeconds, serverQuotaText: finalText, sliderDisabled };
  }

  async function probe() {
    const kind = pageKind();
    const signedIn = kind !== 'login';
    let qInfo = detectServerQuota();
    if (signedIn && !qInfo.serverQuotaText && !qInfo.quotaExhausted) {
      // 等待开始弹窗或右侧 AI 视频入口挂载（Docs/Vids SPA 首屏渲染约 2~6 秒）
      await waitFor(() => startDialog() || promptBox() || openAiVideoBtn(), 10000, 350);
      const sd = startDialog();
      if (sd) {
        const aiCard = findByText(TEXT.createAiVideos, { root: sd });
        if (aiCard) { await clickEl(aiCard); await sleep(900); }
      }
      await dismissDialogs();
      if (!promptBox()) {
        const entry = await waitFor(openAiVideoBtn, 8000, 350);
        if (entry) { await clickEl(entry); await sleep(900); }
      }
      const cap = await waitFor(omniCapsule, 6000, 300);
      if (cap && !settingsDialog()) {
        await clickEl(cap);
        await sleep(700);
      }
      qInfo = detectServerQuota();
    }
    if (settingsDialog()) {
      escapeKey();
      await sleep(250);
    }
    const res = {
      ok: true,
      url: redactUrl(location.href),
      kind,
      signedIn,
      buttons: buttonTexts(30)
    };
    if (qInfo.serverQuotaText || qInfo.quotaExhausted || qInfo.remainingSeconds != null) {
      res.quotaExhausted = qInfo.quotaExhausted;
      res.remainingSeconds = qInfo.remainingSeconds;
      res.serverQuotaText = qInfo.serverQuotaText;
    }
    return res;
  }

  // 关掉挡路的弹窗/提示（仅在真正的 alertdialog/普通 dialog/aria-modal 内点关闭，绝不碰开始弹窗、生成设置弹窗或侧边栏本身的 X 按钮，且严禁点付费/退出按钮）。
  async function dismissDialogs() {
    const steps = [];
    for (let i = 0; i < 4; i++) {
      const sd = startDialog();
      const setDlg = settingsDialog();
      const dlg = qa('[role="dialog"], [role="alertdialog"], [aria-modal="true"]').filter(visible)
        .find(d => d !== sd && d !== setDlg);
      if (!dlg) break;
      const btn = findByText(TEXT.dismiss, { root: dlg });
      if (!btn || isForbiddenClickText(btn)) break;
      steps.push('关弹窗：' + shortLabel(btn).slice(0, 30));
      await clickEl(btn);
      await sleep(500);
    }
    return steps;
  }

  function startDialog() {
    const dlg = qa('[role="dialog"], [aria-modal="true"]').filter(visible).find(d => {
      const l = clean(d.getAttribute('aria-label') || '');
      if (/^(开始|開始|開始設定|開始する|get started|start|premiers pas|erste schritte|comenzar|bắt đầu|시작하기)$/i.test(l)) return true;
      if (findByText(TEXT.landscapeStart, { root: d }) || findByText(TEXT.portraitStart, { root: d }) || findByText(TEXT.createAiVideos, { root: d })) return true;
      // 结构兜底（全语种通用）：包含 Omni 卡片按钮的欢迎弹窗
      return qa('button, [role="button"]', d).filter(visible).some(b => /\bomni\b/i.test(clean(b.textContent || '')));
    });
    if (dlg) return dlg;
    const aiCard = findByText(TEXT.createAiVideos);
    if (aiCard && (findByText(TEXT.portraitStart) || findByText(TEXT.landscapeStart))) {
      let cur = aiCard.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (findByText(TEXT.portraitStart, { root: cur }) || findByText(TEXT.landscapeStart, { root: cur })) return cur;
        cur = cur.parentElement;
      }
    }
    return null;
  }

  // AI 视频右侧栏容器：严格限定在 promptBox() 所在侧栏内，绝不误点最右侧导航栏里的「素材/圖片/アセット」按钮。
  function aiSidebarRoot() {
    const pb = promptBox();
    if (!pb) return null;
    let cur = pb.parentElement;
    let best = cur;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const r = cur.getBoundingClientRect();
      if (r.width > (window.innerWidth || 1200) * 0.72) break;
      best = cur;
      if (q('[role="tablist"]', cur) || omniCapsule()?.closest?.('*') === cur) break;
      cur = cur.parentElement;
    }
    return best || pb.parentElement;
  }
  const isNavRail = el => !!(el && (el.closest?.('#content-library-rail, [id*="content-library-rail"], [role="navigation"], #docs-chrome, #docs-menubar') || (el.getBoundingClientRect().left > (window.innerWidth || 1200) - 72 && el.getBoundingClientRect().width < 72)));

  function openAiVideoBtn() {
    const byId = q('#content-library-rail-video-generation-element');
    if (byId && visible(byId)) return byId;
    const byAria = q('[aria-label="生成 AI 视频片段"], [aria-label*="生成 AI 视频"], [aria-label*="AI video" i]');
    if (byAria && visible(byAria)) return byAria;
    return findByText(TEXT.aiVideo) || findByText(TEXT.createAiVideos);
  }

  const promptVisible = el => {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity || 1) <= 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
    // Firefox 隐藏标签中 Vids 侧栏 CSS 展开动画常停在 width=0、height=82/240（祖先链全为 block/flex + visible + opacity:1），
    // 只要元素本身 height >= 20 且祖先链均未隐藏，即可正常 focus / insertText 写入提示词。
    if (r.height >= 20) {
      let cur = el.parentElement;
      for (let d = 0; cur && cur !== document.body && d < 8; cur = cur.parentElement, d++) {
        const pst = getComputedStyle(cur);
        if (pst.display === 'none' || pst.visibility === 'hidden' || Number(pst.opacity || 1) <= 0) return false;
      }
      return true;
    }
    return false;
  };
  const promptBox = () => {
    const exact = qa('[contenteditable="true"][role="textbox"].appsElementsRichTextInputContentEditable.promptTextAreaPromptRichTextInputInternal').filter(promptVisible)[0]
      || qa('[contenteditable="true"].promptTextAreaPromptRichTextInputInternal').filter(promptVisible)[0];
    if (exact) return exact;
    const cands = qa('textarea, [contenteditable="true"], [role="textbox"]').filter(promptVisible)
      .filter(el => !/search|搜索|title|标题|name|名称/i.test(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`));
    if (!cands.length) return null;
    const scored = cands.map(el => {
      const hint = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`;
      const r = el.getBoundingClientRect();
      const pr = el.parentElement?.getBoundingClientRect?.() || r;
      let s = Math.max(r.width, pr.width) * Math.max(r.height, 1) / 10000;
      if (/describe|prompt|提示|描述|生成词|video|视频/i.test(hint)) s += 1000;
      return { el, s };
    }).sort((a, b) => b.s - a.s);
    return scored[0].el;
  };
  async function setPrompt(text) {
    const box = await waitFor(promptBox, 20000, 400);
    if (!box) return { ok: false, error: '找不到提示词输入框' };
    box.focus();
    await sleep(200);
    // 先全选清掉旧内容，再用 insertText 写入（Docs 系编辑器认这个），不行再退到 value/textContent 赋值。
    try { document.execCommand('selectAll', false, null); } catch (_) {}
    let done = false;
    try { done = document.execCommand('insertText', false, text); } catch (_) {}
    if (!done) {
      if ('value' in box) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
          || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(box, text); else box.value = text;
      } else {
        box.textContent = text;
      }
      fire(box, 'input'); fire(box, 'change');
    }
    await sleep(400);
    const got = clean('value' in box ? box.value : box.textContent);
    const head = clean(text).slice(0, 24);
    if (head && !got.includes(head)) return { ok: false, error: '提示词没有写进输入框（页面可能改版）' };
    return { ok: true };
  }

  function pageFile(img) {
    const bin = atob(img.base64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new W.File(cloneInto([bytes], W), img.name || 'image.png', cloneInto({ type: img.type || 'image/png' }, W));
  }
  function setInputFiles(input, imgs) {
    const dt = new W.DataTransfer();
    for (const img of imgs) dt.items.add(pageFile(img));
    input.files = dt.files;
    fire(input, 'input'); fire(input, 'change');
  }
  const imgSrcs = () => {
    const scope = aiSidebarRoot() || document;
    const set = new Set();
    for (const i of qa('img', scope)) {
      const s = i.currentSrc || i.getAttribute('src') || '';
      if (s && i.isConnected) set.add(s);
    }
    if (scope !== document) {
      for (const i of qa('img').filter(visible)) {
        const s = i.currentSrc || i.getAttribute('src') || '';
        if (s) set.add(s);
      }
    }
    return set;
  };
  // 上传图片：
  // - 添加动画（animate）：优先点 button[aria-label="添加图片"]；
  // - 创建（create）：优先点 button[aria-label="添加虚拟形象或素材"]（"素材"）-> 菜单里的 "上传" -> <input type="file">；
  // 接住页面自己创建的 file input，没有就用现成的 input，再没有就往面板上派发拖放事件。
  async function uploadImages(imgs, mode = 'create') {
    const steps = [];
    let uploaded = 0;
    let idx = 0;
    while (idx < imgs.length) {
      const img = imgs[idx];
      const remaining = imgs.slice(idx);
      const before = imgSrcs();
      let handed = false;
      let batchCount = 1;
      const existing = qa('input[type="file"]').filter(el => !el.disabled)[0];
      let trigger = null;
      const sideRoot = aiSidebarRoot();
      const scope = sideRoot || document;
      if (mode === 'animate') {
        const animBtn = qa('button[aria-label="添加图片"], button[aria-label="新增圖片"], button[aria-label="画像を追加"], button[aria-label="Add image"], button[aria-label="Add an image"]', scope).find(b => visible(b) && !disabled(b) && !isNavRail(b));
        trigger = animBtn || findByText(TEXT.addImage, { root: scope, enabledOnly: true, exclude: isNavRail });
      } else {
        const createBtn = qa('button[aria-label="添加虚拟形象或素材"], button[aria-label="新增虛擬化身或素材"], button[aria-label="新增虛擬化身或元素"], button[aria-label="新增素材"], button[aria-label="新增元素"], button[aria-label="アバターや構成要素を追加"], button[aria-label="Add avatar or ingredients"], button[aria-label="Ingredients"], button[aria-label="構成要素"]', scope).find(b => visible(b) && !disabled(b) && !isNavRail(b));
        trigger = createBtn || findByText(TEXT.addImage, { root: scope, enabledOnly: true, exclude: isNavRail });
      }
      // 结构兜底（全语种通用）：在 AI 侧栏内找提示词框下方的虚线框上传按钮、紧凑「+」加图按钮或图片图标按钮
      if (!trigger && sideRoot) {
        const pbRect = promptBox()?.getBoundingClientRect();
        const cap = omniCapsule();
        const gen = generateButton();
        const cands = qa('button, [role="button"]', sideRoot).filter(b => {
          if (!visible(b) || disabled(b) || isNavRail(b) || b === cap || b === gen) return false;
          if (b.closest('[role="tablist"]')) return false;
          const r = b.getBoundingClientRect();
          if (pbRect && r.top < pbRect.bottom - 8) return false;
          if (cap && Math.abs(r.top - cap.getBoundingClientRect().top) < 16) return false;
          return true;
        });
        trigger = cands.find(b => getComputedStyle(b).borderStyle === 'dashed')
          || cands.find(b => /^(add|add_2|add_circle|add_photo_alternate|\+)$/i.test(clean(b.textContent || '')))
          || cands.find(b => b.getBoundingClientRect().width >= 120)
          || cands[0] || null;
      }
      if (trigger) {
        try { trigger.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
        for (let attempt = 0; attempt < 3 && !handed; attempt++) {
          let caught = null;
          const beforeInputs = new Set(qa('input[type="file"]'));
          const proto = W.HTMLInputElement.prototype, origClick = proto.click, origPicker = proto.showPicker;
          proto.click = exportFunction(function () { if (this.type === 'file') { caught = this; return undefined; } return origClick.call(this); }, W);
          if (origPicker) proto.showPicker = exportFunction(function () { if (this.type === 'file') { caught = this; return undefined; } return origPicker.call(this); }, W);
          try {
            await clickEl(trigger);
            const dSteps = await dismissDialogs();
            if (dSteps.length) {
              steps.push(...dSteps);
              await sleep(600);
              if (!caught) continue;
            }
            if (!caught) {
              const findUpMenuItem = () => {
                const menuRoots = qa('[role="menu"], .goog-menu, .cdk-overlay-pane, [role="listbox"], [role="dialog"]').filter(visible);
                for (let i = menuRoots.length - 1; i >= 0; i--) {
                  const hit = findByText(TEXT.uploadItem, { root: menuRoots[i], enabledOnly: true, exclude: el => el === trigger });
                  if (hit) return hit;
                }
                return findByText(TEXT.uploadItem, { enabledOnly: true, exclude: el => el === trigger });
              };
              const upItem = await waitFor(findUpMenuItem, 2200, 150);
              if (upItem && upItem !== trigger) {
                await clickEl(upItem);
                steps.push('已点上传菜单项：' + shortLabel(upItem).slice(0, 24));
                const dSteps2 = await dismissDialogs();
                if (dSteps2.length) {
                  steps.push(...dSteps2);
                  await sleep(500);
                }
              }
            }
            await waitFor(() => {
              if (caught) return caught;
              const fresh = qa('input[type="file"]').find(el => !el.disabled && !beforeInputs.has(el));
              if (fresh) { caught = fresh; return caught; }
              return null;
            }, 4000, 150);
          } finally {
            proto.click = origClick;
            if (origPicker) proto.showPicker = origPicker;
          }
          if (caught) {
            const canMulti = !!(caught.multiple && remaining.length > 1 && mode !== 'animate');
            const toSend = canMulti ? remaining : [img];
            batchCount = toSend.length;
            setInputFiles(caught, toSend);
            handed = true;
            steps.push(canMulti ? `已批量把 ${toSend.length} 张图片交给上传框` : `已把图片「${img.name}」交给上传框`);
          } else if (attempt === 0) {
            await sleep(400);
          }
        }
      }
      if (!handed && existing) {
        const canMulti = !!(existing.multiple && remaining.length > 1 && mode !== 'animate');
        const toSend = canMulti ? remaining : [img];
        batchCount = toSend.length;
        setInputFiles(existing, toSend);
        handed = true;
        steps.push(canMulti ? `已批量把 ${toSend.length} 张图片填入文件框` : `已把图片「${img.name}」填入文件框`);
      }
      if (!handed) {
        const zone = promptBox()?.closest('div') || document.body;
        const dt = new W.DataTransfer();
        dt.items.add(pageFile(img));
        for (const type of ['dragenter', 'dragover', 'drop']) {
          const ev = new W.DragEvent(type, cloneInto({ bubbles: true, cancelable: true }, W));
          try { Object.defineProperty(ev, 'dataTransfer', { value: dt }); } catch (_) {}
          zone.dispatchEvent(ev);
          await sleep(200);
        }
        handed = true;
        steps.push(`已用拖放方式放入图片「${img.name}」`);
      }
      const stem = clean(String(img.name || '').replace(/\.[^.]+$/, ''));
      const beforeOverflow = sideRoot ? (clean(sideRoot.innerText || '').match(/\+\s*\d+/g) || []).join(',') : '';
      const waitMs = batchCount > 1 ? Math.min(60000, 20000 + batchCount * 8000) : (uploaded >= 4 && handed ? 12000 : 35000);
      const seen = await waitFor(() => {
        const cur = imgSrcs();
        if (cur.size >= before.size + batchCount) return true;
        if (batchCount === 1) {
          for (const src of cur) if (!before.has(src)) return true;
          if (stem && clean(document.body?.innerText || '').includes(stem)) return true;
          if (uploaded >= 4 && sideRoot) {
            const curOverflow = (clean(sideRoot.innerText || '').match(/\+\s*\d+/g) || []).join(',');
            if (curOverflow && curOverflow !== beforeOverflow) return true;
          }
        }
        return null;
      }, waitMs, 500);
      // Vids 素材栏最多只平铺显示 4 张缩略图，第 5~7 张会折叠进溢出角标或隐藏 DOM；
      // 若已真实交给页面自己的 <input type="file">（caught）且无报错弹窗，不误判为上传失败。
      if (!seen && !(uploaded >= 4 && handed && !TEXT.failed.some(re => re.test(alertText())))) {
        return { ok: false, uploaded, steps, error: `图片「${img.name}」交给了页面，但没看到它出现在编辑器里（上传可能失败）` };
      }
      uploaded += batchCount;
      idx += batchCount;
      await sleep(700);
    }
    return { ok: true, uploaded, steps };
  }

  // 生成设置面板（dialog "生成设置"，触发按钮 button[aria-label^="生成设置："]）：
  // 锁定分辨率 720p、变体数量 "1 个变体 / ×1"、视频时长 3..15 秒、宽高比 横屏/竖屏（最后锁定防滑杆方向键误触）。
  const isInPopupOverlay = el => !!(el && typeof el.closest === 'function' && el.closest('[role="dialog"], [role="listbox"], [role="menu"]'));
  function omniCapsule() {
    const exact = qa(
      'button[aria-label^="生成设置："], button[aria-label^="生成设置"], button[aria-label^="產生設定："], button[aria-label^="產生設定"], button[aria-label^="生成設定："], button[aria-label^="生成設定"], button[aria-label^="Generation settings"], button[aria-label^="Paramètres de génération"], button[aria-label^="Parametres de generation"], button[aria-label^="Cài đặt tạo"], button[aria-label^="생성 설정"], button[aria-label^="Generierungseinstellungen"], button[aria-label^="Configuración de generación"]'
    ).filter(el => visible(el) && !isInPopupOverlay(el))[0];
    if (exact) return exact;
    const structural = qa('button, [role="button"]').filter(el => {
      if (!visible(el) || isInPopupOverlay(el) || isForbiddenClickText(el)) return false;
      const t = label(el);
      return /\bomni\b/i.test(t) && (/\b(?:720p|1080p)\b/i.test(t) || /[•·]/.test(t) || /[×x✕]\s*[1-4]\b/i.test(t));
    })[0];
    if (structural) return structural;
    return findByText(TEXT.omni, { enabledOnly: false, exclude: isInPopupOverlay });
  }
  function capsuleText() {
    const c = omniCapsule();
    return c ? label(c) : '';
  }
  function settingsDialog() {
    return qa('[role="dialog"]').filter(visible).find(d => {
      const head = clean(d.getAttribute('aria-label') || '') + ' ' + clean(d.innerText || '').slice(0, 80);
      if (/生成设置|產生設定|生成設定|generation settings|param[èe]tres de g[ée]n[ée]ration|cài đặt tạo|생성 설정/i.test(head)) return true;
      return !!(q('[role="slider"], input[type="range"]', d) && (/\b720p\b/i.test(d.innerText || '') || q('[role="radiogroup"]', d)));
    }) || null;
  }
  function panelRoot() {
    const sd = settingsDialog();
    if (sd) return sd;
    // 打开的菜单/弹层优先；没有就用整个文档（选项可能直接铺在侧边栏里）
    const pops = qa('[role="menu"], [role="dialog"], [role="listbox"]').filter(visible);
    return pops[pops.length - 1] || document;
  }
  async function pickOption(patterns, what, rootOverride = null) {
    const el = await waitFor(() => findByText(patterns, { root: rootOverride || panelRoot() }) || findByText(patterns), 4000, 300);
    if (!el) return { ok: false, error: `设置面板里找不到「${what}」选项` };
    const already = el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true'
      || /\b(selected|checked|active)\b/i.test(el.className || '');
    if (!already) await clickEl(el);
    await sleep(400);
    return { ok: true, already };
  }
  function sliderEl(root = document) {
    const isResizer = el => /resizer|splitter|resize/i.test(`${el.className || ''} ${el.getAttribute('aria-label') || ''}`);
    const isDurRange = el => {
      if (!el || isResizer(el)) return false;
      const mn = Number(el.min ?? el.getAttribute('aria-valuemin'));
      const mx = Number(el.max ?? el.getAttribute('aria-valuemax'));
      return Number.isFinite(mn) && Number.isFinite(mx) && mn >= 1 && mx <= 20;
    };
    const exact = qa('input[type="range"][aria-label*="时长"], input[type="range"][aria-label*="長度"], input[type="range"][aria-label*="長さ"], input[type="range"][aria-label*="duration" i], input[type="range"][aria-label*="length" i], [role="slider"][aria-label="视频时长"], [role="slider"][aria-label="影片長度"], [role="slider"][aria-label="動画の長さ"]', root).filter(el => !isResizer(el))[0];
    if (exact) return exact;
    const rangeInRoot = qa('input[type="range"]', root).filter(isDurRange)[0]
      || qa('input[type="range"]', root).filter(el => !isResizer(el))[0];
    if (rangeInRoot) return rangeInRoot;
    const roleInRoot = qa('[role="slider"]', root).filter(el => visible(el) && isDurRange(el))[0]
      || qa('[role="slider"]', root).filter(el => visible(el) && !isResizer(el))[0];
    if (roleInRoot) return roleInRoot;
    return qa('input[type="range"]').filter(isDurRange)[0]
      || qa('[role="slider"]').filter(el => visible(el) && isDurRange(el))[0] || null;
  }
  function readDurationSec(root = panelRoot()) {
    // 优先读底部设置胶囊与面板真实渲染文字（绝不轻信被脚本覆写的 DOM aria-valuenow）
    const capM = capsuleText().match(/(\d+)\s*(?:秒|s\b|sec)/i);
    const panelTxt = clean((root && root.innerText) || '');
    const quotaM = panelTxt.match(/(?:将使用|將使用|will use|使用|utilisera|verwendet|usará)\s*(\d+)\s*(?:秒|s\b|sec)/i)
      || panelTxt.match(/(\d+)\s*(?:秒|s\b|sec)\s*(?:の割り当て|のクォータ|のクレジット|配[额額]|of quota|quota|초)/i);
    if (quotaM) {
      const qv = Number(quotaM[1]);
      if (qv >= 3 && qv <= 15) return qv;
    }
    if (capM) {
      const cv = Number(capM[1]);
      if (cv >= 3 && cv <= 15) return cv;
    }
    const s = sliderEl(root);
    if (s) {
      const vt = clean(s.getAttribute('aria-valuetext') || '');
      const m = vt.match(/(\d+)\s*(?:秒|s\b|sec)/i);
      if (m) return Number(m[1]);
      const now = Number(s.getAttribute('aria-valuenow'));
      if (Number.isFinite(now) && now >= 3 && now <= 15) return now;
      if (s.type === 'range' || s.tagName === 'INPUT') {
        const v = Number(s.value), min = Number(s.min) || 0, max = Number(s.max) || 0;
        if (min >= 1 && max <= 20 && v >= min && v <= max) return v;
      }
    }
    const txt = panelTxt || clean(document.body?.innerText || '');
    const m = txt.match(/(?:duration|视频时长|影片長度|时长|長さ)\D{0,12}(\d+)\s*(?:秒|s\b|sec)/i);
    return m ? Number(m[1]) : null;
  }
  async function setDuration(rawSec, root = panelRoot()) {
    const sec = Math.max(3, Math.min(15, Math.round(Number(rawSec) || 8)));
    const s = sliderEl(root);
    if (s && disabled(s)) {
      const qInfo = detectServerQuota();
      const qText = qInfo.serverQuotaText || '视频时长滑杆已禁用';
      return { ok: false, code: 'quota', quotaExhausted: true, serverQuotaText: qText, error: 'Google Vids 配额已用完（' + qText + '）' };
    }
    if (readDurationSec(root) === sec) return { ok: true, already: true };
    if (!s) {
      const btn = findByText([new RegExp(`^${sec}\\s*(秒|s|sec)?$`, 'i')], { root });
      if (btn) { await clickEl(btn); await sleep(400); if (readDurationSec(root) === sec) return { ok: true }; }
      return { ok: false, error: `找不到时长滑杆，无法确认时长是 ${sec} 秒` };
    }
    const sliderWrap = s.closest('[class*="slider"], md-slider, mat-slider') || s.parentElement || s;
    const rangeInput = (s.tagName === 'INPUT' && s.type === 'range')
      ? s
      : (q('input[type="range"]', sliderWrap) || q('input[type="range"]', root) || null);
    const rawS = s.wrappedJSObject || s;
    const rawInput = rangeInput ? (rangeInput.wrappedJSObject || rangeInput) : null;
    const min = Number((rangeInput && rangeInput.min) || s.getAttribute('aria-valuemin')) || 3;
    const max = Number((rangeInput && rangeInput.max) || s.getAttribute('aria-valuemax')) || 15;
    // 方式一（MDC / Material Web 原生 range input）：通过原生 setter 改值并派发 composed input/change，以真实 UI 文案 readDurationSec 核对为准
    if (rangeInput && rawInput) {
      try {
        const proto = (W.HTMLInputElement && W.HTMLInputElement.prototype) || HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        try { rawInput.focus(); } catch (_) {}
        if (setter) setter.call(rawInput, String(sec)); else rawInput.value = String(sec);
        const evInit = typeof cloneInto === 'function' ? cloneInto({ bubbles: true, composed: true, cancelable: true }, W) : { bubbles: true, composed: true, cancelable: true };
        const EvCtor = W.Event || Event;
        rawInput.dispatchEvent(new EvCtor('input', evInit));
        rawInput.dispatchEvent(new EvCtor('change', evInit));
        await sleep(350);
        if (readDurationSec(root) === sec) return { ok: true };
      } catch (_) {}
    }
    // 方式二（真实指针点击轨道）：优先定位宽度 > 60px 的轨道/容器，携带完整 pointerId/pointerType/composed 参数
    try {
      const trackCandidates = [
        sliderWrap,
        q('[class*="track"]', sliderWrap),
        rangeInput,
        s
      ].filter(el => el && el.getBoundingClientRect && el.getBoundingClientRect().width > 40);
      const track = trackCandidates[0] || s;
      const rawTrack = track.wrappedJSObject || track;
      const r = track.getBoundingClientRect();
      if (r.width > 10) {
        const ratio = max > min ? (sec - min) / (max - min) : 0.5;
        const cx = r.left + r.width * Math.max(0.02, Math.min(0.98, ratio));
        const cy = r.top + r.height / 2;
        const pRaw = { bubbles: true, composed: true, cancelable: true, view: W, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: cx, clientY: cy };
        const mRaw = { bubbles: true, composed: true, cancelable: true, view: W, button: 0, buttons: 1, clientX: cx, clientY: cy };
        const pInit = typeof cloneInto === 'function' ? cloneInto(pRaw, W) : pRaw;
        const mInit = typeof cloneInto === 'function' ? cloneInto(mRaw, W) : mRaw;
        for (const t of ['pointerdown', 'mousedown', 'pointermove', 'mousemove', 'pointerup', 'mouseup', 'click']) {
          try {
            const isPtr = t.startsWith('pointer');
            const Ctor = (isPtr && W.PointerEvent) ? W.PointerEvent : (W.MouseEvent || MouseEvent);
            rawTrack.dispatchEvent(new Ctor(t, isPtr ? pInit : mInit));
          } catch (_) {}
        }
        await sleep(350);
        if (readDurationSec(root) === sec) return { ok: true };
      }
    } catch (_) {}
    // 方式三（100% 精确逐格）：确认目标不在 radiogroup 内，先不冒泡派发防误触比例单选组，若未生效再冒泡
    try {
      const kTarget = rawInput || rawS;
      const inRadioGroup = !!(kTarget && typeof kTarget.closest === 'function' && kTarget.closest('[role="radiogroup"]'));
      if (!inRadioGroup) {
        try { kTarget.focus(); } catch (_) { try { s.focus(); } catch (_) {} }
        await sleep(150);
        let useBubbles = false;
        for (let i = 0; i < 20; i++) {
          const cur = readDurationSec(root);
          if (cur === sec) return { ok: true };
          const right = cur == null || cur < sec;
          const key = right ? 'ArrowRight' : 'ArrowLeft';
          const kc = right ? 39 : 37;
          const rawK = { key, code: key, keyCode: kc, which: kc, bubbles: useBubbles, composed: true, cancelable: true };
          const kInit = typeof cloneInto === 'function' ? cloneInto(rawK, W) : rawK;
          const KCtor = W.KeyboardEvent || KeyboardEvent;
          kTarget.dispatchEvent(new KCtor('keydown', kInit));
          kTarget.dispatchEvent(new KCtor('keyup', kInit));
          await sleep(180);
          if (!useBubbles && readDurationSec(root) === cur) {
            useBubbles = true;
          }
        }
        if (readDurationSec(root) === sec) return { ok: true };
      }
    } catch (_) {}
    const diag = `tag=${s.tagName} role=${s.getAttribute('role') || ''} cls=${String(s.className || '').slice(0, 40)} hasInput=${!!rangeInput} w=${Math.round(s.getBoundingClientRect().width)} wrapW=${Math.round(sliderWrap.getBoundingClientRect().width)} min=${min} max=${max}`;
    return { ok: false, error: `时长没调到 ${sec} 秒（页面显示 ${readDurationSec(root) ?? '未知'} 秒；${diag}），已停止，避免用错时长生成` };
  }
  async function setOmniSettings({ aspect, durationSec, resolution = '720p' }) {
    const steps = [];
    const targetRes = resolution || '720p';
    const sec = Math.max(3, Math.min(15, Math.round(Number(durationSec) || 8)));
    const aspPatterns = aspect === '16:9' ? TEXT.landscape : TEXT.portrait;
    const oppPatterns = aspect === '16:9' ? TEXT.portrait : TEXT.landscape;
    const aspectTextRe = /16\s*[:：]\s*9|9\s*[:：]\s*16|横|竖|橫|直|打直|打橫|landscape|portrait|paysage|縦|dọc|ngang|세로|가로|vertical|horizontal|hochformat|querformat|retrato|paisagem|verticale|orizzontale|potret|lanskap|แนวตั้ง|แนวนอน|dikey|yatay|staand|liggend|pionowo|poziomo|книжная|альбомная/i;

    const findSettingsContainer = () => {
      const sd = settingsDialog();
      if (sd) return sd;
      const sl = sliderEl();
      if (!sl) return null;
      let cur = sl.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (q('[role="radiogroup"]', cur)) return cur;
        cur = cur.parentElement;
      }
      return q('[role="radiogroup"]') ? document : null;
    };
    const openSettingsPanel = async (retryOnMiss = true) => {
      let d = settingsDialog();
      if (d) return d;
      const cap = omniCapsule();
      if (cap) {
        await clickEl(cap);
        d = await waitFor(() => settingsDialog() || findSettingsContainer(), 4000, 200);
        steps.push('打开 生成设置 面板');
      }
      if (!d && retryOnMiss) {
        const cap2 = omniCapsule();
        if (cap2) {
          await clickEl(cap2);
          d = await waitFor(() => settingsDialog() || findSettingsContainer(), 4000, 200);
          steps.push('重试打开 生成设置 面板');
        }
      }
      return d || null;
    };
    const isPanelOpen = () => {
      if (settingsDialog()) return true;
      const sl = sliderEl();
      return !!(sl && (visible(sl) || (sl.parentElement && visible(sl.parentElement))));
    };
    const closeSettingsPanel = async () => {
      if (isPanelOpen()) {
        escapeKey();
        await waitFor(() => !isPanelOpen(), 1000, 150);
      }
      const c2 = omniCapsule();
      if (c2 && isPanelOpen()) {
        await clickEl(c2);
        await waitFor(() => !isPanelOpen(), 1000, 150);
      }
    };

    const countRadios = g => qa('[role="radio"], button', g).filter(el => visible(el) && !disabled(el)).length;
    const isResGroup = g => /\b(720p|1080p|4k)\b/i.test(clean(g.innerText || g.textContent || ''));
    const isVarGroup = g => {
      const al = clean(g.getAttribute?.('aria-label') || '');
      if (/变体数量|變體數量|variant|バリエーション|biến thể/i.test(al)) return true;
      const t = clean(g.innerText || g.textContent || '');
      if (/[×x✕]\s*1\b/.test(t) && /[×x✕]\s*2\b/.test(t)) return true;
      return !isResGroup(g) && countRadios(g) >= 4;
    };
    const isStrictSelected = el => {
      if (!el) return false;
      if (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-pressed') === 'true') return true;
      if (/\b(selected|checked|active)\b/i.test(el.className || '')) return true;
      return !!el.querySelector?.('[aria-checked="true"], [aria-selected="true"], .mdc-chip--selected, .mat-button-toggle-checked');
    };
    const blueDelta = el => {
      if (!el) return 0;
      try {
        const m = getComputedStyle(el).backgroundColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (!m) return 0;
        return Number(m[3]) - Number(m[1]); // Material 3 选中态浅蓝 rgb(211,227,253) -> B-R=42；未选中浅灰 rgb(240,244,249) -> B-R=9
      } catch (_) { return 0; }
    };

    const commitAspectInDialog = async dialogRoot => {
      const rgs = qa('[role="radiogroup"]', dialogRoot).filter(visible);
      const aspectGroup = rgs.find(g => {
          if (isResGroup(g) || isVarGroup(g) || countRadios(g) >= 4) return false;
          const t = clean(g.innerText || g.textContent || '');
          return aspectTextRe.test(t);
        })
        || q('[role="radiogroup"][aria-label="宽高比"], [role="radiogroup"][aria-label="長寬比"], [role="radiogroup"][aria-label="顯示比例"], [role="radiogroup"][aria-label*="aspect" i], [role="radiogroup"][aria-label*="ratio" i], [role="radiogroup"][aria-label*="アスペクト"], [role="radiogroup"][aria-label*="縦横比"], [role="radiogroup"][aria-label*="比率"], [role="radiogroup"][aria-label*="format" i], [role="radiogroup"][aria-label*="tỷ lệ" i], [role="radiogroup"][aria-label*="비율"]', dialogRoot)
        || rgs.find(g => !isResGroup(g) && !isVarGroup(g) && countRadios(g) === 2)
        || dialogRoot;
      const resolveAspectBtns = () => {
        const radios = qa('[role="radio"], button', aspectGroup).filter(el => visible(el) && !disabled(el) && !/\b(720p|1080p|4k)\b/i.test(clean(el.textContent || '')));
        let target = findByText(aspPatterns, { root: aspectGroup });
        let other = findByText(oppPatterns, { root: aspectGroup });
        if (!target && radios.length === 2) target = radios[aspect === '16:9' ? 0 : 1];
        if (!other && radios.length === 2) other = radios[aspect === '16:9' ? 1 : 0];
        if (!other && target && radios.length >= 2) other = radios.find(r => r !== target) || null;
        return { target, other, radios };
      };
      const checkReason = (tEl, oEl) => {
        if (!tEl) return '';
        const cap = capsuleText();
        // 若底部胶囊明确显示反向比例，一律判未切成功（绝不允许假通过）
        if (cap && oppPatterns.some(re => re.test(cap)) && !aspPatterns.some(re => re.test(cap))) return '';
        if (isStrictSelected(tEl) && !isStrictSelected(oEl)) return 'aria';
        if (cap && aspPatterns.some(re => re.test(cap)) && !oppPatterns.some(re => re.test(cap))) return 'cap';
        if (oEl && !isStrictSelected(oEl)) {
          const dT = blueDelta(tEl), dO = blueDelta(oEl);
          if (dT >= 18 && dT - dO >= 12) return `blue(${dT}/${dO})`;
        }
        return '';
      };

      let aspConfirmed = false;
      let aspClicked = false;
      let aspToggled = false;
      let aspMatchHow = '';
      let lastDiag = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        const { target, other, radios } = resolveAspectBtns();
        if (!target) {
          lastDiag = `未找到目标按钮（radios=${radios.length}）`;
          await sleep(300);
          continue;
        }
        const alreadyOk = !!checkReason(target, other);
        // 根因修复（LIB_VERSION=32）：当目标比例已处于预选态（如 startDialog 预选竖屏导致 aria-checked="true"），
        // 直接重复点击目标 radio 会被 Closure/Material SelectionModel 短路忽略，不会触发 CHANGE 事件写入 Omni RPC（body[4][15][4] 停留在默认 0=横屏）。
        // 强制先点对侧比例（横屏/竖屏）并等选中态真正翻转，再切回目标比例，确保 100% 触发真实状态变更事件写入生成 RPC！
        if (other && (alreadyOk || !isStrictSelected(other))) {
          await clickEl(other);
          await sleep(250);
          await waitFor(() => {
            const cur = resolveAspectBtns();
            const oNow = cur.other || other;
            const tNow = cur.target || target;
            if (isStrictSelected(oNow) && !isStrictSelected(tNow)) return true;
            const c = capsuleText();
            return !!(c && oppPatterns.some(re => re.test(c)) && !aspPatterns.some(re => re.test(c)));
          }, 1200, 100);
          aspToggled = true;
        }
        const beforeTarget = resolveAspectBtns();
        const tClick = beforeTarget.target || target;
        await clickEl(tClick);
        aspClicked = true;
        await sleep(400);
        await waitFor(() => {
          const cur = resolveAspectBtns();
          const tNow = cur.target || tClick;
          const oNow = cur.other || other;
          return !!(isStrictSelected(tNow) && !isStrictSelected(oNow) && checkReason(tNow, oNow));
        }, 1200, 100);
        const recheck = resolveAspectBtns();
        const t2 = recheck.target || tClick;
        const o2 = recheck.other || other;
        const r1 = checkReason(t2, o2);
        const durNow = readDurationSec(dialogRoot);
        if (durNow != null && durNow !== sec) {
          const fixDur = await setDuration(sec, dialogRoot);
          if (!fixDur.ok) return { ok: false, error: fixDur.error };
          lastDiag = `durDrifted=${durNow}->${sec}`;
          continue;
        }
        if (r1) {
          aspConfirmed = true;
          aspMatchHow = `${r1}|t=${shortLabel(t2).slice(0, 14)}|o=${o2 ? shortLabel(o2).slice(0, 14) : ''}|toggled=${aspToggled}|clicked=${aspClicked}|cap=${capsuleText().slice(0, 48)}`;
          break;
        }
        lastDiag = `aria=${t2.getAttribute('aria-checked')}/${t2.getAttribute('aria-pressed')}/${t2.getAttribute('aria-selected')} dT=${blueDelta(t2)} dO=${blueDelta(o2)} cap=${capsuleText().slice(0, 40)}`;
      }
      if (!aspConfirmed) {
        return { ok: false, error: `宽高比没切到 ${aspect}（${lastDiag}），已停止，避免用错比例生成` };
      }
      return { ok: true, aspMatchHow };
    };

    const dlg = await openSettingsPanel(true);
    if (!dlg) {
      return { ok: false, steps, error: '无法打开 生成设置 面板（未找到设置弹窗或滑杆与选项组）' };
    }
    try {
      // 1. 检查滑杆是否因 0 配额被禁用
      const qInfo = detectServerQuota();
      if (qInfo.quotaExhausted) {
        return {
          ok: false,
          code: 'quota',
          quotaExhausted: true,
          serverQuotaText: qInfo.serverQuotaText,
          steps,
          error: 'Google Vids 配额已用完（' + qInfo.serverQuotaText + '）'
        };
      }
      // 2. 分辨率锁定 720p（若下拉框/按钮当前已显示 720p，严禁重复点击展开下拉列表遮挡下方选项！）
      const resPatterns = [new RegExp(`^${targetRes}$`, 'i'), new RegExp(`\\b${targetRes}\\b`, 'i')];
      const resEl = await waitFor(() => findByText(resPatterns, { root: dlg }), 4000, 300);
      if (!resEl) return { ok: false, steps, error: `设置面板里找不到「${targetRes}」选项` };
      const isResCombobox = !!(resEl.getAttribute('aria-haspopup') || resEl.getAttribute('role') === 'combobox' || resEl.tagName === 'SELECT');
      const resAlready = resEl.getAttribute('aria-checked') === 'true'
        || resEl.getAttribute('aria-selected') === 'true'
        || /\b(selected|checked|active)\b/i.test(resEl.className || '')
        || (isResCombobox && new RegExp(`\\b${targetRes}\\b`, 'i').test(clean(resEl.textContent || '')));
      if (!resAlready) {
        await clickEl(resEl);
        await sleep(350);
      }
      steps.push(`分辨率锁定 ${targetRes}${resAlready ? '（已就位）' : ''}`);

      // 3. 变体数量 radiogroup 锁定 "1 个变体 / ×1"（全语种兜底：第一个 radio）
      const radioGroups = qa('[role="radiogroup"]', dlg).filter(visible);
      const varGroup = radioGroups.find(isVarGroup)
        || q('[role="radiogroup"][aria-label="变体数量"], [role="radiogroup"][aria-label="變體數量"], [role="radiogroup"][aria-label*="variant" i]', dlg);
      if (varGroup || findByText(TEXT.variantOne, { root: dlg })) {
        let varPick = await pickOption(TEXT.variantOne, '1 个变体', varGroup || dlg);
        if (!varPick.ok && varGroup) {
          const r0 = qa('[role="radio"], button', varGroup).filter(el => visible(el) && !disabled(el))[0];
          if (r0) { await clickEl(r0); await sleep(350); varPick = { ok: true }; }
        }
        if (!varPick.ok) return { ok: false, steps, error: varPick.error };
        steps.push('变体数量锁定 1 个变体');
      }

      // 4. 视频时长 3..15 秒（必须先于宽高比执行，彻底避免 ArrowLeft 误把竖屏拨回横屏）
      const d = await setDuration(sec, dlg);
      if (!d.ok) return { ...d, steps };
      steps.push(`视频时长设为 ${sec} 秒（已读回核对）`);

      // 5. 宽高比最后锁定 + 强制显式点击提交（在 setDuration 完成后执行）
      const aspRes = await commitAspectInDialog(dlg);
      if (!aspRes.ok) return { ok: false, steps, error: aspRes.error };
      steps.push(`宽高比设为 ${aspect === '16:9' ? '横屏' : '竖屏'}（已读回核对：${aspRes.aspMatchHow}）`);

      // 6. 关闭设置面板后，等待状态同步稳定并对底部真实胶囊做终极读回核对（比例 + 时长）
      await closeSettingsPanel();
      await sleep(400);
      let finalCap = capsuleText();
      if (finalCap && oppPatterns.some(re => re.test(finalCap)) && !aspPatterns.some(re => re.test(finalCap))) {
        steps.push(`关闭后胶囊仍显示反向比例（${finalCap.slice(0, 48)}），重开面板补点一次`);
        const retryDlg = await openSettingsPanel(false);
        if (retryDlg) {
          const retryAsp = await commitAspectInDialog(retryDlg);
          await closeSettingsPanel();
          if (!retryAsp.ok) return { ok: false, steps, error: retryAsp.error };
          steps.push(`补点宽高比完成（${retryAsp.aspMatchHow}）`);
        }
        finalCap = capsuleText();
        if (finalCap && oppPatterns.some(re => re.test(finalCap)) && !aspPatterns.some(re => re.test(finalCap))) {
          return { ok: false, steps, error: `关闭设置后核对底部胶囊仍显示反向比例（${finalCap.slice(0, 60)}），已中止防错切` };
        }
      }
      const capDurM = finalCap.match(/(\d+)\s*(?:秒|s\b|sec|giây|초)/i);
      if (capDurM) {
        const capSec = Number(capDurM[1]);
        if (capSec >= 3 && capSec <= 15 && capSec !== sec) {
          return { ok: false, steps, error: `关闭设置后核对底部胶囊时长为 ${capSec} 秒，与目标 ${sec} 秒不符（${finalCap.slice(0, 60)}），已中止防错时长` };
        }
      }
      return { ok: true, steps };
    } finally {
      await closeSettingsPanel();
    }
  }

  // 强制同步文档画布比例（工具栏里的 `16:9` / `9:16` / `1:1` 按钮，全语种均直接显示数字比例），
  // 彻底杜绝 9:16 AI 片段插入 16:9 白色画布导致导出带左右大白边。
  async function ensureCanvasAspect(wantAspect) {
    const want = wantAspect === '16:9' ? '16:9' : '9:16';
    const wantRe = want === '16:9' ? /16\s*[:：]\s*9/ : /9\s*[:：]\s*16/;
    const findToolbarAspectBtn = () => {
      const cands = qa('#docs-toolbar-wrapper button, #docs-toolbar-wrapper [role="button"], #docs-toolbar button, #docs-toolbar [role="button"], #docs-chrome button, #docs-chrome [role="button"], button, [role="button"]').filter(el => {
        if (!visible(el) || disabled(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.top < 30 || r.top > 165 || r.width > 180) return false;
        const t = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-tooltip') || ''}`;
        return /\b(16\s*[:：]\s*9|9\s*[:：]\s*16|1\s*[:：]\s*1)\b/.test(t);
      });
      return cands[0] || null;
    };
    const btn = await waitFor(findToolbarAspectBtn, 5000, 250);
    if (!btn) return { ok: false, note: '未找到工具栏画布比例按钮' };
    const curText = clean(`${btn.textContent || ''} ${btn.getAttribute('aria-label') || ''}`);
    if (wantRe.test(curText)) return { ok: true, already: true, cur: want };
    await clickEl(btn);
    await sleep(450);
    const findRatioItem = () => {
      const pops = qa('[role="menu"], [role="listbox"], .goog-menu, .cdk-overlay-pane').filter(visible);
      for (let i = pops.length - 1; i >= 0; i--) {
        const items = qa('[role="menuitem"], [role="menuitemradio"], [role="option"], .goog-menuitem, button', pops[i]).filter(visible);
        const hit = items.find(el => wantRe.test(clean(`${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`)))
          || findByText(want === '16:9' ? TEXT.landscape : TEXT.portrait, { root: pops[i] });
        if (hit) return hit;
      }
      return null;
    };
    const opt = await waitFor(findRatioItem, 3000, 150);
    if (!opt) {
      escapeKey();
      return { ok: false, note: `画布比例菜单未找到 ${want}` };
    }
    await clickEl(opt);
    await sleep(600);
    const afterBtn = findToolbarAspectBtn();
    const afterText = afterBtn ? clean(`${afterBtn.textContent || ''} ${afterBtn.getAttribute('aria-label') || ''}`) : '';
    return { ok: wantRe.test(afterText), cur: afterText };
  }

  // 准备阶段：处理「开始」弹窗 → 关多余提示 → 进 AI 视频面板 → 锁画布比例 → 查服务端配额 → 选模式 → 传图 → 写提示词 → 设生成参数。
  async function prepare(o) {
    const steps = [];
    window.__bamVidsWantAspect = o.aspect === '16:9' ? '16:9' : '9:16';
    const mode = ['animate', 'modify', 'extend'].includes(o.mode) ? o.mode : 'create';
    if (pageKind() === 'login') return { ok: false, code: 'login', error: '这个账号在 Vids 是未登录状态', steps };

    const handleStartDialog = async () => {
      const startDlg = startDialog();
      if (!startDlg) return false;
      let aspectBtn = findByText(o.aspect === '16:9' ? TEXT.landscapeStart : TEXT.portraitStart, { root: startDlg });
      if (!aspectBtn) {
        // 结构兜底：开始弹窗顶部横/竖/方 3 枚比例按钮（[0]=横屏 16:9, [1]=竖屏 9:16, [2]=方形）
        const pills = qa('button, [role="button"], [role="radio"]', startDlg).filter(b => {
          if (!visible(b) || disabled(b)) return false;
          const r = b.getBoundingClientRect();
          return r.height >= 24 && r.height <= 48 && r.width >= 55 && r.width <= 160 && r.top < startDlg.getBoundingClientRect().top + 140;
        });
        if (pills.length >= 2) aspectBtn = pills[o.aspect === '16:9' ? 0 : 1];
      }
      if (aspectBtn) {
        await clickEl(aspectBtn);
        steps.push(`开始弹窗：点「${shortLabel(aspectBtn).slice(0, 20)}」`);
        await sleep(500);
      }
      const aiCard = findByText(TEXT.createAiVideos, { root: startDlg })
        || qa('button, [role="button"]', startDlg).filter(visible).find(b => /\bomni\b/i.test(clean(b.textContent || '')) && !/premium|升级|升級|forfait/i.test(clean(b.textContent || '')));
      if (aiCard) {
        await clickEl(aiCard);
        steps.push(`开始弹窗：点「${shortLabel(aiCard).slice(0, 20)}」`);
        // 点击卡片后 AI 面板与新文档保存需 2~6 秒挂载，先等输入框出现，避免立刻再去点侧栏把面板关掉
        await waitFor(promptBox, 6000, 350);
      }
      return true;
    };

    // 0. 等待 Vids SPA 完成水合（出现开始弹窗 / 提示词框 / AI 视频侧边栏按钮）
    await waitFor(() => startDialog() || promptBox() || openAiVideoBtn(), 15000, 400);
    // 若右侧栏按钮先挂载而开始弹窗晚 0.5~2 秒弹出，短等开始弹窗避免被遮罩吞掉点击
    if (!startDialog() && !promptBox()) {
      await waitFor(() => startDialog() || promptBox(), 2500, 250);
    }

    // 1. 处理 dialog "开始"（先切横/竖屏，再点击「制作 AI 视频」卡片直接进 AI 面板）
    await handleStartDialog();

    steps.push(...await dismissDialogs());

    // 2. 打开 AI 视频侧边面板（先复查延迟弹出的开始弹窗，仅在面板未激活时点击，避免把已经展开中的面板误关）
    if (!promptBox()) {
      await handleStartDialog();
    }
    if (!promptBox()) {
      const entry = await waitFor(openAiVideoBtn, 15000, 400);
      if (entry) {
        if (startDialog()) {
          await handleStartDialog();
        } else {
          const active = entry.getAttribute('aria-pressed') === 'true' || entry.getAttribute('aria-expanded') === 'true';
          if (active) {
            await waitFor(promptBox, 6000, 350);
          } else {
            await clickEl(entry);
            steps.push('打开 AI 视频面板：' + shortLabel(entry).slice(0, 30));
            await waitFor(promptBox, 6000, 350);
          }
        }
      }
    }
    if (!promptBox()) {
      await handleStartDialog();
      steps.push(...await dismissDialogs());
      const entry2 = openAiVideoBtn();
      if (entry2 && !promptBox() && entry2.getAttribute('aria-pressed') !== 'true') {
        await clickEl(entry2);
        steps.push('再次点击 AI 视频面板：' + shortLabel(entry2).slice(0, 30));
        await waitFor(promptBox, 6000, 350);
      }
    }

    // 2.5 强制校对文档画布比例（工具栏 16:9 / 9:16），防止竖屏片段插进 16:9 白底画布
    const cav = await ensureCanvasAspect(o.aspect);
    if (cav.ok && !cav.already) steps.push(`工具栏画布比例已切换为 ${o.aspect}`);

    // 3. 实时服务端配额检测（QuotaInfoIconButton + 时长滑杆）
    const qInfo = detectServerQuota();
    if (qInfo.quotaExhausted) {
      return {
        ok: false,
        code: 'quota',
        quotaExhausted: true,
        remainingSeconds: qInfo.remainingSeconds ?? 0,
        serverQuotaText: qInfo.serverQuotaText,
        error: 'Google Vids 配额已用完（' + qInfo.serverQuotaText + '）',
        steps
      };
    }

    // 4. 选模式页签（role="tablist"：创建 / 添加动画(Animate) / 修改 / 延续；全语种支持：文案优先，兜底按 tab 顺序 0/1/2/3）
    const modePatterns = mode === 'animate' ? TEXT.modeAnimate
      : mode === 'modify' ? TEXT.modeModify
      : mode === 'extend' ? TEXT.modeExtend
      : TEXT.modeCreate;
    const modeIdx = mode === 'animate' ? 1 : mode === 'modify' ? 2 : mode === 'extend' ? 3 : 0;
    const tablist = qa('[role="tablist"]').filter(visible)[0] || document;
    const tabsInList = tablist !== document ? qa('[role="tab"]', tablist).filter(visible) : [];
    const modeBtn = findByText(modePatterns, {
      root: tablist,
      exclude: el => TEXT.createAiVideos.some(re => re.test(shortLabel(el)))
    }) || findByText(modePatterns, {
      exclude: el => TEXT.createAiVideos.some(re => re.test(shortLabel(el)))
    }) || tabsInList[modeIdx] || null;
    if (modeBtn && modeBtn.getAttribute('aria-selected') !== 'true') {
      await clickEl(modeBtn);
      steps.push(`模式切换：${shortLabel(modeBtn).slice(0, 20)}`);
      await sleep(700);
    }

    const box = await waitFor(promptBox, 30000, 500);
    if (!box) {
      const hasRail = !!q('#content-library-rail-video-generation-element');
      const trail = steps.length ? `（已执行：${steps.join(' -> ')}；rail=${hasRail}）` : `（未找到开始弹窗或 AI 入口；rail=${hasRail}）`;
      return { ok: false, error: `等了 30 秒还没看到 Vids 的提示词输入框${trail}`, steps };
    }

    // 5. 上传参考图 / 首帧图（添加动画仅第 1 张，创建最多 7 张）
    const imgs = Array.isArray(o.images) ? o.images.filter(x => x && x.base64) : [];
    if (imgs.length) {
      const use = mode === 'animate' ? imgs.slice(0, 1) : imgs.slice(0, 7);
      const up = await uploadImages(use, mode);
      steps.push(...(up.steps || []));
      if (!up.ok) return { ok: false, error: up.error, steps };
    } else if (mode === 'animate') {
      return { ok: false, error: '图生视频（添加动画）没有图片可传', steps };
    }

    // 6. 写入提示词
    const p = await setPrompt(o.prompt || '');
    if (!p.ok) return { ok: false, error: p.error, steps };
    steps.push('提示词已写入');

    // 7. 生成设置（720p / 宽高比 / 1 个变体 / 时长 3..15 秒；先等 /videos/create 重定向到编辑文档稳定）
    if (pageKind() === 'create') {
      await waitFor(() => pageKind() === 'editor', 4000, 250);
    }
    const omni = await setOmniSettings({ aspect: o.aspect || '9:16', durationSec: o.durationSec || 8, resolution: o.resolution || '720p' });
    steps.push(...(omni.steps || []));
    if (!omni.ok) return { ...omni, steps };

    // 7.5 编辑器 URL 落地后复核工具栏画布比例（防早期 SPA 跳转期工具栏尚未挂载）
    const cavAfter = await ensureCanvasAspect(o.aspect);
    if (cavAfter.ok && !cavAfter.already) steps.push(`工具栏画布比例已二次同步为 ${o.aspect}`);

    const gen = generateButton();
    if (!gen) return { ok: false, error: '找不到 生成(Generate) 按钮', steps };
    if (disabled(gen)) {
      const qAfter = detectServerQuota();
      if (qAfter.quotaExhausted) {
        return {
          ok: false,
          code: 'quota',
          quotaExhausted: true,
          remainingSeconds: qAfter.remainingSeconds ?? 0,
          serverQuotaText: qAfter.serverQuotaText,
          error: 'Google Vids 配额已用完（' + qAfter.serverQuotaText + '）',
          steps
        };
      }
      return { ok: false, error: '生成按钮是灰的（提示词、图片或配额可能未通过页面校验）', steps };
    }
    return { ok: true, steps, mode };
  }

  function generateButton() {
    const exact = q('button.collapsiblePromptBoxGenerateButton[aria-label="生成"]')
      || q('button.collapsiblePromptBoxGenerateButton');
    if (exact && visible(exact)) return exact;
    return findByText(TEXT.generate);
  }
  function snapshotBeforeGen() {
    const pre = new Set();
    for (const el of clickables()) {
      if (disabled(el)) continue;
      const nt = normLabel(shortLabel(el));
      if (TEXT.insert.some(re => re.test(nt))) pre.add(el);
    }
    window.__bamVidsPreInsert = pre;
    const preVids = new Set();
    for (const v of qa('video')) {
      const s = v.currentSrc || v.getAttribute('src') || '';
      if (s) preVids.add(s);
      for (const srcEl of qa('source', v)) {
        const ss = srcEl.getAttribute('src') || '';
        if (ss) preVids.add(ss);
      }
    }
    window.__bamVidsPreVideoSrcs = preVids;
    window.__bamVidsGenAt = Date.now();
  }
  // 只点一次。点之前再确认按钮可用；同时记录点击前已存在的「插入」按钮快照，彻底防顶部菜单栏误判。
  async function clickGenerate() {
    const gen = generateButton();
    if (!gen) return { ok: false, error: '找不到 生成(Generate) 按钮' };
    if (disabled(gen)) return { ok: false, error: '生成按钮是灰的，没有点' };
    snapshotBeforeGen();
    await clickEl(gen);
    await sleep(800);
    return { ok: true, clicked: true };
  }
  async function clickRetryGen() {
    const btn = retryGenButton();
    if (!btn) return { ok: false, error: '未找到卡片内的重试按钮' };
    snapshotBeforeGen();
    await clickEl(btn);
    await sleep(800);
    return { ok: true, clicked: true };
  }

  // 状态文本只取弹窗/状态区域（alert/status/dialog/toast/banner/aria-live），不扫正文，
  // 避免用户提示词或场景文字里带 quota/blocked/generating 字样被误判为状态。
  function alertText() {
    return qa('[role="alert"], [role="status"], [role="dialog"], [role="alertdialog"], [aria-live="polite"], [aria-live="assertive"], [class*="toast" i], [class*="snackbar" i], [class*="banner" i]').filter(visible)
      .map(el => clean(el.innerText || el.textContent)).filter(Boolean).join(' | ').slice(0, 600);
  }
  // 绝不把顶部 Google Docs/Vids 菜单栏里的「插入」(#docs-insert-menu / 菜单栏 / 選單列 / top < 115px)
  // 或点生成之前就已存在的按钮误判为 AI 片段的插入按钮。
  const isTopChrome = el => {
    if (!el) return true;
    if (el.id === 'docs-insert-menu') return true;
    if (/\bmenu-button\b/i.test(String(el.className || ''))) return true;
    if (/^(menuitem|menuitemcheckbox|menuitemradio)$/i.test(el.getAttribute?.('role') || '')) return true;
    if (el.closest?.('#docs-chrome, #docs-menubar, #docs-header, #docs-toolbar-wrapper, [role="menubar"], [role="menu"], [aria-label="菜单栏"], [aria-label="選單列"], [aria-label="Menu bar"], .docs-menubar')) return true;
    try {
      const r = el.getBoundingClientRect();
      if (r.top < 115) return true;
    } catch (_) {}
    if (window.__bamVidsPreInsert && window.__bamVidsPreInsert.has(el)) return true;
    return false;
  };
  function insertButton() {
    let b = findByText(TEXT.insert, { enabledOnly: true, exclude: isTopChrome });
    if (b) return b;
    const sideVids = qa('video').filter(v => {
      if (!visible(v)) return false;
      const r = v.getBoundingClientRect();
      return r.left > (window.innerWidth || 1200) * 0.45 && r.width >= 60 && r.height >= 60;
    });
    for (const v of sideVids) {
      mouseSeq(v, ['pointerover', 'mouseover', 'mouseenter', 'mousemove']);
      b = findByText(TEXT.insert, { enabledOnly: true, exclude: isTopChrome });
      if (b) return b;
    }
    return null;
  }

  function getGeneratedVideos() {
    const pre = window.__bamVidsPreVideoSrcs instanceof Set ? window.__bamVidsPreVideoSrcs : new Set();
    const httpsUrls = [];
    const blobUrls = [];
    const meta = [];
    const seen = new Set();
    const sideVids = qa('video').filter(v => {
      if (!visible(v)) return false;
      const r = v.getBoundingClientRect();
      return r.left > (window.innerWidth || 1200) * 0.45 && r.width >= 60 && r.height >= 60;
    });
    const visVids = sideVids.length ? sideVids : qa('video').filter(visible);
    // Firefox 隐藏标签（browser.tabs.hide）中侧栏宽度可能停在 0px 导致 visible(v)=false，
    // 若可见列表为空，兜底扫描已挂载且含新 src 的 <video>（下文仍严格排除 clickGenerate 前的 pre 源）。
    const list = visVids.length
      ? visVids
      : qa('video').filter(v => v.isConnected && !!(v.currentSrc || v.getAttribute('src') || q('source[src]', v)));
    for (const v of list) {
      const cand = [];
      const cur = v.currentSrc || v.getAttribute('src') || '';
      if (cur) cand.push(cur);
      for (const srcEl of qa('source', v)) {
        const ss = srcEl.getAttribute('src') || '';
        if (ss) cand.push(ss);
      }
      for (const u of cand) {
        if (!u || pre.has(u) || seen.has(u)) continue;
        seen.add(u);
        meta.push({
          src: u.slice(0, 120),
          w: Number(v.videoWidth || 0),
          h: Number(v.videoHeight || 0),
          dur: Number(v.duration || 0) || 0
        });
        if (/^https:\/\//i.test(u)) httpsUrls.push(u);
        else if (/^blob:/i.test(u)) blobUrls.push(u);
      }
    }
    return { httpsUrls, blobUrls, meta };
  }

  async function getGeneratedVideosWithMeta(waitMetaMs = 1500) {
    let res = getGeneratedVideos();
    const limit = Math.max(0, Math.min(5000, Number(waitMetaMs) || 0));
    if (limit > 0 && res.meta.length > 0 && !res.meta.some(m => m.w > 0 && m.h > 0)) {
      const end = Date.now() + limit;
      while (Date.now() < end) {
        await sleep(150);
        res = getGeneratedVideos();
        if (res.meta.some(m => m.w > 0 && m.h > 0)) break;
      }
    }
    return res;
  }

  function containsNode(root, el) {
    if (!root || !el) return false;
    if (typeof root.contains === 'function') return root.contains(el);
    let cur = el;
    while (cur) {
      if (cur === root) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function isStyleVisible(el) {
    if (!el || !el.isConnected) return false;
    let cur = el;
    for (let d = 0; cur && cur !== document.body && cur !== document.documentElement && d < 10; cur = cur.parentElement, d++) {
      try {
        const st = getComputedStyle(cur);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity || 1) <= 0)) return false;
      } catch (_) {}
    }
    return true;
  }
  const TOP_CHROME_SEL = '#docs-chrome, #docs-menubar, #docs-header, #docs-toolbar-wrapper, [role="menubar"], [role="menu"], [aria-label="菜单栏"], [aria-label="選單列"], [aria-label="Menu bar"], .docs-menubar';
  function retryGenButton() {
    const pb = promptBox();
    const sideRoot = aiSidebarRoot();
    const cap = omniCapsule();
    const vw = Number(window.innerWidth) || 0;
    const all = qa('button, [role="button"]');
    const matchesRetry = el => {
      const rawText = clean(el.textContent || '')
        .replace(/^[\s↻⟳↺🔄]+/, '')
        .replace(/^(?:refresh|replay|autorenew|cached|restart_alt)\s+/i, '');
      const cands = [
        normLabel(shortLabel(el)),
        normLabel(label(el)),
        normLabel(el.getAttribute?.('aria-label') || ''),
        normLabel(el.getAttribute?.('data-tooltip') || ''),
        normLabel(el.getAttribute?.('title') || ''),
        normLabel(rawText)
      ].filter(Boolean);
      return cands.some(t => TEXT.retryGen.some(re => re.test(t)));
    };
    const isCommonExcluded = el => {
      if (!el || !el.isConnected || disabled(el) || isForbiddenClickText(el)) return true;
      if (isNavRail(el)) return true;
      if (pb && (el === pb || containsNode(pb, el))) return true;
      if (el.getAttribute?.('role') === 'tab' || el.closest?.('[role="tab"]')) return true;
      if (cap && (el === cap || containsNode(cap, el))) return true;
      if (el.closest?.('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return true;
      return false;
    };
    let hiddenFallback = null;
    for (const el of all) {
      if (isCommonExcluded(el)) continue;
      if (!matchesRetry(el)) continue;
      const r = el.getBoundingClientRect();
      const isZeroRect = !(r.width > 0 && r.height > 0);
      if (!isZeroRect) {
        if (!visible(el) || isTopChrome(el)) continue;
        if (vw > 300 && !(r.left > vw * 0.40 || containsNode(sideRoot, el))) continue;
        return el;
      }
      // Firefox 隐藏标签布局塌缩为 width=0/left=0 时，放行已挂载且样式未隐藏的非顶栏重试按钮
      if (!hiddenFallback && (r.width === 0 || r.left === 0) && isStyleVisible(el)) {
        if (el.id === 'docs-insert-menu' || /\bmenu-button\b/i.test(String(el.className || ''))) continue;
        if (/^(menuitem|menuitemcheckbox|menuitemradio)$/i.test(el.getAttribute?.('role') || '')) continue;
        if (el.closest?.(TOP_CHROME_SEL)) continue;
        hiddenFallback = el;
      }
    }
    return hiddenFallback;
  }

  // 安全收集右侧 AI 侧边栏非输入框文本（显式排除 promptBox / textbox / textarea / input，防止用户提示词误触状态正则）
  function sidebarCardText() {
    const pb = promptBox();
    const isExcludedNode = node => {
      if (!node) return true;
      if (pb && (node === pb || containsNode(pb, node))) return true;
      const tag = String(node.localName || node.tagName || '').toLowerCase();
      if (tag === 'textarea' || tag === 'input' || tag === 'script' || tag === 'style') return true;
      const role = node.getAttribute?.('role') || '';
      if (role === 'textbox' || role === 'dialog' || role === 'alertdialog' || role === 'menubar' || role === 'menu' || role === 'navigation') return true;
      if (node.getAttribute?.('contenteditable') === 'true') return true;
      if (node.id === 'docs-chrome' || node.id === 'docs-menubar' || node.id === 'docs-header' || node.id === 'docs-toolbar-wrapper' || node.id === 'content-library-rail') return true;
      return false;
    };
    const collectSafeText = (node, parts) => {
      if (!node || isExcludedNode(node)) return;
      if (node !== document.body && node !== document.documentElement) {
        try {
          const st = getComputedStyle(node);
          if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity || 1) <= 0)) return;
        } catch (_) {}
      }
      if (node.childNodes && node.childNodes.length) {
        for (const ch of node.childNodes) {
          if (ch.nodeType === 3) {
            const t = clean(ch.nodeValue || '');
            if (t) parts.push(t);
          } else if (ch.nodeType === 1) {
            collectSafeText(ch, parts);
          }
        }
        return;
      }
      if (typeof node._text === 'string' && node._text) {
        const t = clean(node._text);
        if (t) parts.push(t);
      }
      if (Array.isArray(node.children) && node.children.length) {
        for (const ch of node.children) collectSafeText(ch, parts);
      } else if (typeof node._text !== 'string') {
        const t = clean(node.innerText || node.textContent || '');
        if (t) parts.push(t);
      }
    };

    const roots = [];
    const sideRoot = aiSidebarRoot();
    if (sideRoot && sideRoot !== document.body && sideRoot !== document.documentElement) {
      roots.push(sideRoot);
    }
    const vw = Number(window.innerWidth) || 0;
    if (vw > 300) {
      const rightEls = qa('div, section, aside, article').filter(el => {
        if (isExcludedNode(el) || !visible(el) || isNavRail(el)) return false;
        if (el.closest?.(TOP_CHROME_SEL) || el.closest?.('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return false;
        const r = el.getBoundingClientRect();
        return r.left > vw * 0.40 && r.top >= 60 && r.width <= vw * 0.65;
      });
      for (const el of rightEls) {
        if (roots.some(r => r === el || containsNode(r, el))) continue;
        roots.push(el);
      }
    } else if (!roots.length && document.body) {
      roots.push(document.body);
    } else if (document.body) {
      const rightSiblings = qa('div, section, aside, article').filter(el => {
        if (isExcludedNode(el) || !visible(el) || isNavRail(el)) return false;
        if (el.closest?.(TOP_CHROME_SEL) || el.closest?.('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return false;
        const r = el.getBoundingClientRect();
        return r.left > 400 && r.top >= 60;
      });
      for (const el of rightSiblings) {
        if (roots.some(r => r === el || containsNode(r, el))) continue;
        roots.push(el);
      }
    }
    const parts = [];
    for (const root of roots) collectSafeText(root, parts);
    return clean(parts.join(' ')).slice(0, 1200);
  }

  // 安全提取页面非输入框区域的条款/策略拒单横幅（兼容 Firefox 隐藏标签 0 宽折叠布局，且严格排除 promptBox / textbox）
  function bodyTermsRefusalText() {
    const rawBody = clean(document.body?.innerText || document.body?.textContent || '');
    if (!rawBody || !TEXT.termsRefused.some(re => re.test(rawBody))) return '';
    const pb = promptBox();
    const isExcluded = node => {
      if (!node) return true;
      if (pb && (node === pb || containsNode(pb, node))) return true;
      const tag = String(node.localName || node.tagName || '').toLowerCase();
      if (tag === 'textarea' || tag === 'input' || tag === 'script' || tag === 'style') return true;
      const role = node.getAttribute?.('role') || '';
      if (role === 'textbox' || role === 'menubar' || role === 'menu' || role === 'navigation') return true;
      if (node.getAttribute?.('contenteditable') === 'true') return true;
      return false;
    };
    const walk = (node, out) => {
      if (!node || isExcluded(node)) return;
      if (node !== document.body && node !== document.documentElement) {
        try {
          const st = getComputedStyle(node);
          if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity || 1) <= 0)) return;
        } catch (_) {}
      }
      if (node.childNodes && node.childNodes.length) {
        for (const ch of node.childNodes) {
          if (ch.nodeType === 3) {
            const t = clean(ch.nodeValue || '');
            if (t) out.push(t);
          } else if (ch.nodeType === 1) {
            walk(ch, out);
          }
        }
        return;
      }
      if (typeof node._text === 'string' && node._text) {
        const t = clean(node._text);
        if (t) out.push(t);
      }
      if (Array.isArray(node.children) && node.children.length) {
        for (const ch of node.children) walk(ch, out);
      } else if (typeof node._text !== 'string') {
        const t = clean(node.innerText || node.textContent || '');
        if (t) out.push(t);
      }
    };
    const safeParts = [];
    if (document.body) walk(document.body, safeParts);
    const joined = clean(safeParts.join(' '));
    if (!joined || !TEXT.termsRefused.some(re => re.test(joined))) return '';
    const m = joined.match(new RegExp('.{0,24}(?:' + TEXT.termsRefused[0].source + ').{0,60}', 'i'));
    return clean(m ? m[0] : joined).slice(0, 180);
  }

  function genStatus() {
    const kind = pageKind();
    if (kind === 'login') {
      return { state: 'login', detail: '页面跳到了 Google 登录', hasProgressbar: false, genDisabled: false, hasRetryBtn: false };
    }
    const alerts = alertText();
    const gen = generateButton();
    const prog = qa('[role="progressbar"]').filter(visible)[0] || null;
    const hasProgressbar = !!prog;
    const genDisabled = !!(gen && disabled(gen));
    const retryBtn = retryGenButton();
    const hasRetryBtn = !!retryBtn;

    if (TEXT.quota.some(re => re.test(alerts))) {
      return { state: 'quota', detail: redactText(alerts, 160), hasProgressbar, genDisabled, hasRetryBtn };
    }
    const qInfo = detectServerQuota();
    if (qInfo.quotaExhausted && (!gen || disabled(gen))) {
      return { state: 'quota', detail: redactText(qInfo.serverQuotaText || '配额已用完', 160), hasProgressbar, genDisabled, hasRetryBtn };
    }
    // 正文兜底仅限强额度短语 + 多信号确认（Generate 变灰或消失）
    if (!gen || disabled(gen)) {
      const body = clean(document.body?.innerText || '');
      if (/limit reached|monthly limit|out of (credits|generations)|额度已用完|本月.*已用完|已达.*上限/i.test(body)) {
        return { state: 'quota', detail: '页面提示额度已用完（正文强信号+按钮状态确认）', hasProgressbar, genDisabled, hasRetryBtn };
      }
    }
    const insert = insertButton();
    if (insert) {
      const r = insert.getBoundingClientRect();
      return {
        state: 'ready',
        detail: `片段已生成，可以插入（${shortLabel(insert).slice(0, 20)} ${insert.localName}@${Math.round(r.left)},${Math.round(r.top)}）`,
        hasProgressbar,
        genDisabled,
        hasRetryBtn
      };
    }
    const genVids = getGeneratedVideos();
    if (genVids.httpsUrls.length || genVids.blobUrls.length) {
      return {
        state: 'ready',
        detail: `检测到新生成预览视频源（https=${genVids.httpsUrls.length}, blob=${genVids.blobUrls.length}）`,
        hasProgressbar,
        genDisabled,
        hasRetryBtn
      };
    }
    if (TEXT.termsRefused.some(re => re.test(alerts))) {
      return {
        state: 'blocked',
        termsRefused: true,
        refusalCode: 'REQUEST_REFUSED',
        policy: true,
        retryable: false,
        detail: redactText(alerts, 160),
        hasProgressbar,
        genDisabled,
        hasRetryBtn
      };
    }
    // 无进度条时即扫描侧边栏卡片与非输入框条款拒单横幅（即使提交后输入框清空使 Generate 保持 disabled 也不漏检）
    const cardTxt = !prog ? sidebarCardText() : '';
    const termsTxt = (!prog && !TEXT.termsRefused.some(re => re.test(cardTxt))) ? bodyTermsRefusalText() : '';
    const statusText = [alerts, cardTxt, termsTxt].filter(Boolean).join(' | ');
    if (TEXT.blocked.some(re => re.test(statusText))) {
      const termsRefused = TEXT.termsRefused.some(re => re.test(statusText));
      return {
        state: 'blocked',
        termsRefused,
        refusalCode: termsRefused ? 'REQUEST_REFUSED' : 'POLICY_VIOLATION',
        policy: true,
        retryable: false,
        detail: redactText(termsTxt || statusText, 160),
        hasProgressbar,
        genDisabled,
        hasRetryBtn
      };
    }
    if (retryBtn && !prog) {
      return {
        state: 'retryable_failed',
        detail: '页面出现生成失败重试卡片（' + (shortLabel(retryBtn) || label(retryBtn)).slice(0, 28) + '）',
        hasProgressbar: false,
        genDisabled,
        hasRetryBtn: true
      };
    }
    if (!genDisabled && TEXT.quota.some(re => re.test(statusText))) {
      return { state: 'quota', detail: redactText(statusText, 160), hasProgressbar, genDisabled, hasRetryBtn };
    }
    if (!genDisabled && TEXT.failed.some(re => re.test(statusText))) {
      return { state: retryBtn ? 'retryable_failed' : 'failed', detail: redactText(statusText, 160), hasProgressbar, genDisabled, hasRetryBtn };
    }
    if (prog || TEXT.generating.some(re => re.test(alerts))) {
      return { state: 'generating', detail: redactText(alerts, 100), hasProgressbar, genDisabled, hasRetryBtn: false };
    }
    if (genDisabled) {
      return { state: 'generating', detail: '生成按钮变灰，生成中', hasProgressbar: false, genDisabled: true, hasRetryBtn: false };
    }
    return { state: 'unknown', detail: redactText(alerts, 100), hasProgressbar: false, genDisabled: false, hasRetryBtn: false };
  }

  async function clickInsert() {
    if (window.__bamVidsWantAspect) {
      await ensureCanvasAspect(window.__bamVidsWantAspect).catch(() => {});
    }
    const btn = await waitFor(insertButton, 15000, 400);
    if (!btn) return { ok: false, error: '找不到 AI 片段的 插入(Insert) 按钮（片段可能还没生成好）' };
    const beforeVids = qa('video').filter(visible).length;
    await clickEl(btn);
    await waitFor(() => !findByText(TEXT.insert, { enabledOnly: true, exclude: isTopChrome }) || qa('video').filter(visible).length > beforeVids, 10000, 400);
    await sleep(3000);
    return { ok: true };
  }

  function installExportHooks(opts = {}) {
    const mergedOpts = {
      ...(window.__bamVidsOpts && typeof window.__bamVidsOpts === 'object' ? window.__bamVidsOpts : {}),
      ...(opts && typeof opts === 'object' ? opts : {})
    };
    const rawFilename = String(mergedOpts.filename || '').trim();
    const baseName = rawFilename
      ? rawFilename.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
      : '';
    try { W.__bamVidsExportFilename = baseName; } catch (_) {}
    if (W.__bamVidsExportHookInstalled) return;
    try {
      const useExport = typeof exportFunction === 'function' && W !== window;
      const wrap = fn => (useExport ? exportFunction(fn, W) : fn);
      const urlObj = (W !== window) ? W.URL : (W.URL || (typeof URL !== 'undefined' ? URL : null));
      if (urlObj && typeof urlObj.revokeObjectURL === 'function') {
        const origRevoke = urlObj.revokeObjectURL;
        urlObj.revokeObjectURL = wrap(function (u) {
          if (/^blob:/i.test(String(u || ''))) {
            setTimeout(() => {
              try { origRevoke.call(urlObj, u); } catch (_) {
                try { origRevoke(u); } catch (__) {}
              }
            }, 30000);
            return undefined;
          }
          try { return origRevoke.call(urlObj, u); } catch (_) { return origRevoke(u); }
        });
      }
      const anchorProto = (W !== window)
        ? W.HTMLAnchorElement?.prototype
        : (W.HTMLAnchorElement?.prototype || (typeof HTMLAnchorElement !== 'undefined' ? HTMLAnchorElement.prototype : null));
      if (anchorProto && typeof anchorProto.click === 'function') {
        const origAnchorClick = anchorProto.click;
        anchorProto.click = wrap(function () {
          try {
            const targetName = W.__bamVidsExportFilename ? String(W.__bamVidsExportFilename) : '';
            if (targetName) {
              const hasDownload = typeof this.hasAttribute === 'function'
                ? this.hasAttribute('download')
                : (typeof this.download === 'string' && this.download.length > 0);
              const href = String(this.href || (typeof this.getAttribute === 'function' ? this.getAttribute('href') : '') || '');
              const dlName = String(this.download || (typeof this.getAttribute === 'function' ? this.getAttribute('download') : '') || '');
              if (hasDownload && (/^blob:/i.test(href) || /\.mp4(?:$|[?#])/i.test(href) || /\.mp4$/i.test(dlName))) {
                try { this.download = targetName; } catch (_) {}
              }
            }
          } catch (_) {}
          return origAnchorClick.call(this);
        });
      }
      W.__bamVidsExportHookInstalled = true;
    } catch (_) {}
  }

  // 导出整文档 MP4：[role="menuitem"] "文件" → "下载►" → "MP4 视频 (.mp4)"（兼顾英文 File → Download → MP4）。
  async function exportMp4(opts = {}) {
    installExportHooks(opts);
    const steps = [];
    const openMenus = () => qa('[role="menu"]').filter(visible);
    const findMenuItem = (patterns, root = document) => {
      const items = qa('[role="menuitem"]', root).filter(visible);
      for (const el of items) {
        const candidates = [
          normLabel(el.textContent || ''),
          normLabel(el.getAttribute('aria-label') || ''),
          normLabel(shortLabel(el))
        ].filter(Boolean);
        if (candidates.some(t => patterns.some(re => re.test(t)))) return el;
      }
      return findByText(patterns, { root });
    };
    const clickClosureMenu = async el => {
      if (!el) return;
      const before = openMenus().length;
      mouseSeq(el, ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']);
      await sleep(500);
      if (openMenus().length <= before) {
        try { (el.wrappedJSObject || el).click(); } catch (_) { try { el.click(); } catch (__) {} }
        await sleep(500);
      }
    };
    const tryMenuPath = async (topPatterns, topName) => {
      const top = (topName === '文件/File' ? (q('#docs-file-menu') && visible(q('#docs-file-menu')) ? q('#docs-file-menu') : null) : null)
        || findMenuItem(topPatterns);
      if (!top) return { ok: false, error: `找不到「${topName}」菜单` };
      await clickClosureMenu(top);
      steps.push(`打开 ${topName} 菜单`);
      let dl = await waitFor(() => {
        for (const m of openMenus()) {
          const hit = findMenuItem(TEXT.download, m);
          if (hit) return hit;
        }
        return findMenuItem(TEXT.download);
      }, 5000, 250);
      if (!dl) { escapeKey(); return { ok: false, error: `${topName} 菜单里没有 下载/Download`, menu: buttonTexts(40) }; }
      // 子菜单靠悬停展开：派发 mouseenter/mouseover/mousemove 展开下载子菜单
      mouseSeq(dl, ['pointerover', 'mouseover', 'mouseenter', 'mousemove']);
      await sleep(700);
      const findMp4 = () => {
        for (const m of openMenus()) {
          const hit = findMenuItem(TEXT.mp4, m);
          if (hit) return hit;
        }
        return findMenuItem(TEXT.mp4);
      };
      let mp4 = await waitFor(findMp4, 2500, 250);
      if (!mp4) {
        await clickClosureMenu(dl);
        steps.push('点 下载 展开子菜单');
        mp4 = await waitFor(findMp4, 5000, 250);
      }
      if (!mp4) { escapeKey(); return { ok: false, error: '下载菜单里没有 MP4 选项', menu: buttonTexts(40) }; }
      mouseSeq(mp4, ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']);
      await sleep(300);
      if (openMenus().length > 0) {
        try { (mp4.wrappedJSObject || mp4).click(); } catch (_) { try { mp4.click(); } catch (__) {} }
      }
      steps.push('已触发 MP4 导出：' + shortLabel(mp4).slice(0, 30));
      await sleep(1000);
      return { ok: true, steps };
    };
    const r1 = await tryMenuPath(TEXT.fileMenu, '文件/File');
    if (r1.ok) return r1;
    const r2 = await tryMenuPath(TEXT.shareExport, '分享/导出');
    if (r2.ok) return r2;
    return { ok: false, steps, error: `导出菜单没走通（${r1.error}；${r2.error}）`, menu: r2.menu || r1.menu || buttonTexts(40) };
  }

  window.__bamVidsLib = {
    version: LIB_VERSION,
    probe, diagnose, prepare, clickGenerate, clickRetry: clickRetryGen, retryGenButton, sidebarCardText,
    genStatus, getGeneratedVideos, getGeneratedVideosWithMeta, clickInsert, exportMp4,
    dismissDialogs, buttonTexts, isForbiddenClickText, omniCapsule, setOmniSettings
  };
})();
