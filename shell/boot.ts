// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// boot.ts — 启动配置 / 健康检查 / 壳层热更 / 启动序列
// ============================================================================

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';
import { BrowserWindow, ipcMain } from 'electron';
import { APP_VERSION, readManifestId } from './version';
import { getDataDir } from './portable-paths';
import { mi, miDict } from './main-i18n';

// ── 全局启动锁：一旦 bootSequence 成功完成，绝不允许 fallback 再入侵窗口 ──
let bootCompleted = false;
export function isBootCompleted(): boolean { return bootCompleted; }

// ----------------------------------------------------------------------------
// Boot file log — 启动日志落地到 cache/boot.log，诊断连接失败
// ----------------------------------------------------------------------------
let _bootLogPath: string | null = null;

// ★ boot.log 轮转（2026-09-24）: 单文件 ≤1MB，超限滚为 .old（单代）——曾无上限 append
//   （客户实例 129MB 实锤）。每 500 行抽检一次 stat（微秒级），initBootLog 强制查一次。
const BOOT_LOG_MAX_BYTES = 1024 * 1024;
let _bootLogLines = 0;
function _rotateBootLogIfBig(force?: boolean) {
    if (!_bootLogPath) { return; }
    if (!force && (_bootLogLines % 500) !== 0) { return; }
    try {
        if (fs.statSync(_bootLogPath).size > BOOT_LOG_MAX_BYTES) {
            try { fs.unlinkSync(_bootLogPath + '.old'); } catch (_) { }
            try { fs.renameSync(_bootLogPath, _bootLogPath + '.old'); } catch (_) { }
        }
    } catch (_) { /* 文件不存在等 — 忽略 */ }
}
function bootLog(msg: string) {
    if (!_bootLogPath) { return; }
    const ts = new Date().toISOString();
    try {
        _bootLogLines++;
        _rotateBootLogIfBig();
        fs.appendFileSync(_bootLogPath, `[${ts}] ${msg}\n`);
    } catch (_) { }
}
function initBootLog(logsDir: string) {
    try { fs.mkdirSync(logsDir, { recursive: true }); } catch (_) { }
    _bootLogPath = path.join(logsDir, 'boot.log');
    _rotateBootLogIfBig(true);
    bootLog('=== qqqide boot start ===');
    bootLog('version: ' + APP_VERSION);
    bootLog('platform: ' + os.platform() + ' ' + os.release());
}

// ----------------------------------------------------------------------------
// UI 就绪事件 / 旧槽异步清理（2026-09-24 启动减负 + 揭幕门控配套）
// ----------------------------------------------------------------------------
// ★ 就绪门控：boot 面板的撤除时机 = 渲染层「UI 就绪」信号（正常 3~10s；异常 20s
//   JS 兜底 / 25s 壳层超时）——窗口可见的瞬间即已可交互，结构性消灭「进去就点
//   聊天框被 init 长任务卡住」。
//   信号链: webapp 渲染层（主窗口 core 完成 + 中面板 AI 恢复完成）
//           → postMessage → shell.js 转发 → preload qqqide:renderer-ready → 此处。
let _uiReadyFired = false;
const _uiReadyWaiters: Array<() => void> = [];
let _uiReadyWatchdog: NodeJS.Timeout | null = null;

/** 注册 UI 就绪回调（已就绪 → 立即执行）。供启动减负任务挂载（组件自检/旧槽清理）。 */
export function onUiReady(cb: () => void): void {
    if (_uiReadyFired) { try { cb(); } catch (_) { } return; }
    _uiReadyWaiters.push(cb);
    if (!_uiReadyWatchdog) {
        // 绝对兜底: 45s 内即便 boot 流程异变（fallback/超时/信号丢失），后台任务照常启动
        _uiReadyWatchdog = setTimeout(() => _fireUiReady('watchdog-45s'), 45000);
        try { (_uiReadyWatchdog as any).unref && (_uiReadyWatchdog as any).unref(); } catch (_) { }
    }
}
function _fireUiReady(reason: string): void {
    if (_uiReadyFired) { return; }
    _uiReadyFired = true;
    if (_uiReadyWatchdog) { clearTimeout(_uiReadyWatchdog); _uiReadyWatchdog = null; }
    bootLog('ui-ready: ' + reason);
    const waiters = _uiReadyWaiters.splice(0);
    for (const cb of waiters) {
        try { cb(); } catch (e: any) { bootLog('ui-ready cb error: ' + ((e && e.message) || e)); }
    }
}

/** 旧槽异步清理（2026-09-24 删除挪后）: 交换产生的 gh555.com-old* 由启动器交换期
 *  同步删改为壳层就绪后 3s 后台删（1.4GB+/2.7 万文件，曾占交换 4~60s）；
 *  .keep-old-slot / .pending-reboot 存在时绝不删（对齐 C 端 pin 语义）；含 Data
 *  的槽永不删（数据救援）。失败留给启动器 cleanupRootJunk 24h 宽限外兜底。 */
export function scheduleOldSlotCleanup(portableRoot: string): void {
    onUiReady(() => {
        setTimeout(() => { _cleanOldSlots(portableRoot).catch(() => { }); }, 3000);
    });
}
function _oldSlotPath(exeDir: string, idx: number): string {
    return idx === 0 ? path.join(exeDir, 'gh555.com-old') : path.join(exeDir, 'gh555.com-old-' + idx);
}
async function _cleanOldSlots(portableRoot: string): Promise<void> {
    try {
        const exeDir = path.dirname(portableRoot);
        if (!exeDir || exeDir === '.' || !fs.existsSync(exeDir)) { return; }
        const markPath = path.join(exeDir, '.old-slot-last');
        if (fs.existsSync(path.join(exeDir, '.keep-old-slot')) || fs.existsSync(path.join(exeDir, '.pending-reboot'))) {
            bootLog('old-slot cleanup: skipped (pinned / pending-reboot)');
            return;
        }
        let removed = 0;
        for (let i = 0; i < 100; i++) {
            const p = _oldSlotPath(exeDir, i);
            if (!fs.existsSync(p)) { continue; }
            // 含 Data 的槽 = 数据救援场景，永不删（对齐 C: 含 Data 槽永不删）
            if (fs.existsSync(path.join(p, 'Data'))) {
                bootLog('old-slot cleanup: keep (contains Data): ' + p);
                continue;
            }
            try {
                await fs.promises.rm(p, { recursive: true, force: true, maxRetries: 2 });
                removed++;
            } catch (_) { /* 被锁 → 留给启动器 cleanupRootJunk 兜底 */ }
        }
        if (removed > 0) { bootLog('old-slot cleanup: removed ' + removed + ' slot(s)'); }
        // 标记收尾: 标记指向的槽已不在（本次已删/曾删成功）→ 清标记，启动器兜底即可全速
        try {
            if (fs.existsSync(markPath)) {
                const keepName = (fs.readFileSync(markPath, 'utf8') || '').trim();
                if (!keepName || !fs.existsSync(path.join(exeDir, keepName))) {
                    try { fs.unlinkSync(markPath); } catch (_) { }
                }
            }
        } catch (_) { }
    } catch (e: any) {
        bootLog('old-slot cleanup error: ' + ((e && e.message) || e));
    }
}

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------
/** ★ 唯一真理源：IDE 部署根 URL。webapp 加载路径。
 * ★ 2026-09-03 终案：webapp 兜底通道 = gh555.com/qqqide/（/qd 只属于网站营销 301 → 落地页 gaea/d/qqqide，客户端不走 qd）；对外品牌词 = "qd (qqqide)"，代码/行文恒 qqqide（详铁律 13.1）。 */
// ★ 2026-11-25 去 apex：apex `gh555.com` 二次被境内涉诈名单处置（阿里 DNS→0.0.0.0 / SNI RST），
//   子域不受影响 → 部署根一律走 www（铁律：禁任何文件再写死 apex）。
export const PRODUCTION_URL = 'https://www.gh555.com/qqqide/';

/** 部署根候选（顺序即探活顺序）：主源不可达时依次尝试。禁回写 apex（见上）。
 *  四个宿主同源同路由（/qqqide/health 实测一致），只有 DNS 线路不同；
 *  末条 www.qqqide.com = 第二备案域（gh555.com 整族不可达时的独立入口）。 */
export const PRODUCTION_URL_FALLBACKS = [
    'https://cnk.gh555.com/qqqide/',
    'https://direct-cn.gh555.com/qqqide/',
    'https://www.qqqide.com/qqqide/',
];

// ----------------------------------------------------------------------------
// Boot configuration
// ----------------------------------------------------------------------------
export interface BootConfig {
    url: string;
    healthTimeoutMs: number;
    /** 用户显式覆盖（--url= / QQQIDE_URL）→ 禁被候选轮换改写 */
    urlLocked?: boolean;
}

export function loadBootConfig(_portableRoot: string): BootConfig {
    let cfg: BootConfig = { url: PRODUCTION_URL, healthTimeoutMs: 3000 };
    // env override (qz can set this)
    if (process.env.QQQIDE_URL) { cfg.url = process.env.QQQIDE_URL; cfg.urlLocked = true; }
    // CLI override --url=... — highest precedence
    for (const arg of process.argv.slice(1)) {
        if (arg.startsWith("--url=")) { cfg.url = arg.slice(6); cfg.urlLocked = true; }
    }
    return cfg;
}

export function extractFlags(): { isOffline: boolean; isDev: boolean } {
    return {
        isOffline: process.argv.includes('--offline'),
        isDev: process.argv.includes('--dev') || process.env.QQQIDE_DEV === '1',
    };
}

// ----------------------------------------------------------------------------
// Health check
// ----------------------------------------------------------------------------
export function healthCheck(urlStr: string, timeoutMs: number, isOffline: boolean): Promise<boolean> {
    bootLog('health: check ' + urlStr);
    return new Promise(resolve => {
        if (isOffline) { bootLog('health: SKIP (offline mode)'); return resolve(false); }
        let healthUrl: string;
        try {
            const u = new URL('health', urlStr.endsWith('/') ? urlStr : urlStr + '/');
            healthUrl = u.toString();
        } catch {
            bootLog('health: FAIL — bad URL');
            return resolve(false);
        }
        const lib = healthUrl.startsWith('https') ? https : http;
        // ★ TLS 证书校验保持开启（PR#19）：健康检查是启动期的可达性判据，关掉校验等于
        //   让中间人能伪造「服务可达」。三个部署主机都是公共 CA 证书，无需豁免。
        const opts: any = { timeout: timeoutMs };
        const req = lib.get(healthUrl, opts, res => {
            const ok = !!(res.statusCode && res.statusCode >= 200 && res.statusCode < 400);
            res.resume();
            bootLog('health: ' + (ok ? 'OK ' + res.statusCode : 'FAIL status=' + res.statusCode));
            resolve(ok);
        });
        req.on('error', (err) => { bootLog('health: FAIL — ' + (err && (err as any).message || String(err))); resolve(false); });
        req.on('timeout', () => { bootLog('health: FAIL — timeout ' + timeoutMs + 'ms'); req.destroy(); resolve(false); });
    });
}

/** 依次探活部署根候选（主源在首位），命中即写回 bootConfig.url。
 *  全部不可达 → false 且保持原 url（与单源旧行为一致：留在 fallback 页）。
 *  用户显式覆盖（--url= / QQQIDE_URL）只探它自己，禁被候选顶替。 */
async function resolveReachableBase(bootConfig: BootConfig, isOffline: boolean): Promise<boolean> {
    const cands: string[] = [bootConfig.url];
    if (!bootConfig.urlLocked) {
        for (const u of PRODUCTION_URL_FALLBACKS) { if (cands.indexOf(u) < 0) { cands.push(u); } }
    }
    for (const u of cands) {
        if (await healthCheck(u, bootConfig.healthTimeoutMs, isOffline)) {
            if (u !== bootConfig.url) {
                bootLog('health: base switch ' + bootConfig.url + ' → ' + u);
                bootConfig.url = u;
            }
            return true;
        }
    }
    return false;
}

// ═══ 启动进度诊断文件 ═══
// 路径: {extractRoot}/gh555.com/loading-status（启动器 cleanupRootJunk 启动时清残留）
// 现状: C 启动器已不消费（2026-08-31 架构后它只认「joker 主窗口可见」）——纯诊断留痕
// 格式: "N|文字" (进度%|阶段描述) 或 "ready" (启动完成)
function writeBootStatus(portableRoot: string, line: string): void {
    if (!portableRoot) return;
    // ★ mac（2026-09-16）：无 C 启动器消费方；且写 .app bundle 内会破坏代码签名封条
    //   （TCC csreq 失配）→ 直接跳过，零 bundle 写入。
    if (process.platform === 'darwin') return;
    try {
        fs.writeFileSync(path.join(portableRoot, 'loading-status'), line, 'utf-8');
    } catch (_) { }
}

// ----------------------------------------------------------------------------
// Webapp local loading: bundle server-app/ as webapp/ → first boot instant + offline
// ----------------------------------------------------------------------------
export const WEBAPP_PROTOCOL = 'qqqide-webapp';
let _webappProtocolRegistered = false;



/**
 * 确保本地 webapp 副本存在（r 内 resources/app/webapp 首次复制到 Data/webapp）。
 * ★ 2026-08-10 重构：热更 staging swap 与 webapp-version 标记已删除——
 *   载荷版本永远 = versions.json 清单编号，更新只随 r 整包交换。
 *   Data/webapp 仅是只读运行副本（goods u 管线仍可增量写 Data/webapp/goods）。
 * ★ 2026-08-10 补漏（载荷更新失效）：交换时旧 Data 整体备份恢复 → Data/webapp 恒为旧版；
 *   热更通道删除后无任何机制刷新该运行副本 → 自动更新后 UI/功能永不变化。
 *   现加版本戳校验：戳 = versions.json 清单 id（.qqq-webapp-version），不一致 → 增量同步
 *   （★ 2026-09-24：原「rm 全量重拷」535 文件在慢机+杀软下拖十几秒、阻塞启动序列；
 *   改逐文件 mtime+size 快比对（异则 sha256 裁决，见 _syncTreeIncremental），失败自动回退全量清拷）
 *   （★ 2026-08-21 修正：不再保留 goods/——u 管线 2026-08-10 已整体删除，goods 无独立
 *   更新通道，旧保留逻辑致 Data/webapp/goods 永留首建版本：客户 0.3.24 菜单行2 仍显示
 *   Search Git Kmd inbox / 上下文背包旧 UI 实锤；goods 状态全在 OS 级 sq3/.gaea-state.json/
 *   userData localStorage，目录内零用户数据 → 全量重拷安全），重拷源优先 resources/app/server-app
 *   （webapp 单元增量更新的目标），webapp bundle 仅兜底（bundle 不随增量刷新）。
 */
/** 增量同步（2026-09-24）: source 与 dest 逐文件比对，只拷内容变化者。
 *  比对三级: size+ms 级 mtime（快路径——本函数拷出的文件恒同步源 mtime）→ 回落
 *  size+sha256（历史副本首次）。拷贝后 utimes 校正 dest mtime → 下次升级恒走快路径。
 *  dest 多余文件/目录删除（恢复「干净副本」语义，排除版本戳自身）。返回统计。 */
async function _syncTreeIncremental(src: string, dest: string): Promise<{ copied: number; skipped: number; removed: number }> {
    const crypto = require('crypto') as typeof import('crypto');
    let copied = 0, skipped = 0, removed = 0;
    const _hash = async (p: string): Promise<string> =>
        crypto.createHash('sha256').update(await fs.promises.readFile(p)).digest('hex');
    async function walk(s: string, d: string): Promise<void> {
        await fs.promises.mkdir(d, { recursive: true });
        const entries = await fs.promises.readdir(s, { withFileTypes: true });
        const srcNames = new Set(entries.map(e => e.name));
        for (const ent of entries) {
            const sp = path.join(s, ent.name);
            const dp = path.join(d, ent.name);
            if (ent.isDirectory()) { await walk(sp, dp); continue; }
            let need = true;
            let ss: fs.Stats | null = null;
            try {
                ss = await fs.promises.stat(sp);
                const ds = await fs.promises.stat(dp);
                if (ss.size === ds.size) {
                    // ★ mtime 快路径（2026-09-24）: 本函数拷出的文件已同步源 mtime →
                    //   size+mtime 全同即免读内容（535 文件全读 sha256 → 毫秒级）；
                    //   历史副本（cpSync 无 mtime 语义）自动回落 sha256 一次并校正。
                    if (Math.abs(ss.mtimeMs - ds.mtimeMs) < 2) {
                        need = false;
                    } else {
                        const sh = await _hash(sp);
                        const dh = await _hash(dp);
                        if (sh === dh) {
                            need = false;
                            try { await fs.promises.utimes(dp, ss.atime, ss.mtime); } catch (_) { }
                        }
                    }
                }
            } catch (_) { need = true; }
            if (need) {
                await fs.promises.copyFile(sp, dp);
                if (ss) { try { await fs.promises.utimes(dp, ss.atime, ss.mtime); } catch (_) { } }
                copied++;
            } else { skipped++; }
        }
        // dest 多余文件/目录清理（src 无）——排除版本戳自身（由调用方在收尾写）
        let dents: fs.Dirent[] = [];
        try { dents = await fs.promises.readdir(d, { withFileTypes: true }); } catch (_) { }
        for (const ent of dents) {
            if (srcNames.has(ent.name) || ent.name === '.qqq-webapp-version') { continue; }
            try { await fs.promises.rm(path.join(d, ent.name), { recursive: true, force: true }); removed++; } catch (_) { }
        }
    }
    await walk(src, dest);
    return { copied, skipped, removed };
}

/**
 * 确保本地 webapp 副本存在（r 内 resources/app/server-app 复制到 Data/webapp）。
 * ★ 2026-09-24 增量改造：戳不一致不再「rm 全量重拷」→ 逐文件 mtime+size 增量同步
 *   （异则 sha256 裁决；常态升级只变几十个文件），失败自动回退全量清拷；语义不变（只读运行副本、
 *   零用户数据、干净副本无残留）。异步化后启动序列 await（webapp 先就位再 spawn
 *   组件的时序契约保持），但不再阻塞事件循环。
 */
export async function ensureLocalWebapp(portableRoot: string): Promise<string | null> {
    const localDir = path.join(getDataDir(), 'webapp');
    const manifestId = readManifestId(portableRoot);
    const stampPath = path.join(localDir, '.qqq-webapp-version');

    let stamp = '';
    try { stamp = fs.readFileSync(stampPath, 'utf8').trim(); } catch (_) { }
    const haveLocal = fs.existsSync(path.join(localDir, 'index.html'));

    // 戳一致（且本地完整）→ 直接复用，零拷贝
    if (haveLocal && stamp === manifestId) {
        return localDir;
    }

    // Copy from package — server-app 优先（webapp 单元增量目标），webapp bundle 兜底
    const candidates: string[] = [
        path.join(portableRoot, 'resources', 'app', 'server-app'),
        path.join(portableRoot, 'resources', 'app', 'webapp'),
        path.join(__dirname, 'webapp'),
        path.join(__dirname, '..', 'webapp'),
    ];
    const webappSrc = candidates.find(c => fs.existsSync(path.join(c, 'index.html')));
    if (!webappSrc) { return null; }

    if (haveLocal && stamp !== manifestId) {
        // ★ 增量路径（戳不匹配 = 升级后首启，常态只变几十个文件）
        try {
            const t0 = Date.now();
            const st = await _syncTreeIncremental(webappSrc, localDir);
            fs.writeFileSync(stampPath, manifestId);
            bootLog('webapp: incremental sync (stamp=' + (stamp || '(none)') + ' → ' + manifestId
                + ') copied=' + st.copied + ' skipped=' + st.skipped + ' removed=' + st.removed
                + ' in ' + (Date.now() - t0) + 'ms');
            return localDir;
        } catch (e: any) {
            bootLog('webapp: incremental sync failed — ' + (e.message || e) + ' (fallback: full recopy)');
            try { fs.rmSync(localDir, { recursive: true, force: true }); } catch (_) { }
        }
    } else if (haveLocal) {
        // 副本残缺（戳一致但 index.html 缺失等）→ 全量清拷
        try { fs.rmSync(localDir, { recursive: true, force: true }); } catch (_) { }
    }

    // 全量清拷（首装 / 增量失败回退）
    try {
        fs.cpSync(webappSrc, localDir, { recursive: true });
        try { fs.writeFileSync(stampPath, manifestId); } catch (_) { }
        bootLog('webapp: copied from package → ' + localDir);
        return localDir;
    } catch (e: any) {
        bootLog('webapp: copy failed — ' + (e.message || e));
    }
    return null;
}

/** Register qqqide-webapp:// protocol to serve local webapp files. */
export function registerWebappProtocol(webappDir: string): void {
    if (_webappProtocolRegistered) return;
    _webappProtocolRegistered = true;
    // Lazy-load protocol from electron (available after app.whenReady)
    const _electron = require('electron');
    _electron.protocol.registerFileProtocol(WEBAPP_PROTOCOL, (request: any, callback: any) => {
        try {
            const u = new URL(request.url);
            let rel = decodeURIComponent(u.pathname);
            // strip /qqqide/ prefix
            rel = rel.replace(/^\/qqqide\//, '/');
            if (rel.startsWith('/')) rel = rel.slice(1);
            if (!rel) rel = 'index.html';
            const abs = path.join(webappDir, rel);
            // security: ensure we don't escape webappDir
            if (abs.startsWith(webappDir) && fs.existsSync(abs)) {
                callback({ path: abs });
            } else {
                callback({ error: -6 }); // FILE_NOT_FOUND
            }
        } catch {
            callback({ error: -2 }); // FAILED
        }
    });
}

// ----------------------------------------------------------------------------
// Boot fallback + remote load
// ----------------------------------------------------------------------------
export type BootMode = 'live' | 'cache' | 'fallback';

export async function loadStaticFallback(
    mainWindow: BrowserWindow | null,
    bootConfig: BootConfig,
    portableRoot: string,
    reason: string
): Promise<BootMode> {
    if (!mainWindow) { return 'fallback'; }
    // ★ 启动已完成 → 绝不覆盖已运行的 IDE
    if (bootCompleted) {
        bootLog('fallback: BLOCKED — boot already completed, refusing to replace IDE');
        return 'fallback';
    }
    bootLog('fallback: reason=' + reason);
    const candidates = [
        path.join(__dirname, '..', 'shell', 'boot-fallback.html'),
        path.join(__dirname, 'boot-fallback.html'),
        path.join(portableRoot, 'shell', 'boot-fallback.html'),
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) {
            try {
                await mainWindow.loadFile(p, { query: { url: bootConfig.url, reason } });
            } catch (e) {
                bootLog('fallback: loadFile crashed — ' + (e && (e as Error).message || String(e)));
                // 最后的最后的兜底：data URL
                try { await mainWindow.loadURL('data:text/html,' + encodeURIComponent('<h1>qd (qqqide) offline</h1><p>' + mi('main.boot.restartApp') + '</p>')); } catch (_) { }
            }
            // ★ 离线页 i18n 注入（页面暴露 __qqqApplyLang；注入失败不阻塞）
            try {
                const dict = miDict(['main.boot.noServer', 'main.boot.retry', 'main.boot.portableHint', 'main.boot.firstWait', 'main.boot.connecting', 'main.boot.retrying', 'main.boot.stillFail', 'main.boot.reason', 'main.boot.retryFail']);
                await mainWindow.webContents.executeJavaScript('window.__qqqApplyLang && window.__qqqApplyLang(' + JSON.stringify(dict) + ')');
            } catch (_) { /* ignore */ }
            return 'fallback';
        }
    }
    try { await mainWindow.loadURL('data:text/html,' + encodeURIComponent('<h1>qd (qqqide) offline</h1><p>' + mi('main.boot.restartApp') + '</p>')); } catch (_) { }
    return 'fallback';
}

export async function loadRemoteWithCacheGuard(
    mainWindow: BrowserWindow | null,
    bootConfig: BootConfig,
    timeoutMs: number = 0,
    isDev: boolean = false,
    portableRoot: string = '',
): Promise<{ ok: boolean; mode: BootMode }> {
    if (!mainWindow) { bootLog('remote: no window'); return { ok: false, mode: 'fallback' }; }
    bootLog('remote: loading ' + bootConfig.url + (timeoutMs > 0 ? ' timeout=' + timeoutMs + 'ms' : ''));
    const wc = mainWindow.webContents;
    return new Promise<{ ok: boolean; mode: BootMode }>(resolve => {
        let settled = false;
        let timeoutTimer: NodeJS.Timeout | null = null;
        let panelTimer: NodeJS.Timeout | null = null;
        let progressTickId: NodeJS.Timeout | null = null;
        const PANEL_MAX_MS = 30000;     // 加载面板最多撑 30s
        const writeLoadingStatus = (line: string) => {
            writeBootStatus(portableRoot, line);
        };

        // ── 资源追踪（进度条用）+ 耗时统计 + 冷却期 ──
        let pendingReqs = 0;
        let doneReqs = 0;
        let domReadyFired = false;
        // ★ 请求级日志降级（2026-09-24 修）: boot 收敛后停写「每请求一行」——曾「保留
        //   webRequest 观测动态加载」致整个会话每请求一次 appendFileSync（客户实例
        //   boot.log 129MB 的持续写入源）；收敛后仅 SLOW（>1.5s）/ERR 保留（诊断价值）。
        let _reqLogVerbose = true;
        const session = wc.session;
        const reqStartTimes = new Map<string, number>();
        let cooldownTimer: NodeJS.Timeout | null = null;
        const COOLDOWN_MS = 4000; // 4 秒无新请求 → 真·完成（SPA 动态 import 链）
        // ★ 回环地址请求不参与 boot 追踪（2026-09-14）: goods 本地服务探测
        //   （如 kope-a 面板轮询 127.0.0.1:19820-19829）在服务未运行时是无限
        //   失败重试循环 → 冷却期被永久顶住 + boot.log 日志洪水。boot 面板只
        //   度量页面资源加载；回环探测属运行时行为，与其是否完成无关。
        const _isLoopbackUrl = (u?: string): boolean =>
            !!u && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i.test(u);
        const onBeforeReq = (details: any, cb: any) => {
            if (_isLoopbackUrl(details.url)) { cb({}); return; }
            const now = Date.now();
            reqStartTimes.set(details.url, now);
            pendingReqs++;
            // 冷却期被打断 → 重置计时器
            if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
            if (_reqLogVerbose) {
                const shortUrl = details.url?.slice(0, 100);
                bootLog('webReq: +' + pendingReqs + ' ' + details.resourceType + ' ' + shortUrl);
            }
            cb({});
        };
        const onReqDone = (details: any) => {
            if (_isLoopbackUrl(details.url)) { return; }
            doneReqs++;
            pendingReqs = Math.max(0, pendingReqs - 1);
            const startTime = reqStartTimes.get(details.url);
            const elapsed = startTime ? Date.now() - startTime : -1;
            reqStartTimes.delete(details.url);
            if (elapsed > 1500) {
                bootLog('webReq: SLOW ' + elapsed + 'ms ' + details.resourceType + ' ' + details.url?.slice(0, 80));
            } else if (_reqLogVerbose) {
                bootLog('webReq: ✓' + elapsed + 'ms ' + details.resourceType + ' ' + details.url?.slice(0, 80));
            }
            tryCooldown();
        };
        const onReqErr = (details: any) => {
            if (_isLoopbackUrl(details.url)) { return; }
            pendingReqs = Math.max(0, pendingReqs - 1);
            const startTime = reqStartTimes.get(details.url);
            const elapsed = startTime ? Date.now() - startTime : -1;
            reqStartTimes.delete(details.url);
            bootLog('webReq: ERR ' + elapsed + 'ms ' + details.resourceType + ' ' + details.url?.slice(0, 80));
            tryCooldown();
        };
        const tryCooldown = () => {
            // ★ 收敛后不再空转（2026-09-24 修）: 收敛后每波请求完成都会反复触发
            //   「cooldown started/expired」两条日志 + 4s 定时器循环（轮询场景每 ~20s 一轮）
            if (readyShown) { return; }
            if (pendingReqs === 0 && doneReqs > 0 && !cooldownTimer) {
                bootLog('webReq: cooldown started — pending=0 done=' + doneReqs + ' wait=' + COOLDOWN_MS + 'ms');
                cooldownTimer = setTimeout(() => {
                    bootLog('webReq: cooldown expired — truly done (total=' + doneReqs + ')');
                    onAllReady();
                }, COOLDOWN_MS);
            }
        };

        // ── 加载面板 ──
        const injectLoadingPanel = () => {
            const css = `
                #__qqq_boot_panel{position:fixed;top:0;left:0;right:0;bottom:0;z-index:99999;
                background:#fdf6e3;display:flex;align-items:center;justify-content:center;
                font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
                #__qqq_boot_panel .wrap{text-align:center;max-width:420px;padding:32px}
                #__qqq_boot_panel .spinner{width:36px;height:36px;margin:0 auto 20px;
                border:3px solid #eee8d5;border-top-color:#e69f00;border-radius:50%;
                animation:__qqq_spin .8s linear infinite}
                #__qqq_boot_panel .stage{color:#586e75;font-size:14px;margin-bottom:20px;min-height:20px}
                #__qqq_boot_panel .bar-bg{background:#eee8d5;border-radius:8px;height:8px;overflow:hidden}
                #__qqq_boot_panel .bar-fg{background:linear-gradient(90deg,#e69f00,#cb4b16);height:100%;width:0%;transition:width .3s ease}
                #__qqq_boot_panel .pct{color:#93a1a1;font-size:12px;margin-top:8px}
                @keyframes __qqq_spin{to{transform:rotate(360deg)}}
            `.replace(/\n\s*/g, '');
            const html = '<div id="__qqq_boot_panel"><div class="wrap"><div class="spinner"></div><div class="stage">' + mi('main.boot.connecting') + '</div><div class="bar-bg"><div class="bar-fg" id="__qqq_boot_bar"></div></div><div class="pct" id="__qqq_boot_pct">0%</div></div></div>';
            wc.executeJavaScript(`
                try{
                    // ★ 彻底隐藏 IDE 内容 — 不是遮罩，是完全不显示
                    var hideCSS=document.createElement("style");
                    hideCSS.id="__qqq_boot_hide";
                    hideCSS.textContent="html>body>:not(#__qqq_boot_panel){display:none!important}";
                    document.head.appendChild(hideCSS);
                    // 注入面板
                    var panelCSS=document.createElement("style");
                    panelCSS.textContent=\`${css}\`;document.head.appendChild(panelCSS);
                    var d=document.createElement("div");
                    d.innerHTML=\`${html}\`;document.body.appendChild(d.firstElementChild);
                }catch(_){}
            `).catch(() => { });
        };
        const updateLoadingPanel = (stage: string, pct: number) => {
            writeLoadingStatus(pct + '|' + stage);
            // 翻译文本可含引号 → JS 注入转义（防注入串被破坏）
            const _esc = String(stage).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            wc.executeJavaScript(`
                try{
                    var s=document.getElementById("__qqq_boot_pct");
                    if(s&&s.parentElement){s.textContent="${pct}%"}
                    var b=document.getElementById("__qqq_boot_bar");
                    if(b){b.style.width="${pct}%"}
                    Array.from(document.querySelectorAll("#__qqq_boot_panel .stage")).forEach(function(e){e.textContent="${_esc}"})
                }catch(_){}
            `.replace(/\n\s*/g, '')).catch(() => { });
        };
        const removeLoadingPanel = (): Promise<void> => {
            if (panelTimer) { clearTimeout(panelTimer); panelTimer = null; }
            if (progressTickId) { clearInterval(progressTickId); progressTickId = null; }
            return wc.executeJavaScript(`
                try{
                    var p=document.getElementById("__qqq_boot_panel");if(p)p.remove();
                    var h=document.getElementById("__qqq_boot_hide");if(h)h.remove();
                }catch(_){}
            `).catch(() => { });
        };
        // ★ 亮相通道（2026-09-30 方案 3）: 窗口自创建起保持隐藏（window-manager show:false），
        //   本函数 = 唯一 show 通道。先等渲染层真正抹掉遮罩（removeLoadingPanel 是异步
        //   executeJavaScript，不等则首帧可能闪现加载面板）→ 再 show；400ms 竞态保护
        //  （渲染层忙碌时不无限拖亮相，照常 show）。就绪信号 / 25s 超时 / 渲染崩溃 /
        //   fallback / 10min 兜底，全部收敛于此。
        const _revealWindow = () => {
            Promise.race([
                removeLoadingPanel(),
                new Promise<void>(resolve => setTimeout(resolve, 400)),
            ]).then(() => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    if (!mainWindow.isVisible()) { mainWindow.show(); }
                    // ★ 方案 3 配套: 亮相后恢复默认后台节流（隐藏期在 window-manager 关闭
                    //   节流保初始化全速）——此后窗口后台/最小化的能耗语义与旧版一致。
                    try { mainWindow.webContents.setBackgroundThrottling(true); } catch (_) { }
                    try { mainWindow.focus(); } catch (_) { }
                }
            });
        };
        const updateProgress = () => {
            const total = pendingReqs + doneReqs;
            if (total === 0) { return; }
            const pct = Math.min(94, Math.round(doneReqs / Math.max(total, 1) * 100));
            const stage = pct < 30 ? mi('main.boot.structure')
                : pct < 60 ? mi('main.boot.scripts')
                    : pct < 85 ? mi('main.boot.styles')
                        : mi('main.boot.init');
            updateLoadingPanel(stage, pct);
            // ★ Win7 上 dom-ready/did-stop-loading 均不触发，通过 webReq 冷却期判断完成
            if (pendingReqs === 0 && doneReqs > 0) {
                tryCooldown();
            }
        };
        // ★ 揭幕门控（2026-09-24）: 撤启动面板的时机 = 渲染层「UI 就绪」信号——
        //   窗口亮相的瞬间即已可交互（根治「进去就点聊天框被 init 长任务卡十来秒」）。
        //   任何路径都会撤面板: 信号 / 25s 超时 / 渲染进程崩溃（绝不永久卡启动画面）。
        let readyShown = false;     // onAllReady 防重入
        let _revealed = false;
        let _revealTimer: NodeJS.Timeout | null = null;
        let _rendererReadyHeard = false;
        let _bootReady = false;
        const _revealNow = (reason: string) => {
            if (_revealed) { return; }
            _revealed = true;
            if (_revealTimer) { clearTimeout(_revealTimer); _revealTimer = null; }
            try { ipcMain.removeListener('qqqide:renderer-ready', _onRendererReady); } catch (_) { }
            try { wc.removeListener('render-process-gone', _onRenderGone); } catch (_) { }
            bootLog('reveal: ' + reason + ' — boot panel removed');
            // ★ 方案 3: 窗口自创建起隐藏，唯一亮相点 = 此处（就绪信号 / 25s 超时 / 渲染
            //   崩溃三兜底同收敛）→ 亮相即成品（隐藏期等待观感由 C 启动器小窗承担）。
            _revealWindow();
            _fireUiReady(reason);
        };
        const _onRendererReady = (e: any) => {
            try {
                if (e && e.sender && e.sender.id === wc.id) {
                    _rendererReadyHeard = true;
                    if (_bootReady) { _revealNow('renderer-ready'); }
                }
            } catch (_) { }
        };
        const _onRenderGone = () => { _revealNow('render-gone'); };
        const armRevealGate = () => {
            try { ipcMain.on('qqqide:renderer-ready', _onRendererReady); } catch (_) { }
            try { wc.on('render-process-gone', _onRenderGone); } catch (_) { }
            if (_rendererReadyHeard) { _revealNow('renderer-ready-early'); return; }
            _revealTimer = setTimeout(() => _revealNow('timeout-25s'), 25000);
            bootLog('reveal gate armed (timeout 25s, waiting renderer-ready)');
        };
        const onAllReady = () => {
            if (readyShown) { return; }
            readyShown = true;
            _reqLogVerbose = false;   // ★ 收敛后停逐请求日志（SLOW/ERR 仍记）
            // ★ 最终清理：移除所有后续事件监听
            if (progressTickId) { clearInterval(progressTickId); progressTickId = null; }
            if (panelTimer) { clearTimeout(panelTimer); panelTimer = null; }
            if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
            // ★ 不清理 webRequest — 冷却期确保没有新请求，保留以观测后续动态加载
            wc.removeListener('did-start-navigation', onStartNav);
            wc.removeListener('did-navigate', onNavigate);
            wc.removeListener('dom-ready', onDomReady);
            wc.removeListener('did-finish-load', onFinish);
            wc.removeListener('did-stop-loading', onStopLoading);
            wc.removeListener('did-fail-load', onFail);
            bootLog('remote: all resources loaded + dom-ready → IDE ready');
            updateLoadingPanel(mi('main.boot.starting'), 100);
            writeLoadingStatus('ready');
            // ★ 重要：resolve Promise，否则 30s 超时会把 fallback 盖到 IDE 上
            finish(true, 'live');
            _bootReady = true;
            // ★ 方案 3（2026-09-30）: 资源加载完不再提前 show——窗口保持隐藏，等渲染层
            //   UI 就绪信号由 _revealNow 唯一亮相（launcher 只认「joker 主窗口可见」，
            //   就绪亮相瞬间 C 小窗同步退场；大窗第一帧即完全可交互的成品界面）。
            armRevealGate();
        };

        // ── cleanup & finish ──
        const cleanupWebRequest = () => {
            try { session.webRequest.onBeforeRequest(null as any, null as any); } catch (_) { }
            try { session.webRequest.onCompleted(null as any, null as any); } catch (_) { }
            try { session.webRequest.onErrorOccurred(null as any, null as any); } catch (_) { }
        };
        const finish = (ok: boolean, mode: BootMode) => {
            if (settled) { return; }
            settled = true;
            if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
            // ★ 不要让 finish 移除 dom-ready / did-stop-loading 监听器
            //    这些事件在 did-navigate 之后才异步触发，finish 在 onNavigate 里同步调用
            //    只有 onAllReady() 或 fallback 时才能安全移除
            if (!ok && mode === 'fallback') {
                cleanupWebRequest();
                wc.removeListener('did-start-navigation', onStartNav);
                wc.removeListener('did-navigate', onNavigate);
                wc.removeListener('dom-ready', onDomReady);
                wc.removeListener('did-finish-load', onFinish);
                wc.removeListener('did-stop-loading', onStopLoading);
                wc.removeListener('did-fail-load', onFail);
                // ★ 方案 3: 窗口可能从未显示过 → 走统一亮相通道（先抹遮罩再 show）
                _revealWindow();
                try { wc.stop(); } catch (_) { }
            }
            bootLog('remote: ' + (ok ? 'LOADED' : 'FAILED') + ' mode=' + mode);
            resolve({ ok, mode });
        };

        // ── 事件：启动追踪、注入面板、完成 ──
        const onStartNav = (_e: any, _url: string, _inFrame: boolean, _isMain: boolean) => {
            if (!_isMain) { return; }
            bootLog('remote: did-start-navigation ' + _url);
        };
        const onNavigate = (_e: any, _url: string, httpCode: number) => {
            bootLog('remote: did-navigate http=' + httpCode);
            if (httpCode >= 200 && httpCode < 400) {
                if (!isDev) { injectLoadingPanel(); updateLoadingPanel(mi('main.boot.parsing'), 5); }
                // ★ 时间兜底进度 + 定期状态报告
                let lastPct = 5;
                let tickCount = 0;
                progressTickId = setInterval(() => {
                    tickCount++;
                    // 每 15 秒打一次心跳，知道卡在哪儿
                    if (tickCount % 6 === 0 && !domReadyFired) {
                        bootLog('webReq: heartbeat pending=' + pendingReqs + ' done=' + doneReqs + ' domReadyFired=' + domReadyFired + ' tickPct=' + lastPct);
                    }
                    if (domReadyFired || (pendingReqs === 0 && doneReqs > 0)) {
                        clearInterval(progressTickId!); progressTickId = null; return;
                    }
                    lastPct = Math.min(88, lastPct + 6);
                    const stage = lastPct < 35 ? mi('main.boot.structure')
                        : lastPct < 60 ? mi('main.boot.scripts')
                            : lastPct < 80 ? mi('main.boot.styles')
                                : mi('main.boot.init');
                    updateLoadingPanel(stage, lastPct);
                }, 2500);
                // 10 分钟终极兜底（跨洋弱网 + Win7 极端慢）
                panelTimer = setTimeout(() => {
                    bootLog('remote: ultimate fallback after 10min — force show (pending=' + pendingReqs + ' done=' + doneReqs + ')');
                    updateLoadingPanel(mi('main.boot.almost'), 95);
                    writeLoadingStatus('ready');
                    _revealWindow();
                }, 600000);
                finish(true, 'live');
            } else {
                finish(false, 'fallback');
            }
        };
        const onDomReady = () => {
            bootLog('remote: dom-ready');
            domReadyFired = true;
            // ★ 兜底：webRequest 没追踪到资源时，dom-ready 本身就是强信号
            if (doneReqs === 0) {
                bootLog('remote: dom-ready fallback (no requests tracked) → 90%');
                updateLoadingPanel(mi('main.boot.init'), 90);
            }
            if (pendingReqs === 0) { onAllReady(); }
        };
        const onFinish = () => {
            bootLog('remote: did-finish-load (onload)');
        };
        // ★ did-stop-loading：比 onload/dom-ready 更可靠，浏览器加载指示器停止即触发
        const onStopLoading = () => {
            bootLog('remote: did-stop-loading');
            if (progressTickId) { clearInterval(progressTickId); progressTickId = null; }
            onAllReady();
        };
        const onFail = (_e: any, code: number, desc: string, validatedURL: string, isMain: boolean) => {
            if (!isMain) { return; }
            bootLog('remote: did-fail-load code=' + code + ' desc=' + desc + ' url=' + validatedURL);
            finish(false, 'fallback');
        };

        // ── 兜底超时 ──
        if (timeoutMs > 0) {
            timeoutTimer = setTimeout(() => {
                bootLog('remote: TIMEOUT (did-navigate never fired) after ' + timeoutMs + 'ms');
                finish(false, 'fallback');
            }, timeoutMs);
        }
        // ★ 面板 timer 移到 onNavigate 里 — 不能从函数入口就开始计时

        wc.on('did-start-navigation', onStartNav);
        wc.on('did-navigate', onNavigate);
        wc.on('dom-ready', onDomReady);
        wc.on('did-finish-load', onFinish);
        wc.on('did-stop-loading', onStopLoading);
        wc.on('did-fail-load', onFail);

        // ★ 提前注册 webRequest 追踪 — 在 loadURL 之前，确保捕获所有子资源（无 filter=全量匹配）
        session.webRequest.onBeforeRequest(onBeforeReq as any);
        session.webRequest.onCompleted(onReqDone as any);
        session.webRequest.onErrorOccurred(onReqErr as any);

        // ★ 可重试连接错误：ERR_CONNECTION_REFUSED（dev 服务器抢跑）、ERR_FAILED（Win7 SSL）
        let loadRetries = 0;
        const doLoad = () => {
            mainWindow!.loadURL(bootConfig.url).catch(err => {
                const msg = err && (err as Error).message || String(err);
                bootLog('remote: loadURL error — ' + msg);
                const retryable = /ERR_FAILED|ERR_CONNECTION_REFUSED|ERR_TIMED_OUT|ERR_CONNECTION_RESET/i.test(msg);
                if (retryable && loadRetries < 5) {
                    loadRetries++;
                    bootLog('remote: retry ' + loadRetries + '/5 in 3s…');
                    setTimeout(doLoad, 3000);
                    return;
                }
                finish(false, 'fallback');
            });
        };
        doLoad();
    });
}

// ----------------------------------------------------------------------------
// Boot orchestrator
// ----------------------------------------------------------------------------

/**
 * Compute the effective base URL for loading the webapp.
 * Priority: local webapp bundle (qqqide-webapp://) > remote URL.
 * ★ 2026-09-24: ensureLocalWebapp 已改 async 增量同步——本函数不再自行触发拷贝，
 *   只同步探测已就位的运行副本（启动序在其之前 await ensureLocalWebapp）；
 *   副本缺失 → 回退远程 URL，与旧行为一致。
 */
export function getWebappBaseUrl(portableRoot: string, bootConfig: BootConfig, isDev: boolean): string {
    if (isDev) {
        return 'http://127.0.0.1:8090/qqqide/';
    }
    const localDir = path.join(getDataDir(), 'webapp');
    if (fs.existsSync(path.join(localDir, 'index.html'))) {
        registerWebappProtocol(localDir);
        return WEBAPP_PROTOCOL + '://app/qqqide/index.html';
    }
    return bootConfig.url;
}

export async function bootSequence(
    mainWindow: BrowserWindow | null,
    bootConfig: BootConfig,
    portableRoot: string,
    portableCache: string,
    isDev: boolean,
    isOffline: boolean,
    setLastBootMode: (m: BootMode) => void,
    getLastBootMode: () => BootMode,
): Promise<void> {
    // 0) Init boot file log + clean stale loading-status (from previous run)
    const bootT0 = Date.now();
    initBootLog(path.join(getDataDir(), 'Logs'));
    try { fs.unlinkSync(path.join(portableRoot, 'loading-status')); } catch (_) { }
    writeBootStatus(portableRoot, '0|' + mi('main.boot.firstBoot'));

    // ★ 开发模式：直连本地 dev-server，不走网络
    const DEV_URL = 'http://127.0.0.1:8090/qqqide/';
    if (isDev) {
        bootConfig.url = DEV_URL;
        bootConfig.healthTimeoutMs = 500;  // 本地极快，不等
        bootLog('dev: forced local URL → ' + DEV_URL);
    }
    bootLog('url: ' + bootConfig.url);

    // ★★ 本地 webapp 优先：首次免网秒开，后续从本地加载 + 后台静默更新
    let effectiveUrl = getWebappBaseUrl(portableRoot, bootConfig, isDev);
    if (effectiveUrl.startsWith(WEBAPP_PROTOCOL)) {
        bootLog('local: using bundled webapp (no network needed for first boot)');
    } else {
        bootLog('local: no webapp found, will load from remote');
    }
    const isLocal = effectiveUrl.startsWith(WEBAPP_PROTOCOL);

    // 1) Show fallback — skip if local (instant boot, no "connecting…" needed)
    if (!isLocal) {
        try {
            await loadStaticFallback(mainWindow, bootConfig, portableRoot, 'connecting');
        } catch (e) {
            bootLog('seq: initial fallback crashed — ' + (e && (e as Error).message || String(e)));
        }
        bootLog('phase: fallback-shown ' + (Date.now() - bootT0) + 'ms');
    } else {
        bootLog('local: skipping fallback (instant boot)');
    }

    // 2) 部署根探活 + 候选轮换 — skip if local (local files don't need server)
    //    ★ 主源恒 www；主源不可达（DNS 处置 / 线路故障）→ cnk → direct-cn 依次探活，命中即切。
    let healthy = false;
    if (!isLocal) {
        healthy = isDev ? true : await resolveReachableBase(bootConfig, isOffline);
        effectiveUrl = bootConfig.url;   // 命中候选即生效；全败保持主源（走 fallback，与旧行为一致）
    }

    // ── 缓存破坏: 每次启动带上清单编号（versions.json id），确保加载最新资源 ──
    //    必须在部署根定下来之后做 —— 否则切候选会把 _v 丢掉
    const bootVersion = readManifestId(portableRoot);
    const sep = effectiveUrl.includes('?') ? '&' : '?';
    effectiveUrl = effectiveUrl + sep + '_v=' + encodeURIComponent(bootVersion);
    bootLog('cache-bust: version=' + bootVersion);

    if (isLocal) {
        bootLog('seq: local boot, skipping health check');
    } else if (healthy) {
        bootLog('seq: server OK (' + (Date.now() - bootT0) + 'ms)');
    } else {
        bootLog('seq: server unreachable (' + (Date.now() - bootT0) + 'ms)');
    }

    // 4) Try remote with 15s timeout
    //    loadURL() 会自动替换当前 fallback 页面，用户无缝过渡到正式应用
    const REMOTE_TIMEOUT_MS = 30000;  // 只等 HTML（did-navigate），不等子资源
    const loadConfig = { ...bootConfig, url: effectiveUrl };
    const { ok, mode } = await loadRemoteWithCacheGuard(mainWindow, loadConfig, REMOTE_TIMEOUT_MS, isDev, portableRoot);
    const bootT3 = Date.now();
    if (ok) {
        bootLog('seq: remote OK, boot complete — total ' + (bootT3 - bootT0) + 'ms');
        bootCompleted = true;
        setLastBootMode(mode);
    } else {
        // Reload fallback with actual error reason (was 'connecting' before)
        const reason = healthy ? 'load-failed' : 'no-network-no-cache';
        bootLog('seq: FAILED — staying on fallback, reason=' + reason + ' total ' + (bootT3 - bootT0) + 'ms');
        try {
            await loadStaticFallback(mainWindow, bootConfig, portableRoot, reason);
        } catch (e) {
            bootLog('seq: loadStaticFallback crashed — ' + (e && (e as Error).message || String(e)));
        }
        setLastBootMode('fallback');
    }
}
