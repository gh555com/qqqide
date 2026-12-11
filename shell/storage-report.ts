// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// storage-report.ts — 存储与临时文件体检（只读；设置 → 高级 那张卡片的唯一数据源）
//
//   病根：临时/缓存文件散在 7 个域（play / h / kv+hash / 项目 _qqq/tmp / 进程 TEMP /
//   Chromium 盘缓存 / 文档资产 _qqqvault），每个域的轮转规则各不相同，且全都不在 UI 上——
//   用户只能靠「连问三轮」把事实拼出来（实测发生过）。
//
//   纪律：
//     · 只读：零删除、零索引写入（清理动作一律走既有唯一入口 media.cleanCache / tmpMachine.sweep）
//     · 只在面板展开时跑一次；不挂启动、零常驻定时器、零轮询
//     · 递归扫描有硬上限（文件数 + 墙钟），超限置 truncated 并如实上屏（禁假装扫完）
//     · 文档资产 _qqqvault 标注「永不自动删」——它不是缓存，删了就断图
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ipcMain } from 'electron';

/** 轮转口径（渲染层按它映射文案；新增一律走这里，禁在 UI 侧另写一套判断） */
export type StorageRotator = 'pool' | 'lru' | 'cap' | 'tmp' | 'chromium' | 'none';

export interface StorageDomain {
    id: string;
    /** 「打开目录」用（单域多目录时取第一处） */
    dir: string;
    exists: boolean;
    bytes: number;
    files: number;
    /** 扫描触顶（结果偏小，如实上屏） */
    truncated: boolean;
    rotator: StorageRotator;
    /** 上次轮转/对账时刻（0 = 无记录） */
    lastAt: number;
    /** 客户端能一键清理（否则只有「打开」） */
    cleanable: boolean;
}

export interface StorageReport {
    ok: boolean;
    at: number;
    root: string;
    domains: StorageDomain[];
    error?: string;
}

export interface ScanOut { bytes: number; files: number; truncated: boolean; exists: boolean }

/** 扫描硬上限（重活兜底：宁可不完整也不卡住面板） */
const SCAN_MAX_FILES = 60000;
const SCAN_MAX_MS = 3000;
/** _qqqvault 探测时跳过的重目录（避免为了一行读数把整棵 node_modules 走一遍） */
const VAULT_SKIP = new Set([
    'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', 'vendor',
    'data', '_qqq', 'tmp', '.next', '.cache', '.venv', 'venv', '__pycache__',
]);

/** 递归体积（异步、每 200 个文件让出一次事件循环；超上限即停并标 truncated） */
export async function scanSize(dirs: string[], opts?: { maxFiles?: number; maxMs?: number }): Promise<ScanOut> {
    const maxFiles = (opts && opts.maxFiles) || SCAN_MAX_FILES;
    const maxMs = (opts && opts.maxMs) || SCAN_MAX_MS;
    const t0 = Date.now();
    const out: ScanOut = { bytes: 0, files: 0, truncated: false, exists: false };
    const stack: string[] = [];
    for (const d of dirs) {
        if (!d) { continue; }
        try {
            const st = await fs.promises.stat(d);
            if (st.isDirectory()) { out.exists = true; stack.push(d); }
        } catch { /* 不存在 → 该目录 0 */ }
    }
    let tick = 0;
    let over = false;
    while (stack.length && !over) {
        if (out.files > maxFiles || (Date.now() - t0) > maxMs) { out.truncated = true; break; }
        const dir = stack.pop() as string;
        let ents: fs.Dirent[] = [];
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of ents) {
            if (e.isSymbolicLink()) { continue; }          // 符号链接一律不跟（防环 + 防越界）
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { stack.push(p); continue; }
            if (!e.isFile()) { continue; }
            try { const st = await fs.promises.stat(p); out.bytes += st.size; out.files++; } catch { /* 刚被删 */ }
            // ★ 上限必须在目录内也判（30 万文件同住一个桶目录时，只在目录边界判 = 永不触顶）
            if (out.files > maxFiles || (Date.now() - t0) > maxMs) { out.truncated = true; over = true; break; }
            if ((++tick % 200) === 0) { await new Promise<void>((r) => setImmediate(r)); }
        }
    }
    return out;
}

/** 项目内 _qqqvault 目录（深度 ≤2；文档资产可能在子目录里） */
export async function findVaults(root: string): Promise<string[]> {
    const out: string[] = [];
    if (!root) { return out; }
    let tops: fs.Dirent[] = [];
    try { tops = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return out; }
    for (const e of tops) {
        if (!e.isDirectory() || e.isSymbolicLink()) { continue; }
        if (e.name === '_qqqvault') { out.push(path.join(root, e.name)); continue; }
        if (VAULT_SKIP.has(e.name.toLowerCase()) || e.name.charAt(0) === '.') { continue; }
        const sub = path.join(root, e.name);
        let kids: fs.Dirent[] = [];
        try { kids = await fs.promises.readdir(sub, { withFileTypes: true }); } catch { continue; }
        for (const k of kids) {
            if (!k.isDirectory() || k.isSymbolicLink()) { continue; }
            if (k.name === '_qqqvault') { out.push(path.join(sub, k.name)); }
        }
    }
    return out;
}

/** tmp-machine 账本里最后一轮的时刻（ISO 字符串；拿不到 = 0） */
async function lastTmpSweepAt(root: string): Promise<number> {
    if (!root) { return 0; }
    try {
        const p = path.join(root, '_qqq', 'new_log', 'tmp-machine.json');
        const j = JSON.parse(await fs.promises.readFile(p, 'utf8'));
        const runs = (j && j.runs) || [];
        const last = runs.length ? runs[runs.length - 1] : null;
        const t = last && last.time ? Date.parse(String(last.time)) : 0;
        return isFinite(t) ? t : 0;
    } catch { return 0; }
}

export interface StorageDeps {
    cacheRoot: string;
    /** 进程临时区（仅单测注入；生产不传 → 取 process.env.TEMP） */
    procTmp?: string;
    /** mediaService.cacheStats（含未登记产物的汇总口径） */
    cacheStats: () => Promise<any>;
    /** mediaService.lastMaintenanceAt（就绪收尾账本） */
    lastMaintenanceAt: () => Promise<number>;
}

/** 组装报告（纯读；root = 当前项目根，空则跳过项目域并置 noRoot） */
export async function buildReport(deps: StorageDeps, root: string): Promise<StorageReport> {
    const at = Date.now();
    const cacheRoot = deps.cacheRoot;
    let maint = 0;
    let cs: any = null;
    try { maint = Number(await deps.lastMaintenanceAt()) || 0; } catch { maint = 0; }
    try { cs = await deps.cacheStats(); } catch { cs = null; }

    const playDir = path.join(cacheRoot, 'play');
    const bucketDir = path.join(cacheRoot, 'h');
    const kvDir = path.join(cacheRoot, 'kv');
    const hashDir = path.join(cacheRoot, 'hash');
    const chromeDir = path.join(cacheRoot, 'Cache_Data');
    const tmpDir = root ? path.join(root, '_qqq', 'tmp') : '';
    const procTmp = deps.procTmp || process.env.TEMP || process.env.TMP || os.tmpdir();

    // 并发扫描：全是 IO 等待，串行只会让面板多转一圈
    const [kvScan, tmpScan, procScan, chromeScan, vaults, tmpLast] = await Promise.all([
        scanSize([kvDir, hashDir]),
        tmpDir ? scanSize([tmpDir]) : Promise.resolve(null),
        scanSize([procTmp]),
        scanSize([chromeDir]),
        root ? findVaults(root) : Promise.resolve([] as string[]),
        lastTmpSweepAt(root),
    ]);
    const vaultScan = vaults.length ? await scanSize(vaults) : null;

    const domains: StorageDomain[] = [];
    domains.push({
        id: 'play',
        dir: playDir,
        exists: (() => { try { return fs.statSync(playDir).isDirectory(); } catch { return false; } })(),
        bytes: Number(cs && cs.playBytes) || 0,
        files: Number(cs && cs.playCount) || 0,
        truncated: false,
        rotator: 'pool',
        lastAt: maint,
        cleanable: true,
    });
    domains.push({
        id: 'bucket',
        dir: bucketDir,
        exists: (() => { try { return fs.statSync(bucketDir).isDirectory(); } catch { return false; } })(),
        bytes: Number(cs && cs.mediaBytes) || 0,
        files: Number(cs && cs.mediaCount) || 0,
        truncated: false,
        rotator: 'lru',
        lastAt: maint,
        cleanable: true,
    });
    domains.push({
        id: 'kv', dir: kvDir, exists: kvScan.exists,
        bytes: kvScan.bytes, files: kvScan.files, truncated: kvScan.truncated,
        rotator: 'cap', lastAt: maint, cleanable: false,
    });
    if (tmpScan) {
        domains.push({
            id: 'tmp', dir: tmpDir, exists: tmpScan.exists,
            bytes: tmpScan.bytes, files: tmpScan.files, truncated: tmpScan.truncated,
            rotator: 'tmp', lastAt: tmpLast, cleanable: true,
        });
    }
    domains.push({
        id: 'proctmp', dir: procTmp, exists: procScan.exists,
        bytes: procScan.bytes, files: procScan.files, truncated: procScan.truncated,
        rotator: 'none', lastAt: 0, cleanable: false,
    });
    domains.push({
        id: 'chromecache', dir: chromeDir, exists: chromeScan.exists,
        bytes: chromeScan.bytes, files: chromeScan.files, truncated: chromeScan.truncated,
        rotator: 'chromium', lastAt: 0, cleanable: false,
    });
    if (vaults.length) {
        domains.push({
            id: 'vault', dir: vaults[0], exists: true,
            bytes: vaultScan ? vaultScan.bytes : 0,
            files: vaultScan ? vaultScan.files : 0,
            truncated: vaultScan ? vaultScan.truncated : false,
            rotator: 'none', lastAt: 0, cleanable: false,
        });
    }
    return { ok: true, at, root, domains };
}

/** IPC 注册（唯一入口；渲染层 = bridge.storage.report） */
export function registerStorageIpc(deps: StorageDeps): void {
    ipcMain.handle('qqqide:storage:report', async (_e, opts?: { root?: string }) => {
        const root = opts && typeof opts.root === 'string' ? opts.root : '';
        try {
            return await buildReport(deps, root);
        } catch (e: any) {
            return { ok: false, at: Date.now(), root, domains: [], error: (e && e.message) || 'storage_report_failed' };
        }
    });
}
