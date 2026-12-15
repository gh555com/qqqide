// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// zip-read.ts — 纯 JS 解包器（零外部二进制 / 零 PowerShell / 零三方依赖）
//
// 为什么只能是它（第一性原理，改这里先读）：
//   解包是「装组件」的第一步，而被装的东西正是 python / node / ripgrep 这类运行时
//   —— 也就是说，解包发生在「什么依赖都还没有」的时刻。
//   任何依赖外部程序的做法都会在那台机器上直接失效：
//     · PowerShell Expand-Archive —— PS 3.0 起才有；PS 2.0（Win7 出厂）没有
//     · Add-Type System.IO.Compression —— 要 .NET 4.5
//     · tar / unzip —— Win7 无 tar，Windows 无 unzip
//     · 自带 7za.exe —— 多一份对外二进制（发布/杀软/签名都要背）
//   全平台、任何一台机器、任何一次首启都必然存在的能力只有一个：壳层自带的 Node zlib。
//   所以解包走这里。禁第二套（component-checker / task-ops / 未来任何解包点都调用本模块）。
//
// 支持：store(0) / deflate(8) · 目录项 · unix 权限位 · CRC32 校验 · 防路径穿越
// 拒绝：zip64（4GB+ / 6.5 万+ 条目）· 加密 · 分卷 —— 遇到即如实报错，禁静默半解
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
/** EOCD 最大长度 = 22 字节固定头 + 65535 字节目录注释 */
const EOCD_MAX = 22 + 0xffff;

export interface ZipEntry {
  name: string;          // 原始条目名（正斜杠）
  method: number;        // 0=store 8=deflate
  compSize: number;
  uncompSize: number;
  crc32: number;
  localOffset: number;
  unixMode: number;      // 0 = 未知（Windows 打的包）
  isDir: boolean;
}

export interface ZipExtractResult {
  ok: boolean;
  files: number;
  bytes: number;
  dirs: number;
  skipped: number;
  error?: string;
  /** 解出来的相对路径（最多前 20 条，给人看） */
  sample?: string[];
}

// ── CRC32（解包必须验：半截下载 + 静默半解 = 装出个残废组件还骗过尺寸断言）──
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) { c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); }
    t[n] = c;
  }
  return t;
})();

export function crc32(buf: Buffer): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) { c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); }
  return (c ^ -1) >>> 0;
}

function _readAt(fd: number, len: number, pos: number): Buffer {
  const b = Buffer.allocUnsafe(len);
  const n = fs.readSync(fd, b, 0, len, pos);
  return n === len ? b : b.subarray(0, n);
}

/** 条目名 → 安全相对路径（正斜杠）。任何越界/绝对路径/盘符 → null（拒写）。 */
export function safeRelPath(name: string): string | null {
  const n = String(name || '').replace(/\\/g, '/');
  if (!n) { return null; }
  if (n.startsWith('/') || /^[A-Za-z]:/.test(n)) { return null; }
  const out: string[] = [];
  const parts = n.split('/');
  for (const p of parts) {
    if (!p || p === '.') { continue; }
    if (p === '..') { return null; }
    out.push(p);
  }
  if (!out.length) { return null; }
  return out.join('/');
}

/** 读中央目录（不解压）。抛错 = 包不完整/不支持。 */
export function readZipEntries(zipPath: string): ZipEntry[] {
  const st = fs.statSync(zipPath);
  if (!st.isFile() || st.size < 22) { throw new Error('not a zip: too small (' + st.size + ' bytes)'); }
  const fd = fs.openSync(zipPath, 'r');
  try {
    // ① 尾部找 EOCD（从后往前扫，命中后仍要继续往前找更早的同名签名吗？不必——
    //    EOCD 里带注释长度，只要「注释长度 == 文件剩余长度」就是唯一合法那个）
    const tailLen = Math.min(st.size, EOCD_MAX + 22);
    const tail = _readAt(fd, tailLen, st.size - tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== EOCD_SIG) { continue; }
      const clen = tail.readUInt16LE(i + 20);
      if (i + 22 + clen === tail.length) { eocd = i; break; }
    }
    if (eocd < 0) { throw new Error('not a zip: end-of-central-directory not found'); }

    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOff = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
      throw new Error('zip64 archive not supported (extract it with an external tool)');
    }
    if (!cdSize) { return []; }

    const cd = _readAt(fd, cdSize, cdOff);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (p + 46 > cd.length) { throw new Error('central directory truncated at entry ' + i); }
      if (cd.readUInt32LE(p) !== CEN_SIG) { throw new Error('central directory corrupt at entry ' + i); }
      const madeBy = cd.readUInt16LE(p + 4);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compSize = cd.readUInt32LE(p + 20);
      const uncompSize = cd.readUInt32LE(p + 24);
      const nlen = cd.readUInt16LE(p + 28);
      const elen = cd.readUInt16LE(p + 30);
      const clen = cd.readUInt16LE(p + 32);
      const extAttr = cd.readUInt32LE(p + 38);
      const localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nlen);
      p += 46 + nlen + elen + clen;

      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error('zip64 entry not supported: ' + name);
      }
      // external attrs 高 16 位 = unix mode（只对「made by」含 unix 的包有意义）
      const host = (madeBy >> 8) & 0xff;
      const unixMode = (host === 3 || host === 19) ? ((extAttr >>> 16) & 0xffff) : 0;
      entries.push({
        name,
        method,
        compSize,
        uncompSize,
        crc32: crc,
        localOffset,
        unixMode,
        isDir: /\/$/.test(name),
      });
    }
    return entries;
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

/** 解一个条目 → Buffer（自带 CRC 校验） */
function _readEntryData(fd: number, e: ZipEntry): Buffer {
  const lh = _readAt(fd, 30, e.localOffset);
  if (lh.length < 30 || lh.readUInt32LE(0) !== LOC_SIG) {
    throw new Error('local header corrupt: ' + e.name);
  }
  const nlen = lh.readUInt16LE(26);
  const elen = lh.readUInt16LE(28);
  const dataOff = e.localOffset + 30 + nlen + elen;
  const raw = e.compSize > 0 ? _readAt(fd, e.compSize, dataOff) : Buffer.alloc(0);
  if (raw.length !== e.compSize) { throw new Error('truncated data: ' + e.name); }

  let out: Buffer;
  if (e.method === 0) {
    out = raw;
  } else if (e.method === 8) {
    out = zlib.inflateRawSync(raw);
  } else {
    throw new Error('unsupported compression method ' + e.method + ': ' + e.name);
  }
  if (out.length !== e.uncompSize) {
    throw new Error('size mismatch: ' + e.name + ' (got ' + out.length + ', want ' + e.uncompSize + ')');
  }
  if (crc32(out) !== e.crc32) {
    throw new Error('crc32 mismatch: ' + e.name + ' (archive is damaged)');
  }
  return out;
}

export interface ZipExtractOpts {
  /** 每个条目落盘后回调（用于进度/日志；抛错即中止） */
  onEntry?: (rel: string, index: number, total: number) => void;
  /** 选择性解包：返回 false 的条目跳过（不计入 files；用于「只补缺失的 dll」这类场景） */
  only?: (rel: string) => boolean;
}

/**
 * 解到目录（同步；调用方负责放后台线程/就绪信号后跑）。
 * 失败即抛错 —— 由调用方决定「回滚旧树」等策略，本模块不静默吞。
 */
export function extractZipToDir(zipPath: string, destDir: string, opts?: ZipExtractOpts): ZipExtractResult {
  const entries = readZipEntries(zipPath);
  const absDest = path.resolve(destDir);
  fs.mkdirSync(absDest, { recursive: true });

  let files = 0;
  let bytes = 0;
  let dirs = 0;
  let skipped = 0;
  const sample: string[] = [];
  const fd = fs.openSync(zipPath, 'r');
  try {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const rel = safeRelPath(e.name);
      if (!rel) {
        throw new Error('unsafe entry path rejected: ' + e.name);
      }
      const abs = path.resolve(absDest, rel);
      // 双保险：解析后仍必须落在 dest 内（防 '..' 变体 / 大小写 / UNC 花样）
      if (abs !== absDest && !abs.startsWith(absDest + path.sep)) {
        throw new Error('entry escapes destination: ' + e.name);
      }

      if (!e.isDir && opts && opts.only && !opts.only(rel)) {
        skipped++;
        continue;
      }

      if (e.isDir) {
        fs.mkdirSync(abs, { recursive: true });
        dirs++;
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const data = _readEntryData(fd, e);
        // 原子写：先写 .tmp 再 rename（半截文件在断电/并发下不会冒充完整文件）
        const tmp = abs + '.tmp-extract';
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, abs);
        if (e.unixMode && (e.unixMode & 0o111)) {
          try { fs.chmodSync(abs, 0o755); } catch { /* Windows 无 POSIX 权限位 */ }
        }
        files++;
        bytes += data.length;
        if (sample.length < 20) { sample.push(rel); }
      }
      if (opts && opts.onEntry) { opts.onEntry(rel, i + 1, entries.length); }
    }
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  return { ok: true, files, bytes, dirs, skipped, sample };
}
