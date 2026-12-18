// Guide screenshots + Windows checks for Build 3.0 (R3-SHOT, AC-APP-GUIDE/SKILL V), run INSIDE an isolated
// NEW_MUSE_TEST=1 lab copy of the app — on Windows, or on Linux under Xvfb (scripts/docs-lab-linux.mjs, Build 4.0
// phases N and L): load it through the lab main-process inspector with
// new Function("require","module","exports", src)(process.mainModule.require, m, m.exports), then call
// m.exports.run(cfg). It drives the window with CDP, writes PNGs + capture-log.jsonl + run.log into cfg.shotsDir
// and never needs a long-lived remote connection. Synthetic lab profile only — never the live app.
const fs = require("fs");
const path = require("path");
const { BrowserWindow } = require("electron");

const REDACT = String.raw`(lab) => {
  const esc = (s) => s.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&');
  const posix = lab.startsWith('/');
  const rules = posix ? [
    [new RegExp(esc(lab + '/data/pictures'), 'g'), '~/Pictures'],
    [new RegExp(esc(lab + '/data/roaming'), 'g'), '~/.config/New-muse'],
    [new RegExp(esc(lab + '/data/local'), 'g'), '~/.config/New-muse/local'],
    [new RegExp(esc(lab + '/data'), 'g'), '~/.config/New-muse'],
    [new RegExp(esc(lab + '/save'), 'g'), '~/Downloads'],
    [new RegExp(esc(lab + '/home'), 'g'), '~'],
    [new RegExp(esc(lab), 'g'), '~'],
    [/\/(?:home|Users)\/[^\/\s"]+/g, '~'],
    [/\/root(?=\/|\b)/g, '~'],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'Muse account'],
    [/msk_(?!YOUR_KEY)[A-Za-z0-9_\-]{4,}/g, 'msk_••••••••••••'],
    [/https?:\/\/[a-z0-9-]+\.trycloudflare\.com/gi, 'https://your-tunnel.trycloudflare.com'],
    [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => (/^(127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(m) ? m : '203.0.113.10')],
    [/127\.0\.0\.1:478\d\d/g, '127.0.0.1:47821'],
  ] : [
    [new RegExp(esc(lab + '\\data\\pictures'), 'gi'), '%USERPROFILE%\\Pictures'],
    [new RegExp(esc(lab + '\\data\\roaming'), 'gi'), '%APPDATA%\\New-muse'],
    [new RegExp(esc(lab + '\\data\\local'), 'gi'), '%LOCALAPPDATA%\\New-muse'],
    [new RegExp(esc(lab + '\\data'), 'gi'), '%APPDATA%\\New-muse'],
    [new RegExp(esc(lab + '\\home'), 'gi'), '%USERPROFILE%'],
    [new RegExp(esc(lab + '\\save'), 'gi'), '%USERPROFILE%\\Downloads'],
    [new RegExp(esc(lab + '\\app'), 'gi'), '%LOCALAPPDATA%\\Programs\\New-muse'],
    [new RegExp(esc(lab), 'gi'), '%USERPROFILE%'],
    [/C:\\Users\\[^\\\s"]+/gi, '%USERPROFILE%'],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'Muse account'],
    [/msk_(?!YOUR_KEY)[A-Za-z0-9_\-]{4,}/g, 'msk_••••••••••••'],
    [/https?:\/\/[a-z0-9-]+\.trycloudflare\.com/gi, 'https://your-tunnel.trycloudflare.com'],
    [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => (/^(127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(m) ? m : '203.0.113.10')],
    [/127\.0\.0\.1:47823/g, '127.0.0.1:47821'],
  ];
  let n = 0;
  const fix = (s) => { let o = s; for (const [re, to] of rules) o = o.replace(re, (...a) => { n++; return typeof to === 'function' ? to(a[0]) : to; }); return o; };
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = tw.nextNode(); t; t = tw.nextNode()) { const v = fix(t.nodeValue); if (v !== t.nodeValue) t.nodeValue = v; }
  for (const el of document.querySelectorAll('input, textarea')) {
    const v = fix(el.value || ''); if (v !== el.value) { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value'); d.set.call(el, v); }
    const p = fix(el.placeholder || ''); if (p !== el.placeholder) el.placeholder = p;
  }
  for (const el of document.querySelectorAll('[title]')) { const v = fix(el.title); if (v !== el.title) el.title = v; }
  return n;
}`;

// Vietnamese letters actually visible on screen (screen-reader-only text excluded) — exact, unlike OCR.
const DOM_VI = String.raw`(() => { const re = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i; const out = new Set();
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) { const v = n.nodeValue; if (!re.test(v)) continue;
    const pe = n.parentElement; const pb = pe.getBoundingClientRect(); if (pe.closest('.sr-only') || pb.width < 2 || pb.height < 2) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect();
    if (b.width < 2 || b.height < 2 || b.bottom < 0 || b.top > innerHeight || b.right < 0 || b.left > innerWidth) continue;
    const st = getComputedStyle(pe); if (st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
    v.replace(/Tiếng Việt/g, ' ').split(/\s+/).filter((w) => re.test(w)).forEach((w) => out.add(w)); }
  return [...out].slice(0, 30); })()`;

const HELPERS = String.raw`(() => { if (window.__c) return 1; window.__c = {
  name(e) { return (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim(); },
  vis(e) { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; },
  find(sel, name, exact = true) { return [...document.querySelectorAll(sel)].filter((e) => this.vis(e) && (name == null || (exact ? this.name(e) === name : this.name(e).toLowerCase().includes(name.toLowerCase())))); },
  click(sel, name, exact = true, idx = 0) { const els = this.find(sel, name, exact); if (!els.length) throw new Error('not found: ' + sel + ' ' + name); els[idx < 0 ? els.length + idx : idx].click(); return els.length; },
  count(sel, name, exact = true) { return this.find(sel, name, exact).length; },
  fill(el, text) { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value'); d.set.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); },
  scrollTo(e) { let p = e.parentElement; while (p && !(p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY))) p = p.parentElement; if (p) p.scrollTop += e.getBoundingClientRect().top - p.getBoundingClientRect().top - 8; document.scrollingElement.scrollTop = 0; },
  box(e) { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; },
}; return 1; })()`;

const L = {
  en: { image: "Image", video: "Video", chat: "Chat", fromText: "From text", fromImage: "From image (edit image)", fromImageShort: "From image", addAccount: "Add account", execFor: "Change execution method for Account A",
    createKey: "Create key", copiedClose: "Copied, close", checkList: "Check list", close: "Close", batchName: "Cafe menu set", keyName: "Cursor", batchPlaceholder: "Example: October coffee images",
    remote: "Allow calls from other computers", agents: "Connect an agent", removeRef: "Remove reference image 1", libItem: "Image:", recovered: /^Recovered \d+ jobs?/,
    refPrompt: "Place this mug on a light terrazzo countertop with soft side light, keep the glaze color and handle.",
    editVideoMode: "Edit video (MP4 → video)", extendVideo: "Extend video", videoItem: "Video:",
    editVideoShort: "Edit video", fromTextVideo: "Video from text", extendSheet: "Extend Muse video",
    editPrompt: "Make the afternoon light warmer and add a slow push-in at the end." },

  vi: { image: "Ảnh", video: "Video", chat: "Hỏi đáp", fromText: "Từ chữ", fromImage: "Từ ảnh (sửa ảnh)", fromImageShort: "Từ ảnh", addAccount: "Thêm tài khoản", execFor: "Đổi cách chạy của Account A",
    createKey: "Tạo khoá", copiedClose: "Đã chép, đóng", checkList: "Kiểm danh sách", close: "Đóng", batchName: "Bộ ảnh menu quán cà phê", keyName: "Codex", batchPlaceholder: "Ví dụ: Bộ ảnh cà phê tháng 10",
    remote: "Cho máy khác gọi tới", agents: "Kết nối agent", removeRef: "Bỏ ảnh tham chiếu 1", libItem: "Ảnh:", recovered: /^Đã khôi phục \d+ lượt/,
    refPrompt: "Đặt chiếc cốc này trên mặt bàn đá terrazzo sáng màu, ánh sáng dịu từ bên cạnh, giữ màu men và quai cốc.",
    editVideoMode: "Sửa video (MP4 → video)", extendVideo: "Kéo dài video", videoItem: "Video:",
    editVideoShort: "Sửa video", fromTextVideo: "Video từ chữ", extendSheet: "Kéo dài video Muse",
    editPrompt: "Cho ánh chiều ấm hơn và thêm một cú đẩy máy chậm ở cuối." },
};

// Build 4.0 — “Nhân viên Muse”: button names and the synthetic team the pictures show, one set per language
// (an English picture may not carry Vietnamese letters, so the sample data is written twice).
const STAFF = {
  en: {
    createEmployee: "Create employee", assign: "Assign a task", switchAccount: "Switch account", history: "Account change history", manage: "Manage employees", keyName: "Claude Code",
    team: [
      { name: "Scriptwriter", description: "Writes 30-second video scripts", avatar: 0, account: "Account A",
        files: [
          { path: "IDENTITY.md", text: "# Scriptwriter\n\nI write short scripts for 30-second videos.\n\n- Voice: friendly, plain words\n" },
          { path: "SOUL.md", text: "# Soul\n\nDirect and warm. Never wordy.\n" },
          { path: "MEMORY.md", text: "# Memory\n\n- The client likes openings that start with a question.\n" },
          { path: "memory/2026-12-01.md", text: "Note of 1 December: the client approved version 2.\n" },
          { path: "workspace/custom-skills/short-script/SKILL.md", text: "---\nname: short-script\ndescription: Write a 30-second script as hook, body and call to action\n---\n# Short script\n\nStep 1: find the hook.\n" },
        ] },
      { name: "Editor", description: "Proofreads and tightens articles", avatar: 4, account: "Account C",
        files: [{ path: "IDENTITY.md", text: "# Editor\n\nI fix spelling and tighten sentences.\n" }] },
      { name: "Researcher", description: "Finds sources and sums them up", avatar: 2, account: null, files: [] },
    ],
    oldFiles: [{ path: "IDENTITY.md", text: "# Old notes\n" }, { path: "memory/old.md", text: "an old note\n" }],
    tasks: [
      { title: "Three openings for the coffee video", prompt: "Write three opening lines for a 30-second video about a neighbourhood coffee shop.",
        reply: "## Three openings\n\n1. **Did you know** the best coffee on this street is roasted next door?\n2. _Picture this_: 7 a.m., the first cup of the day.\n3. `Stop for three seconds` and smell that.\n\nTell me which one to develop into the full script.",
        file: { name: "three-openings.md", mime: "text/markdown", text: "# Three openings\n1. Did you know…\n" } },
      { title: "Sum up the quarterly notes in 5 bullets", prompt: "Sum up the attached quarterly notes in five bullets a busy manager can read in one minute.",
        reply: "- Two of three regions grew.\n- Returns fell after the new packaging.\n- The help desk answers faster.\n- One supplier is late twice in a row.\n- Next step: confirm the autumn plan." },
    ],
    running: { title: "Proofread the October newsletter", prompt: "Proofread the October newsletter and list every change you made." },
    draft: "Write a 60-second voice-over for the morning news video. Keep the tone calm and clear.",
    newName: "Translator", newDesc: "Translates short posts between English and Vietnamese",
  },
  vi: {
    createEmployee: "Tạo nhân viên", assign: "Giao việc", switchAccount: "Đổi tài khoản", history: "Lịch sử đổi tài khoản", manage: "Quản lý nhân viên", keyName: "Claude Code",
    team: [
      { name: "Biên kịch", description: "Viết kịch bản video ngắn 30 giây", avatar: 0, account: "Account A",
        files: [
          { path: "IDENTITY.md", text: "# Biên kịch\n\nTôi viết kịch bản ngắn cho video 30 giây.\n\n- Giọng: gần gũi, dễ hiểu\n" },
          { path: "SOUL.md", text: "# Soul\n\nThẳng thắn, ấm áp, không dài dòng.\n" },
          { path: "MEMORY.md", text: "# Memory\n\n- Khách thích mở đầu bằng câu hỏi.\n" },
          { path: "memory/2026-12-01.md", text: "Ghi chú ngày 1/12: khách duyệt bản 2.\n" },
          { path: "workspace/custom-skills/viet-kich-ban/SKILL.md", text: "---\nname: viet-kich-ban\ndescription: Viết kịch bản 30 giây theo khung móc – thân – kêu gọi\n---\n# Viết kịch bản\n\nBước 1: tìm câu móc.\n" },
        ] },
      { name: "Biên tập", description: "Soát lỗi và biên tập bài viết", avatar: 4, account: "Account C",
        files: [{ path: "IDENTITY.md", text: "# Biên tập\n\nTôi soát lỗi chính tả và gọt câu cho gọn.\n" }] },
      { name: "Nghiên cứu", description: "Tìm nguồn và tóm tắt tài liệu", avatar: 2, account: null, files: [] },
    ],
    oldFiles: [{ path: "IDENTITY.md", text: "# Ghi chú cũ\n" }, { path: "memory/cu.md", text: "ghi chú cũ\n" }],
    tasks: [
      { title: "Ba câu mở đầu cho video quán cà phê", prompt: "Viết ba câu mở đầu cho video 30 giây về một quán cà phê trong khu phố.",
        reply: "## Ba câu mở đầu\n\n1. **Bạn có biết** ly cà phê ngon nhất con phố này được rang ngay nhà bên?\n2. _Thử tưởng tượng_: 7 giờ sáng, ly đầu tiên trong ngày.\n3. `Dừng lại 3 giây` và ngửi thử xem.\n\nAnh chọn câu nào để em viết tiếp thành kịch bản đầy đủ?",
        file: { name: "ba-cau-mo-dau.md", mime: "text/markdown", text: "# Ba câu mở đầu\n1. Bạn có biết…\n" } },
      { title: "Tóm tắt ghi chú quý thành 5 gạch đầu dòng", prompt: "Tóm tắt ghi chú quý đính kèm thành năm gạch đầu dòng, người bận đọc trong một phút.",
        reply: "- Hai trong ba khu vực tăng trưởng.\n- Hàng trả lại giảm sau khi đổi bao bì.\n- Tổng đài trả lời nhanh hơn.\n- Một nhà cung cấp trễ hai lần liên tiếp.\n- Việc tiếp theo: chốt kế hoạch mùa thu." },
    ],
    running: { title: "Soát lỗi bản tin tháng 10", prompt: "Soát lỗi bản tin tháng 10 và liệt kê mọi chỗ đã sửa." },
    draft: "Viết lời dẫn 60 giây cho video bản tin sáng. Giọng điềm tĩnh, rõ ràng.",
    newName: "Dịch thuật", newDesc: "Dịch bài ngắn giữa tiếng Anh và tiếng Việt",
  },
};

exports.run = async function run(cfg) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => fs.appendFileSync(path.join(cfg.shotsDir, "run.log"), new Date().toISOString() + " " + a.join(" ") + "\n");
  const win = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith("app://bundle/index.html"));
  const wc = win.webContents;
  if (win.isMinimized()) win.restore();
  win.show();
  wc.setBackgroundThrottling(false);
  const d = wc.debugger;
  if (!d.isAttached()) d.attach("1.3");
  const emulate = () => d.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await emulate();
  const page = async (js) => wc.executeJavaScript(js, true);
  const c = async (expr) => { await page(HELPERS); return page(`window.__c.${expr}`); };
  const inv = async (cmd, data) => {
    const r = await page(`window.muse.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(data || {})})`);
    if (r && typeof r === "object" && "ok" in r) { if (!r.ok) throw new Error(cmd + ": " + JSON.stringify(r.error)); return r.data; }
    return r;
  };
  const go = async (route, wait = 900) => { await inv("__test.navigate", { route }); await sleep(wait); };
  const lang = async (code) => { await inv("settings.set", { key: "language", value: code }); await sleep(900); };
  const key = async (k, code, vk) => { for (const type of ["keyDown", "keyUp"]) await d.sendCommand("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk }); await sleep(450); };
  const escape = () => key("Escape", "Escape", 27);
  const mouse = async (x, y) => { await d.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); };
  const fillLast = async (sel, text) => { await page(HELPERS); await page(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})]; window.__c.fill(els[els.length - 1], ${JSON.stringify(text)}); })()`); await sleep(250); };
  const fillFirst = async (sel, text) => { await page(HELPERS); await page(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); window.__c.fill(el, ${JSON.stringify(text)}); })()`); await sleep(250); };
  const only = new Set(cfg.only || []);
  const skip = new Set(cfg.skip || []);
  const results = [];

  const shoot = async (id, loc, cropJs) => {
    if (skip.has(`${id}.${loc}`) || (only.size && !only.has(id))) { log("skip", id, loc); return; }
    await emulate();
    await sleep(cfg.settle || 900);
    let red = await page(`(${REDACT})(${JSON.stringify(cfg.lab)})`);
    await sleep(250);
    const params = { format: "png" };
    let clip = null;
    if (cropJs) {
      const b = await page(cropJs);
      const pad = 12;
      clip = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + 2 * pad, height: b.height + 2 * pad, scale: 1 };
      params.clip = clip;
    }
    const domVi = loc === "en" ? await page(DOM_VI) : [];
    const s = await d.sendCommand("Page.captureScreenshot", params);
    const buf = Buffer.from(s.data, "base64");
    fs.writeFileSync(path.join(cfg.shotsDir, `${id}.${loc}.png`), buf);
    const rec = { id, locale: loc, file: `${id}.${loc}.png`, redactions: red, bytes: buf.length, clip, at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), domVi };
    fs.appendFileSync(path.join(cfg.shotsDir, "capture-log.jsonl"), JSON.stringify(rec) + "\n");
    results.push(rec);
    log("shot", id, loc, "redactions", red, "bytes", buf.length, "domVi", JSON.stringify(domVi));
  };

  const prep = async (loc) => {
    await lang(loc);
    await emulate();
    await sleep(500);
    const t = L[loc];
    const closed = await page(`(() => { const re = ${t.recovered.toString()}; let n = 0; const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let x = tw.nextNode(); x; x = tw.nextNode()) { if (!re.test(x.nodeValue.trim())) continue; let p = x.parentElement; while (p && !p.querySelector('button')) p = p.parentElement; if (p) { const b = p.querySelectorAll('button'); b[b.length - 1].click(); n++; } }
      return n; })()`);
    if (closed) log("dismissed recovery notice", closed);
  };

  const radio = async (name) => { await c(`click('[role=radio]', ${JSON.stringify(name)})`); await sleep(350); };
  const button = async (name, exact = true, idx = 0) => { await c(`click('button', ${JSON.stringify(name)}, ${exact}, ${idx})`); await sleep(450); };
  const menuItem = async (name) => { await c(`click('[role^=menuitem]', ${JSON.stringify(name)}, false)`); await sleep(400); };

  const pasteRefs = async (files) => {
    for (const f of files) {
      const b64 = fs.readFileSync(f).toString("base64");
      await page(`(() => { const bin = Uint8Array.from(atob(${JSON.stringify(b64)}), (ch) => ch.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([bin], ${JSON.stringify(path.basename(f))}, { type: 'image/webp' }));
        const ta = [...document.querySelectorAll('textarea')].pop(); ta.focus(); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
      await sleep(1600);
    }
  };

  // Studio › Video accepts an MP4 only through the file picker (pasting is images-only), so the file goes onto the hidden input.
  const attachVideo = async (file) => {
    const b64 = fs.readFileSync(file).toString("base64");
    const ok = await page(`(() => { const bin = Uint8Array.from(atob(${JSON.stringify(b64)}), (ch) => ch.charCodeAt(0)); const dt = new DataTransfer();
      dt.items.add(new File([bin], ${JSON.stringify(path.basename(file))}, { type: 'video/mp4' }));
      const el = document.querySelector('input[type=file]'); if (!el) return 0; el.files = dt.files;
      el.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    if (!ok) throw new Error("no file input on this screen");
    await sleep(2200);
  };

  // The “Cách tạo” trigger carries the method now in use (“Từ chữ”, “Từ ảnh” or “Sửa video”), so the menu is opened by that name.
  const openMethodMenu = async (t) => {
    const ok = await page(`(() => { const want = new Set([${JSON.stringify(t.fromText)}, ${JSON.stringify(t.fromImageShort)}, ${JSON.stringify(t.editVideoShort)}]);
      const b = [...document.querySelectorAll('button[aria-haspopup=menu]')].find((x) => want.has(window.__c.name(x))); if (!b) return 0; b.click(); return 1; })()`);
    if (!ok) throw new Error("the generation-method menu is not on this screen");
    await sleep(500);
  };

  const phaseA = async (loc) => {
    const t = L[loc];
    await prep(loc);
    await escape();
    if (cfg.createKey) {
      const st = await inv("api.status");
      if (!(st.keys || []).some((k) => k.name === "Claude Code" && !k.revokedAt)) await inv("api.createKey", { name: "Claude Code", scope: "generate" });
    }
    await go("/studio", 1000);
    await radio(t.image);
    await fillLast("textarea", cfg.studioPrompt[loc].image);
    await shoot("studio-image", loc);
    await radio(t.video);
    await fillLast("textarea", cfg.studioPrompt[loc].video);
    await shoot("studio-video", loc);
    await fillLast("textarea", "");
    await radio(t.chat);
    await page(`(() => { const f = document.querySelector('[role=feed]'); if (f) f.scrollTo(0, f.scrollHeight); return 1; })()`);
    await sleep(600);
    await shoot("studio-ask", loc);
    await radio(t.image);
    await button(t.fromText);
    await menuItem(t.fromImage);
    await pasteRefs(cfg.refFiles);
    await fillLast("textarea", t.refPrompt);
    await shoot("studio-references", loc);
    for (let i = 0; i < 3; i++) { if (await c(`count('button', ${JSON.stringify(t.removeRef)})`)) await button(t.removeRef); }
    await fillLast("textarea", "");
    if (await c(`count('button', ${JSON.stringify(t.fromImageShort)})`)) { await button(t.fromImageShort); await menuItem(t.fromText); }
    await go("/library", 1200);
    await shoot("library-grid", loc);
    await page(`(() => { const b = [...document.querySelectorAll('main button[aria-label]')].find((e) => e.getAttribute('aria-label').startsWith(${JSON.stringify(t.libItem)})); b.click(); return 1; })()`);
    await sleep(1000);
    await shoot("library-detail", loc);
    await escape();
    await go("/accounts", 1000);
    await shoot("accounts-list", loc);
    await shoot("accounts-quota", loc, `(() => { const h = [...document.querySelectorAll('article h2')].find((e) => e.textContent.trim() === 'Account A'); return window.__c.box(h.closest('article')); })()`);
    await button(t.addAccount);
    await sleep(500);
    await shoot("accounts-add", loc);
    await escape();
    await button(t.execFor);
    await sleep(500);
    await shoot("accounts-mode", loc);
    await escape();
    for (const tab of ["general", "proxy", "run", "queue", "notifications", "security", "diagnostics", "about"]) {
      await go(`/settings/${tab}`, 1000);
      await shoot(`settings-${tab}`, loc);
    }
    await go("/settings/api", 1200);
    await shoot("settings-api", loc);
    await page(`(() => { const h = [...document.querySelectorAll('h2')].find((e) => e.textContent.trim() === ${JSON.stringify(t.remote)}); window.__c.scrollTo(h); return 1; })()`);
    await sleep(600);
    await shoot("settings-remote", loc);
    await page(`(() => { const h = [...document.querySelectorAll('h2')].find((e) => e.textContent.trim() === ${JSON.stringify(t.agents)}); window.__c.scrollTo(h); return 1; })()`);
    await sleep(600);
    await shoot("settings-api-agents", loc);
    await go("/guide", 1000);
    await shoot("guide-home", loc);
    await go("/guide/agent-skill", 1000);
    await shoot("guide-agent", loc);
  };

  // Studio › Video › “Sửa video (MP4 → video)”: one MP4 attached, the change asked in words.
  const phaseE = async (loc) => {
    const t = L[loc];
    await prep(loc);
    await escape();
    // The Studio timeline shows the newest jobs above the composer: make that a finished video (the pinned real
    // fixture prompt), so an English picture never shows an old Vietnamese conversation.
    const ctxPrompt = cfg.extendPrompt;
    const ctxId = await inv("job.create", { kind: "video", mode: "text", prompt: ctxPrompt, referenceIds: [], accountPref: "auto", repeat: 1, clientRequestId: `lab-ctx-${loc}-${Date.now()}`, site: "muse" });
    log("context video job", JSON.stringify(ctxId).slice(0, 120));
    for (let i = 0; i < 30; i++) {
      await sleep(2000);
      const r = await inv("job.query", { kind: "video", order: "desc", limit: 1 });
      const j = (r.items || [])[0];
      if (j && j.prompt === ctxPrompt && ["completed", "failed", "needs_review"].includes(j.state)) break;
    }
    await go("/studio", 1000);
    await radio(t.video);
    await openMethodMenu(t);
    await menuItem(t.editVideoMode);
    await attachVideo(cfg.mp4File);
    await fillLast("textarea", t.editPrompt);
    await sleep(700);
    await shoot("studio-video-edit", loc);
    if (await c(`count('button', ${JSON.stringify(t.removeRef)})`)) await button(t.removeRef);
    await openMethodMenu(t);
    await menuItem(t.fromTextVideo);
    await fillLast("textarea", "");
    await sleep(400);
  };

  // A Muse video that carries its conversation source (fake gateway + NEW_MUSE_FAKE_EXTEND=1) → “Kéo dài video” in the Library.
  // A Muse video that carries its conversation source (fake gateway + NEW_MUSE_FAKE_EXTEND=1) → “Kéo dài video” in the Library.
  const phaseT = async (loc) => {
    const t = L[loc];
    await prep(loc);
    await escape();
    const prompt = cfg.extendPrompt;
    const label = `${t.videoItem} ${prompt.slice(0, 80)}`;
    // Accounts stay on “Auto”: the video is made over HTTP (fake gateway) and keeps its gw: Muse source, so the
    // Extend button must be enabled exactly as for a real user (build-3.0 Extend over HTTP).
    await inv("job.create", { kind: "video", mode: "text", prompt, referenceIds: [], accountPref: "auto", repeat: 1, clientRequestId: `lab-extend-${loc}-${Date.now()}`, site: "muse" });
    for (let i = 0; i < 45; i++) {
      await sleep(2000);
      const r = await inv("job.query", { kind: "video", order: "desc", limit: 1 });
      const j = (r.items || [])[0];
      if (j && j.state === "completed" && (j.assets || []).length) {
        log("extend source job done", j.id, "path", j.execPath);
        if (cfg.extendPath && j.execPath !== cfg.extendPath) throw new Error(`the source video ran on ${j.execPath}, expected ${cfg.extendPath}`);
        break;
      }
      if (j && ["failed", "needs_review"].includes(j.state)) throw new Error("the source video job " + j.state);
    }
    await go("/library", 1600);
    // The grid is newest-first, so the first tile with this prompt is the video this phase just made.
    const found = await page(`(() => { const b = [...document.querySelectorAll('main button[aria-label]')].find((e) => e.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b) return 0; b.click(); return 1; })()`);
    if (!found) throw new Error("the new video is not in the library grid");
    await sleep(1200);
    const gate = await page(`(() => { const b = [...document.querySelectorAll('button')].find((x) => window.__c.name(x) === ${JSON.stringify(t.extendVideo)}); return b ? (b.disabled ? 'disabled' : 'enabled') : 'missing'; })()`);
    log("extend button", gate);
    if (gate !== "enabled") throw new Error("the extend button is " + gate);
    // The click left a focus ring around the viewer stage; a guide picture shows the screen at rest.
    await page(`(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); return 1; })()`);
    await sleep(300);
    await shoot("library-extend", loc);
    await button(t.extendVideo);
    await sleep(1300);
    const sheet = await page(`(() => document.querySelectorAll('[role=dialog][aria-label^=${JSON.stringify(t.extendSheet)}]').length)()`);
    if (!sheet) throw new Error("the extend sheet did not open");
    await shoot("extend-sheet", loc);
    await escape();
    await sleep(600);
  };

  const startRunningBatch = async () => {
    const snap = await inv("app.snapshot");
    for (const a of snap.accounts) await inv("__test.gw", { accountId: a.id, completeMs: 600000 });
    const rows = cfg.runningBatch.map((prompt, i) => ({ line: i + 1, prompt, kind: "video", mode: "text", reference: null, repeat: 1, error: null }));
    const dr = await inv("batch.saveDraft", { id: null, name: "Lesson and B-roll clips", settings: { kind: "video", mode: "text", accountPref: "auto", repeat: 1 }, rows });
    await inv("batch.start", { id: dr && dr.id ? dr.id : dr });
    await sleep(6000);
    log("running batch started");
  };

  const phaseB = async (loc) => {
    const t = L[loc];
    await prep(loc);
    await go("/queue", 1200);
    await shoot("queue-list", loc);
    await page(`(() => { const row = [...document.querySelectorAll('[role=row]')].find((r) => r.textContent.includes('A small neighborhood shop counter')); row.scrollIntoView({ block: 'center' }); document.scrollingElement.scrollTop = 0; return 1; })()`);
    await sleep(700);
    const b = await page(`(() => { const row = [...document.querySelectorAll('[role=row]')].find((r) => r.textContent.includes('A small neighborhood shop counter')); const img = row.querySelector('img'); return window.__c.box(img); })()`);
    await mouse(b.x + b.width / 2, b.y + b.height / 2);
    await sleep(1500);
    await shoot("queue-preview", loc);
    await mouse(5, 5);
    await sleep(500);
    await page(`(() => { const row = [...document.querySelectorAll('[role=row]')].find((r) => r.textContent.includes('A small neighborhood shop counter')); const el = [...row.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.includes('A small neighborhood shop counter')); el.click(); return 1; })()`);
    await sleep(1200);
    await shoot("queue-drawer", loc);
    await escape();
    await go("/batch", 1000);
    await shoot("batch-list", loc);
    await go("/batch/new", 1000);
    await page(`(() => { const el = document.querySelector('input[placeholder=${JSON.stringify(t.batchPlaceholder)}]'); window.__c.fill(el, ${JSON.stringify(t.batchName)}); return 1; })()`);
    await fillFirst("textarea", cfg.batchList.join("\n"));
    await button(t.checkList);
    await sleep(900);
    await shoot("batch-new", loc);
    await button(t.close);
    await sleep(600);
    const dlg = await page(`(() => { const d = document.querySelector('[role=dialog]'); if (!d) return 0; const b = [...d.querySelectorAll('button')].find((x) => /discard|don.t save|leave|bỏ|không lưu|rời/i.test(x.textContent)); if (b) { b.click(); return 2; } return 1; })()`);
    if (dlg === 1) await escape();
  };

  const phaseC = async (loc) => {
    const t = L[loc];
    await prep(loc);
    await escape();
    await go("/settings/api", 1200);
    await button(t.createKey);
    await sleep(700);
    await page(`(() => { window.__c.fill(document.querySelector('#key-name'), ${JSON.stringify(t.keyName)}); return 1; })()`);
    await sleep(300);
    await page(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].filter((x) => x.textContent.trim() === ${JSON.stringify(t.createKey)}).pop(); b.click(); return 1; })()`);
    await sleep(1200);
    await shoot("settings-api-key", loc);
    await page(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.copiedClose)}); if (b) b.click(); return b ? 1 : 0; })()`);
    await sleep(500);
  };

  const phaseV = async () => {
    const snap = await inv("app.snapshot");
    const a = snap.accounts.find((x) => x.alias === "Account A");
    await inv("__test.gw", { accountId: a.id, replyText: cfg.viAnswer, completeMs: 1500 });
    await inv("chat.create", { prompt: cfg.viChatPrompt, referenceIds: [], accountPref: a.id, clientRequestId: "lab-chat-hooks-vi-0001", conversationId: null });
    for (let i = 0; i < 60; i++) {
      const items = (await inv("job.query", { kind: "chat", order: "desc", limit: 3 })).items;
      if (items.length && items[0].kind === "chat" && ["completed", "failed", "needs_review"].includes(items[0].state)) { log("vi chat", items[0].state); break; }
      await sleep(2000);
    }
  };

  const phaseQ = async () => {
    const snap = await inv("app.snapshot");
    for (const a of snap.accounts) {
      const pct = a.alias === "Account A" ? 34 : 61;
      await inv("__test.quota", { accountId: a.id, text: `Free plan\nWeekly limit resets on ${cfg.resetLabel}\n${pct}% used\nAdditional tokens\nNever expires\n0% used (5B tokens left)\nUpgrade` });
      await inv("account.readQuota", { id: a.id });
    }
    await sleep(3000);
    const b = await inv("bridge.checkNow", {});
    log("quota re-applied; bridge check", JSON.stringify((b && b.results || []).map((r) => [r.alias, r.ok])));
    await sleep(3000);
  };

  const verdict = (id, pass, detail) => { log(pass ? "PASS" : "FAIL", id, "—", String(detail).slice(0, 400)); results.push({ id, pass, detail: String(detail).slice(0, 400) }); };
  const lastRoute = async () => (await inv("app.snapshot")).settings.lastRoute;
  const navCurrent = () => page(`(() => { const n = document.querySelector('nav[aria-label] [aria-current="page"]'); return n ? n.textContent.replace(/\s+/g, ' ').trim() : null; })()`);
  const ctrl7 = async () => { for (const type of ["rawKeyDown", "keyUp"]) await d.sendCommand("Input.dispatchKeyEvent", { type, modifiers: 2, key: "7", code: "Digit7", windowsVirtualKeyCode: 55 }); await sleep(900); };
  const findLogs = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) findLogs(f, out); else if (/^app-.*\.log$/.test(e.name)) out.push(f); } return out; };
  const openUrlCount = () => findLogs(path.join(cfg.lab, "data")).reduce((n, f) => n + fs.readFileSync(f, "utf8").split("\n").filter((l) => l.includes("openUrl.test") && l.includes(cfg.siteHost)).length, 0);
  const dialogText = () => page(`(() => [...document.querySelectorAll('[role=dialog]')].map((x) => x.textContent).join(' | '))()`);
  const dialogButton = async (label) => { const ok = await page(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].filter((x) => x.textContent.trim() === ${JSON.stringify(label)}).pop(); if (b) b.click(); return !!b; })()`); await sleep(700); return ok; };
  const sha = (f) => require("crypto").createHash("sha256").update(fs.readFileSync(f)).digest("hex");

  const phaseG = async () => {
    await prep("en"); await escape(); await go("/studio", 800);
    await ctrl7();
    let r = await lastRoute(); let cur = await navCurrent();
    verdict("AC-APP-GUIDE-01 (V, EN)", r === "/guide" && cur === "Guide", `route=${r} current=${cur}`);
    await lang("vi"); await go("/studio", 800); await ctrl7();
    r = await lastRoute(); cur = await navCurrent();
    verdict("AC-APP-GUIDE-01 (V, VI)", r === "/guide" && cur === "Hướng dẫn", `route=${r} current=${cur}`);
    await lang("en");
    await go("/guide/create-image", 1000);
    await button("Open this screen");
    await sleep(600);
    r = await lastRoute();
    verdict("AC-APP-GUIDE-04 (V)", r === "/studio", `route=${r}`);
    await go("/guide/queue", 1000);
    const enView = await page(`(() => ({ h1: (document.querySelector('#guide-article h1') || document.querySelector('#guide-article h2'))?.textContent.trim(), img: [...document.querySelectorAll('#guide-article figure img')].map((i) => i.currentSrc.split('/').pop()), w: [...document.querySelectorAll('#guide-article figure img')].map((i) => i.naturalWidth) }))()`);
    await lang("vi"); await sleep(600);
    const viView = await page(`(() => ({ h1: (document.querySelector('#guide-article h1') || document.querySelector('#guide-article h2'))?.textContent.trim(), img: [...document.querySelectorAll('#guide-article figure img')].map((i) => i.currentSrc.split('/').pop()), w: [...document.querySelectorAll('#guide-article figure img')].map((i) => i.naturalWidth) }))()`);
    r = await lastRoute();
    verdict("AC-APP-GUIDE-06 (V)", r === "/guide/queue" && enView.h1 && viView.h1 && enView.h1 !== viView.h1 && enView.img.length > 0 && enView.img.every((x) => /\.en-/.test(x)) && viView.img.every((x) => /\.vi-/.test(x)) && viView.w.every((w) => w > 0),
      `route=${r} en=${JSON.stringify(enView)} vi=${JSON.stringify(viView)}`);
    await lang("en"); await sleep(500);
    const before = openUrlCount();
    const url0 = wc.getURL();
    await button("View on the web");
    await sleep(500);
    const body = await dialogText();
    await dialogButton("Cancel");
    const afterCancel = openUrlCount();
    await button("View on the web");
    await sleep(500);
    await dialogButton("Open browser");
    await sleep(1200);
    const afterOpen = openUrlCount();
    const want = `https://${cfg.siteHost}/docs/queue`;
    verdict("AC-APP-GUIDE-07 (V)", body.includes(want) && afterCancel === before && afterOpen === before + 1 && wc.getURL() === url0,
      `dialog has ${want}: ${body.includes(want)}; openUrl calls before/cancel/open = ${before}/${afterCancel}/${afterOpen}; window URL unchanged: ${wc.getURL() === url0} (test mode logs the call instead of starting a browser)`);
  };

  const phaseS = async () => {
    const target = path.join(cfg.lab, "home", ".claude", "skills", "new-muse");
    const files = Object.keys(cfg.skillHashes);
    const hashes = () => files.map((f) => { const p = path.join(target, ...f.split("/")); return fs.existsSync(p) ? sha(p) : null; });
    const expect = files.map((f) => cfg.skillHashes[f]);
    const existed = fs.existsSync(target);
    await prep("en"); await escape(); await go("/guide", 900);
    await button("Install for Claude Code");
    await sleep(600);
    let body = await dialogText();
    await dialogButton("Install");
    await sleep(1500);
    let h = hashes();
    const toast = await page(`(() => document.body.innerText.includes(${JSON.stringify("Installed the skill for Claude Code")}) || document.body.innerText.includes(${JSON.stringify("new-muse")}))()`);
    verdict("AC-SKILL-05 (V)", !existed && body.includes(".claude") && JSON.stringify(h) === JSON.stringify(expect) && toast, `target existed before: ${existed}; dialog shows folder: ${body.includes(".claude")}; ${files.length} files hash match: ${JSON.stringify(h) === JSON.stringify(expect)}`);
    // Replace? → Cancel leaves a changed file alone; Replace restores it.
    const probe = path.join(target, "SKILL.md");
    fs.appendFileSync(probe, "\nlab-marker\n");
    const changed = sha(probe);
    await button("Install for Claude Code");
    await sleep(600);
    body = await dialogText();
    const askedReplace = body.includes("Replace");
    await dialogButton("Cancel");
    await sleep(500);
    const keptOnCancel = sha(probe) === changed;
    await button("Install for Claude Code");
    await sleep(600);
    await dialogButton("Replace");
    await sleep(1500);
    h = hashes();
    verdict("AC-SKILL-06 (V)", askedReplace && keptOnCancel && JSON.stringify(h) === JSON.stringify(expect), `asked Replace: ${askedReplace}; Cancel kept the changed file: ${keptOnCancel}; Replace restored all files: ${JSON.stringify(h) === JSON.stringify(expect)}`);
  };

  const phaseK = async () => {
    const st0 = await inv("api.status");
    for (const k of st0.keys || []) if (k.name === "Lab MCP check" && !k.revokedAt) await inv("api.revokeKey", { id: k.id });
    const k = await inv("api.createKey", { name: "Lab MCP check", scope: "generate" });
    fs.writeFileSync(path.join(cfg.lab, "mcp-check.key"), k.token);
    await inv("api.setAccess", { access: "cloudflare_quick", confirmInternet: true });
    let url = null;
    for (let i = 0; i < 90 && !url; i++) { await sleep(2000); const st = await inv("api.status"); if (st.tunnel && st.tunnel.state === "online" && st.tunnel.url) url = st.tunnel.url; if (i % 10 === 0) log("tunnel", st.tunnel && st.tunnel.state, st.tunnel && st.tunnel.error); }
    fs.writeFileSync(path.join(cfg.lab, "mcp-check.url"), url || "");
    log("key + tunnel ready", url ? "online" : "NO TUNNEL", "keyId", k.key.id);
  };

  const phaseX = async () => {
    await inv("api.setAccess", { access: "local" });
    const st = await inv("api.status");
    for (const k of st.keys || []) if (!k.revokedAt) await inv("api.revokeKey", { id: k.id });
    for (const f of ["mcp-check.key", "mcp-check.url"]) { try { fs.unlinkSync(path.join(cfg.lab, f)); } catch {} }
    const st2 = await inv("api.status");
    log("cleanup: access", st2.access, "active keys", (st2.keys || []).filter((x) => !x.revokedAt).length);
  };

  const phaseO = async (loc) => { await lang(loc); await emulate(); await sleep(800); await shoot("onboarding-welcome", loc); };
  // Settings › About alone (Build 3.3: the Updates card). Runs on a fresh lab install whose release file names this
  // same version, so the card reads "up to date" with a check time instead of a version that is never published.
  const phaseU = async (loc) => {
    await prep(loc);
    await go("/settings/about", 1000);
    await button(loc === "en" ? "Check now" : "Kiểm tra ngay");
    for (let i = 0; i < 40 && (await inv("app.snapshot")).update?.checking; i++) await sleep(250);
    await sleep(600);
    await shoot("settings-about", loc);
  };

  const phaseP = async () => {
    await inv("proxy.import", { text: "198.51.100.23:8080:labuser3:labpass3" });
    await inv("proxy.testAll");
    const b = await inv("bridge.checkNow", {});
    log("bridge check", JSON.stringify((b.results || []).map((r) => [r.alias, r.ok])));
    await sleep(4000);
  };

  // ---------------------------------------------------------------- Build 4.0 — Nhân viên Muse (phase N) and the Linux build (phase L)
  const until = async (fn, what, ms = 60000) => {
    const end = Date.now() + ms;
    for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out: " + what); await sleep(300); }
  };
  const idOf = (r) => (r && (r.id || (r.employee && r.employee.id))) || null;
  const codeOf = (r) => (r && (r.code || (r.task && r.task.code))) || null;
  const dlg = (js) => page(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) throw new Error('no dialog'); ${js} })()`);
  // A clean picture: notices of the sample tasks closed, and the pointer parked where nothing lights up under it.
  const snap = async (id, loc) => {
    await page(`(() => { let n = 0; for (const b of document.querySelectorAll('[data-toasts] > div > button')) { b.click(); n++; } return n; })()`);
    await mouse(1438, 2);
    await sleep(350);
    await shoot(id, loc);
  };

  // A synthetic team on the fake Muse gateway: three accounts on documentation-range proxies, three employees
  // (one working, one idle with finished tasks, one without an account) — nothing here touches Muse.
  const seedStaff = async (loc) => {
    const t = STAFF[loc];
    for (const [k, v] of [["riskAccepted", true], ["onboardingStep", 4]]) await inv("settings.set", { key: k, value: v });
    let snap = await inv("app.snapshot");
    const want = ["Account A", "Account B", "Account C"];
    if (want.some((a) => !snap.accounts.some((x) => x.alias === a))) {
      await inv("proxy.import", { text: want.map((_, i) => `198.51.100.${41 + i}:8080:labuser${i + 1}:labpass${i + 1}`).join("\n") });
      await inv("proxy.testAll");
      await sleep(1500);
      snap = await inv("app.snapshot");
      const free = snap.proxies.map((p) => p.id);
      for (const [i, alias] of want.entries()) {
        if (snap.accounts.some((x) => x.alias === alias)) continue;
        const a = await inv("account.add", { alias, avatar: i, proxyId: free[i % free.length] });
        await inv("account.checkSession", { id: a.id });
      }
      await until(async () => { const s = await inv("app.snapshot"); return want.every((a) => s.accounts.some((x) => x.alias === a && x.state === "ready")); }, "accounts ready");
      snap = await inv("app.snapshot");
    }
    const acc = Object.fromEntries(snap.accounts.map((a) => [a.alias, a.id]));
    const made = [];
    for (const m of t.team) {
      if (m.account && m.files.length) await inv("__test.museFs", { accountId: acc[m.account], files: m.files });
      const r = await inv("employee.create", { name: m.name, description: m.description, avatar: m.avatar, accountId: m.account ? acc[m.account] : null });
      made.push({ ...m, id: idOf(r) });
    }
    await inv("__test.museFs", { accountId: acc["Account B"], files: t.oldFiles });
    const done = async (code) => until(async () => /"state":"done"/.test(JSON.stringify(await inv("task.detail", { code }))), "task " + code + " done", 90000);
    const codes = [];
    for (const [i, k] of t.tasks.entries()) {
      await inv("__test.gw", { accountId: acc["Account A"], completeMs: 700, replyText: k.reply, ...(k.file ? { replyFiles: [k.file] } : {}) });
      const code = codeOf(await inv("task.assign", { employee: made[0].id, prompt: k.prompt, title: k.title, clientRequestId: `docs-lab-${loc}-task-${i}` }));
      await done(code);
      codes.push(code);
    }
    await inv("__test.gw", { accountId: acc["Account C"], completeMs: 600000, replyText: "…" });
    await inv("task.assign", { employee: made[1].id, prompt: t.running.prompt, title: t.running.title, clientRequestId: `docs-lab-${loc}-running` });
    await sleep(2500);
    log("staff seeded", loc, JSON.stringify(made.map((m) => m.id)), JSON.stringify(codes));
    return { acc, made, codes };
  };

  const phaseN = async (loc) => {
    const t = STAFF[loc];
    await prep(loc);
    await escape();
    const { acc, made, codes } = await seedStaff(loc);
    const me = made[0];
    await prep(loc);

    await go("/employees", 1500);
    await snap("employees-team", loc);
    await button(t.createEmployee);
    await sleep(700);
    await dlg(`window.__c.fill(d.querySelector('#emp-name'), ${JSON.stringify(t.newName)}); const x = d.querySelector('#emp-desc'); if (x) window.__c.fill(x, ${JSON.stringify(t.newDesc)}); return 1;`);
    await sleep(500);
    await snap("employee-create", loc);
    await escape();

    await go(`/employees/${me.id}`, 1800);
    await snap("employee-page", loc);
    await button(t.assign);
    await sleep(700);
    await dlg(`const ta = [...d.querySelectorAll('textarea')].pop(); window.__c.fill(ta, ${JSON.stringify(t.draft)}); return 1;`);
    await sleep(500);
    await snap("task-assign", loc);
    await escape();

    await go(`/employees/${me.id}/tasks/${codes[0]}`, 1800);
    await snap("task-detail", loc);
    await escape();
    await go("/employees/tasks", 1500);
    await snap("tasks-all", loc);

    await go(`/employees/${me.id}`, 1500);
    await button(t.switchAccount);
    await sleep(1500);
    await snap("employee-swap", loc);
    await escape();
    await inv("employee.swap", { id: me.id, toAccountId: acc["Account B"], mode: "merge" });
    await until(async () => { const s = JSON.stringify(await inv("employee.detail", { id: me.id })); return /"accountAlias":"Account B"/.test(s) && !/"status":"swapping"/.test(s); }, "change of account", 120000);
    await go("/employees", 600);
    await go(`/employees/${me.id}`, 1800);
    await page(HELPERS);
    await page(`(() => { const h = [...document.querySelectorAll('h2, h3')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(t.history)})); if (!h) throw new Error('no history heading'); window.__c.scrollTo(h); return 1; })()`);
    await sleep(700);
    await snap("employee-swap-history", loc);

    await go("/accounts", 1500);
    await snap("accounts-employee", loc);

    await go("/settings/api", 1200);
    await button(L[loc].createKey);
    await sleep(700);
    await dlg(`window.__c.fill(d.querySelector('#key-name'), ${JSON.stringify(t.keyName)}); const o = [...d.querySelectorAll('[role=radio], [role=checkbox], input[type=radio], input[type=checkbox], label')].find((x) => window.__c.name(x).startsWith(${JSON.stringify(t.manage)})); if (!o) throw new Error('no staff permission in the key dialog'); o.click(); return 1;`);
    await sleep(500);
    await snap("settings-api-staff", loc);
    await escape();
  };

  // What only the Linux build shows: the notice of a machine without a key store, and the “experimental” About page.
  const phaseL = async (loc) => {
    if (process.platform !== "linux") throw new Error("phase L needs the Linux build");
    await prep(loc);
    await escape();
    await go("/settings/security", 1200);
    await snap("linux-security", loc);
    await go("/settings/about", 1200);
    await snap("linux-about", loc);
  };

  log("run start", JSON.stringify(cfg.phases));
  for (const ph of cfg.phases) {
    const [name, loc, flag] = ph.split(":");
    log("phase", ph);
    try {
      if (name === "O") await phaseO(loc);
      else if (name === "U") await phaseU(loc);
      else if (name === "P") await phaseP();
      else if (name === "Q") await phaseQ();
      else if (name === "G") await phaseG();
      else if (name === "S") await phaseS();
      else if (name === "K") await phaseK();
      else if (name === "X") await phaseX();
      else if (name === "A") await phaseA(loc);
      else if (name === "B") { if (flag === "start") await startRunningBatch(); await phaseB(loc); }
      else if (name === "C") await phaseC(loc);
      else if (name === "V") await phaseV();
      else if (name === "E") await phaseE(loc);
      else if (name === "T") await phaseT(loc);
      else if (name === "N") await phaseN(loc);
      else if (name === "L") await phaseL(loc);
    } catch (e) {
      log("ERROR in", ph, String(e && e.stack || e).slice(0, 600));
    }
  }
  await d.sendCommand("Emulation.clearDeviceMetricsOverride").catch(() => {});
  log("run done", results.length, "shots");
  return results.length;
};
