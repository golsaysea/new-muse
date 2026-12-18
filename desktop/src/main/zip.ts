import { inflateRawSync } from "node:zlib";

// Minimal ZIP writer (stored entries) for the diagnostics bundle and employee exports, and a strict reader for
// employee imports — Node's own zlib only, no extra dependency.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function makeZip(entries: { name: string; data: Uint8Array }[], date = new Date()): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, Buffer.from(e.data));
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + e.data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

// ---------------------------------------------------------------- reader (Build 4.0 AC-PRF-10: importing an employee)


export class ZipError extends Error {}

export interface ZipLimits {
  maxEntries: number;
  /** Largest single entry, uncompressed. */
  maxFileBytes: number;
  /** All entries together, uncompressed. */
  maxTotalBytes: number;
}

export interface ZipEntry {
  name: string;
  dir: boolean;
  data: Buffer;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const BROKEN = "Tệp ZIP hỏng hoặc không đọc được";

/** A name that stays inside the folder it is unpacked to: `/`-separated, no drive, no `..`, no control characters. */
function safeName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (!name || name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) return false;
  const segs = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
  return segs.every((s) => s !== "" && s !== "." && s !== "..");
}

/**
 * Reads a ZIP held in memory: stored and deflated entries, CRC-32 checked. Refused, never guessed at: encrypted
 * entries, ZIP64 and multi-disk archives, other compression methods, names that are not UTF-8 or that could leave the
 * target folder, duplicate names, and anything above the limits — the declared sizes are checked before a byte is
 * inflated and inflating stops at the declared size, so a small file cannot unpack into a huge one.
 */
export function readZip(buf: Uint8Array, limits: ZipLimits): ZipEntry[] {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 22) throw new ZipError(BROKEN);
  let eocd = -1;
  for (let i = b.length - 22, stop = Math.max(0, b.length - 22 - 0xffff); i >= stop; i--) {
    if (b.readUInt32LE(i) === EOCD_SIG && i + 22 + b.readUInt16LE(i + 20) === b.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError(BROKEN);
  const disk = b.readUInt16LE(eocd + 4);
  const cdDisk = b.readUInt16LE(eocd + 6);
  const onDisk = b.readUInt16LE(eocd + 8);
  const count = b.readUInt16LE(eocd + 10);
  const cdSize = b.readUInt32LE(eocd + 12);
  const cdOffset = b.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) throw new ZipError("Không nhận tệp ZIP chia nhiều phần");
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError("Không nhận tệp ZIP64");
  if (count > limits.maxEntries) throw new ZipError("Tệp ZIP có quá nhiều mục");
  if (cdOffset + cdSize > eocd) throw new ZipError(BROKEN);

  const utf8 = new TextDecoder("utf-8", { fatal: true });
  const out: ZipEntry[] = [];
  const names = new Set<string>();
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || b.readUInt32LE(p) !== CD_SIG) throw new ZipError(BROKEN);
    const flags = b.readUInt16LE(p + 8);
    const method = b.readUInt16LE(p + 10);
    const crc = b.readUInt32LE(p + 16);
    const compSize = b.readUInt32LE(p + 20);
    const size = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const localOffset = b.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > eocd) throw new ZipError(BROKEN);
    if (flags & 0x1) throw new ZipError("Không nhận tệp ZIP có mật khẩu");
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipError("Không nhận tệp ZIP64");
    let name: string;
    try {
      name = utf8.decode(b.subarray(p + 46, p + 46 + nameLen));
    } catch {
      throw new ZipError("Tên tệp trong ZIP phải là UTF-8");
    }
    if (!safeName(name)) throw new ZipError("Tệp ZIP có đường dẫn không hợp lệ");
    if (names.has(name)) throw new ZipError("Tệp ZIP có hai mục trùng tên");
    names.add(name);
    p += 46 + nameLen + extraLen + commentLen;

    const dir = name.endsWith("/");
    if (size > limits.maxFileBytes) throw new ZipError("Tệp ZIP có mục quá lớn");
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipError("Tệp ZIP quá lớn khi giải nén");
    if (localOffset + 30 > cdOffset || b.readUInt32LE(localOffset) !== LOCAL_SIG) throw new ZipError(BROKEN);
    const start = localOffset + 30 + b.readUInt16LE(localOffset + 26) + b.readUInt16LE(localOffset + 28);
    if (start + compSize > cdOffset) throw new ZipError(BROKEN);
    const raw = b.subarray(start, start + compSize);
    let data: Buffer;
    if (dir) {
      if (size !== 0) throw new ZipError(BROKEN);
      data = Buffer.alloc(0);
    } else if (method === 0) {
      if (compSize !== size) throw new ZipError(BROKEN);
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        // One byte of headroom: output beyond the declared size makes inflate throw instead of being cut silently.
        data = inflateRawSync(raw, { maxOutputLength: size + 1 });
      } catch {
        throw new ZipError(BROKEN);
      }
      if (data.length !== size) throw new ZipError(BROKEN);
    } else throw new ZipError("Tệp ZIP dùng kiểu nén không hỗ trợ");
    if (!dir && crc32(data) !== crc) throw new ZipError(BROKEN);
    out.push({ name, dir, data });
  }
  return out;
}
