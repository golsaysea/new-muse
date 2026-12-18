(() => {
  const SNIPPETS = {
    claude: 'claude mcp add --transport http new-muse http://127.0.0.1:47821/mcp --header "Authorization: Bearer msk_YOUR_KEY"',
    cursor: JSON.stringify(
      {
        mcpServers: {
          "new-muse": {
            url: "http://127.0.0.1:47821/mcp",
            headers: { Authorization: "Bearer msk_YOUR_KEY" },
          },
        },
      },
      null,
      2,
    ),
    codex: '[mcp_servers.new-muse]\nurl = "http://127.0.0.1:47821/mcp"\nhttp_headers = { Authorization = "Bearer msk_YOUR_KEY" }',
    cli: "new-muse login --url http://127.0.0.1:47821\nnew-muse status\nnew-muse employees",
  };

  const I18N = {
    zh: {
      pill: "圣诞特别版",
      nav_isolation: "安全隔离",
      nav_connect: "接入 Agent",
      nav_download: "下载与构建",
      nav_privacy: "无后台声明",
      snow_on: "雪花: 开",
      snow_off: "雪花: 关",
      eyebrow: "圣诞特别版 · 独立安全加固开源分支",
      hero_title: "你的本地 Muse 工作站，为每个账号独立隔离、安全过冬",
      hero_lead:
        "基于审计加固架构重构的独立桌面端与 MCP/REST 桥接器。每个 Muse 账号运行在独立 Chromium 会话与专属代理中，零遥测、无原项目个人后台，数据与密钥完全留在你的电脑。",
      cta_build: "下载与源码构建",
      cta_github: "访问 GitHub 仓库",
      trust_1: "零遥测 / 无第三方追踪",
      trust_2: "禁止直连漏流 (127.0.0.1:9 黑洞兜底)",
      trust_3: "本地默认仅监听 127.0.0.1",
      board_badge: "会话严格隔离",
      slot_cookie: "独立 Cookie",
      slot_webrtc: "禁 WebRTC 泄露",
      slot_key: "系统钥匙串加密",
      sec_iso_title: "为什么能防串号、防泄露、可放心托管？",
      sec_iso_sub: "从浏览器内核分区到 CLI 密钥传输，全链路围绕本地隔离与最小权限重构。",
      c1_t: "独立会话分区 + 代理锁死",
      c1_b: "每个账号分配独立 persist:acc-* 存储，代理缺失时定向至不可路由黑洞，开启 <-loopback> 与 disable_non_proxied_udp 严防直连与 WebRTC 漏 IP。",
      c2_t: "防环境变量劫持与跳转锁",
      c2_b: "打包版禁止开发地址环境变量覆盖，全部账号窗、弹窗与标签页严格拦截 will-navigate / will-redirect 非 Web 协议与设备授权，图标请求零 Cookie、无 Referer。",
      c3_t: "OS 钥匙串 + OAuth 6 位配对",
      c3_b: "API Key 仅存 SHA-256 哈希；支持 S256 PKCE + ES256 + 窗口 6 位配对码授权，且未认证 /oauth/* 受真实 TCP IP 速率限制保护；CLI 默认拒绝非回环明文 HTTP。",
      sec_conn_title: "接入你常用的 AI 智能体与 CLI",
      sec_conn_sub: "先在 New-muse 桌面端开启 Settings -> API & agent，然后复制下方配置即可连接。",
      copy_btn: "复制",
      copied_btn: "已复制",
      sec_dl_title: "构建、下载与自有 GitHub Pages 部署",
      sec_dl_sub: "已彻底移除原项目作者个人域名：支持从源码本地打包安装包，也支持直接在你的 GitHub 仓库通过 Pages 自动部署本网站。",
      dl_src_t: "跨平台构建与全量自检 (Node.js 24)",
      dl_src_b: "支持 Windows x64、macOS（Apple Silicon M 系列与 Intel）及 Linux x64，可从源码直接校验打包，或在 GitHub Releases 下载安装包。",
      dl_rel_t: "版本发布清单状态 (releases/latest.json)",
      dl_rel_loading: "正在读取本地清单 ./releases/latest.json…",
      btn_releases: "查看 GitHub Releases",
      sec_priv_title: "完全无外部“后台”的透明度承诺",
      sec_priv_body:
        "本项目已彻底脱离原上游作者域名，更新检查默认关闭；软件绝不收集设备指纹、账号、Cookie、对话提示词或日志。除你主动开启的更新清单检查与代理测速外，所有流量仅流向 Meta 官方 Muse 与你自己连接的本机 Agent。",
      rel_source_only: "当前为源码构建模式 (v{v} · {d})：可在 GitHub Releases 上传打包产物并更新 latest.json。",
      rel_ready: "当前最新安装包：v{v} ({d})。",
    },
    en: {
      pill: "Holiday Edition",
      nav_isolation: "Isolation",
      nav_connect: "Connect Agents",
      nav_download: "Build & Releases",
      nav_privacy: "Zero Backend",
      snow_on: "Snow: On",
      snow_off: "Snow: Off",
      eyebrow: "Holiday Edition · Hardened Independent MIT Fork",
      hero_title: "Isolated Muse workstation wrapped in cozy winter security",
      hero_lead:
        "A security-hardened desktop app and local MCP/REST bridge. Every Muse account lives in its own Chromium partition and proxy with zero telemetry and zero dependency on upstream personal servers.",
      cta_build: "Build & Download",
      cta_github: "View on GitHub",
      trust_1: "Zero telemetry & tracking",
      trust_2: "No DIRECT fallback (127.0.0.1:9 sinkhole)",
      trust_3: "Local-only 127.0.0.1 bind by default",
      board_badge: "Strict Partitioning",
      slot_cookie: "Isolated Cookies",
      slot_webrtc: "WebRTC Leak Blocked",
      slot_key: "OS Keyring Vault",
      sec_iso_title: "Built to prevent cross-account & local leaks",
      sec_iso_sub: "Defense-in-depth across Chromium partitions, Electron IPC, OAuth rate limits, and CLI transport.",
      c1_t: "Dedicated Partitions & Proxy Lock",
      c1_b: "Each account keeps an isolated persist:acc-* profile with <-loopback> proxy enforcement and disable_non_proxied_udp WebRTC leak protection.",
      c2_t: "Navigation & Env Hijack Guards",
      c2_b: "Packaged builds ignore dev URL env overrides; every browser popup/tab blocks non-web schemes on will-navigate and will-redirect, disables spellcheck, and strips favicon cookies/referrers.",
      c3_t: "OS Vault & OAuth Pairing Gate",
      c3_b: "API keys are hashed with SHA-256; OAuth 2.1 enforces S256 PKCE + ES256 + 6-digit visual pairing + peer-IP throttling; CLI refuses non-loopback plain HTTP by default.",
      sec_conn_title: "Connect your AI agents & CLI",
      sec_conn_sub: "Enable Settings -> API & agent in New-muse, then copy a ready-to-use configuration.",
      copy_btn: "Copy",
      copied_btn: "Copied",
      sec_dl_title: "Source Builds & GitHub Pages Hosting",
      sec_dl_sub: "Independent from upstream domains: build signed/unsigned installers directly from source and host this site cleanly on your own GitHub Pages.",
      dl_src_t: "Cross-Platform Builds (Node.js 24)",
      dl_src_b: "Supports Windows x64, macOS (Apple Silicon & Intel DMGs), and Linux x64. Run the full Vitest suite and package directly from source.",
      dl_rel_t: "Release Manifest Status (releases/latest.json)",
      dl_rel_loading: "Loading ./releases/latest.json…",
      btn_releases: "Open GitHub Releases",
      sec_priv_title: "Transparent Zero-Backend Guarantee",
      sec_priv_body:
        "Upstream domains have been removed and automatic update pings default to off. New-muse never phones home with accounts, cookies, prompts, or analytics—your data stays strictly on your machine.",
      rel_source_only: "Source-build release (v{v} · {d}): attach your installers via GitHub Releases to enable direct downloads.",
      rel_ready: "Latest release ready: v{v} ({d}).",
    },
    vi: {
      pill: "Bản Giáng Sinh",
      nav_isolation: "Cách ly",
      nav_connect: "Kết nối Agent",
      nav_download: "Tải & Build",
      nav_privacy: "Không máy chủ ẩn",
      snow_on: "Tuyết: Bật",
      snow_off: "Tuyết: Tắt",
      eyebrow: "Phiên bản Giáng Sinh · Mã nguồn mở tăng cường bảo mật",
      hero_title: "Trạm làm việc Muse cục bộ — tách biệt từng tài khoản",
      hero_lead:
        "Ứng dụng desktop và cầu nối MCP/REST được gia cố bảo mật. Mỗi tài khoản chạy trong phân vùng Chromium và proxy riêng, không thu thập dữ liệu và không còn phụ thuộc máy chủ cũ.",
      cta_build: "Tải & Tự build",
      cta_github: "Kho GitHub",
      trust_1: "Không telemetry hay theo dõi",
      trust_2: "Chặn rò mạng trực tiếp (127.0.0.1:9)",
      trust_3: "Mặc định chỉ nghe trên 127.0.0.1",
      board_badge: "Tách phiên hoàn toàn",
      slot_cookie: "Cookie riêng biệt",
      slot_webrtc: "Chặn rò WebRTC",
      slot_key: "Mã hoá khoá OS",
      sec_iso_title: "Bảo vệ tài khoản và dữ liệu cá nhân ở mức tối đa",
      sec_iso_sub: "Cách ly từ phân vùng trình duyệt, chặn điều hướng ngoài luồng tới kiểm tra Origin và giới hạn OAuth.",
      c1_t: "Phân vùng & Proxy bắt buộc",
      c1_b: "Mỗi tài khoản dùng persist:acc-* độc lập với <-loopback> và disable_non_proxied_udp để ngăn rò IP thực.",
      c2_t: "Chặn điều hướng & biến môi trường",
      c2_b: "Bản đóng gói bỏ qua NEW_MUSE_DEV_URL, khoá mọi chuyển hướng ngoài https/http và tắt quyền thiết bị/kiểm tra chính tả.",
      c3_t: "Kho khoá OS & Ghép nối 6 số",
      c3_b: "Khoá API lưu bằng SHA-256; OAuth dùng PKCE S256 + ES256 + mã 6 số + giới hạn tốc độ theo IP thực; CLI chặn HTTP thường ra ngoài LAN.",
      sec_conn_title: "Kết nối AI Agent & dòng lệnh",
      sec_conn_sub: "Bật Cài đặt -> API & agent trong New-muse rồi sao chép cấu hình bên dưới.",
      copy_btn: "Chép",
      copied_btn: "Đã chép",
      sec_dl_title: "Tự biên dịch & GitHub Pages riêng",
      sec_dl_sub: "Loại bỏ hoàn toàn tên miền tác giả cũ; dễ dàng tự deploy lên GitHub Pages và phát hành qua GitHub Releases của bạn.",
      dl_src_t: "Biên dịch đa nền tảng (Node.js 24)",
      dl_src_b: "Hỗ trợ Windows x64, macOS (Apple Silicon & Intel DMG) và Linux x64. Tự chạy kiểm thử Vitest và đóng gói trực tiếp từ mã nguồn.",
      dl_rel_t: "Trạng thái phát hành (releases/latest.json)",
      dl_rel_loading: "Đang đọc ./releases/latest.json…",
      btn_releases: "Mở GitHub Releases",
      sec_priv_title: "Cam kết không máy chủ thu thập dữ liệu",
      sec_priv_body:
        "Kiểm tra cập nhật mặc định tắt và không gửi bất kỳ dữ liệu cá nhân, cookie hay nội dung tạo ảnh nào ra ngoài.",
      rel_source_only: "Đang ở chế độ tự build từ mã nguồn (v{v} · {d}).",
      rel_ready: "Đã sẵn sàng bản phát hành v{v} ({d}).",
    },
    ja: {
      pill: "ホリデー版",
      nav_isolation: "分離保護",
      nav_connect: "エージェント接続",
      nav_download: "ビルドと配布",
      nav_privacy: "バックエンド無し",
      snow_on: "雪: オン",
      snow_off: "雪: オフ",
      eyebrow: "クリスマス特別版 · セキュリティ強化済みフォーク",
      hero_title: "各Museアカウントを完全分離する安全なローカル作業環境",
      hero_lead:
        "セキュリティ監査と強化を施したデスクトップ＆MCPブリッジ。アカウントごとに専用Chromiumパーティションとプロキシを割り当て、遠隔送信・テレメトリを一切行いません。",
      cta_build: "ビルド・入手方法",
      cta_github: "GitHub リポジトリ",
      trust_1: "テレメトリ・追跡ゼロ",
      trust_2: "直接接続フォールバック遮断",
      trust_3: "デフォルトは127.0.0.1のみ待ち受け",
      board_badge: "厳格な分離",
      slot_cookie: "独立Cookie",
      slot_webrtc: "WebRTC漏洩防止",
      slot_key: "OSキーストア保護",
      sec_iso_title: "アカウント混同と情報漏洩を防ぐ多層防御",
      sec_iso_sub: "ブラウザ分離・リダイレクト制御・Origin厳格検証・OAuthレート制限を統合。",
      c1_t: "独立パーティション＆プロキシ固定",
      c1_b: "アカウントごとにpersist:acc-*を分離し、プロキシ未設定時は通信を遮断してWebRTC漏洩を防ぎます。",
      c2_t: "環境変数・不正遷移ブロック",
      c2_b: "配布版では開発URL環境変数を無効化し、全ウィンドウで外部スキーム遷移とハードウェア権限を遮断します。",
      c3_t: "OS暗号化＆6桁ペアリング",
      c3_b: "APIキーはSHA-256保存。OAuth 2.1はPKCE S256・ES256・6桁承認・IPレート制限を適用し、CLIは非ループバック平文HTTPを既定で拒否します。",
      sec_conn_title: "AIエージェント・CLI連携",
      sec_conn_sub: "設定 -> API & agent を有効にして下の設定をコピーしてください。",
      copy_btn: "コピー",
      copied_btn: "コピー完了",
      sec_dl_title: "ソースビルド＆GitHub Pages対応",
      sec_dl_sub: "旧作者ドメインを完全に排除。ご自身のGitHubアカウントでそのまま公開・リリース可能です。",
      dl_src_t: "マルチプラットフォームビルド (Node.js 24)",
      dl_src_b: "Windows x64・macOS（Apple Silicon / Intel DMG）・Linux x64 に対応。ソースからテストとパッケージ生成を実行できます。",
      dl_rel_t: "リリースマニフェスト (releases/latest.json)",
      dl_rel_loading: "./releases/latest.json を読み込み中…",
      btn_releases: "GitHub Releases を見る",
      sec_priv_title: "透明性とプライバシー保証",
      sec_priv_body:
        "更新確認は既定でオフ。認証情報やプロンプトが外部サーバーへ送信されることはありません。",
      rel_source_only: "ソースビルド専用モード (v{v} · {d})。",
      rel_ready: "最新リリース利用可能: v{v} ({d})。",
    },
  };

  function resolveRepoUrl() {
    const host = window.location.hostname;
    if (host.endsWith(".github.io")) {
      const owner = host.slice(0, -".github.io".length);
      const seg = window.location.pathname.split("/").filter(Boolean)[0] || "new-muse";
      return `https://github.com/${owner}/${seg}`;
    }
    return "https://github.com/golsaysea/new-muse";
  }

  const repoUrl = resolveRepoUrl();
  for (const id of ["repo-link", "footer-repo"]) {
    const el = document.getElementById(id);
    if (el) el.setAttribute("href", repoUrl);
  }
  const relEl = document.getElementById("releases-link");
  if (relEl) relEl.setAttribute("href", `${repoUrl}/releases`);

  let lang = "zh";
  try {
    const saved = localStorage.getItem("new-muse-lang");
    if (saved && I18N[saved]) lang = saved;
    else if (navigator.language.startsWith("vi")) lang = "vi";
    else if (navigator.language.startsWith("ja")) lang = "ja";
    else if (navigator.language.startsWith("en")) lang = "en";
  } catch {
    /* ignore */
  }

  let latestManifest = null;
  let snowOn = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function renderReleaseText() {
    const el = document.getElementById("release-status");
    if (!el || !latestManifest) return;
    const dict = I18N[lang];
    const tpl = latestManifest.url ? dict.rel_ready : dict.rel_source_only;
    el.textContent = tpl.replace("{v}", latestManifest.version).replace("{d}", latestManifest.date);
  }

  function applyLang(next) {
    lang = I18N[next] ? next : "zh";
    try {
      localStorage.setItem("new-muse-lang", lang);
    } catch {
      /* ignore */
    }
    document.documentElement.lang = lang === "zh" ? "zh-Hans" : lang;
    const sel = document.getElementById("lang-select");
    if (sel) sel.value = lang;
    const dict = I18N[lang];
    for (const node of document.querySelectorAll("[data-i18n]")) {
      const key = node.getAttribute("data-i18n");
      if (key === "snow_on" || key === "snow_off") {
        node.textContent = snowOn ? dict.snow_on : dict.snow_off;
      } else if (dict[key]) {
        node.textContent = dict[key];
      }
    }
    renderReleaseText();
  }

  const langSel = document.getElementById("lang-select");
  if (langSel) {
    langSel.addEventListener("change", (e) => applyLang(e.target.value));
  }

  let activeTab = "claude";
  const codeEl = document.getElementById("snippet-code");
  function renderSnippet() {
    if (codeEl) codeEl.textContent = SNIPPETS[activeTab] || SNIPPETS.claude;
  }
  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.addEventListener("click", () => {
      activeTab = btn.getAttribute("data-tab") || "claude";
      for (const b of document.querySelectorAll(".tab-btn")) b.classList.toggle("active", b === btn);
      renderSnippet();
    });
  }
  const copyBtn = document.getElementById("copy-snippet");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(SNIPPETS[activeTab] || "");
        copyBtn.textContent = I18N[lang].copied_btn;
        setTimeout(() => {
          copyBtn.textContent = I18N[lang].copy_btn;
        }, 1400);
      } catch {
        /* ignore */
      }
    });
  }

  fetch("./releases/latest.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && data.version) {
        latestManifest = data;
        renderReleaseText();
      }
    })
    .catch(() => {
      const el = document.getElementById("release-status");
      if (el) el.textContent = "releases/latest.json ready for your GitHub Releases.";
    });

  // Gentle falling snow effect
  const canvas = document.getElementById("snow-canvas");
  const ctx = canvas ? canvas.getContext("2d") : null;
  let flakes = [];
  let rafId = 0;

  function resize() {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const count = Math.min(55, Math.max(20, Math.floor(window.innerWidth / 28)));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: 1 + Math.random() * 2.2,
      vy: 0.4 + Math.random() * 0.9,
      vx: (Math.random() - 0.5) * 0.45,
      a: 0.25 + Math.random() * 0.5,
    }));
  }

  function step() {
    if (!ctx || !canvas || !snowOn) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const f of flakes) {
      f.y += f.vy;
      f.x += f.vx;
      if (f.y > canvas.height + 4) {
        f.y = -4;
        f.x = Math.random() * canvas.width;
      }
      if (f.x > canvas.width) f.x = 0;
      if (f.x < 0) f.x = canvas.width;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 253, 249, ${f.a})`;
      ctx.fill();
    }
    rafId = requestAnimationFrame(step);
  }

  const toggleBtn = document.getElementById("snow-toggle");
  function syncSnow() {
    if (toggleBtn) toggleBtn.setAttribute("aria-pressed", String(snowOn));
    const labelSpan = toggleBtn?.querySelector("[data-i18n]");
    if (labelSpan) labelSpan.textContent = snowOn ? I18N[lang].snow_on : I18N[lang].snow_off;
    cancelAnimationFrame(rafId);
    if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (snowOn) rafId = requestAnimationFrame(step);
  }
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      snowOn = !snowOn;
      syncSnow();
    });
  }

  window.addEventListener("resize", resize);
  resize();
  renderSnippet();
  applyLang(lang);
  syncSnow();
})();
