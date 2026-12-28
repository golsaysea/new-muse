#!/usr/bin/env node
/**
 * Zero-dependency companion Firefox extension (-y) builder & security verifier.
 * Produces:
 *   - New-muse-Firefox-Companion-<version>-y.xpi
 *   - New-muse-Firefox-Companion-<version>-y.xpi.sha256
 *   - New-muse-Firefox-Companion-<version>-y.zip (contains .xpi + 00_安装与联动说明.txt)
 *   - New-muse-Firefox-Companion-<version>-y.zip.sha256
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXT_ROOT = path.resolve(__dirname, "..");

const RUNTIME_DIRS = ["icons", "src", "skills"];
const EXTRA_RUNTIME_FILES = ["tools/mcp-worker/worker.js"];
const ALLOWED_THEME_XPI_RE = /^src\/themes\/[a-z0-9_-]+\.xpi$/i;
const FORBIDDEN_PATTERNS = [
  /C:\\Users\\/i,
  /\/Users\/[A-Za-z0-9._-]+\//,
  /fb-muse-dad32d/i,
  /huohu-mcp-3fd784/i,
];

function isExcludedPart(name) {
  return (
    !name ||
    name.startsWith(".") ||
    name === "node_modules" ||
    name === "__pycache__" ||
    name === "dist" ||
    name === "scripts" ||
    name.endsWith(".local.json") ||
    /\.(pyc|pyo|pyd|tmp|bak|swp|temp|log|xpi|exe|lnk)$/i.test(name) ||
    name.endsWith("~")
  );
}

function isExcludedRel(relPosix) {
  if (relPosix === "src/lib/ffmpeg-core/ffmpeg-core.wasm") return true;
  if (ALLOWED_THEME_XPI_RE.test(relPosix)) return false;
  return relPosix.split("/").some(isExcludedPart);
}

function walkFiles(dir, root, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, root, out);
    } else if (entry.isFile()) {
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (!isExcludedRel(rel)) out.push({ rel, full });
    }
  }
  return out;
}

export function collectRuntimeEntries(root = EXT_ROOT) {
  const entries = new Map();
  const manifestPath = path.join(root, "manifest.json");
  if (!fs.existsSync(manifestPath)) throw new Error("manifest.json missing");
  entries.set("manifest.json", fs.readFileSync(manifestPath));

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".html") && !isExcludedPart(entry.name)) {
      entries.set(entry.name, fs.readFileSync(path.join(root, entry.name)));
    }
  }

  for (const dir of RUNTIME_DIRS) {
    for (const item of walkFiles(path.join(root, dir), root)) {
      entries.set(item.rel, fs.readFileSync(item.full));
    }
  }

  for (const extra of EXTRA_RUNTIME_FILES) {
    const full = path.join(root, extra);
    if (fs.existsSync(full)) entries.set(extra, fs.readFileSync(full));
  }

  return new Map([...entries.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function auditRuntimeEntries(entries) {
  const manifestBuf = entries.get("manifest.json");
  if (!manifestBuf) throw new Error("manifest.json missing from runtime entries");
  const manifest = JSON.parse(manifestBuf.toString("utf8"));

  for (const script of manifest.background?.scripts || []) {
    if (!entries.has(script)) throw new Error(`Missing background script: ${script}`);
  }
  if (!String(manifest.name || "").includes("-Y")) {
    throw new Error(`Companion manifest name must identify -Y variant, got: ${manifest.name}`);
  }

  const violations = [];
  for (const [rel, buf] of entries.entries()) {
    if (/\.(png|ico|xpi|wasm|woff2?)$/i.test(rel)) continue;
    const text = buf.toString("utf8");
    for (const re of FORBIDDEN_PATTERNS) {
      if (re.test(text)) {
        violations.push(`${rel} matched forbidden pattern ${re}`);
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(`Security/path gate failed:\n${violations.join("\n")}`);
  }
  return manifest;
}

// Standard CRC32 + Store/Deflate ZIP writer (zero external deps, deterministic timestamps)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function createZipBuffer(fileMap) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  // Deterministic DOS time/date: 2026-01-01 00:00:00
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const [name, rawBuf] of fileMap.entries()) {
    const data = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localChunks.push(lfh, nameBuf, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(fileMap.size, 8);
  eocd.writeUInt16LE(fileMap.size, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function buildInstallGuide(version) {
  return [
    `====================================================================`,
    `New-muse 配套火狐多账户管理插件 -Y 专版 (v${version}-y)`,
    `Firefox Multi-Account Manager -Y Companion for New-muse`,
    `====================================================================`,
    ``,
    `一、环境准备（零基础适用）`,
    `1. 安装 Mozilla Firefox 浏览器官方版（推荐 Firefox Developer Edition 或标准版）：`,
    `   官方下载：https://www.mozilla.org/firefox/new/`,
    `2. 安装 New-muse 桌面端最新版（v1.0.19+）：`,
    `   官方下载：https://github.com/golsaysea/new-muse/releases`,
    ``,
    `二、安装火狐插件 (-Y 专版)`,
    `方式 A（推荐 · Firefox Developer Edition / Nightly / ESR 永久加载）：`,
    `  1) 地址栏输入 about:config，将 xpinstall.signatures.required 设为 false；`,
    `  2) 地址栏输入 about:addons → 右上角齿轮 → 「从文件安装附加组件…」；`,
    `  3) 选择本包内的 New-muse-Firefox-Companion-${version}-y.xpi 即可完成安装。`,
    `方式 B（临时加载体验 · 任意标准版 Firefox）：`,
    `  1) 地址栏输入 about:debugging#/runtime/this-firefox；`,
    `  2) 点击「临时载入附加组件…」→ 选择 New-muse-Firefox-Companion-${version}-y.xpi。`,
    ``,
    `三、核心功能快速上手`,
    `1. 单容器 Cookie 免密登录：`,
    `   在火狐侧边栏右键任意账号容器 → 点击「🍪 导入 Cookies 免密登录…」，`,
    `   粘贴 Cookie-Editor / EditThisCookie / New-muse 导出的 JSON 或 cookies.txt 即可登录。`,
    `   （导入后会自动覆写并清空系统剪贴板，零残留。）`,
    `2. 权限管理与主号保护：`,
    `   点击侧边栏「控制台 → 设置 → 🛡️ 权限管理与 New-muse 联动 (-Y 专版)」，`,
    `   可单独开关：自动审批、域名白名单/黑名单、本机账号读取/推送、Cookie 同步权限（默认关闭）。`,
    `   侧边栏右键重要账号可一键「🔒 切换主号保护锁」，防止外部脚本误改主号。`,
    `3. 与 New-muse 双向联动：`,
    `   打开 New-muse → 「设置 → 火狐桥接」→ 填入本机地址 http://127.0.0.1:19774 与令牌，`,
    `   即可一键互导账号配置、按需同步单容器 Cookie、以及用免费 Muse AI 员工一键派单火狐出图/出视频！`,
    ``,
    `在线帮助中心：https://golsaysea.github.io/new-muse/help.html`,
    `项目开源主页：https://github.com/golsaysea/new-muse`,
    ``,
  ].join("\r\n");
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function buildCompanion({ outDir = path.join(EXT_ROOT, "dist"), root = EXT_ROOT } = {}) {
  const entries = collectRuntimeEntries(root);
  const manifest = auditRuntimeEntries(entries);
  const version = String(manifest.version || "1.15.0");
  fs.mkdirSync(outDir, { recursive: true });

  const xpiName = `New-muse-Firefox-Companion-${version}-y.xpi`;
  const zipName = `New-muse-Firefox-Companion-${version}-y.zip`;

  const xpiBuf = createZipBuffer(entries);
  const xpiPath = path.join(outDir, xpiName);
  fs.writeFileSync(xpiPath, xpiBuf);
  const xpiSha = sha256Hex(xpiBuf);
  fs.writeFileSync(path.join(outDir, `${xpiName}.sha256`), `${xpiSha}  ${xpiName}\n`, "utf8");

  const bundleMap = new Map([
    ["00_安装与联动说明.txt", Buffer.from(buildInstallGuide(version), "utf8")],
    [xpiName, xpiBuf],
  ]);
  const zipBuf = createZipBuffer(bundleMap);
  const zipPath = path.join(outDir, zipName);
  fs.writeFileSync(zipPath, zipBuf);
  const zipSha = sha256Hex(zipBuf);
  fs.writeFileSync(path.join(outDir, `${zipName}.sha256`), `${zipSha}  ${zipName}\n`, "utf8");

  return {
    version,
    variant: "y",
    fileCount: entries.size,
    xpiPath,
    xpiName,
    xpiSha,
    xpiBytes: xpiBuf.length,
    zipPath,
    zipName,
    zipSha,
    zipBytes: zipBuf.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const idx = process.argv.indexOf("--out-dir");
  const outDir = idx >= 0 && process.argv[idx + 1] ? path.resolve(process.argv[idx + 1]) : path.join(EXT_ROOT, "dist");
  const res = buildCompanion({ outDir });
  console.log(JSON.stringify(res, null, 2));
}
