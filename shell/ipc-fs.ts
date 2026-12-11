// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ipc-fs.ts — 文件系统 IPC handlers
// ============================================================================

import { ipcMain, app, shell as electronShell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { _sn } from './ipc-state';
import { _tlBlobPath, _gunzipSync, _tlScheduleCapture } from './timeline-store';
import { decodeFile, encodeFile, registerFileEncodingIpc } from './file-encoding';
import { CacheStore } from './cache-store';
import { getOsBaseDir } from './portable-paths';

const READ_FILE_MAX = 50 * 1024 * 1024; // 50MB guard

// ★ 图标缓存（老 q3 getIconCache/setIconCache 语义：磁盘 icon_{hash}.png + mtime 校验，失败不缓存）
const _iconMemo = new Map<string, string>();
const _iconInflight = new Map<string, Promise<any>>();

// ★ agent 日志轮转：_qqq/new_log/agent-*.log 只保留 30 天（每日最多清一次）
let _agentLogRotateDay = '';

// ★ new_log JSONL 大小轮转：_qqq/new_log/*.jsonl 单文件 ≤2MB，超限滚为 .1（覆盖旧），总量 ≤4MB
async function _rotateJsonlBySize(p: string): Promise<void> {
    const dir = path.dirname(p);
    // ★ 路径判定必须双分隔符归一：渲染层传正斜杠路径（path.join 产出反斜杠）→ 旧 endsWith 恒 false（轮转静默死档数月）
    if (!p.endsWith('.jsonl') || !dir.split(path.sep).join('/').endsWith('/_qqq/new_log')) return;
    try {
        const st = await fs.promises.stat(p);
        if (st.size < 2 * 1024 * 1024) return;
        const bak = p + '.1';
        try { await fs.promises.unlink(bak); } catch { /* 无旧备份 */ }
        await fs.promises.rename(p, bak);
    } catch (e: any) {
        if (e && e.code !== 'ENOENT') { /* 忽略 */ }
    }
}
async function _rotateAgentLogs(p: string): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    if (_agentLogRotateDay === today) return;
    const dir = path.dirname(p);
    if (!path.basename(p).startsWith('agent-') || !dir.split(path.sep).join('/').endsWith('/_qqq/new_log')) return;
    _agentLogRotateDay = today;
    try {
        const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
        const names = await fs.promises.readdir(dir);
        for (const n of names) {
            if (!n.startsWith('agent-') || !n.endsWith('.log')) continue;
            try {
                const st = await fs.promises.stat(path.join(dir, n));
                if (st.mtimeMs < cutoff) await fs.promises.unlink(path.join(dir, n));
            } catch { /* 单文件失败不影响 */ }
        }
    } catch { /* 目录不存在/不可读 → 跳过 */ }
}

/** ★ 原子写入：tmp + rename，与 qgf.ts atomicWrite 同模式。
 *  进程崩溃 mid-write 时只有 tmp 损坏，目标文件始终完好。 */
async function _atomicWrite(absPath: string, data: Buffer): Promise<void> {
    const dir = path.dirname(absPath);
    try { await fs.promises.mkdir(dir, { recursive: true }); } catch { /* ignore — dir may already exist (e.g. drive root D:\) */ }
    const tmp = absPath + '.tmp.' + process.pid + '.' + Math.random().toString(36).slice(2, 8);
    await fs.promises.writeFile(tmp, data as any);
    try {
        await fs.promises.rename(tmp, absPath);
    } catch (e: any) {
        if (e && (e.code === 'EEXIST' || e.code === 'EPERM' || e.code === 'EACCES')) {
            // Windows 文件锁/防病毒 → 降级为 copy+unlink，绝不先删后改
            try {
                const data = await fs.promises.readFile(tmp);
                await fs.promises.writeFile(absPath, data as any);
                try { await fs.promises.unlink(tmp); } catch { /* ignore */ }
            } catch (e2) {
                try { await fs.promises.unlink(tmp); } catch { /* ignore */ }
                throw e2;
            }
        } else {
            try { await fs.promises.unlink(tmp); } catch { /* ignore */ }
            throw e;
        }
    }
}

// ============================================================================
// ★ 指纹去重（2026-08-24 移植 q3 h.js）— 采样 MD5 + 同目录去重
//   指纹 = size(8B) + 头128B + 中128B + 尾128B 的 MD5；空文件指纹 = path+mtime
//   （杜绝空文件互相去重）；缓存 mtime+size 校验（次秒级时间戳防 FS 精度抖动）。
//   语义对齐 q3: 去重仅限同目录（禁跨文件夹引用）；目标已存在同内容 → 跳过复制；
//   复制后同目录扫描命中 → 删新副本复用既有文件。
// ============================================================================
const _fingerprintCache = new Map<string, { mtime: number; size: number; fp: string }>();
const FINGERPRINT_HEAD = 128;
const FINGERPRINT_MID = 128;
const FINGERPRINT_TAIL = 128;

function _cacheKeyForPath(p: string): string {
    return process.platform === 'win32' ? p.toLowerCase() : p;
}

// ============================================================================
// ★ 文本编码机器（2026-09-05 GBK 乱码根治 · 最终闭环）：
//   唯一真理源 = shell/file-encoding.ts（读解码/写编码/固定/另存/新鲜度全在本模块），
//   本文件内不再有任何内联编码逻辑——一切文本读写给 file-encoding.ts（详 do/消除乱码）。
// ============================================================================

function computeFingerprint(filePath: string): string | null {
    try {
        const st = fs.statSync(filePath);
        if (!st.isFile()) return null;
        const size = st.size;
        const mtime = Math.floor(st.mtimeMs);
        const key = _cacheKeyForPath(filePath);
        const cached = _fingerprintCache.get(key);
        if (cached && cached.mtime === mtime && cached.size === size) return cached.fp;
        let fp: string;
        if (size === 0) {
            fp = crypto.createHash('md5').update('empty:0:' + key + ':' + mtime).digest('hex');
        } else {
            const chunks: Buffer[] = [];
            const sizeBuf = Buffer.alloc(8);
            sizeBuf.writeBigUInt64LE(BigInt(size));
            chunks.push(sizeBuf);
            const fd = fs.openSync(filePath, 'r');
            try {
                if (size <= FINGERPRINT_HEAD) {
                    const buf = Buffer.alloc(size);
                    fs.readSync(fd, buf, 0, size, 0);
                    chunks.push(buf);
                } else if (size <= FINGERPRINT_HEAD + FINGERPRINT_TAIL) {
                    const head = Buffer.alloc(FINGERPRINT_HEAD);
                    fs.readSync(fd, head, 0, FINGERPRINT_HEAD, 0);
                    chunks.push(head);
                    const tailSize = Math.min(FINGERPRINT_TAIL, size - FINGERPRINT_HEAD);
                    const tail = Buffer.alloc(tailSize);
                    fs.readSync(fd, tail, 0, tailSize, size - tailSize);
                    chunks.push(tail);
                } else {
                    const head = Buffer.alloc(FINGERPRINT_HEAD);
                    fs.readSync(fd, head, 0, FINGERPRINT_HEAD, 0);
                    chunks.push(head);
                    const midPos = Math.floor(size / 2) - Math.floor(FINGERPRINT_MID / 2);
                    const mid = Buffer.alloc(FINGERPRINT_MID);
                    fs.readSync(fd, mid, 0, FINGERPRINT_MID, midPos);
                    chunks.push(mid);
                    const tail = Buffer.alloc(FINGERPRINT_TAIL);
                    fs.readSync(fd, tail, 0, FINGERPRINT_TAIL, size - FINGERPRINT_TAIL);
                    chunks.push(tail);
                }
            } finally {
                fs.closeSync(fd);
            }
            fp = crypto.createHash('md5').update(Buffer.concat(chunks)).digest('hex');
        }
        _fingerprintCache.set(key, { mtime, size, fp });
        if (_fingerprintCache.size > 2000) _fingerprintCache.clear();
        return fp;
    } catch {
        return null;
    }
}

function prefillFingerprint(filePath: string, fingerprint: string): void {
    try {
        const st = fs.statSync(filePath);
        const key = _cacheKeyForPath(filePath);
        _fingerprintCache.set(key, { mtime: st.mtimeMs, size: st.size, fp: fingerprint });
    } catch { /* ignore */ }
}

// ★ 同目录指纹去重（q3 _tryLocalDeduplicate）— 仅限同文件夹，禁跨文件夹引用；
//   命中 → 删新副本返回既有文件路径；.part/.ytdl/.tmp 不参与扫描（下载中文件）
function _tryLocalDeduplicate(filePath: string): string {
    if (!filePath || !fs.existsSync(filePath)) return filePath;
    try {
        const currentFp = computeFingerprint(filePath);
        if (!currentFp) return filePath;
        const dir = path.dirname(filePath);
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const normSelf = _cacheKeyForPath(filePath);
        for (const entry of entries) {
            if (!entry.isFile()) continue;
            const f = entry.name;
            if (f.endsWith('.part') || f.endsWith('.ytdl') || f.endsWith('.tmp')) continue;
            const full = path.join(dir, f);
            if (_cacheKeyForPath(full) === normSelf) continue;
            const otherFp = computeFingerprint(full);
            if (otherFp === currentFp) {
                try {
                    fs.unlinkSync(filePath);
                    return full;
                } catch { /* 删除失败（占用/权限）→ 保留新副本 */ }
            }
        }
    } catch { /* ignore */ }
    return filePath;
}

// ★ 元数据保真唯一机（复制引擎共用）
//   为什么需要：复制出的文件由 createWriteStream 建成「0o666 & ~umask」= 0644 + 当前时间，
//   POSIX 上脚本/CI hook/`.app` 里的 Mach-O 因此失去执行位（复制完了但用不了），
//   而 mtime 变化会让 make/ninja 把整棵树当新文件全量重建。
//   mode 只在 POSIX 回写：Windows 的 chmod 仅映射只读位，把源文件的只读属性带过去只会让
//   后续覆盖/删除多一层麻烦（真正的只读处置在 fs:remove 的重试链里）。
//   mtime/atime 两平台都回写（libuv 在 Windows 上走 SetFileTime）。失败一律不算复制失败。
const _POSIX_FS = process.platform !== 'win32';
async function _preserveMeta(out: string, st: any): Promise<void> {
    if (_POSIX_FS && st && typeof st.mode === 'number') {
        try { await fs.promises.chmod(out, st.mode & 0o777); } catch { /* silent-ok: 权限位回写失败不影响文件内容（FAT/exFAT/网络盘本就不支持） */ }
    }
    if (st && st.atime && st.mtime) {
        try { await fs.promises.utimes(out, st.atime, st.mtime); } catch { /* silent-ok: 时间戳回写失败不影响内容（部分网络盘不支持） */ }
    }
}

// ★ 唯一路径（q3 getUniquePath 同款命名：name_1.ext —— 2026-09-03 从 " (1)" 对齐回 q3/用户预期）— 防覆盖
function getUniquePath(baseDir: string, originalName: string): string {
    const ext = path.extname(originalName);
    let nameWithoutExt = path.basename(originalName, ext);
    // 隐藏文件（.gitignore 等）特殊处理：extname 返回全名时视为无扩展名
    if (!nameWithoutExt && ext.startsWith('.')) {
        nameWithoutExt = ext;
    }
    let targetPath = path.join(baseDir, originalName);
    let counter = 1;
    while (fs.existsSync(targetPath)) {
        targetPath = path.join(baseDir, nameWithoutExt + '_' + counter + ext);
        counter++;
    }
    return targetPath;
}

// ============================================================================
// ★ ioast 任务级进度聚合 + 取消（2026-08-24）—
//   多路并发复制共享同一 streamId → 主进程按 streamId 聚合 total/copied，
//   渲染层收统一进度（不感知并发路数）；cancelCopy 置取消标志，
//   各复制路径检查后中止并清理半成品（目标必为本次新建，删除安全）。
// ============================================================================
const _copyAgg = new Map<string, { total: number; copied: number }>();
const _copyCancels = new Set<string>();
const _aggLastReport = new Map<string, number>();

function _aggAdd(streamId: string, total: number): void {
    if (!streamId || total <= 0) return;
    let agg = _copyAgg.get(streamId);
    if (!agg) { agg = { total: 0, copied: 0 }; _copyAgg.set(streamId, agg); }
    agg.total += total;
}

function _aggReport(e: any, streamId: string | undefined, force = false): void {
    if (!streamId) return;
    const agg = streamId ? _copyAgg.get(streamId) : undefined;
    if (!agg || agg.total <= 0) return;
    const now = Date.now();
    const last = _aggLastReport.get(streamId) || 0;
    if (!force && now - last < 100) return; // 100ms 节流（进度条 10Hz 足够）
    _aggLastReport.set(streamId, now);
    try { e.sender.send('qqqide:fs:copy-progress', { streamId, copied: agg.copied, total: agg.total }); } catch { /* ignore */ }
}

function _aggCleanup(streamId: string): void {
    if (!streamId) return;
    _copyAgg.delete(streamId);
    _copyCancels.delete(streamId);
    _aggLastReport.delete(streamId);
}

function _copyCancelled(streamId: string | undefined): boolean {
    return !!streamId && _copyCancels.has(streamId);
}

function _cancelErr(streamId: string | undefined): Error {
    return new Error('copy cancelled (stream ' + streamId + ')');
}

// ★ 目录联接 / 符号链接的处置结果（按 streamId 暂存，渲染层在复制收尾时取一次）
//   为什么不塞进返回值：copyFile 的返回契约是「最终落盘路径 string」，多路并发 + 既有消费方全靠它；
//   链接统计走旁路查询 —— 成功与失败两条路径都拿得到（失败时也要告诉用户「链接保留了几个」）。
interface CopyLinkInfo { rel: string; kind: 'dir' | 'file'; target: string; how: 'link' | 'junction' | 'materialized'; }
const _copyLinks = new Map<string, { links: number; followed: number; sample: CopyLinkInfo[] }>();
const _COPY_LINKS_MAX = 32;

function _stashLinks(streamId: string | undefined, list: CopyLinkInfo[]): void {
    if (!streamId || !list.length) return;
    let links = 0, followed = 0;
    for (const l of list) { if (l.how === 'materialized') followed++; else links++; }
    _copyLinks.set(streamId, { links: links, followed: followed, sample: list.slice(0, 5) });
    // 无主记录上限：调用方从不收尾也不会无限堆积
    if (_copyLinks.size > _COPY_LINKS_MAX) {
        const oldest = _copyLinks.keys().next();
        if (!oldest.done) _copyLinks.delete(oldest.value);
    }
}

// ============================================================================
// ★ 复制事务层（2026-08-24 移植 q3 TransactionManager）—
//   事务 id = streamId（渲染层任务即事务）。记录落盘 OS 级 copy-tx.json
//   （squads.json 同目录模式）→ 进程崩溃后下次启动 recover 精确清理半成品。
//   语义对齐 q3: ① tempFiles 预注册（取消/恢复可删未落地文件）
//   ② landedFiles 只记新文件（去重命中复用旧文件不记，绝不误删）
//   ③ 恢复 = tempFiles − landedFiles 精确差集（无时间猜测，安全方向）
//   ④ 200/100 截断（closed/过期优先，旧者先删）
//   取消清理不再整树 rm 目标目录（曾误删已落地文件）→ 按事务差集精确删。
// ============================================================================
interface CopyTx {
    id: string;
    targetDir: string;      // 粘贴目标目录
    tempFiles: string[];    // 本次任务创建的 dest（未落地/半成品，恢复时删）
    landedFiles: string[];  // 已成功落地的最终路径（恢复时保护）
    dirs: string[];         // 本次新建目录（恢复时仅删空目录）
    status: 'pending' | 'done' | 'cancelled';
    createdAt: number;
    lastActiveAt: number;
    ownerPid?: number;      // ★ 所属实例进程 pid (2026-08-29 多实例修复: 恢复前存活检查, 防误删他实例进行中复制)
}

function _txStorePath(): string {
    // %LOCALAPPDATA%/qqqide/ —— squads.json 同目录（USERPROFILE 推导，零 env 依赖）
    // QQQIDE_COPY_TX 环境变量可覆盖（测试隔离用）
    try {
        const override = process.env.QQQIDE_COPY_TX;
        if (override) return override;
        const base = getOsBaseDir();
        return base ? path.join(base, 'qqqide', 'copy-tx.json') : '';
    } catch { return ''; }
}

const _txStore = new Map<string, CopyTx>();
let _txPersistTimer: any = null;
// ★ 本实例显式终结/回滚的事务 id（合并时跳过——防「删除后写前合并把旧快照读回 → 记录复活」）
const _txRemoved = new Set<string>();

function _txLoadFromDisk(): void {
    const p = _txStorePath();
    if (!p || !fs.existsSync(p)) return;
    try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (raw && Array.isArray(raw.transactions)) {
            for (const t of raw.transactions) {
                if (!t || typeof t.id !== 'string' || !t.id) continue;
                if (_txRemoved.has(t.id)) continue; // 本实例已删除 → 绝不复活
                if (_txStore.has(t.id)) continue; // 内存新态优先（LWW：磁盘只补缺不覆盖）
                _txStore.set(t.id, {
                    id: t.id,
                    targetDir: typeof t.targetDir === 'string' ? t.targetDir : '',
                    tempFiles: Array.isArray(t.tempFiles) ? t.tempFiles : [],
                    landedFiles: Array.isArray(t.landedFiles) ? t.landedFiles : [],
                    dirs: Array.isArray(t.dirs) ? t.dirs : [],
                    status: t.status === 'pending' ? 'pending' : (t.status === 'done' ? 'done' : 'cancelled'),
                    createdAt: typeof t.createdAt === 'number' ? t.createdAt : Date.now(),
                    lastActiveAt: typeof t.lastActiveAt === 'number' ? t.lastActiveAt : Date.now(),
                    ownerPid: typeof t.ownerPid === 'number' ? t.ownerPid : undefined
                });
            }
        }
    } catch { /* 损坏 → 忽略（下一轮原子写重建干净状态） */ }
}

// ★ 200/100 截断（q3 权重语义）：closed（done/cancelled）+2、>60 天 +1，权重高者先删，平局旧者先删
function _txTruncate(list: CopyTx[]): CopyTx[] {
    if (list.length <= 200) return list;
    const SIXTY_DAYS = 5184000000;
    const now = Date.now();
    const getWeight = (t: CopyTx) => {
        let w = 0;
        if (t.status === 'done' || t.status === 'cancelled') w += 2;
        if (now - t.createdAt > SIXTY_DAYS) w += 1;
        return w;
    };
    const sorted = [...list].sort((a, b) => {
        const wA = getWeight(a), wB = getWeight(b);
        if (wA !== wB) return wB - wA;
        return a.createdAt - b.createdAt;
    });
    const del = new Set(sorted.slice(0, 100).map(t => t.id));
    return list.filter(t => !del.has(t.id));
}

function _txPersistNow(): void {
    const p = _txStorePath();
    if (!p) return;
    try {
        // ★ 写前磁盘合并（dev+绿色包同跑互不覆盖）：磁盘条目不在内存 → 补入
        _txLoadFromDisk();
        const list = _txTruncate([..._txStore.values()]);
        _txPersistTimer = null;
        _atomicWrite(p, Buffer.from(JSON.stringify({ transactions: list }), 'utf8')).catch(() => { /* 写失败不阻塞复制 */ });
    } catch { /* ignore */ }
}

function _txPersist(): void {
    if (_txPersistTimer) return;
    _txPersistTimer = setTimeout(_txPersistNow, 300); // 300ms 防抖（崩溃窗口内缺失条目=残留半成品不删，安全方向）
}

// 惰性创建事务（streamId 首次出现时；targetDir = 粘贴目标）
function _txEnsure(streamId: string | undefined, targetDir: string): void {
    if (!streamId) return;
    if (_txStore.has(streamId)) return;
    const now = Date.now();
    _txStore.set(streamId, {
        id: streamId,
        targetDir: targetDir || '',
        tempFiles: [],
        landedFiles: [],
        dirs: [],
        status: 'pending',
        createdAt: now,
        lastActiveAt: now,
        ownerPid: process.pid  // ★ 归属实例 pid — 他实例启动恢复据此判断是否存活, 存活则绝不动
    });
    _txPersistNow(); // 创建即时落盘（崩溃时事务必须可见）
}

// 注册半成品（dest 确定新建后、写流前调用；幂等）
function _txRegister(streamId: string | undefined, filePath: string): void {
    if (!streamId || !filePath) return;
    const tx = _txStore.get(streamId);
    if (!tx) return;
    const n = path.normalize(filePath);
    if (!tx.tempFiles.includes(n)) tx.tempFiles.push(n);
    tx.lastActiveAt = Date.now();
    _txPersist();
}

// 注册新建目录（目录复制；恢复时仅删空目录）
function _txRegisterDir(streamId: string | undefined, dirPath: string): void {
    if (!streamId || !dirPath) return;
    const tx = _txStore.get(streamId);
    if (!tx) return;
    const n = path.normalize(dirPath);
    if (!tx.dirs.includes(n)) tx.dirs.push(n);
    tx.lastActiveAt = Date.now();
    _txPersist();
}

// 落地：从 tempFiles 移除 dest，landedFiles 追加最终路径（仅新文件；去重命中复用旧文件不记）
function _txMarkLanded(streamId: string | undefined, dest: string, finalPath: string): void {
    if (!streamId) return;
    const tx = _txStore.get(streamId);
    if (!tx) return;
    const d = path.normalize(dest);
    tx.tempFiles = tx.tempFiles.filter(f => f !== d);
    const f = path.normalize(finalPath);
    if (f === d || fs.existsSync(f)) {
        if (!tx.landedFiles.includes(f)) tx.landedFiles.push(f);
    }
    tx.lastActiveAt = Date.now();
    _txPersist();
}

// 半成品已删 → 从 tempFiles 移除（取消 unlink 后调用，防恢复时再删一次）
function _txUnregister(streamId: string | undefined, filePath: string): void {
    if (!streamId || !filePath) return;
    const tx = _txStore.get(streamId);
    if (!tx) return;
    const n = path.normalize(filePath);
    tx.tempFiles = tx.tempFiles.filter(f => f !== n);
    _txPersist();
}

// ★ 事务级回滚（替代整树 rm）：tempFiles − landedFiles 精确删 + 空目录清理（从深到浅）
function _txRollback(streamId: string | undefined): void {
    if (!streamId) return;
    const tx = _txStore.get(streamId);
    if (!tx) return;
    try {
        const landed = new Set(tx.landedFiles.map(f => _cacheKeyForPath(f)));
        for (const f of tx.tempFiles) {
            if (landed.has(_cacheKeyForPath(f))) continue;
            try {
                const st = fs.statSync(f);
                if (st.isDirectory()) fs.rmSync(f, { recursive: true, force: true });
                else fs.unlinkSync(f);
            } catch { /* 已删/占用/权限 → 跳过 */ }
        }
        // 空目录清理：叶子优先（dirs 按创建序，倒序遍历即深处优先）
        const dirs = [...tx.dirs];
        for (let i = dirs.length - 1; i >= 0; i--) {
            try {
                const st = fs.statSync(dirs[i]);
                if (st.isDirectory() && fs.readdirSync(dirs[i]).length === 0) {
                    fs.rmdirSync(dirs[i]);
                }
            } catch { /* ignore */ }
        }
        // 目标目录本身若为空且为本次新建的顶层目录 → 也删（仅当任务只复制了目录且全部回滚）
        try {
            const td = tx.targetDir;
            if (td && fs.existsSync(td)) {
                const st = fs.statSync(td);
                if (st.isDirectory() && fs.readdirSync(td).length === 0 && tx.dirs.includes(path.normalize(td))) {
                    fs.rmdirSync(td);
                }
            }
        } catch { /* ignore */ }
    } catch { /* ignore */ }
}

// 事务终结（渲染层任务收尾调用）：删除记录（removed 标记防合并复活）
function _txEnd(streamId: string): void {
    if (!streamId) return;
    _txStore.delete(streamId);
    _txRemoved.add(streamId);
    _txPersistNow();
}

// ★ 进程存活探测（仅探测不杀）: true=存活 / false=已死 / null=无记录不可判定
function _pidAlive(pid: number | undefined): boolean | null {
    if (typeof pid !== 'number' || !isFinite(pid) || pid <= 0) return null;
    try { process.kill(pid, 0); return true; }
    catch (e: any) { return (e && e.code === 'ESRCH') ? false : true; } // EPERM=存在; 其他异常按存活处理(安全方向)
}

// ★ 崩溃恢复（registerFsIpc 启动时异步执行）：pending 事务 → 差集精确清理 → 删记录
//   ★ 2026-08-29 多实例修复: 恢复判定 = ownerPid 存活检查（主）+ lastActiveAt 新鲜度（辅）。
//     实例 B 启动瞬间实例 A 正在复制大文件 → A 的 pending 事务 ownerPid 存活 → 跳过，绝不误删
//     他实例半成品（旧实现无归属校验，无条件全清 → A 复制必断）。安全方向: 不确定 → 不删
//     （残留半成品无害；删错他实例进行中文件 = 复制中断）。
//     活事务 lastActiveAt 距现在理论上无硬上界（单文件大复制期间不更新），
//     但 pid 存活 + 超 6h 无任何活动 → pid 必已被系统复用（原进程早死）→ 可清；
//     无 pid 记录（旧版遗留）→ 仅新鲜度判定，阈值放宽到 24h 防误伤旧版实例长复制。
const _TX_STALE_OWNED_MS = 6 * 3600 * 1000;    // pid 存活但超 6h 无活动 → pid 复用, 可清
const _TX_STALE_UNOWNED_MS = 24 * 3600 * 1000; // 无 pid 记录 (旧版) → 仅按新鲜度, 保守
async function _txRecover(): Promise<void> {
    try {
        _txLoadFromDisk();
        if (_txStore.size === 0) return;
        const pending = [..._txStore.values()].filter(t => t.status === 'pending');
        if (pending.length === 0) { _txStore.clear(); return; }
        let cleaned = 0, skipped = 0;
        const now = Date.now();
        for (const tx of pending) {
            let shouldClean: boolean;
            if (tx.ownerPid === process.pid) {
                shouldClean = false; // 自己的事务（启动时理论上不存在，防御）
            } else {
                const alive = _pidAlive(tx.ownerPid);
                if (alive === false) shouldClean = true;                                      // 主人已死 → 必清
                else if (alive === true) shouldClean = now - tx.lastActiveAt > _TX_STALE_OWNED_MS;   // 活进程但超 6h 无活动 → pid 复用
                else shouldClean = now - tx.lastActiveAt > _TX_STALE_UNOWNED_MS;               // 无 pid 记录 → 仅新鲜度
            }
            if (!shouldClean) { skipped++; continue; } // 他实例进行中/近期崩溃 → 保留, 由所属实例下次启动清理
            try {
                _txRollback(tx.id);
                cleaned += tx.tempFiles.length;
            } catch { /* 单事务失败不阻断 */ }
            _txStore.delete(tx.id);
            _txRemoved.add(tx.id);
        }
        _txPersistNow();
        if (cleaned > 0 || skipped > 0) {
            console.log('[copy-tx] recover: cleaned ' + cleaned + ' leftover item(s) from crashed tx, skipped ' + skipped + ' live/pending tx');
        }
    } catch { /* ignore */ }
}

export function registerFsIpc(cacheStore?: CacheStore): void {
    // ★ 编码机器 IPC（encoding 查询 / setFileEncoding 固定），详 do/消除乱码
    registerFileEncodingIpc();

    ipcMain.handle('qqqide:fs:exists', async (_e, p: string) => fs.existsSync(p));

    ipcMain.handle('qqqide:fs:read', async (_e, p: string) => {
        try {
            // ★ 编码机器统一解码（file-encoding.ts，详 do/消除乱码）
            return (await decodeFile(p)).text;
        } catch (e: any) {
            if (e.code === 'ENOENT') return null;
            throw e;
        }
    });

    ipcMain.handle('qqqide:fs:readBase64', async (_e, p: string) => {
        try { const buf = await fs.promises.readFile(p); return buf.toString('base64'); } catch (e: any) {
            if (e.code === 'ENOENT') return null;
            throw e;
        }
    });

    // ★ 原子写入：tmp + rename，防进程崩溃导致文件半写损坏
    //    与 qgf.ts atomicWrite 同模式，保证真理源文件（如 f{n}.json）永不损坏
    ipcMain.handle('qqqide:fs:writeBase64', async (_e, p: string, base64: string) => {
        try { await fs.promises.mkdir(path.dirname(p), { recursive: true }); } catch { /* ignore */ }
        const buf = Buffer.from(base64 || '', 'base64');
        await _atomicWrite(p, buf);
        return true;
    });

    ipcMain.handle('qqqide:fs:write', async (_e, p: string, content: any, enc?: string | null) => {
        try { await fs.promises.mkdir(path.dirname(p), { recursive: true }); } catch { /* ignore */ }
        if (Buffer.isBuffer(content)) {
            await _atomicWrite(p, content);
        } else {
            // ★ 编码机器统一编码（原编码回写/另存转换，file-encoding.ts）
            //   第三参 enc：undefined=自动（固定优先/fresh 复用/外部已变重测）；字符串=另存为该编码（清固定）
            await encodeFile(p, String(content), (enc as any) || undefined);
            // ★ 时间线兜底捕获：此写的调用方若随后显式 record（带溯源）→ 自动认领作废；
            //   无人认领的写（配置/种子/脚本…）才入库——写入口是唯一必经之路，新写入路径天然覆盖
            _tlScheduleCapture(p, content);
        }
        return true;
    });

    ipcMain.handle('qqqide:fs:append', async (_e, p: string, content: string) => {
        try { await fs.promises.mkdir(path.dirname(p), { recursive: true }); } catch { /* ignore */ }
        // new_log JSONL 大小轮转：超 2MB 先滚 .1 再写（总量 ≤4MB）
        await _rotateJsonlBySize(p);
        await fs.promises.appendFile(p, content, 'utf8');
        // agent-*.log 顺带轮转（30 天保留，每日一次，零开销）
        _rotateAgentLogs(p).catch(function () { /* ignore */ });
        return true;
    });

    // ★ 文件域错误必须带码上屏（IPC 跨进程仅保 message —— 自定义属性可能丢，故码前置进 message）
    function _fsFail(e: any, fallback: string): Error {
        const code = (e && e.code) || 'EFAIL';
        const msg = (e && e.message) || fallback;
        return new Error(String(code) + ': ' + String(msg));
    }

    ipcMain.handle('qqqide:fs:list', async (_e, p: string, callerStack?: string, opts?: { strict?: boolean }) => {
        // 高频调用（扫盘/索引/建楼），不打印正常路径日志，仅 FAILED 时告警
        const MAX = 3000;
        try {
            const names = await fs.promises.readdir(p, { withFileTypes: true });
            const entries = names.slice(0, MAX);
            // ★ 并行 stat 获取 mtime/size，零额外 IPC
            const stats = await Promise.all(entries.map(function (e) {
                return fs.promises.stat(path.join(p, e.name)).catch(function () { return null; });
            }));
            const result = entries.map(function (e, i) {
                var st = stats[i];
                return {
                    name: e.name,
                    isDir: e.isDirectory(),
                    mtimeMs: st ? st.mtimeMs : 0,
                    ctimeMs: st ? st.ctimeMs : 0,
                    size: st ? st.size : 0,
                };
            });
            if (names.length > MAX) {
                console.warn('[fs:list] TRUNCATED:', p, 'returned ' + MAX + '/' + names.length + ' entries');
            }
            return result;
        } catch (e: any) {
            // ENOENT is normal — quests/ or floor dir may not exist yet
            if (e?.code !== 'ENOENT' && callerStack) {
                console.warn('[fs:list] FAILED:', p, '\n' + callerStack, e?.message);
            }
            // ★ strict（文件操作域）：非 ENOENT 的失败必须如实抛出——返回 [] 会让用户看到「空目录」假象
            //   默认（全仓既有调用方）保持旧行为：零行为变化
            if (opts && opts.strict && e?.code !== 'ENOENT') throw _fsFail(e, 'list failed');
            return [];
        }
    });

    // ★ 原生文件图标（老 q3 extract_icon 引擎对齐：SHGetFileInfo 32x32 → base64 PNG）
    //   ★ 磁盘缓存（老 icon 缓存语义：icon_{hash}.png + mtime 校验；失败不缓存防"一次失败钉死"；
    //   同一文件并发请求 in-flight 去重）
    ipcMain.handle('qqqide:fs:fileIcon', async (_e, p: string) => {
        try {
            if (!p) { return { ok: false, error: 'no_path' }; }
            let mtime = 0;
            try { mtime = (await fs.promises.stat(p)).mtimeMs; } catch { /* keep 0 */ }
            const memoKey = p.toLowerCase() + '|' + Math.floor(mtime);
            const hit = _iconMemo.get(memoKey);
            if (hit) { return { ok: true, dataUrl: hit, cached: true }; }
            const existing = _iconInflight.get(memoKey);
            if (existing) { return await existing; }
            const job = (async () => {
                let dst: string | null = null;
                if (cacheStore) {
                    try {
                        const sig = crypto.createHash('sha256').update(memoKey).digest('hex').slice(0, 16);
                        dst = cacheStore.bucketPath('icon' + sig, '.png');
                        if (fs.existsSync(dst)) {
                            const buf = await fs.promises.readFile(dst);
                            const dataUrl = 'data:image/png;base64,' + buf.toString('base64');
                            if (_iconMemo.size > 4000) { const ks = Array.from(_iconMemo.keys()).slice(0, 2000); for (const kk of ks) { _iconMemo.delete(kk); } }
                            _iconMemo.set(memoKey, dataUrl);
                            return { ok: true, dataUrl, cached: true };
                        }
                    } catch { dst = null; }
                }
                const img = await app.getFileIcon(p, { size: 'normal' });   // win: 32x32
                if (!img || img.isEmpty()) { return { ok: false, error: 'no_icon' }; }
                let out = img;
                try {
                    const sz = img.getSize();
                    if (sz.width !== 32 || sz.height !== 32) {
                        out = img.resize({ width: 32, height: 32, quality: 'best' });
                    }
                } catch { /* keep original */ }
                const png = out.toPNG();
                if (dst) { try { await fs.promises.writeFile(dst, png); } catch { /* ignore */ } }
                const dataUrl = 'data:image/png;base64,' + png.toString('base64');
                if (_iconMemo.size > 4000) { const ks = Array.from(_iconMemo.keys()).slice(0, 2000); for (const kk of ks) { _iconMemo.delete(kk); } }
                _iconMemo.set(memoKey, dataUrl);
                return { ok: true, dataUrl };
            })();
            _iconInflight.set(memoKey, job);
            try { return await job; } finally { _iconInflight.delete(memoKey); }
        } catch (e: any) {
            return { ok: false, error: (e && e.message) || 'icon_failed' };
        }
    });

    ipcMain.handle('qqqide:fs:stat', async (_e, p: string, opts?: { strict?: boolean }) => {
        try {
            const s = await fs.promises.stat(p);
            // birthtimeMs 追加：codelens 信息行 tooltip「创建/修改」用（老 codelens 同口径；纯增字段）
            return { size: s.size, mtimeMs: s.mtimeMs, birthtimeMs: s.birthtimeMs, isDir: s.isDirectory(), isFile: s.isFile() };
        } catch (e: any) {
            // ★ strict（三态探针唯一底层）：仅 ENOENT → null（确实不存在）；其余错误抛出（=探不清，禁当「已删除」）
            if (opts && opts.strict && e && e.code !== 'ENOENT') throw _fsFail(e, 'stat failed');
            return null;
        }
    });

    // ★ 文件夹体积汇总（codelens 首列「_qqqvault」按钮：体积 + 悬停摘要）
    //   老 q3 getFolderInfoJS 语义：递归 total_size + file_count_root + ext_stats（扩展名无点）
    //   缓存 + 目录 mtime 校验（变了才重扫）+ in-flight 去重 + 15s 冷却 + 双上限保护
    const _dirSummaryCache = new Map<string, { mtimeMs: number; ts: number; data: any }>();
    const _dirSummaryInflight = new Map<string, Promise<any>>();
    const DIR_SUMMARY_COOLDOWN_MS = 15000;
    const DIR_SUMMARY_MAX_FILES = 50000;
    const DIR_SUMMARY_MAX_MS = 8000;

    async function _scanDirSummary(root: string) {
        const started = Date.now();
        let totalSize = 0;
        let fileCount = 0;
        let truncated = false;
        const extStats: Record<string, number> = {};
        const queue: string[] = [root];
        while (queue.length > 0) {
            if (fileCount >= DIR_SUMMARY_MAX_FILES || (Date.now() - started) > DIR_SUMMARY_MAX_MS) { truncated = true; break; }
            const cur = queue.shift() as string;
            let entries: fs.Dirent[];
            try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch { continue; }
            await Promise.all(entries.map(async (entry) => {
                const full = path.join(cur, entry.name);
                if (entry.isDirectory()) { queue.push(full); return; }
                if (!entry.isFile()) return;
                try {
                    const st = await fs.promises.stat(full);
                    totalSize += st.size;
                    fileCount++;
                    const ext = path.extname(entry.name).toLowerCase().replace('.', '');
                    extStats[ext] = (extStats[ext] || 0) + 1;
                } catch { /* skip */ }
            }));
        }
        return { ok: true, total_size: totalSize, file_count_root: fileCount, ext_stats: extStats, truncated };
    }

    function _refreshDirSummary(dirPath: string): Promise<any> {
        const inflight = _dirSummaryInflight.get(dirPath);
        if (inflight) return inflight;
        const job = (async () => {
            let mtimeMs = 0;
            try { mtimeMs = (await fs.promises.stat(dirPath)).mtimeMs; } catch { /* keep 0 */ }
            const data = await _scanDirSummary(dirPath);
            _dirSummaryCache.set(dirPath, { mtimeMs, ts: Date.now(), data });
            if (_dirSummaryCache.size > 400) {
                const ks = Array.from(_dirSummaryCache.keys()).slice(0, 200);
                for (const k of ks) _dirSummaryCache.delete(k);
            }
            return data;
        })();
        _dirSummaryInflight.set(dirPath, job);
        job.then(() => { _dirSummaryInflight.delete(dirPath); }, () => { _dirSummaryInflight.delete(dirPath); });
        return job;
    }

    ipcMain.handle('qqqide:fs:dirSummary', async (_e, dirPath: string) => {
        try {
            if (!dirPath) return { ok: false, error: 'no_path' };
            let mtimeMs = 0;
            try { mtimeMs = (await fs.promises.stat(dirPath)).mtimeMs; } catch { return { ok: false, error: 'not_found' }; }
            const hit = _dirSummaryCache.get(dirPath);
            if (hit && hit.mtimeMs === mtimeMs && (Date.now() - hit.ts) < DIR_SUMMARY_COOLDOWN_MS) return hit.data;
            if (hit) {
                // 有旧值：立即给旧值 + 后台重扫（不阻塞 UI；重扫完写缓存供下次命中）
                _refreshDirSummary(dirPath).catch(() => { /* */ });
                return hit.data;
            }
            return await _refreshDirSummary(dirPath);
        } catch (e: any) {
            return { ok: false, error: (e && e.message) || 'scan_failed' };
        }
    });

    // ★ 头部字节读取（文本探针 isPlainTextFile 用：只读前 N 字节 → base64）
    //   老项目语义：200MB 文本文件也只读 8KB 头部判定，绝不整文件读入
    ipcMain.handle('qqqide:fs:readHead', async (_e, p: string, maxBytes?: number) => {
        try {
            if (!p) { return { ok: false, error: 'no_path' }; }
            const len = Math.max(1, Math.min(65536, Math.floor(Number(maxBytes)) || 8192));
            const fh = await fs.promises.open(p, 'r');
            try {
                const buf = Buffer.alloc(len);
                const r = await fh.read(buf, 0, len, 0);
                return { ok: true, base64: buf.slice(0, r.bytesRead).toString('base64'), bytesRead: r.bytesRead };
            } finally { await fh.close(); }
        } catch (e: any) {
            return { ok: false, error: (e && e.message) || 'read_head_failed' };
        }
    });

    ipcMain.handle('qqqide:fs:mkdir', async (_e, p: string) => {
        await fs.promises.mkdir(p, { recursive: true });
        return true;
    });

    // ★ 原子独占建目录（落座机器的唯一占用判定）：ok=true 表示「这个名字是我的」；
    //   EEXIST 表示已被占用（可能是别的进程刚建的）。fs:mkdir 的 recursive:true 恒返回 true，
    //   判不出「是不是我刚建的」——预检 exists 再建存在 TOCTOU，故单开本原语。
    ipcMain.handle('qqqide:fs:mkdirExclusive', async (_e, p: string) => {
        try {
            if (!p) { return { ok: false, code: 'EINVAL' }; }
            await fs.promises.mkdir(p, { recursive: false });
            return { ok: true };
        } catch (e: any) {
            return { ok: false, code: (e && e.code) || 'EFAIL' };
        }
    });

    // ★ Windows 韧性：杀软/索引器/刚从别处写入的文件常抛 EBUSY/EPERM/EACCES（瞬时占用），
    //   旧实现一次不成即判死 → 用户看到「删不动」，而资源管理器隔一秒再试就能删。
    //   处置：只读属性先摘（Windows 上 chmod 就只改只读位），再 60/150/300ms 退避重试；
    //   ENOENT（本来就不在）仍视为成功（删除幂等）。禁递归重试（每次重试都是一次新的真实删除）。
    ipcMain.handle('qqqide:fs:remove', async (_e, p: string) => {
        const _delays = [60, 150, 300];
        let isDir = false;
        for (let attempt = 0; ; attempt++) {
            try {
                const s = await fs.promises.stat(p);
                isDir = s.isDirectory();
                if (isDir) await fs.promises.rm(p, { recursive: true, force: true });
                else await fs.promises.unlink(p);
                return true;
            } catch (e: any) {
                const code = e && e.code;
                if (code === 'ENOENT') return true;
                const transient = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'ENOTEMPTY';
                if (!transient || attempt >= _delays.length) throw e;
                // ★ 只读摘除仅限 Windows：那里 chmod 只改只读位，是纯增益。
                //   POSIX 上改的是权限本身且方向相反——删除权限取决于父目录的 w 位（改目标文件无效），
                //   目录更糟：0o666 去掉 x 位会让整棵子树立刻不可进入（比原本删不掉更坏）。
                //   故 POSIX 只做退避重试，不改权限位。
                if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
                    try { await fs.promises.chmod(p, isDir ? 0o777 : 0o666); } catch { /* 只读摘不掉也照常重试 */ }
                }
                await new Promise((r) => setTimeout(r, _delays[attempt]));
            }
        }
    });

    // ★ 删除到回收站（2026-09-19）：roam 'd' 键语义 = 删除到系统回收站（q3 原语义，无确认可还原）。
    //   Electron shell.trashItem 跨平台（Windows 回收站 / macOS 废纸篓）；失败如实抛错，绝不静默降级为永久删除。
    ipcMain.handle('qqqide:fs:trash', async (_e, p: string) => {
        await electronShell.trashItem(p);
        return true;
    });

    ipcMain.handle('qqqide:fs:rename', async (_e, oldP: string, newP: string) => {
        await fs.promises.rename(oldP, newP);
        return true;
    });

    // ★ 取消复制（2026-08-24 ioast 中断）：置取消标志 → 各复制路径检查后中止 + 事务级半成品清理
    ipcMain.handle('qqqide:fs:cancelCopy', (_e, streamId: string) => {
        if (streamId) _copyCancels.add(streamId);
        return true;
    });

    // ★ 复制事务终结（渲染层批量任务收尾显式调用；进程崩溃则由 _txRecover 兜底）
    ipcMain.handle('qqqide:fs:copyTxEnd', (_e, streamId: string) => {
        if (streamId) { _txEnd(streamId); _copyLinks.delete(streamId); }
        return true;
    });

    // ★ 目录复制的「链接处置」结果（一次查询，收尾即读）：
    //   { links: 保留为链接的个数, followed: 按内容复制的个数, sample: 前 5 条 {rel, kind, target, how} }
    ipcMain.handle('qqqide:fs:copyLinks', (_e, streamId: string) => {
        if (!streamId) return null;
        return _copyLinks.get(streamId) || null;
    });

    // ★ copyFile — 流式复制 + 进度回调 + 指纹去重（通过 IPC event 通道）
    //  渲染层调 bridge.fs.copyFile(src, dest, onProgress) → 主进程流式复制
    //  ★ 2026-08-13 目录感知升级：src 为目录 → 递归复制（8 路并发 + 字节级进度）
    //     roam 粘贴文件夹 / 编辑框所见即所得粘贴文件夹 统一走此引擎（单一入口）
    //  ★ 2026-08-24 指纹去重（q3 语义）：
    //    ① src===dest（同目录粘贴）→ 先唯一化（防 createReadStream+createWriteStream 同路径截断）
    //    ② dest 已存在 → 指纹相同跳过复制（复用既有文件，零副本）；不同 → 唯一化（防覆盖）
    //    ③ 复制后 _tryLocalDeduplicate 同目录扫描（命中删新副本复用既有文件）
    //    返回最终落盘路径（string）——去重命中/唯一化改名后消费方可用返回值建锚点；
    //    旧布尔判断调用方（!== false / === false）语义不变（string 恒真）。
    ipcMain.handle('qqqide:fs:copyFile', async (e, src: string, dest: string, streamId?: string) => {
        try {
            const st = await fs.promises.stat(src);
            if (_copyCancelled(streamId)) throw _cancelErr(streamId);
            // ★ 同目录粘贴 src===dest 守卫：先唯一化，防自截断（F1 曾实锤 0 字节事故）
            if (_cacheKeyForPath(path.resolve(src)) === _cacheKeyForPath(path.resolve(dest))) {
                dest = getUniquePath(path.dirname(dest), path.basename(dest));
            }
            if (st.isDirectory()) {
                // ── 目录：递归复制；目标已存在 → 唯一化（q3 语义，防合并覆盖）──
                if (fs.existsSync(dest)) dest = getUniquePath(path.dirname(dest), path.basename(dest));
                await fs.promises.mkdir(dest, { recursive: true });
                // ★ 事务：目标目录 + 新建顶层目录注册（必须在复制前——
                //   worker 的 _txRegister 依赖事务已存在，注册迟到即半成品记录全丢）
                _txEnsure(streamId, path.dirname(dest));
                _txRegisterDir(streamId, dest);
                try {
                    // ★ 目录复制的语义 = 「忠实复现这棵树」：单文件失败不中止（收集 + 报数），
                    //   跑不动的条目（符号链接/无权限/枚举失败）也绝不静默丢弃——全部回报给调用方。
                    const res = await _copyDirRecursive(e, src, dest, streamId);
                    _stashLinks(streamId, res.links);
                    if (res.failed.length > 0 || res.skipped.length > 0) throw _copyIncomplete(res);
                } catch (err) {
                    // ★ 取消 → 事务级精确回滚（tempFiles − landedFiles 差集，不再整树 rm——
                    //   曾误删已落地文件；目录仅删空的，有文件落地的保留）
                    if (_copyCancelled(streamId)) {
                        _txRollback(streamId);
                    }
                    throw err;
                }
                return dest;
            }
            // ── 文件 ──
            await fs.promises.mkdir(path.dirname(dest), { recursive: true });
            // ★ 事务：目标目录确定后惰性创建（targetDir = 粘贴目标）
            _txEnsure(streamId, path.dirname(dest));
            // ★ 同目录判定（2026-09-03 原地粘贴 100% 假成功修复）：
            //   去重 skip/回收仅限「跨目录复制」——目标文件夹已有一份相同内容才算重复；
            //   同目录/原地粘贴 = 用户显式「复制一份」，必须唯一化建新副本且事后绝不回收。
            const sameDir = _cacheKeyForPath(path.resolve(path.dirname(src))) === _cacheKeyForPath(path.resolve(path.dirname(dest)));
            // ★ dest 已存在 → 指纹判断：仅跨目录同内容跳过复制（去重命中复用），
            //   不同内容或同目录 → 唯一化（防覆盖；q3 autoRename=true 语义）
            if (fs.existsSync(dest)) {
                if (!sameDir) {
                    const sfp = computeFingerprint(src);
                    const dfp = computeFingerprint(dest);
                    if (sfp && dfp === sfp) {
                        if (sfp) prefillFingerprint(dest, sfp);
                        return dest;
                    }
                }
                dest = getUniquePath(path.dirname(dest), path.basename(dest));
            }
            // ★ 事务：dest 确定新建 → 注册半成品（取消/崩溃恢复时精确删）
            _txRegister(streamId, dest);
            const totalSize = st.size;
            const readStream = fs.createReadStream(src, { highWaterMark: 1024 * 1024 }); // 1MB chunks
            const writeStream = fs.createWriteStream(dest);

            if (streamId && totalSize > 0) _aggAdd(streamId, totalSize);
            readStream.on('data', (chunk: Buffer) => {
                if (_copyCancelled(streamId)) {
                    // ★ 取消 → 立即中止流。必须 destroy(error)——无参 destroy 不触发 'error' 事件，
                    //   promise 永不 settle → 复制永久挂起（2026-08-24 实测）。
                    readStream.destroy(_cancelErr(streamId));
                    writeStream.destroy();
                    return;
                }
                const agg = streamId ? _copyAgg.get(streamId) : undefined;
                if (agg) agg.copied += chunk.length;
                _aggReport(e, streamId);
            });

            try {
                await new Promise<boolean>((resolve, reject) => {
                    readStream.on('error', reject);
                    writeStream.on('error', reject);
                    writeStream.on('finish', () => resolve(true));
                    readStream.pipe(writeStream);
                });
            } catch (err) {
                // ★ 取消 / 任何流中断 → 半成品即时删除 + 事务登记移除（dest 必为本次新建）。
                //   旧实现只在取消时删：普通失败把半截文件留在磁盘上，只能等下次启动 _txRecover 兜底；
                //   一次调用结束就「不留半成品」是事务能被安全终结的前提（否则记录永远 pending）。
                _txUnregister(streamId, dest);
                try { await fs.promises.unlink(dest); } catch { /* 已被删/占用 → 交给回执对账 */ }
                if (_copyCancelled(streamId)) throw _cancelErr(streamId);
                throw err;
            }
            // ★ 元数据保真：执行位 + 时间戳（详见 _preserveMeta 的理由）
            await _preserveMeta(dest, st);
            // ★ 收尾强制刷新（100ms 节流窗口内最后一帧不丢，UI 进度恒达 100%）
            _aggReport(e, streamId, true);
            // ★ 复制完成但取消已置位（finish 与取消竞态）→ 删掉并报取消
            if (_copyCancelled(streamId)) {
                _txUnregister(streamId, dest);
                try { await fs.promises.unlink(dest); } catch { /* ignore */ }
                throw _cancelErr(streamId);
            }
            // ★ 复制后同目录指纹去重：仅跨目录才执行（q3 autoRename=true 语义——同目录/原地
            //   复制必保留新副本；旧实现无条件事后去重 → 副本与源文件同指纹被回收删掉 →
            //   「1 copied 但文件没出现」100% 假成功，2026-09-03 实锤修复）
            //   命中 → 新副本已删，返回既有文件路径；landed 记最终路径（绝不误删既有）
            const finalPath = sameDir ? dest : _tryLocalDeduplicate(dest);
            _txMarkLanded(streamId, dest, finalPath);
            return finalPath;
        } catch (e: any) {
            // ★ 2026-08-24: ENOENT 静默 return false → 渲染层若不检查返回值即"假成功"
            //   （roam 粘贴曾实锤: 路径乱码 stat 失败仍显示 "1 copied"）。必须抛错让调用方感知。
            if (e.code === 'ENOENT') throw new Error('copyFile source not found: ' + src);
            throw e;
        } finally {
            // ★ 聚合/取消记录清理（成功、失败、取消三路径统一回收）
            if (streamId) _aggCleanup(streamId);
        }
    });

    // ★ 目录递归复制：readdir 收集全量文件清单 → 8 路并发流式复制。
    //   ① 单文件失败不中止整棵树：收集 → 跑完 → 顶层统一报数（旧实现 Promise.all 首错即 reject，
    //      调用方看到「失败」时其余 7 路还在后台闷声复制十几分钟，界面与磁盘各说各话）。
    //   ② 跑不动的条目（readdir/stat 失败、无法复现的特殊文件）绝不静默丢：计入 skipped 回报。
    //   ⑥ 目录联接 / 符号链接：默认**保留为链接**（不跟入 = 结构上不可能成环，也不产生重复字节）；
    //      只有目标卷不支持链接（FAT32/exFAT/网络盘）或没有创建权限时，才退到「按内容复制」，
    //      且必须带循环守卫（指回祖先目录 → 跳过并记账，禁无限递归）。
    //   ③ 树必须被忠实复现：目录复制内不做「事后同目录指纹去重」（那会把同内容同名外的文件静默删掉）。
    //   ④ 每个失败文件的半成品当场删除并注销事务登记（一次调用结束 = 不留垃圾）。
    //   ⑤ 取消仍整体中止：worker 全部退出后统一抛取消错 → 上层事务级回滚。
    interface CopyDirResult {
        copied: number;
        failed: Array<{ rel: string; code: string; msg: string }>;
        skipped: Array<{ rel: string; why: string }>;
        links: CopyLinkInfo[];
    }

    // 部分失败的固定载荷（跨 IPC 只有 message 能存活 → 结论必须编进 message 本身，
    //  渲染层用一个解析器还原；详细数组留在进程内 err.copyStats 供日志/测试用）
    function _copyIncomplete(res: CopyDirResult): Error {
        const f0 = res.failed[0] || null;
        const s0 = res.skipped[0] || null;
        const head = '[COPY_PARTIAL] copied=' + res.copied + ' failed=' + res.failed.length + ' skipped=' + res.skipped.length;
        const tail = f0
            ? '; first="' + f0.rel + '" | ' + f0.code + ': ' + f0.msg
            : (s0 ? '; first-skip="' + s0.rel + '" | ' + s0.why : '');
        const err: any = new Error(head + tail);
        err.code = 'EPARTIAL';
        err.copyStats = {
            copied: res.copied,
            failed: res.failed.length,
            skipped: res.skipped.length,
            first: f0 ? f0.rel : (s0 ? s0.rel : ''),
            firstCode: f0 ? f0.code : (s0 ? s0.why : ''),
            firstMsg: f0 ? f0.msg : ''
        };
        return err;
    }

    async function _copyDirRecursive(e: any, src: string, dest: string, streamId?: string): Promise<CopyDirResult> {
        // ① 收集文件清单（相对路径 + 元数据）+ 目录清单 + 总字节；链接就地处置；不可枚举条目如实记账
        //   ★ 目录必须单独记账：旧实现只把目录当「文件的父目录」隐式 mkdir，
        //     于是**空目录从来不会被创建**（build/、.cache/、assets/empty/ 这类静默消失）。
        const files: Array<{ abs: string; rel: string; mode: number; atime: Date; mtime: Date }> = [];
        const dirs: Array<{ rel: string; mode: number; atime: Date; mtime: Date }> = [];
        const skipped: Array<{ rel: string; why: string }> = [];
        const links: CopyLinkInfo[] = [];
        let totalBytes = 0;

        // 目录身份键（循环守卫）：只在「把链接跟进去复制」时用得上——跟入一棵指回祖先的联接 = 无限递归
        async function _dirKey(p: string): Promise<string> {
            try {
                const st: any = await fs.promises.stat(p, { bigint: true } as any);
                return String(st.dev) + ':' + String(st.ino);
            } catch { return ''; }
        }

        // ⑥ 链接处置唯一入口：保留为链接 → 不行再退「按内容复制」（目录带循环守卫）
        async function _makeLink(full: string, rel: string, ancestors: Set<string>, depth: number): Promise<void> {
            let target = '';
            try { target = String(await fs.promises.readlink(full) || ''); }
            catch { skipped.push({ rel: rel, why: 'link-read-failed' }); return; }
            // Windows junction 的 substitute name 可能带 \\?\ / \??\ 前缀（随系统与运行时版本不同）
            if (process.platform === 'win32') target = target.replace(/^\\\\\?\\/, '').replace(/^\\\?\?\\/, '');
            let kind: 'dir' | 'file' = 'file';
            try { const st = await fs.promises.stat(full); kind = st.isDirectory() ? 'dir' : 'file'; }
            catch { /* 悬空链接：按文件链试（保留链接本身仍有意义） */ }
            const absTarget = path.isAbsolute(target) ? target : path.resolve(path.dirname(full), target);
            let out = path.join(dest, rel);
            // 目标已有同名条目：不覆盖（与文件的唯一化语义一致）——尤其不能往一个已有的链接里写东西
            if (fs.existsSync(out)) out = getUniquePath(path.dirname(out), path.basename(out));
            const relOut = path.relative(dest, out);
            try { await fs.promises.mkdir(path.dirname(out), { recursive: true }); }
            catch { skipped.push({ rel: rel, why: 'mkdir-failed' }); return; }
            _txRegister(streamId, out);
            // ① 保留成链接：目录链接先按原类型（保住相对目标），失败退到 junction（Windows 建目录符号链接要
            //    特权，junction 不要）；文件链接退到「复制目标内容」（单文件，无环风险）。
            const tries: Array<{ type: any; arg: string; how: 'link' | 'junction' }> = kind === 'dir'
                ? [{ type: 'dir', arg: target, how: 'link' }, { type: 'junction', arg: absTarget, how: 'junction' }]
                : [{ type: 'file', arg: target, how: 'link' }];
            for (const t of tries) {
                try {
                    await fs.promises.symlink(t.arg, out, t.type);
                    _txMarkLanded(streamId, out, out);
                    links.push({ rel: rel, kind: kind, target: target, how: t.how });
                    return;
                } catch { /* 换下一种（没有特权 / 目标卷不支持链接） */ }
            }
            if (kind === 'file') {
                try {
                    await fs.promises.copyFile(absTarget, out);
                    _txMarkLanded(streamId, out, out);
                    links.push({ rel: rel, kind: 'file', target: target, how: 'materialized' });
                    try { totalBytes += (await fs.promises.stat(out)).size; } catch { /* 进度略偏，不影响正确性 */ }
                    return;
                } catch { skipped.push({ rel: rel, why: 'link-failed' }); return; }
            }
            // ② 目录链接退路：跟入复制（循环守卫 + 深度上限，禁无限递归）
            const key = await _dirKey(absTarget);
            if (!key) { skipped.push({ rel: rel, why: 'link-target-missing' }); return; }
            if (ancestors.has(key)) { skipped.push({ rel: rel, why: 'link-loop' }); return; }
            if (depth >= 8) { skipped.push({ rel: rel, why: 'link-too-deep' }); return; }
            try { await fs.promises.mkdir(out, { recursive: true }); }
            catch { skipped.push({ rel: rel, why: 'mkdir-failed' }); return; }
            links.push({ rel: rel, kind: 'dir', target: target, how: 'materialized' });
            const nextAnc = new Set(ancestors);
            nextAnc.add(key);
            // 子树相对路径用「唯一化之后的」relOut：否则改名后的目录里，文件会落回原名路径
            await walk(absTarget, relOut, nextAnc, depth + 1);
        }

        async function walk(dir: string, relBase: string, ancestors: Set<string>, depth: number): Promise<void> {
            let entries: fs.Dirent[];
            try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
            catch {
                skipped.push({ rel: relBase || '.', why: 'readdir-failed' });
                return;
            }
            for (const ent of entries) {
                const full = path.join(dir, ent.name);
                const rel = relBase ? path.join(relBase, ent.name) : ent.name;
                if (ent.isDirectory()) {
                    const dst: any = await fs.promises.stat(full).catch(() => {
                        skipped.push({ rel: rel, why: 'stat-failed' });
                        return null;
                    });
                    if (dst) dirs.push({ rel: rel, mode: dst.mode, atime: dst.atime, mtime: dst.mtime });
                    await walk(full, rel, ancestors, depth);
                    continue;
                }
                // ★ 符号链接 / junction：就地处置（保留为链接），绝不「既不复制也不报数」
                if (ent.isSymbolicLink()) { await _makeLink(full, rel, ancestors, depth); continue; }
                if (!ent.isFile()) { skipped.push({ rel: rel, why: 'not-regular' }); continue; }
                const fst = await fs.promises.stat(full).catch(() => {
                    skipped.push({ rel: rel, why: 'stat-failed' });
                    return null;
                });
                if (!fst) continue;
                files.push({ abs: full, rel: rel, mode: (fst as any).mode, atime: (fst as any).atime, mtime: (fst as any).mtime });
                totalBytes += fst.size;
            }
        }
        const rootKey = await _dirKey(src);
        const rootAnc = new Set<string>();
        if (rootKey) rootAnc.add(rootKey);
        // 根目录自身也记账（rel 为空）——否则交付的顶层目录会带着「刚刚创建」的时间戳
        const rootStat: any = await fs.promises.stat(src).catch(() => null);
        if (rootStat) dirs.push({ rel: '', mode: rootStat.mode, atime: rootStat.atime, mtime: rootStat.mtime });
        await walk(src, '', rootAnc, 0);

        // ①b 先把整棵目录骨架铺出来（含空目录）；文件的目录由 worker 惰性 mkdir，
        //     两者互不依赖。骨架失败不中止（文件目录仍会在 worker 里补建）。
        for (const d of dirs) {
            try { await fs.promises.mkdir(path.join(dest, d.rel), { recursive: true }); }
            catch { skipped.push({ rel: d.rel, why: 'mkdir-failed' }); }
        }

        // ② 8 路并发复制（每个 worker 永不死于单文件错误；只在取消时退出）
        const CONC = 8;
        let idx = 0;
        let copiedBytes = 0;
        let copied = 0;
        const failed: Array<{ rel: string; code: string; msg: string }> = [];
        if (streamId && totalBytes > 0) _aggAdd(streamId, totalBytes);
        const report = () => {
            if (streamId && totalBytes > 0) _aggReport(e, streamId);
        };
        const worker = async (): Promise<void> => {
            while (true) {
                if (_copyCancelled(streamId)) throw _cancelErr(streamId);
                const i = idx++;
                if (i >= files.length) return;
                const f = files[i];
                const rel = f.rel;
                let out = path.join(dest, rel);
                try {
                    await fs.promises.mkdir(path.dirname(out), { recursive: true });
                    // 目标已存在：同指纹 → 复用（零副本）；不同 → 唯一化（防覆盖）
                    if (fs.existsSync(out)) {
                        const sfp = computeFingerprint(f.abs);
                        const dfp = computeFingerprint(out);
                        if (sfp && dfp === sfp) {
                            if (sfp) prefillFingerprint(out, sfp);
                            copied++;
                            continue;
                        }
                        out = getUniquePath(path.dirname(out), path.basename(out));
                    }
                    // ★ 事务：dest 确定新建 → 注册半成品（取消/崩溃恢复时精确删）
                    _txRegister(streamId, out);
                    await new Promise<void>((resolve, reject) => {
                        const rs = fs.createReadStream(f.abs, { highWaterMark: 1024 * 1024 });
                        const ws = fs.createWriteStream(out);
                        let done = false;
                        const fail = (err: any) => { if (done) return; done = true; rs.destroy(); ws.destroy(); reject(err); };
                        rs.on('data', (chunk: Buffer) => {
                            // ★ destroy(error)：无参 destroy 不触发 'error' → promise 永不 settle（实测挂起）
                            if (_copyCancelled(streamId)) { fail(_cancelErr(streamId)); return; }
                            copiedBytes += chunk.length;
                            const agg = streamId ? _copyAgg.get(streamId) : undefined;
                            if (agg) agg.copied += chunk.length;
                            report();
                        });
                        rs.on('error', fail);
                        ws.on('error', fail);
                        ws.on('finish', () => { if (done) return; done = true; resolve(); });
                        rs.pipe(ws);
                    });
                    // ★ 元数据保真：执行位 + 时间戳（不保真 = 脚本/可执行文件不能用、增量构建全量重建）
                    await _preserveMeta(out, f);
                    // ★ 目录复制不做事后同目录去重：树必须忠实复现（去重会静默删掉内容相同的另一份文件）
                    _txMarkLanded(streamId, out, out);
                    copied++;
                } catch (err: any) {
                    if (_copyCancelled(streamId)) throw _cancelErr(streamId);   // 取消 = 整体中止（上层回滚）
                    // 半成品当场清理：删文件 + 注销登记（禁把垃圾留给下次启动的 _txRecover）
                    try { _txUnregister(streamId, out); } catch { /* ignore */ }
                    try { fs.unlinkSync(out); } catch { /* 本来没建出来 / 被占用 */ }
                    failed.push({
                        rel: rel,
                        code: (err && err.code) || 'EFAIL',
                        msg: String((err && err.message) || err).slice(0, 300)
                    });
                }
            }
        };
        // allSettled：等所有 worker 全部退出再下结论（否则取消/异常时后台仍在复制，形成「假失败 + 真落盘」）
        const settled = await Promise.allSettled(
            Array.from({ length: Math.min(CONC, files.length || 1) }, () => worker())
        );
        // ★ 目录时间戳最后回写（孩子创建会顶掉父目录的 mtime，必须等 worker 全部退出后再刷）
        for (const d of dirs) {
            const abs = path.join(dest, d.rel);
            await _preserveMeta(abs, d);
        }
        _aggReport(e, streamId, true); // 收尾强制刷新（节流窗口内最后一帧不丢）
        const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (rejected) throw rejected.reason;
        return { copied: copied, failed: failed, skipped: skipped, links: links };
    }

    // ★ 崩溃恢复（启动即跑，不阻塞）：pending 事务半成品精确清理
    _txRecover().catch(() => { /* ignore */ });

    // ★ read_file — 主进程直接读，1 IPC，50MB 守卫 + qwr 快照
    //   可选 sha256：读 timeline 中该文件的历史版本
    ipcMain.handle('qqqide:ai:read_file', async (_e, args: { path: string; start_line?: number; end_line?: number; sha256?: string }) => {
        try {
            // ── sha256 路径：读 timeline blob ──
            if (args.sha256) {
                // 从文件路径向上找到项目根（有 _qqq/timeline/blobs/ 的目录）
                let root = path.dirname(args.path);
                while (root && root !== path.dirname(root)) {
                    if (fs.existsSync(path.join(root, '_qqq', 'timeline', 'blobs'))) break;
                    root = path.dirname(root);
                }
                if (!root || root === path.dirname(root)) {
                   return 'Error: cannot find project root (no _qqq/timeline/blobs/) from ' + args.path;;
                }
                const blobPath = _tlBlobPath(root, args.sha256);
                if (!fs.existsSync(blobPath)) {
                    return 'Error: blob not found for sha256 ' + args.sha256.slice(0, 12) + '... in ' + root;
                }
                const gzBuf = fs.readFileSync(blobPath);
                let content = _gunzipSync(gzBuf);
                // ★ 2026-08-18: U+FFFD 诊断提示（历史内容损伤 vs 工具解码错，AI 可区分）
                const _fffdN = (content.match(/\uFFFD/g) || []).length;
                const _fffdNote = _fffdN ? '\n\n[WARN] 该历史版本含 ' + _fffdN + ' 处 U+FFFD 替换字符（历史写入时编码已损伤，原始字节不可逆）\n' : '';
                // Line-range pagination (same as normal path)
                if (args.start_line != null || args.end_line != null) {
                    const lines = content.split('\n');
                    const start = Math.max(0, (args.start_line || 1) - 1);
                    const end = args.end_line != null ? Math.min(args.end_line, lines.length) : lines.length;
                    const header = '[paginated ' + (start + 1) + '-' + end + ' of ' + lines.length + ' lines]\n';
                    return header + _fffdNote + lines.slice(start, end).join('\n');
                }
                return content + _fffdNote;
            }

            // ── 正常路径：读磁盘文件 ──
            const st = await fs.promises.stat(args.path);
            if (st.size > READ_FILE_MAX) {
                return 'Error: file ' + path.basename(args.path) + ' is ' + (st.size / 1024 / 1024).toFixed(1) + 'MB. Use start_line/end_line to paginate.';
            }
            // ★ 编码机器统一解码（file-encoding.ts）——AI 读遗留中文文件不再乱码，与编辑器同一证据
            let content = (await decodeFile(args.path)).text;
            // Record snapshot for qwr machine (external modification detection)
            try { _sn[args.path] = { mtimeMs: st.mtimeMs, size: st.size }; } catch { /* best-effort */ }
            // ★ 2026-08-18: U+FFFD 诊断提示（内容损伤 vs 工具解码错，AI 可区分）
            const _fffdN = (content.match(/\uFFFD/g) || []).length;
            const _fffdNote = _fffdN ? '\n\n[WARN] 文件含 ' + _fffdN + ' 处 U+FFFD 替换字符（历史写入时编码已损伤，原始字节不可逆）\n' : '';
            // Line-range pagination
            if (args.start_line != null || args.end_line != null) {
                const lines = content.split('\n');
                const start = Math.max(0, (args.start_line || 1) - 1);
                const end = args.end_line != null ? Math.min(args.end_line, lines.length) : lines.length;
                const header = '[paginated ' + (start + 1) + '-' + end + ' of ' + lines.length + ' lines]\n';
                return header + _fffdNote + lines.slice(start, end).join('\n');
            }
            return content + _fffdNote;
        } catch (e: any) {
            if (e.code === 'ENOENT') return 'Error: file not found: ' + args.path;
            if (e.code === 'EACCES') return 'Error: permission denied: ' + args.path;
            return 'Error reading file: ' + (e.message || e);
        }
    });
}
