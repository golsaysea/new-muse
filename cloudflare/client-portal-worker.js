/**
 * New-muse Client Portal Worker (Cloudflare Workers + D1 Free Plan compatible)
 *
 * Setup in Cloudflare Dashboard:
 * 1. Create a D1 database -> Bind it to this Worker under Settings -> Bindings with Variable name: DB
 * 2. Under Settings -> Variables and Secrets, add a Secret named: HUB_TOKEN  (choose a strong secret phrase)
 * 3. Optional variable: STUDIO_NAME (e.g. "My AI Studio")
 * 4. Under Settings -> Domains & Routes -> Add Custom Domain (e.g. kf.yourdomain.com)
 *
 * Tables auto-initialize cleanly on first request. Zero external dependencies, zero credit card required.
 */

const MAX_BRIEF_CHARS = 6000;
const MAX_TITLE_CHARS = 120;
const MAX_NAME_CHARS = 60;
const MAX_CONTACT_CHARS = 120;
const MAX_FILES_PER_MSG = 3;
const MAX_FILE_DATA_CHARS = 450_000;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const VALID_SERVICES = new Set(["renew", "copy", "design", "other"]);
const VALID_CHANNELS = new Set(["wechat", "telegram", "whatsapp", "email", "phone"]);

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS portal_orders (
    id TEXT PRIMARY KEY,
    order_code TEXT NOT NULL UNIQUE,
    view_token TEXT NOT NULL UNIQUE,
    pin_code TEXT NOT NULL,
    service_type TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    contact_channel TEXT NOT NULL,
    contact_value TEXT NOT NULL,
    ref_code TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    brief TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'submitted',
    delivery_text TEXT NOT NULL DEFAULT '',
    delivered_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_portal_orders_updated ON portal_orders(updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_portal_orders_code ON portal_orders(order_code)`,
  `CREATE TABLE IF NOT EXISTS portal_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL,
    sender TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    content TEXT NOT NULL,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_portal_msgs_order ON portal_messages(order_id, id ASC)`,
];

let schemaReady = false;
const ipHits = new Map();

async function ensureSchema(db) {
  if (schemaReady) return;
  for (const sql of SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
  schemaReady = true;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}

function htmlResp(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none';",
    },
  });
}

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomPin() {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const arr = new Uint8Array(6);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join("");
}

function timingSafeStrEqual(a, b) {
  const ea = new TextEncoder().encode(String(a || ""));
  const eb = new TextEncoder().encode(String(b || ""));
  if (ea.length !== eb.length || ea.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

function checkRateLimit(req, limit = 30, windowMs = 60_000) {
  const ip = req.headers.get("CF-Connecting-IP") || req.headers.get("X-Forwarded-For") || "local";
  const now = Date.now();
  let list = ipHits.get(ip) || [];
  list = list.filter((ts) => now - ts < windowMs);
  if (list.length >= limit) return false;
  list.push(now);
  ipHits.set(ip, list);
  if (ipHits.size > 500) {
    for (const [k, v] of ipHits) {
      if (!v.length || now - v[v.length - 1] > windowMs) ipHits.delete(k);
    }
  }
  return true;
}

async function readJson(req, maxBytes = 1_600_000) {
  const txt = await req.text();
  if (txt.length > maxBytes) throw Object.assign(new Error("Payload too large"), { status: 413 });
  return JSON.parse(txt || "{}");
}

function cleanText(v, max) {
  return String(v ?? "").normalize("NFC").trim().slice(0, max);
}

function sanitizeAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_FILES_PER_MSG)) {
    if (!item || typeof item !== "object") continue;
    const dataUrl = String(item.dataUrl || "");
    if (!SAFE_DATA_IMAGE_RE.test(dataUrl) || dataUrl.length > MAX_FILE_DATA_CHARS) continue;
    const name = cleanText(item.name || "image.webp", 80).replace(/[^\w.\-()\u4e00-\u9fff ]/g, "_") || "image.webp";
    const mimeMatch = /^data:(image\/[a-z0-9+.-]+);/i.exec(dataUrl);
    out.push({ name, mime: mimeMatch ? mimeMatch[1].toLowerCase() : "image/webp", dataUrl });
  }
  return out;
}

function maskClientOrder(row, messages) {
  const publicStatus = row.status === "ready_review" ? "working" : row.status;
  return {
    id: row.id,
    orderCode: row.order_code,
    viewToken: row.view_token,
    serviceType: row.service_type,
    customerName: row.customer_name,
    contactChannel: row.contact_channel,
    contactValue: row.contact_value,
    refCode: row.ref_code,
    title: row.title,
    brief: row.brief,
    status: publicStatus,
    deliveryText: row.status === "delivered" || row.delivered_at ? row.delivery_text : "",
    deliveredAt: row.delivered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messages: messages.map((m) => ({
      id: m.id,
      sender: m.sender,
      senderName: m.sender_name,
      content: m.content,
      attachments: JSON.parse(m.attachments_json || "[]"),
      createdAt: m.created_at,
    })),
  };
}

function isBridgeAuthorized(req, env) {
  const secret = String(env.HUB_TOKEN || "").trim();
  if (!secret) return false;
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  return timingSafeStrEqual(auth.slice(7).trim(), secret);
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderPortalHtml(studioName, initialCode, initialToken) {
  const safeStudio = escHtml(studioName || "New-muse Studio");
  const safeCode = escHtml(initialCode || "");
  const safeToken = escHtml(initialToken || "");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${safeStudio} — 客户沟通与续贴中心</title>
<style>
  :root {
    --bg: #f7f4ee; --card: #ffffff; --ink: #1e2421; --muted: #616964;
    --line: rgba(30,36,33,.12); --accent: #b4232c; --accent-soft: #fdeeee;
    --ok: #1b6b4b; --ok-soft: #e9f6ef; --warn: #9a5b13; --warn-soft: #fef6e6;
    --radius: 16px;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: radial-gradient(circle at top right, #fffaf3, var(--bg)); color: var(--ink); line-height: 1.5; }
  .wrap { max-width: 880px; margin: 0 auto; padding: 24px 16px 48px; }
  .hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
  .brand { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; display: flex; align-items: center; gap: 8px; }
  .pill { font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px; background: var(--ok-soft); color: var(--ok); }
  .tabs { display: flex; gap: 8px; margin-bottom: 16px; background: rgba(30,36,33,.05); padding: 4px; border-radius: 12px; width: fit-content; }
  .tab { border: 0; background: transparent; padding: 8px 16px; border-radius: 9px; font-size: 14px; font-weight: 600; color: var(--muted); cursor: pointer; }
  .tab.active { background: var(--card); color: var(--ink); box-shadow: 0 2px 8px rgba(0,0,0,.06); }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px; box-shadow: 0 8px 24px rgba(0,0,0,.03); }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
  label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; color: var(--ink); }
  input, select, textarea { width: 100%; font: inherit; font-size: 14px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: #fff; color: var(--ink); }
  input:focus, select:focus, textarea:focus { outline: 2px solid rgba(180,35,44,.25); border-color: var(--accent); }
  .services { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 16px; }
  @media (max-width: 640px) { .services { grid-template-columns: repeat(2, 1fr); } }
  .srv { border: 1px solid var(--line); border-radius: 12px; padding: 10px; cursor: pointer; background: #fff; text-align: left; }
  .srv.active { border-color: var(--accent); background: var(--accent-soft); }
  .srv strong { display: block; font-size: 14px; }
  .srv span { font-size: 12px; color: var(--muted); }
  .btn { border: 0; border-radius: 11px; padding: 10px 18px; font: inherit; font-size: 14px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:disabled { opacity: .6; cursor: not-allowed; }
  .btn-ghost { background: rgba(30,36,33,.06); color: var(--ink); }
  .btn-ok { background: var(--ok); color: #fff; }
  .thumbs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .thumb { position: relative; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; width: 84px; height: 84px; }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .thumb button { position: absolute; top: 3px; right: 3px; border: 0; border-radius: 99px; width: 20px; height: 20px; background: rgba(0,0,0,.65); color: #fff; cursor: pointer; font-size: 12px; }
  .notice { padding: 12px 14px; border-radius: 12px; font-size: 13px; margin-top: 12px; }
  .notice.ok { background: var(--ok-soft); color: var(--ok); }
  .notice.err { background: var(--accent-soft); color: var(--accent); }
  .notice.warn { background: var(--warn-soft); color: var(--warn); }
  .timeline { display: flex; flex-direction: column; gap: 10px; margin-top: 14px; }
  .msg { padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line); }
  .msg.client { background: #fbfaf8; }
  .msg.studio { background: var(--ok-soft); border-color: rgba(27,107,75,.25); }
  .msg-head { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .msg-body { white-space: pre-wrap; font-size: 14px; }
  .delivery-box { margin-top: 16px; border: 2px solid var(--ok); border-radius: 14px; padding: 16px; background: #f8fcfa; }
  .delivery-text { white-space: pre-wrap; font-size: 14px; background: #fff; border: 1px solid var(--line); padding: 12px; border-radius: 10px; margin-top: 10px; }
  .hide { display: none !important; }
</style>
</head>
<body>
<div class="wrap" data-code="${safeCode}" data-token="${safeToken}">
  <div class="hero">
    <div class="brand">🎄 ${safeStudio}</div>
    <div style="display:flex;align-items:center;gap:8px">
      <select id="langSel" aria-label="Language" style="width:auto;padding:5px 10px;font-size:12px">
        <option value="zh">简体中文</option>
        <option value="en">English</option>
        <option value="vi">Tiếng Việt</option>
      </select>
      <span class="pill" data-i18n="badge">7×24 在线接单 · 交付可追溯</span>
    </div>
  </div>

  <div class="tabs">
    <button class="tab active" id="tabNew" type="button" data-i18n="tabNew">提交新需求 / 续贴</button>
    <button class="tab" id="tabTrack" type="button" data-i18n="tabTrack">查进度 / 领成品</button>
  </div>

  <!-- Create Order Form -->
  <section class="card" id="paneNew">
    <div class="services" id="srvList">
      <button type="button" class="srv active" data-srv="renew"><strong data-i18n="srvRenew">续贴 / 修改</strong><span data-i18n="srvRenewHint">基于旧贴微调或续写</span></button>
      <button type="button" class="srv" data-srv="copy"><strong data-i18n="srvCopy">文案 / 脚本</strong><span data-i18n="srvCopyHint">短视频脚本与话术</span></button>
      <button type="button" class="srv" data-srv="design"><strong data-i18n="srvDesign">视觉 / 海报</strong><span data-i18n="srvDesignHint">配图思路与出图要求</span></button>
      <button type="button" class="srv" data-srv="other"><strong data-i18n="srvOther">综合定制</strong><span data-i18n="srvOtherHint">其他需求沟通</span></button>
    </div>

    <form id="orderForm">
      <div class="grid">
        <div>
          <label for="cName" data-i18n="lblName">您的称呼 *</label>
          <input id="cName" required maxlength="60" placeholder="如：张总 / Lin" />
        </div>
        <div>
          <label for="refCode" data-i18n="lblRef">原贴 / 旧工单编号（续贴可选填）</label>
          <input id="refCode" maxlength="60" placeholder="如：NM-1024 或旧帖子编号" />
        </div>
        <div>
          <label for="cChan" data-i18n="lblChan">联系方式类型 *</label>
          <select id="cChan">
            <option value="wechat">微信 WeChat</option>
            <option value="telegram">Telegram</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="email">邮箱 Email</option>
            <option value="phone">手机 / 电话</option>
          </select>
        </div>
        <div>
          <label for="cVal" data-i18n="lblContact">联系账号 / 号码 *</label>
          <input id="cVal" required maxlength="120" placeholder="做好后方便发给您" />
        </div>
      </div>

      <div style="margin-top:14px">
        <label for="oTitle" data-i18n="lblTitle">需求标题（选填）</label>
        <input id="oTitle" maxlength="120" placeholder="简短概括主题，如：圣诞礼盒第 3 条续贴视频脚本" />
      </div>

      <div style="margin-top:14px">
        <label for="oBrief" data-i18n="lblBrief">详细需求 / 续贴要求 *</label>
        <textarea id="oBrief" rows="5" required maxlength="6000" placeholder="请详细描述您要制作的内容、受众风格、字数或参考说明…"></textarea>
      </div>

      <div style="margin-top:14px">
        <label for="imgInput" data-i18n="lblFiles">参考图片（可选，最多 3 张，自动压缩）</label>
        <input id="imgInput" type="file" accept="image/*" multiple />
        <div class="thumbs" id="newThumbs"></div>
      </div>

      <div style="margin-top:18px;display:flex;align-items:center;gap:12px">
        <button class="btn btn-primary" type="submit" id="submitBtn" data-i18n="btnSubmit">提交需求</button>
        <span style="font-size:12px;color:var(--muted)" data-i18n="submitHint">提交后会生成您的专属查询链接和提取码</span>
      </div>
      <div id="newMsg"></div>
    </form>
  </section>

  <!-- Track & Followup View -->
  <section class="card hide" id="paneTrack">
    <form id="lookupForm" class="grid" style="align-items:end;margin-bottom:14px">
      <div>
        <label for="lkCode" data-i18n="lblCode">工单编号</label>
        <input id="lkCode" placeholder="NM-XXXX" />
      </div>
      <div style="display:flex;gap:8px;align-items:end">
        <div style="flex:1">
          <label for="lkPin" data-i18n="lblPin">提取码 (PIN)</label>
          <input id="lkPin" placeholder="6 位字母数字" />
        </div>
        <button class="btn btn-primary" type="submit" data-i18n="btnLookup">查询</button>
      </div>
    </form>

    <div id="orderView" class="hide">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;border-bottom:1px solid var(--line);padding-bottom:12px">
        <div>
          <div style="font-size:18px;font-weight:800" id="vTitle"></div>
          <div style="font-size:13px;color:var(--muted)" id="vMeta"></div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="pill" id="vStatus"></span>
          <button type="button" class="btn btn-ghost" id="btnCopyShare" style="padding:6px 12px;font-size:12px" data-i18n="copyLink">复制链接</button>
        </div>
      </div>

      <div id="deliveryBox" class="delivery-box hide">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <strong style="color:var(--ok)" data-i18n="deliveryReady">✅ 成品已交付，请查收</strong>
          <button type="button" class="btn btn-ok" id="btnCopyResult" style="padding:6px 12px;font-size:12px" data-i18n="copyResult">一键复制全文</button>
        </div>
        <div id="deliveryText" class="delivery-text"></div>
      </div>

      <div class="timeline" id="vTimeline"></div>

      <form id="replyForm" style="margin-top:16px;border-top:1px solid var(--line);padding-top:14px">
        <label for="replyTxt" data-i18n="lblReply">继续留言 / 提交续贴补充要求</label>
        <textarea id="replyTxt" rows="3" maxlength="6000" placeholder="如需继续续贴、补充参考图或提出修改意见，请直接发在这里…"></textarea>
        <div style="margin-top:8px">
          <input id="replyFiles" type="file" accept="image/*" multiple />
          <div class="thumbs" id="replyThumbs"></div>
        </div>
        <div style="margin-top:10px">
          <button class="btn btn-primary" type="submit" id="replyBtn" data-i18n="btnReply">发送补充信息</button>
        </div>
        <div id="replyMsg"></div>
      </form>
    </div>
    <div id="trackMsg"></div>
  </section>
</div>

<script>
const I18N = {
  zh: { badge: "7×24 在线接单 · 交付可追溯", tabNew: "提交新需求 / 续贴", tabTrack: "查进度 / 领成品", srvRenew: "续贴 / 修改", srvRenewHint: "基于旧贴微调或续写", srvCopy: "文案 / 脚本", srvCopyHint: "短视频脚本与话术", srvDesign: "视觉 / 海报", srvDesignHint: "配图思路与出图要求", srvOther: "综合定制", srvOtherHint: "其他需求沟通", lblName: "您的称呼 *", lblRef: "原贴 / 旧工单编号（续贴可选填）", lblChan: "联系方式类型 *", lblContact: "联系账号 / 号码 *", lblTitle: "需求标题（选填）", lblBrief: "详细需求 / 续贴要求 *", lblFiles: "参考图片（可选，最多 3 张，自动压缩）", btnSubmit: "提交需求", submitHint: "提交后会生成您的专属查询链接和提取码", lblCode: "工单编号", lblPin: "提取码 (PIN)", btnLookup: "查询", copyLink: "复制查询链接", deliveryReady: "✅ 成品已交付，请查收", copyResult: "一键复制成品", lblReply: "继续留言 / 提交续贴补充要求", btnReply: "发送补充信息", st: { submitted: "已收到，待排单", accepted: "已接单", working: "制作中", delivered: "已交付", followup: "续贴沟通中" }, client: "客户", studio: "团队客服" },
  en: { badge: "24/7 Client Portal", tabNew: "New Request / Follow-up", tabTrack: "Track / Download", srvRenew: "Renewal / Edit", srvRenewHint: "Update existing work", srvCopy: "Script / Copy", srvCopyHint: "Short videos & posts", srvDesign: "Visual / Design", srvDesignHint: "Posters & layouts", srvOther: "Custom", srvOtherHint: "General inquiry", lblName: "Your Name *", lblRef: "Reference / Previous Code (Optional)", lblChan: "Contact Method *", lblContact: "Contact Handle / Email *", lblTitle: "Title (Optional)", lblBrief: "Requirements / Renewal Brief *", lblFiles: "Reference Images (up to 3)", btnSubmit: "Submit Request", submitHint: "You will get a private tracking link & PIN", lblCode: "Order Code", lblPin: "PIN Code", btnLookup: "Lookup", copyLink: "Copy Link", deliveryReady: "✅ Deliverable Ready", copyResult: "Copy Deliverable", lblReply: "Add Follow-up / Renewal Note", btnReply: "Send Follow-up", st: { submitted: "Submitted", accepted: "Accepted", working: "In Progress", delivered: "Delivered", followup: "Follow-up Sent" }, client: "Client", studio: "Studio" },
  vi: { badge: "Cổng tiếp nhận 24/7", tabNew: "Gửi yêu cầu / Nối bài", tabTrack: "Theo dõi / Nhận kết quả", srvRenew: "Nối bài / Chỉnh sửa", srvRenewHint: "Làm tiếp từ mẫu cũ", srvCopy: "Kịch bản / Nội dung", srvCopyHint: "Kịch bản video ngắn", srvDesign: "Hình ảnh / Poster", srvDesignHint: "Bố cục & thiết kế", srvOther: "Khác", srvOtherHint: "Trao đổi tổng hợp", lblName: "Tên của bạn *", lblRef: "Mã bài / đơn cũ (tuỳ chọn)", lblChan: "Kênh liên hệ *", lblContact: "Tài khoản / Số liên hệ *", lblTitle: "Tiêu đề (tuỳ chọn)", lblBrief: "Nội dung yêu cầu chi tiết *", lblFiles: "Ảnh tham khảo (tối đa 3 ảnh)", btnSubmit: "Gửi yêu cầu", submitHint: "Hệ thống sẽ cấp mã đơn & mã PIN theo dõi riêng", lblCode: "Mã đơn", lblPin: "Mã PIN", btnLookup: "Tra cứu", copyLink: "Sao chép link", deliveryReady: "✅ Đã bàn giao kết quả", copyResult: "Sao chép kết quả", lblReply: "Nhắn tiếp / Yêu cầu nối bài", btnReply: "Gửi tin nhắn", st: { submitted: "Đã tiếp nhận", accepted: "Đã nhận đơn", working: "Đang thực hiện", delivered: "Đã bàn giao", followup: "Đang trao đổi thêm" }, client: "Khách hàng", studio: "Đội ngũ" }
};
let curLang = "zh", curSrv = "renew", newFiles = [], replyFilesArr = [], activeOrder = null, activeToken = "";

const wrap = document.querySelector(".wrap");
const initCode = wrap.dataset.code || new URLSearchParams(location.search).get("code") || "";
const initToken = wrap.dataset.token || new URLSearchParams(location.search).get("token") || "";

function applyLang(l) {
  curLang = I18N[l] ? l : "zh";
  const dict = I18N[curLang];
  document.querySelectorAll("[data-i18n]").forEach((el) => { const k = el.dataset.i18n; if (dict[k]) el.textContent = dict[k]; });
  if (activeOrder) renderOrder(activeOrder);
}
document.getElementById("langSel").addEventListener("change", (e) => applyLang(e.target.value));

function switchTab(t) {
  document.getElementById("tabNew").classList.toggle("active", t === "new");
  document.getElementById("tabTrack").classList.toggle("active", t === "track");
  document.getElementById("paneNew").classList.toggle("hide", t !== "new");
  document.getElementById("paneTrack").classList.toggle("hide", t !== "track");
}
document.getElementById("tabNew").onclick = () => switchTab("new");
document.getElementById("tabTrack").onclick = () => switchTab("track");

document.getElementById("srvList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-srv]");
  if (!b) return;
  curSrv = b.dataset.srv;
  document.querySelectorAll("#srvList .srv").forEach((x) => x.classList.toggle("active", x === b));
});

async function compressImg(file) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 960;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL("image/jpeg", 0.78);
      resolve(dataUrl.length <= 420000 ? { name: file.name, mime: "image/jpeg", dataUrl } : null);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function renderThumbs(boxId, list, onRemove) {
  const box = document.getElementById(boxId);
  box.innerHTML = "";
  list.forEach((f, idx) => {
    const div = document.createElement("div");
    div.className = "thumb";
    const im = document.createElement("img");
    im.src = f.dataUrl;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "×";
    rm.onclick = () => onRemove(idx);
    div.append(im, rm);
    box.appendChild(div);
  });
}

function syncNewThumbs() {
  renderThumbs("newThumbs", newFiles, (i) => { newFiles.splice(i, 1); syncNewThumbs(); });
}
function syncReplyThumbs() {
  renderThumbs("replyThumbs", replyFilesArr, (i) => { replyFilesArr.splice(i, 1); syncReplyThumbs(); });
}
document.getElementById("imgInput").addEventListener("change", async (e) => {
  for (const f of Array.from(e.target.files || [])) {
    if (newFiles.length >= 3) break;
    const item = await compressImg(f);
    if (item) newFiles.push(item);
  }
  e.target.value = "";
  syncNewThumbs();
});

document.getElementById("replyFiles").addEventListener("change", async (e) => {
  for (const f of Array.from(e.target.files || [])) {
    if (replyFilesArr.length >= 3) break;
    const item = await compressImg(f);
    if (item) replyFilesArr.push(item);
  }
  e.target.value = "";
  syncReplyThumbs();
});

function renderOrder(o) {
  activeOrder = o;
  activeToken = o.viewToken || activeToken;
  const dict = I18N[curLang];
  document.getElementById("orderView").classList.remove("hide");
  document.getElementById("vTitle").textContent = "[" + o.orderCode + "] " + o.title;
  document.getElementById("vMeta").textContent = o.customerName + " · " + o.contactChannel + ": " + o.contactValue + (o.refCode ? " · Ref: " + o.refCode : "");
  document.getElementById("vStatus").textContent = dict.st[o.status] || o.status;
  const dbox = document.getElementById("deliveryBox");
  if (o.deliveryText && o.deliveryText.trim()) {
    dbox.classList.remove("hide");
    document.getElementById("deliveryText").textContent = o.deliveryText;
  } else {
    dbox.classList.add("hide");
  }
  const tl = document.getElementById("vTimeline");
  tl.innerHTML = "";
  (o.messages || []).forEach((m) => {
    const el = document.createElement("div");
    el.className = "msg " + (m.sender === "studio" ? "studio" : "client");
    const hd = document.createElement("div");
    hd.className = "msg-head";
    const who = document.createElement("strong");
    who.textContent = m.senderName || (m.sender === "studio" ? dict.studio : dict.client);
    const tm = document.createElement("span");
    tm.textContent = new Date(m.createdAt).toLocaleString();
    hd.append(who, tm);
    const bd = document.createElement("div");
    bd.className = "msg-body";
    bd.textContent = m.content;
    el.append(hd, bd);
    if (Array.isArray(m.attachments) && m.attachments.length) {
      const th = document.createElement("div");
      th.className = "thumbs";
      m.attachments.forEach((a) => {
        if (!a || !a.dataUrl) return;
        const link = document.createElement("a");
        link.href = a.dataUrl;
        link.download = a.name || "file.jpg";
        const im = document.createElement("img");
        im.src = a.dataUrl;
        im.style.cssText = "width:96px;height:96px;object-fit:cover;border-radius:8px;border:1px solid rgba(0,0,0,.1)";
        link.appendChild(im);
        th.appendChild(link);
      });
      el.appendChild(th);
    }
    tl.appendChild(el);
  });
}

document.getElementById("orderForm").onsubmit = async (e) => {
  e.preventDefault();
  const btn = document.getElementById("submitBtn");
  const msg = document.getElementById("newMsg");
  btn.disabled = true;
  msg.innerHTML = "";
  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceType: curSrv,
        customerName: document.getElementById("cName").value,
        contactChannel: document.getElementById("cChan").value,
        contactValue: document.getElementById("cVal").value,
        refCode: document.getElementById("refCode").value,
        title: document.getElementById("oTitle").value,
        brief: document.getElementById("oBrief").value,
        attachments: newFiles,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Submit failed");
    const link = location.origin + "/t/" + encodeURIComponent(data.order.orderCode) + "?token=" + encodeURIComponent(data.order.viewToken);
    activeToken = data.order.viewToken;
    const box = document.createElement("div");
    box.className = "notice ok";
    const s1 = document.createElement("strong");
    s1.textContent = "✅ 已提交成功！";
    const b1 = document.createElement("br");
    const t1 = document.createTextNode("工单号：" + data.order.orderCode + " · 提取码：" + data.pinCode + " · 专属链接：");
    const b2 = document.createElement("br");
    const a = document.createElement("a");
    a.href = link;
    a.textContent = link;
    box.append(s1, b1, t1, b2, a);
    msg.replaceChildren(box);
    document.getElementById("orderForm").reset();
    newFiles = [];
    document.getElementById("newThumbs").innerHTML = "";
    renderOrder(data.order);
  } catch (err) {
    const errDiv = document.createElement("div");
    errDiv.className = "notice err";
    errDiv.textContent = err.message || "Error";
    msg.replaceChildren(errDiv);
  } finally {
    btn.disabled = false;
  }
};

document.getElementById("lookupForm").onsubmit = async (e) => {
  e.preventDefault();
  const trackMsg = document.getElementById("trackMsg");
  trackMsg.textContent = "";
  try {
    const res = await fetch("/api/orders/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderCode: document.getElementById("lkCode").value.trim().toUpperCase(),
        pin: document.getElementById("lkPin").value.trim().toUpperCase(),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Not found");
    renderOrder(data.order);
  } catch (err) {
    const errDiv = document.createElement("div");
    errDiv.className = "notice err";
    errDiv.textContent = err.message || "Error";
    trackMsg.replaceChildren(errDiv);
  }
};

document.getElementById("replyForm").onsubmit = async (e) => {
  e.preventDefault();
  if (!activeOrder || !activeToken) return;
  const txt = document.getElementById("replyTxt").value.trim();
  if (!txt) return;
  const btn = document.getElementById("replyBtn");
  const rmsg = document.getElementById("replyMsg");
  btn.disabled = true;
  rmsg.textContent = "";
  try {
    const res = await fetch("/api/orders/" + encodeURIComponent(activeOrder.orderCode) + "/reply?token=" + encodeURIComponent(activeToken), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: txt, attachments: replyFilesArr }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed");
    document.getElementById("replyTxt").value = "";
    replyFilesArr = [];
    document.getElementById("replyThumbs").innerHTML = "";
    renderOrder(data.order);
    const okDiv = document.createElement("div");
    okDiv.className = "notice ok";
    okDiv.textContent = "✅ 已发送，团队将尽快接续处理";
    rmsg.replaceChildren(okDiv);
  } catch (err) {
    const errDiv = document.createElement("div");
    errDiv.className = "notice err";
    errDiv.textContent = err.message || "Error";
    rmsg.replaceChildren(errDiv);
  } finally {
    btn.disabled = false;
  }
};

document.getElementById("btnCopyShare").onclick = () => {
  if (!activeOrder) return;
  const link = location.origin + "/t/" + encodeURIComponent(activeOrder.orderCode) + "?token=" + encodeURIComponent(activeToken);
  navigator.clipboard?.writeText(link);
};
document.getElementById("btnCopyResult").onclick = () => {
  if (activeOrder?.deliveryText) navigator.clipboard?.writeText(activeOrder.deliveryText);
};

if (initCode && initToken) {
  switchTab("track");
  document.getElementById("lkCode").value = initCode;
  fetch("/api/orders/" + encodeURIComponent(initCode) + "?token=" + encodeURIComponent(initToken))
    .then((r) => r.json())
    .then((d) => { if (d.order) renderOrder(d.order); else document.getElementById("trackMsg").innerHTML = '<div class="notice err">链接无效或已失效</div>'; })
    .catch(() => {});
}
</script>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    if (!env.DB) return json({ error: "D1 database (DB) is not bound" }, 500);
    await ensureSchema(env.DB);
    const url = new URL(request.url);
    const path = url.pathname;
    const studioName = String(env.STUDIO_NAME || "New-muse Studio");

    if (request.method === "GET" && (path === "/" || path === "/index.html")) {
      return htmlResp(renderPortalHtml(studioName, "", ""));
    }
    const ticketPage = /^\/t\/([A-Za-z0-9_-]{3,40})$/.exec(path);
    if (request.method === "GET" && ticketPage) {
      return htmlResp(renderPortalHtml(studioName, decodeURIComponent(ticketPage[1]), url.searchParams.get("token") || ""));
    }

    // ---- Public client endpoints ----
    if (path === "/api/orders" && request.method === "POST") {
      if (!checkRateLimit(request, 20, 60_000)) return json({ error: "提交过于频繁，请稍后再试" }, 429);
      let body;
      try { body = await readJson(request); } catch (e) { return json({ error: e.message }, e.status || 400); }
      const customerName = cleanText(body.customerName, MAX_NAME_CHARS);
      const contactValue = cleanText(body.contactValue, MAX_CONTACT_CHARS);
      const brief = cleanText(body.brief, MAX_BRIEF_CHARS);
      if (!customerName || !contactValue || !brief) return json({ error: "请填写称呼、联系方式与需求描述" }, 400);
      const serviceType = VALID_SERVICES.has(body.serviceType) ? body.serviceType : "renew";
      const contactChannel = VALID_CHANNELS.has(body.contactChannel) ? body.contactChannel : "wechat";
      const refCode = cleanText(body.refCode, 60);
      const rawTitle = cleanText(body.title, MAX_TITLE_CHARS);
      const title = rawTitle || brief.replace(/\s+/g, " ").slice(0, 40);
      const attachments = sanitizeAttachments(body.attachments);
      const now = Date.now();
      const id = `po_${randomHex(8)}`;
      const orderCode = `NM-${randomHex(3).toUpperCase()}`;
      const viewToken = randomHex(16);
      const pinCode = randomPin();

      await env.DB.prepare(
        `INSERT INTO portal_orders(id,order_code,view_token,pin_code,service_type,customer_name,contact_channel,contact_value,ref_code,title,brief,status,delivery_text,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,'submitted','',?,?)`,
      )
        .bind(id, orderCode, viewToken, pinCode, serviceType, customerName, contactChannel, contactValue, refCode, title, brief, now, now)
        .run();

      await env.DB.prepare(
        `INSERT INTO portal_messages(order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?)`,
      )
        .bind(id, "client", customerName, brief, JSON.stringify(attachments), now)
        .run();

      const row = await env.DB.prepare("SELECT * FROM portal_orders WHERE id=?").bind(id).first();
      const msgs = (await env.DB.prepare("SELECT * FROM portal_messages WHERE order_id=? ORDER BY id ASC").bind(id).all()).results || [];
      return json({ order: maskClientOrder(row, msgs), pinCode }, 201);
    }

    if (path === "/api/orders/lookup" && request.method === "POST") {
      if (!checkRateLimit(request, 25, 60_000)) return json({ error: "查询过于频繁，请稍后" }, 429);
      let body;
      try { body = await readJson(request, 8192); } catch (e) { return json({ error: e.message }, e.status || 400); }
      const code = cleanText(body.orderCode, 40).toUpperCase();
      const pin = cleanText(body.pin, 12).toUpperCase();
      const row = await env.DB.prepare("SELECT * FROM portal_orders WHERE order_code=?").bind(code).first();
      if (!row || !timingSafeStrEqual(row.pin_code, pin)) return json({ error: "工单号或提取码不正确" }, 404);
      const msgs = (await env.DB.prepare("SELECT * FROM portal_messages WHERE order_id=? ORDER BY id ASC").bind(row.id).all()).results || [];
      return json({ order: maskClientOrder(row, msgs) });
    }

    const getOrderMatch = /^\/api\/orders\/([A-Za-z0-9_-]{3,40})$/.exec(path);
    if (getOrderMatch && request.method === "GET") {
      const code = decodeURIComponent(getOrderMatch[1]).toUpperCase();
      const token = url.searchParams.get("token") || "";
      const row = await env.DB.prepare("SELECT * FROM portal_orders WHERE order_code=?").bind(code).first();
      if (!row || !timingSafeStrEqual(row.view_token, token)) return json({ error: "Not found" }, 404);
      const msgs = (await env.DB.prepare("SELECT * FROM portal_messages WHERE order_id=? ORDER BY id ASC").bind(row.id).all()).results || [];
      return json({ order: maskClientOrder(row, msgs) });
    }

    const replyOrderMatch = /^\/api\/orders\/([A-Za-z0-9_-]{3,40})\/reply$/.exec(path);
    if (replyOrderMatch && request.method === "POST") {
      if (!checkRateLimit(request, 30, 60_000)) return json({ error: "请求过于频繁" }, 429);
      const code = decodeURIComponent(replyOrderMatch[1]).toUpperCase();
      const token = url.searchParams.get("token") || "";
      const row = await env.DB.prepare("SELECT * FROM portal_orders WHERE order_code=?").bind(code).first();
      if (!row || !timingSafeStrEqual(row.view_token, token)) return json({ error: "Not found" }, 404);
      let body;
      try { body = await readJson(request); } catch (e) { return json({ error: e.message }, e.status || 400); }
      const content = cleanText(body.content, MAX_BRIEF_CHARS);
      if (!content) return json({ error: "请输入留言内容" }, 400);
      const attachments = sanitizeAttachments(body.attachments);
      const now = Date.now();
      await env.DB.prepare(
        `INSERT INTO portal_messages(order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?)`,
      )
        .bind(row.id, "client", row.customer_name, content, JSON.stringify(attachments), now)
        .run();
      await env.DB.prepare(`UPDATE portal_orders SET status='followup', updated_at=? WHERE id=?`).bind(now, row.id).run();
      const nextRow = await env.DB.prepare("SELECT * FROM portal_orders WHERE id=?").bind(row.id).first();
      const msgs = (await env.DB.prepare("SELECT * FROM portal_messages WHERE order_id=? ORDER BY id ASC").bind(row.id).all()).results || [];
      return json({ order: maskClientOrder(nextRow, msgs) });
    }

    // ---- Desktop App Bridge Endpoints (Bearer HUB_TOKEN only) ----
    if (path.startsWith("/api/bridge/")) {
      if (!isBridgeAuthorized(request, env)) return json({ error: "Unauthorized" }, 401);

      if (path === "/api/bridge/ping" && request.method === "GET") {
        const cnt = await env.DB.prepare("SELECT COUNT(*) AS total FROM portal_orders").first();
        const open = await env.DB.prepare("SELECT COUNT(*) AS pending FROM portal_orders WHERE status IN ('submitted','followup')").first();
        return json({ ok: true, studioName, now: Date.now(), totalOrders: Number(cnt?.total || 0), pendingOrders: Number(open?.pending || 0) });
      }

      if (path === "/api/bridge/orders" && request.method === "GET") {
        const since = Math.max(0, Number(url.searchParams.get("since") || 0) || 0);
        const rows = (await env.DB.prepare("SELECT * FROM portal_orders WHERE updated_at >= ? ORDER BY updated_at ASC LIMIT 100").bind(since).all()).results || [];
        const out = [];
        for (const row of rows) {
          const msgs = (await env.DB.prepare("SELECT * FROM portal_messages WHERE order_id=? ORDER BY id ASC").bind(row.id).all()).results || [];
          out.push({
            id: row.id,
            orderCode: row.order_code,
            viewToken: row.view_token,
            pinCode: row.pin_code,
            serviceType: row.service_type,
            customerName: row.customer_name,
            contactChannel: row.contact_channel,
            contactValue: row.contact_value,
            refCode: row.ref_code,
            title: row.title,
            brief: row.brief,
            status: row.status,
            deliveryText: row.delivery_text,
            deliveredAt: row.delivered_at,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            messages: msgs.map((m) => ({
              id: m.id,
              sender: m.sender,
              senderName: m.sender_name,
              content: m.content,
              attachments: JSON.parse(m.attachments_json || "[]"),
              createdAt: m.created_at,
            })),
          });
        }
        return json({ ok: true, serverNow: Date.now(), orders: out });
      }

      const stMatch = /^\/api\/bridge\/orders\/([A-Za-z0-9_-]+)\/status$/.exec(path);
      if (stMatch && request.method === "POST") {
        let body;
        try { body = await readJson(request, 8192); } catch (e) { return json({ error: e.message }, e.status || 400); }
        const st = body.status === "accepted" || body.status === "working" ? body.status : null;
        if (!st) return json({ error: "Invalid status" }, 400);
        const now = Date.now();
        await env.DB.prepare("UPDATE portal_orders SET status=?, updated_at=? WHERE id=?").bind(st, now, stMatch[1]).run();
        return json({ ok: true, status: st, updatedAt: now });
      }

      const brReplyMatch = /^\/api\/bridge\/orders\/([A-Za-z0-9_-]+)\/reply$/.exec(path);
      if (brReplyMatch && request.method === "POST") {
        let body;
        try { body = await readJson(request); } catch (e) { return json({ error: e.message }, e.status || 400); }
        const content = cleanText(body.content, 16_000);
        if (!content) return json({ error: "Empty content" }, 400);
        const senderName = cleanText(body.senderName || studioName, 60);
        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO portal_messages(order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?)`,
        )
          .bind(brReplyMatch[1], "studio", senderName, content, JSON.stringify(sanitizeAttachments(body.attachments)), now)
          .run();
        await env.DB.prepare("UPDATE portal_orders SET updated_at=? WHERE id=?").bind(now, brReplyMatch[1]).run();
        return json({ ok: true, updatedAt: now });
      }

      const deliverMatch = /^\/api\/bridge\/orders\/([A-Za-z0-9_-]+)\/deliver$/.exec(path);
      if (deliverMatch && request.method === "POST") {
        let body;
        try { body = await readJson(request); } catch (e) { return json({ error: e.message }, e.status || 400); }
        const deliveryText = cleanText(body.deliveryText, 24_000);
        if (!deliveryText) return json({ error: "Empty deliveryText" }, 400);
        const senderName = cleanText(body.senderName || studioName, 60);
        const now = Date.now();
        await env.DB.prepare(
          `UPDATE portal_orders SET status='delivered', delivery_text=?, delivered_at=?, updated_at=? WHERE id=?`,
        )
          .bind(deliveryText, now, now, deliverMatch[1])
          .run();
        await env.DB.prepare(
          `INSERT INTO portal_messages(order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?)`,
        )
          .bind(deliverMatch[1], "studio", senderName, deliveryText, JSON.stringify(sanitizeAttachments(body.attachments)), now)
          .run();
        return json({ ok: true, status: "delivered", deliveredAt: now });
      }
    }

    return json({ error: "Not found" }, 404);
  },
};
