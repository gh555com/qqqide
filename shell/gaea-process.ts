// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// gaea-process.ts — 通用 Gaea 进程管理器
// 一切 gaea process-type goods 统一走此模块
//
// Lifecycle 双轨制:
//   'attached'    — 生死 100% 随主窗口。主窗口关闭时强制 taskkill /F /T 清理整棵进程树。
//   'independent' — 独立程序。可由主窗口启动/停止，主窗口退出时也自动清理。
//
// allowMultiple 单例约定 (2026-07-19):
//   true (默认) — 允许多实例
//   false        — 禁止多开。跨 qqqide 窗口 + 脚本自保双重防多开。
//                   PID 文件: Data/alphal/goods/{goodsId}.pid
//                   启动前检查 PID 存活 → 存活则拒绝启动
//                   启动后写 PID 文件 → 退出时清理
//
// Watchdog 高可用 (2026-07-19):
//   对 allowMultiple=false 且自启动开启的 goods，定期检查进程存活。
//   进程死亡 → 自动重启。相当于简单高可用守护。
//
// ★ 跨窗口状态检测 (2026-07-20):
//   isGaeaProcessRunning 通过 PID 文件检测其他窗口启动的进程。
//   _statusListeners 广播到所有 BrowserWindow（非仅 mainWindow）。
// ============================================================================

import { ChildProcess, spawn, execSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { getComponentBin } from './component-checker';
import { interpreterVerdict, getProfile } from './cap-matrix';
import { mi } from './main-i18n';
import { getDataDir, getOsBaseDir } from './portable-paths';

export type GaeaLifecycle = 'attached' | 'independent';

interface ProcEntry {
    proc: ChildProcess | null;
    pid: number | null;
    scriptPath: string;
    lifecycle: GaeaLifecycle;
    allowMultiple: boolean;
}

const _registry = new Map<string, ProcEntry>();
const _watchdogs = new Map<string, NodeJS.Timeout>();
const _osHeartbeats = new Map<string, NodeJS.Timeout>();
const _statusListeners: Array<(goodsId: string, running: boolean, pid: number | null) => void> = [];
let _userDataPath: string | null = null;

/** 设置用户数据目录（启动时由 main.ts 调用，确保跨窗口 PID 文件检测始终可用） */
export function setGaeaUserDataPath(dir: string): void {
    _userDataPath = dir;
}
const _goodsMeta = new Map<string, { allowMultiple: boolean }>();

/** ★ 向 goods 元信息注册表中预填条目（启动时调用），确保跨窗口状态检测不受调用时序影响 */
export function registerGoodsMeta(goodsId: string, allowMultiple: boolean): void {
    _goodsMeta.set(goodsId, { allowMultiple });
}
// ★ 单例冲突标记：进程因互斥锁冲突退出（exit code 100）→ 防止看门狗无限重启
//    Map<goodsId, timestamp> — 30s 冷却期，期内禁止 spawn + 看门狗不重试
const _singletonConflicts = new Map<string, number>();
const SINGLETON_CONFLICT_COOLDOWN_MS = 30000;
// ★ 启动中锁：防并发 startGaeaProcess 竞态（两个调用同时通过 PID 文件检查）
const _startingLocks = new Set<string>();

export function onGaeaProcessStatusChange(cb: (goodsId: string, running: boolean, pid: number | null) => void): void {
    _statusListeners.push(cb);
}

function _notifyStatus(goodsId: string, running: boolean, pid: number | null): void {
    for (const cb of _statusListeners) {
        try { cb(goodsId, running, pid); } catch { /* ignore */ }
    }
}

// ═══════════════════════════════════════════════════════════════
// PID 文件协议 — 跨窗口单例检测
// ═══════════════════════════════════════════════════════════════

function _pidFileDir(userData: string): string {
    const dir = path.join(userData, 'alphal', 'goods');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function _pidFilePath(userData: string, goodsId: string): string {
    return path.join(_pidFileDir(userData), goodsId + '.pid');
}

function _isPidAlive(pid: number): boolean {
    // ★ pid<=0 直接判死（占位状态 pid=0 时 process.kill(0,0) 行为未定义）
    if (!pid || pid <= 0) return false;
    try {
        // ★ process.kill(pid, 0) 跨平台有效：Windows 上底层调 OpenProcess+GetExitCodeProcess，
        //    不依赖 tasklist /FI 语法（部分 Windows 语言/版本下 tasklist /FI 不可用）
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function _checkExistingInstance(userData: string, goodsId: string): { running: boolean; pid?: number } {
    const pidFile = _pidFilePath(userData, goodsId);
    if (!fs.existsSync(pidFile)) return { running: false };

    try {
        const content = fs.readFileSync(pidFile, 'utf-8').trim();
        const pid = parseInt(content.split('\n')[0], 10);
        if (isNaN(pid)) return { running: false };

        if (_isPidAlive(pid)) {
            return { running: true, pid };
        } else {
            // Stale PID file — clean up
            try { fs.unlinkSync(pidFile); } catch { /* ignore */ }
            return { running: false };
        }
    } catch {
        return { running: false };
    }
}

function _writePidFile(userData: string, goodsId: string, pid: number): void {
    try {
        fs.writeFileSync(_pidFilePath(userData, goodsId), `${pid}\n${Date.now()}`, 'utf-8');
    } catch { /* ignore */ }
}

function _removePidFile(userData: string, goodsId: string): void {
    try { fs.unlinkSync(_pidFilePath(userData, goodsId)); } catch { /* ignore */ }
}

// ═══════════════════════════════════════════════════════════════
// OS 级状态文件 — 跨绿色包/跨窗口同步（2026-07-28）
// 路径: C:\Users\{用户}\AppData\Local\{goodsId}\.gaea-state.json
// 与 kope.sq3 / .singleton.lock 同目录，同一套 expanduser 约定
// ═══════════════════════════════════════════════════════════════

function _getOsStateDir(goodsId: string): string {
    const dir = path.join(getOsBaseDir(), goodsId);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function _getOsStatePath(goodsId: string): string {
    return path.join(_getOsStateDir(goodsId), '.gaea-state.json');
}

interface OsGaeaState {
    pid: number;
    autoStart: boolean;
    /** 上次 IDE 退出时该 goods 是否在运行（attached 会话恢复用, 2026-08-09） */
    runningAtExit?: boolean;
    ts: number;
}

function _readOsState(goodsId: string): OsGaeaState | null {
    try {
        const p = _getOsStatePath(goodsId);
        if (!fs.existsSync(p)) return null;
        const raw = fs.readFileSync(p, 'utf-8');
        const data = JSON.parse(raw);
        if (typeof data.pid === 'number' && typeof data.ts === 'number') {
            return { pid: data.pid, autoStart: !!data.autoStart, runningAtExit: !!data.runningAtExit, ts: data.ts };
        }
        return null;
    } catch { return null; }
}

/** 读完整 OS 状态（含 runningAtExit, 启动循环会话恢复用） */
export function getOsGaeaFullState(goodsId: string): OsGaeaState | null {
    return _readOsState(goodsId);
}

/** ★ 出厂默认自动启动（.gaea-state.json 缺失时心跳兜底用, 2026-08-09: 旧 `?? true` 导致手动启动 window-there 被记成 autoStart） */
const _GOODS_DEFAULT_AUTOSTART: Record<string, boolean> = {
    'kope-a': false,
    'window-there': false,
};
function _goodsDefaultAutoStart(goodsId: string): boolean {
    return _GOODS_DEFAULT_AUTOSTART[goodsId] ?? false;
}

/** ★ 记忆重写（2026-08-09）: 进程退出/停止时不再删除状态文件, 保留 autoStart + runningAtExit 记忆 */
function _rewriteOsState(goodsId: string, patch: Partial<OsGaeaState>): void {
    try {
        const cur = _readOsState(goodsId);
        _writeOsState(goodsId, {
            pid: typeof patch.pid === 'number' ? patch.pid : (cur ? cur.pid : 0),
            autoStart: typeof patch.autoStart === 'boolean' ? patch.autoStart : (cur ? cur.autoStart : _goodsDefaultAutoStart(goodsId)),
            runningAtExit: typeof patch.runningAtExit === 'boolean' ? patch.runningAtExit : (cur ? !!cur.runningAtExit : false),
            ts: Date.now(),
        });
    } catch { /* ignore */ }
}

function _writeOsState(goodsId: string, state: OsGaeaState): void {
    try {
        const dir = _getOsStateDir(goodsId);
        const dest = path.join(dir, '.gaea-state.json');
        const tmp = dest + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(state), 'utf-8');
        fs.renameSync(tmp, dest);
    } catch { /* ignore */ }
}



/** 同步 autoStart 到 OS 级状态文件（跨绿色包可见） */
export function syncOsGaeaAutoStart(goodsId: string, autoStart: boolean): void {
    // ★ 状态不存在也创建，保证 toggle 切换跨绿色包立即可见
    // ★ 只写真实存活的 PID：注册表占位 PID 可能已死，写死 PID 会让远端检测误判（F118 修复）
    // ★ 2026-08-09: 保留 runningAtExit 记忆（不因 toggle 而丢）
    const state = _readOsState(goodsId);
    const entry = _registry.get(goodsId);
    let pid = 0;
    if (entry && entry.pid && _isPidAlive(entry.pid)) pid = entry.pid;
    else if (state && _isPidAlive(state.pid)) pid = state.pid;
    _writeOsState(goodsId, { pid, autoStart, runningAtExit: state ? !!state.runningAtExit : false, ts: Date.now() });
}

/** 从 OS 级状态文件读取 autoStart（跨绿色包可见） */
export function getOsGaeaAutoStart(goodsId: string): boolean | null {
    const state = _readOsState(goodsId);
    if (!state) return null;
    return state.autoStart;
}

/** 检查 OS 级状态文件中记录的 PID 是否存活（跨绿色包检测） */
function _checkOsState(goodsId: string): { running: boolean; pid?: number } {
    const state = _readOsState(goodsId);
    if (!state) return { running: false };
    // ★ 过期不清理！超过 60s 未更新 → 仅返回 false，不删文件。
    //    清理会导致心跳进程读到 null 而自杀，或让其他窗口误以为无实例而 spawn。
    //    僵尸文件由心跳进程自己重写覆盖，或由 stopGaeaProcess 显式清理。
    if (Date.now() - state.ts > 60000) {
        return { running: false };
    }
    if (_isPidAlive(state.pid)) {
        return { running: true, pid: state.pid };
    }
    // ★ 不清理！PID 不存活但时间戳新鲜 → 可能是其他进程的短暂死 PID 污染
    //    让心跳进程自己重写。清理会导致心跳进程读到 null 而自杀
    return { running: false };
}

/** 启动 OS 级心跳：每 10s 刷新 ts，保活 */
function _startOsHeartbeat(goodsId: string, pid: number, autoStart: boolean): NodeJS.Timeout {
    // ★ 最终意图铁律：心跳永远不覆写盘上 autoStart（唯一例外：文件完全不存在时用闭包值）
    //   （旧代码 PID 不匹配分支用内存闭包旧值重写 → 多窗口时把用户刚设的 true 打成 false，F118）
    const cur0 = _readOsState(goodsId);
    _writeOsState(goodsId, {
        pid,
        autoStart: cur0 ? cur0.autoStart : autoStart,
        runningAtExit: cur0 ? !!cur0.runningAtExit : false,
        ts: Date.now(),
    });
    const timer = setInterval(() => {
        const current = _readOsState(goodsId);
        // ★ 状态文件丢失或被其他进程污染（PID 不匹配）→ 主动重写，不自杀
        //   重写也必须保留盘上 autoStart（最终意图），禁止用闭包旧值覆写
        if (!current || current.pid !== pid) {
            _writeOsState(goodsId, {
                pid,
                autoStart: current ? current.autoStart : autoStart,
                runningAtExit: current ? !!current.runningAtExit : false,
                ts: Date.now(),
            });
            return;
        }
        _writeOsState(goodsId, { pid, autoStart: current.autoStart, runningAtExit: !!current.runningAtExit, ts: Date.now() });
    }, 10000);
    return timer;
}

// ═══════════════════════════════════════════════════════════════
// OS 级状态文件监听 — 跨 IDE 实例外观秒同步（2026-08-06）
// 原理: fs.watch 监听 C:\Users\{用户}\AppData\Local\{goodsId}\ 目录
//       远端实例启停 → 状态文件增删/重写 → 本实例立即重新评估 →
//       运行态变化才 _notifyStatus 推送（心跳重写值比对去重，零噪音）
//       本实例对远端实例永远是观察者：不 spawn、不干预生命周期
// ═══════════════════════════════════════════════════════════════

const _osWatchers = new Map<string, fs.FSWatcher>();
const _lastOsRunning = new Map<string, { running: boolean; pid: number | null }>();
const _osEvalTimers = new Map<string, NodeJS.Timeout>();
// ★ watcher 自愈（2026-08-06 F22）: error → 指数退避重建；30s 兜底 poll 防静默死亡
const _osWatchRetry = new Map<string, { timer: NodeJS.Timeout; backoff: number }>();
const _osWatchPoll = new Map<string, NodeJS.Timeout>();

function _evaluateOsState(goodsId: string): void {
    const cur = _checkOsState(goodsId);
    const running = cur.running;
    const pid = cur.pid ?? null;
    const prev = _lastOsRunning.get(goodsId);
    // ★ 值比对去重：心跳每 10s 重写文件，但运行态没变 → 不推送
    if (prev && prev.running === running && prev.pid === pid) return;
    _lastOsRunning.set(goodsId, { running, pid });
    if (running) {
        // 远端实例在跑 → 注册表登记（proc=null 占位），绝不 spawn
        if (!_registry.has(goodsId)) {
            _registry.set(goodsId, { proc: null, pid, scriptPath: '', lifecycle: 'independent', allowMultiple: false });
        }
        _notifyStatus(goodsId, true, pid);
    } else {
        const entry = _registry.get(goodsId);
        // ★ 本地进程存活 → 状态文件只是瞬时空窗（远端清理/心跳间隙），不误报
        if (entry && entry.proc && !entry.proc.killed) return;
        // 远端已停 → 清理 proc=null 占位（本地真实进程由 exit handler 管）
        if (entry && !entry.proc) _registry.delete(goodsId);
        _notifyStatus(goodsId, false, null);
    }
}

function _debouncedEvalOsState(goodsId: string): void {
    const t = _osEvalTimers.get(goodsId);
    if (t) clearTimeout(t);
    _osEvalTimers.set(goodsId, setTimeout(() => {
        _osEvalTimers.delete(goodsId);
        _evaluateOsState(goodsId);
    }, 200));
}

/** 启动 OS 级状态文件监听（app 就绪时对全部单例 goods 调用） */
export function startOsStateWatch(goodsId: string): void {
    // ★ 30s 兜底 poll 总是启动：watcher 静默死亡（目录被删/句柄失效且无 error 事件）
    //    也有界收敛；_evaluateOsState 值比对去重，零推送噪音（F22 决定）
    if (!_osWatchPoll.has(goodsId)) {
        const poll = setInterval(() => _evaluateOsState(goodsId), 30000);
        _osWatchPoll.set(goodsId, poll);
    }
    if (_osWatchers.has(goodsId)) return;
    try {
        const dir = _getOsStateDir(goodsId); // 确保目录存在
        const watcher = fs.watch(dir, (_evt, filename) => {
            // ★ 有事件 = watcher 活着 → 取消挂起的重建退避
            const retry = _osWatchRetry.get(goodsId);
            if (retry) { clearTimeout(retry.timer); _osWatchRetry.delete(goodsId); }
            const name = filename ? String(filename) : '';
            if (name === '.gaea-state.json' || name === '.gaea-state.json.tmp') {
                _debouncedEvalOsState(goodsId);
            }
        });
        // ★ error（目录被删等）→ 关闭 → 指数退避重建 1s→2s→…→30s cap
        watcher.on('error', () => {
            console.warn('[gaea-process] os-state watch error, rebuild: ' + goodsId);
            _closeOsStateWatch(goodsId);
            const cur = _osWatchRetry.get(goodsId);
            const delay = cur ? Math.min(cur.backoff * 2, 30000) : 1000;
            const timer = setTimeout(() => {
                _osWatchRetry.delete(goodsId);
                startOsStateWatch(goodsId);
            }, delay);
            _osWatchRetry.set(goodsId, { timer, backoff: delay });
        });
        _osWatchers.set(goodsId, watcher);
        console.log('[gaea-process] os-state watch started: ' + goodsId);
    } catch (e: any) {
        console.warn('[gaea-process] os-state watch failed: ' + goodsId + ' — ' + (e.message || e) + ' (30s poll fallback active)');
    }
    // 初始评估：远端已在跑 → 立即绿（不等 poll）
    _evaluateOsState(goodsId);
}

function _closeOsStateWatch(goodsId: string): void {
    const w = _osWatchers.get(goodsId);
    if (w) { try { w.close(); } catch { /* ignore */ } _osWatchers.delete(goodsId); }
    const t = _osEvalTimers.get(goodsId);
    if (t) { clearTimeout(t); _osEvalTimers.delete(goodsId); }
}

/** 完全停止监听（清理时用）：watcher + 重建退避 + 兜底 poll 全停 */
function _stopOsStateWatch(goodsId: string): void {
    _closeOsStateWatch(goodsId);
    const r = _osWatchRetry.get(goodsId);
    if (r) { clearTimeout(r.timer); _osWatchRetry.delete(goodsId); }
    const p = _osWatchPoll.get(goodsId);
    if (p) { clearInterval(p); _osWatchPoll.delete(goodsId); }
}

// ═══════════════════════════════════════════════════════════════
// OS 级 Goods 设置持久化（跨绿色包）
// 路径: C:\Users\{用户}\AppData\Local\{goodsId}\.gaea-settings.json
// ═══════════════════════════════════════════════════════════════

function _getOsSettingsPath(goodsId: string): string {
    return path.join(_getOsStateDir(goodsId), '.gaea-settings.json');
}

export function getGoodsSetting(goodsId: string, key: string): any {
    try {
        const p = _getOsSettingsPath(goodsId);
        if (!fs.existsSync(p)) return undefined;
        const raw = fs.readFileSync(p, 'utf-8');
        const data = JSON.parse(raw);
        return data[key];
    } catch { return undefined; }
}

export function setGoodsSetting(goodsId: string, key: string, value: any): void {
    try {
        const p = _getOsSettingsPath(goodsId);
        const dir = _getOsStateDir(goodsId);
        let data: any = {};
        if (fs.existsSync(p)) {
            try { data = JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { /* use empty */ }
        }
        data[key] = value;
        const tmp = p + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data), 'utf-8');
        fs.renameSync(tmp, p);
    } catch { /* ignore */ }
}

export function getAllGoodsSettings(goodsId: string): Record<string, any> {
    try {
        const p = _getOsSettingsPath(goodsId);
        if (!fs.existsSync(p)) return {};
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch { return {}; }
}

// ═══════════════════════════════════════════════════════════════
// 脚本路径解析
// ═══════════════════════════════════════════════════════════════

function _resolveGoodsScript(portableRoot: string, scriptPath: string): string {
    // ① Data/webapp/ — packaged green pack, hot-updated via u pipeline
    const dataWebapp = path.join(getDataDir(), 'webapp');
    const p1 = path.join(dataWebapp, scriptPath);
    if (fs.existsSync(p1)) return p1;

    // ② resources/app/engines/ — old r payload location (backward compat)
    const oldRel = scriptPath.replace(/^goods\//, '');
    const p2 = path.join(portableRoot, 'resources', 'app', 'engines', oldRel);
    if (fs.existsSync(p2)) return p2;

    // ③ server-app/ — dev mode (project root)
    const p3 = path.join(portableRoot, 'server-app', scriptPath);
    if (fs.existsSync(p3)) return p3;

    // ④ Fallback: Data/webapp/ (may not exist yet but will after hot update)
    return p1;
}

// ═══════════════════════════════════════════════════════════════
// 进程枚举兜底链 — wmic → PowerShell Get-WmiObject（2026-08-06 F22）
// wmic: Win7–Win11 23H2 自带；Win11 24H2+ 已移除 → 降级 PS。
// Get-WmiObject 是 PS 2.0 核心 cmdlet（Win7 出厂可用，铁律 §十四 基线）。
// 仅暴力兜底路径使用（低频），返回 [{pid, cmdline}]，全失败返回 []。
// ═══════════════════════════════════════════════════════════════
function _enumPythonProcs(): Array<{ pid: number; cmdline: string }> {
    const attempts: Array<{ run: () => string; parse: (line: string) => { pid: number; cmdline: string } | null }> = [
        {
            // ① wmic /format:csv — 实测列序 Node,CommandLine,ProcessId（PID 在行尾）
            run: () => execSync(
                'wmic process where "name like \'%python%\'" get ProcessId,CommandLine /format:csv',
                { windowsHide: true, timeout: 5000 }
            ).toString('utf8'),
            parse: (line) => {
                const m = line.match(/^[^,]*,(.*),(\d+)\s*$/);
                if (!m) return null;
                const pid = parseInt(m[2], 10);
                return (pid > 0 && m[1].trim()) ? { pid, cmdline: m[1].trim() } : null;
            },
        },
        {
            // ② PowerShell Get-WmiObject（PS 2.0 兼容）— 输出 "PID,cmdline"
            run: () => execSync(
                'powershell -NoProfile -Command "Get-WmiObject Win32_Process -Filter \\"Name like \'%python%\'\\" | ForEach-Object { $_.ProcessId.ToString() + \',\' + $_.CommandLine }"',
                { windowsHide: true, timeout: 5000 }
            ).toString('utf8'),
            parse: (line) => {
                const m = line.match(/^(\d+),(.+)$/);
                if (!m) return null;
                const pid = parseInt(m[1], 10);
                return (pid > 0 && m[2].trim()) ? { pid, cmdline: m[2].trim() } : null;
            },
        },
    ];
    // ★ 探活已证明 PowerShell 在本机起不来/不退 → 不再拿它做兜底（否则每次枚举白等一个超时）
    if (interpreterVerdict(getProfile(), 'powershell')) { attempts.length = 1; }
    for (const a of attempts) {
        const out: Array<{ pid: number; cmdline: string }> = [];
        try {
            for (const line of a.run().split(/\r?\n/)) {
                const parsed = a.parse(line);
                if (parsed) out.push(parsed);
            }
            if (out.length > 0) return out; // 该级拿到进程 → 不再降级
        } catch { /* try next */ }
    }
    return [];
}

// ═══════════════════════════════════════════════════════════════
// 进程启动 / 停止
// ═══════════════════════════════════════════════════════════════

export function startGaeaProcess(
    portableRoot: string,
    goodsId: string,
    scriptPath: string,
    runtime: string = 'python',
    lifecycle: GaeaLifecycle = 'attached',
    allowMultiple: boolean = true
): { ok: boolean; pid?: number; error?: string; alreadyRunning?: boolean } {
    const userData = getDataDir();
    _userDataPath = userData;
    _goodsMeta.set(goodsId, { allowMultiple });

    // ★ 用户主动重试 → 清除冲突标记（无视冷却）
    _singletonConflicts.delete(goodsId);

    // ★ 单例冲突冷却中 → 拒绝启动（防 0.1s 频闪，给另一实例的心跳时间恢复）
    const conflictTs = _singletonConflicts.get(goodsId);
    if (conflictTs && (Date.now() - conflictTs) < SINGLETON_CONFLICT_COOLDOWN_MS) {
        console.log('[' + goodsId + '] singleton conflict cooldown active — skip spawn');
        return { ok: false, error: mi('main.gaea.anotherRunning') };
    }

    // ★ 内存锁防并发竞态：同一 goodsId 同时只能有一个 start 调用
    if (_startingLocks.has(goodsId)) {
        console.log('[' + goodsId + '] start already in progress — skip');
        return { ok: false, error: mi('main.gaea.starting') };
    }
    _startingLocks.add(goodsId);

    try {
    // ★ 单例检测: allowMultiple=false → 检查 PID 文件
    if (!allowMultiple) {
        const existing = _checkExistingInstance(userData, goodsId);
        if (existing.running) {
            console.log('[' + goodsId + '] already running pid=' + existing.pid + ' — skip');
            // 记录到内存注册表（watchdog 需要）
            if (!_registry.has(goodsId)) {
                _registry.set(goodsId, {
                    proc: null, pid: existing.pid || null,
                    scriptPath, lifecycle, allowMultiple
                });
            }
            return { ok: true, pid: existing.pid, alreadyRunning: true };
        }
        // ★ 跨绿色包检测：OS 级状态文件（C 盘锁，防 dev + 绿色包同时 spawn）
        const osCheck = _checkOsState(goodsId);
        if (osCheck.running) {
            console.log('[' + goodsId + '] already running pid=' + osCheck.pid + ' (OS-state) — skip spawn, sync status');
            if (!_registry.has(goodsId)) {
                _registry.set(goodsId, {
                    proc: null, pid: osCheck.pid || null,
                    scriptPath, lifecycle, allowMultiple
                });
            }
            // ★ 秒同步：立即推送运行态（不等 5s poll）
            _lastOsRunning.set(goodsId, { running: true, pid: osCheck.pid ?? null });
            _notifyStatus(goodsId, true, osCheck.pid ?? null);
            return { ok: true, pid: osCheck.pid, alreadyRunning: true };
        }
    }

    // If already running (in-memory), return existing
    const existingMem = _registry.get(goodsId);
    if (existingMem && existingMem.proc && !existingMem.proc.killed) {
        return { ok: true, pid: existingMem.pid || undefined };
    }

    // Resolve runtime binary
    let exe: string | null = null;
    if (runtime === 'python') {
        exe = getComponentBin(portableRoot, 'python');
        if (!exe) return { ok: false, error: mi('main.gaea.noPython') };
        // ★ Windows: 优先同级 pythonw.exe —— GUI 子系统永不分配控制台窗口（黑框根治，2026-09-20）。
        //   不可用 python.exe + windowsHide:true 替代：libuv 对含 fd 继承的 stdio 会跳过 CREATE_NO_WINDOW
        //   （本 spawn 的 stdout/stderr 重定向到日志 fd），且 windowsHide 附带 SW_HIDE 副作用。
        if (process.platform === 'win32') {
            const pyw = path.join(path.dirname(exe), 'pythonw.exe');
            if (fs.existsSync(pyw)) exe = pyw;
        }
    } else {
        const binFromComponent = getComponentBin(portableRoot, runtime);
        if (binFromComponent) {
            exe = binFromComponent;
        } else {
            return { ok: false, error: mi('main.gaea.runtimeMissing', { p: runtime }) };
        }
    }

    // Resolve script path (scriptPath like "goods/kope-a/q3.py")
    const fullPath = _resolveGoodsScript(portableRoot, scriptPath);
    if (!fs.existsSync(fullPath)) {
        return { ok: false, error: mi('main.gaea.scriptMissing', { p: fullPath }) };
    }

    try {
        // ★ mac 修复（2026-09-16）: 旧式 lastIndexOf('\\') 在 POSIX 路径（全 '/'）上返回 -1
        //   → cwd 变空串（spawn 行为未定义）。path.dirname 双平台正确。
        const cwd = path.dirname(fullPath);
        const isDetached = (lifecycle === 'independent');
        const pidFile = _pidFilePath(userData, goodsId);

        // ★ 传递 --pid-file 给脚本，脚本层面自保防多开
        const args = ['-u', fullPath];
        if (!allowMultiple) {
            args.push('--pid-file', pidFile);
        }

        // ★ Qt 防护: 显式指定插件路径 + 运行时 DLL 目录（防客户电脑缺 VC++ 运行时）
        // ★ mac/linux（2026-09-16/2026-10-05）: 运行时为 PySide6，插件在 site-packages/PySide6/Qt/plugins
        const pyEngineDir = path.dirname(exe);
        const qtPluginDir = (process.platform === 'darwin' || process.platform === 'linux')
            ? path.join(pyEngineDir, 'site-packages', 'PySide6', 'Qt', 'plugins')
            : path.join(pyEngineDir, 'site-packages', 'PySide2', 'plugins');
        const envExt: any = {
            PYTHONUNBUFFERED: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONPATH: cwd,
            // ★ OPENBLAS_NUM_THREADS=1（详铁律 §9.5）: numpy 导入按核数建 OpenBLAS 线程缓冲
            //   （实测 ~750MB 提交/进程，驻留仅 ~13MB）；goods 不做 BLAS 计算，单线程零代价
            OPENBLAS_NUM_THREADS: '1',
        };
        // ★ linux（2026-10-05）: goods 钉在 XWayland（xcb）——与 Electron 主窗（X11）同域。
        //   实锤：Wayland 会话下 Qt6 默认选 wayland 平台 → goods 的剪贴板/窗口系统与
        //   Electron（X11）分裂 → kope-a 监控不到主程序写入的剪贴板（捕获恒 0）。
        //   xcb 经 XWayland 恒可用（GNOME/KDE Wayland 会话默认起 XWayland）。
        if (process.platform === 'linux') {
            envExt.QT_QPA_PLATFORM = 'xcb';
        }
        if (fs.existsSync(qtPluginDir)) {
            envExt.QT_PLUGIN_PATH = qtPluginDir;
            envExt.QT_QPA_PLATFORM_PLUGIN_PATH = qtPluginDir;
        }
        // 把 python 引擎目录加入 PATH，确保 VC++ 运行时 DLL (msvcp140/vcruntime140) 可被 Qt 插件找到
        envExt.PATH = pyEngineDir + path.delimiter + (process.env.PATH || '');

        // ★ 输出落盘（2026-09-16）: mac 无控制台 + 原 stdio:'ignore' 使崩溃现场不可见 →
        //   统一追加 Data/Logs/goods-{id}.log（超 2MB 轮换重开），远程/事后可查
        let logFd = -1;
        let stdioOpt: any = 'ignore';
        try {
            const logDir = path.join(userData, 'Logs');
            fs.mkdirSync(logDir, { recursive: true });
            const logPath = path.join(logDir, 'goods-' + goodsId + '.log');
            try { if (fs.statSync(logPath).size > 2 * 1024 * 1024) { fs.unlinkSync(logPath); } } catch { /* not exists */ }
            logFd = fs.openSync(logPath, 'a');
            stdioOpt = ['ignore', logFd, logFd];
        } catch { logFd = -1; stdioOpt = 'ignore'; }

        let proc: ChildProcess;
        try {
            proc = spawn(exe, args, {
                stdio: stdioOpt,
                windowsHide: false,
                cwd: cwd,
                env: { ...process.env, ...envExt },
                detached: isDetached,
            });
        } finally {
            if (logFd >= 0) { try { fs.closeSync(logFd); } catch { /* ignore */ } }
        }

        const entry: ProcEntry = { proc, pid: proc.pid || null, scriptPath: fullPath, lifecycle, allowMultiple };
        _registry.set(goodsId, entry);

        console.log('[' + goodsId + '] spawned pid=' + entry.pid + ' lifecycle=' + lifecycle +
            (allowMultiple ? '' : ' [singleton]'));

        // ★ 写 PID 文件（脚本也会写，双写保底）
        if (!allowMultiple && entry.pid) {
            _writePidFile(userData, goodsId, entry.pid);
            // ★ OS 级状态文件 + 心跳（跨绿色包同步）
            // ★ 2026-08-09: 缺失时按出厂默认（旧 `?? true` 会让手动启动的 window-there 被记成 autoStart=true）
            const autoStart = _readOsState(goodsId)?.autoStart ?? _goodsDefaultAutoStart(goodsId);
            _osHeartbeats.set(goodsId, _startOsHeartbeat(goodsId, entry.pid, autoStart));
        }

        // ★ 通知渲染层状态变更
        _notifyStatus(goodsId, true, entry.pid);

        proc.on('exit', (code, signal) => {
            console.log('[' + goodsId + '] exited code=' + code + ' signal=' + signal);
            if (!allowMultiple) {
                // ★ exit code 100 = 互斥锁冲突（另一实例已运行，可能来自其他 IDE）
                //   pid 文件属于真实进程，不能删除
                if (code === 100) {
                    _singletonConflicts.set(goodsId, Date.now());
                    // ★ 仅当 OS 状态文件中的 PID 匹配本死进程时才清理（防御性）。
                    //    正常情况下本进程从未写入 OS 状态（心跳延迟 2s，exit 100 先到），
                    //    清理会误删另一实例的心跳文件 → 跨绿色包检测失效 → 看门狗无限重试。
                    //    (2026-08-09: 改为记忆重写而非删除, 不丢 autoStart)
                    const curState = _readOsState(goodsId);
                    if (curState && curState.pid === entry.pid) {
                        _rewriteOsState(goodsId, { pid: 0 });
                    }
                    console.log('[' + goodsId + '] singleton conflict — watchdog blocked (exit 100)');
                    // ★ 立即重新评估远端运行态（exit 100 = 远端占锁在跑 → 外观直接绿）
                    _evaluateOsState(goodsId);
                } else {
                    // 正常退出 → 删除 PID 文件; OS 级状态改为记忆重写（保留 autoStart/runningAtExit, 2026-08-09）
                    _removePidFile(userData, goodsId);
                    _rewriteOsState(goodsId, { pid: 0 });
                }
            }
            // 停止 OS 级心跳
            const hb = _osHeartbeats.get(goodsId);
            if (hb) { clearInterval(hb); _osHeartbeats.delete(goodsId); }
            _registry.delete(goodsId);
            _notifyStatus(goodsId, false, null);
        });

        proc.on('error', (err) => {
            console.error('[' + goodsId + '] proc error:', err);
            if (!allowMultiple) {
                _removePidFile(userData, goodsId);
                _rewriteOsState(goodsId, { pid: 0 });
            }
            const hb = _osHeartbeats.get(goodsId);
            if (hb) { clearInterval(hb); _osHeartbeats.delete(goodsId); }
            _registry.delete(goodsId);
            _notifyStatus(goodsId, false, null);
        });

        return { ok: true, pid: entry.pid || undefined };
    } catch (e: any) {
        return { ok: false, error: mi('main.gaea.startFail', { err: e.message || e }) };
    }
    } finally {
        _startingLocks.delete(goodsId);
    }
}

export function stopGaeaProcess(goodsId: string, rememberExitState = true): { ok: boolean; error?: string } {
    // ★ 用户主动停止 → 清除单例冲突标记
    _singletonConflicts.delete(goodsId);
    // ★ 最终意图为关（autoStart=false）→ 本地看门狗立即卸下，停止后不再被拉起
    //   （跨窗口残留看门狗 ≤5s 自行自卸，见 startGaeaWatchdog 最终意图门）
    if (getOsGaeaAutoStart(goodsId) === false) {
        stopGaeaWatchdog(goodsId);
    }
    const entry = _registry.get(goodsId);

    // ★ 路径 A: 内存里有活跃 proc → 直接杀
    if (entry && entry.proc && !entry.proc.killed) {
        try {
            if (process.platform === 'win32' && entry.pid) {
                try {
                    execSync(`taskkill /F /T /PID ${entry.pid}`, { windowsHide: true, timeout: 10000 });
                } catch { /* already exited */ }
            } else {
                try {
                    process.kill(-entry.pid!, 'SIGTERM');
                } catch {
                    entry.proc.kill('SIGKILL');
                }
            }
            _registry.delete(goodsId);
            console.log('[' + goodsId + '] path A killed pid=' + entry.pid);
        } catch (e: any) {
            console.warn('[' + goodsId + '] path A failed:', e.message);
        }
    }

    // ★ 路径 B: PID 文件杀 (即使路径 A 已执行也跑，防同一个 goodsId 有多个进程)
    _registry.delete(goodsId);
    if (_userDataPath) {
        const existing = _checkExistingInstance(_userDataPath, goodsId);
        if (existing.running && existing.pid) {
            try {
                if (process.platform === 'win32') {
                    execSync(`taskkill /F /T /PID ${existing.pid}`, { windowsHide: true, timeout: 10000 });
                } else {
                    process.kill(existing.pid, 'SIGKILL');
                }
                console.log('[' + goodsId + '] path B killed pid=' + existing.pid);
            } catch { /* ignore */ }
        }
        _removePidFile(_userDataPath, goodsId);
    }

    // ★ 状态文件记忆重写（2026-08-09）: 用户主动停止 → runningAtExit=false（下次启动不恢复）
    //   IDE 退出清理（rememberExitState=false）→ 不动文件（cleanup 已写好 runningAtExit=true）
    if (rememberExitState) {
        _rewriteOsState(goodsId, { pid: 0, runningAtExit: false });
    }
    const hb = _osHeartbeats.get(goodsId);
    if (hb) { clearInterval(hb); _osHeartbeats.delete(goodsId); }

    // ★ 路径 C: 暴力扫描 — 无论前两路是否成功，都扫一遍全杀
    if (process.platform === 'win32') {
        let killed = 0;
        for (const p of _enumPythonProcs()) {
            if (p.cmdline.includes(goodsId + '/q3.py') || p.cmdline.includes(goodsId + '\\q3.py')) {
                try {
                    execSync(`taskkill /F /PID ${p.pid}`, { windowsHide: true, timeout: 10000 });
                    killed++;
                    console.log('[' + goodsId + '] path C killed pid=' + p.pid);
                } catch { /* ignore */ }
            }
        }
        if (killed > 0 || entry) {
            console.log('[' + goodsId + '] brute-force: ' + killed + ' process(es) killed');
        }
    }

    _notifyStatus(goodsId, false, null);
    return { ok: true };
}

export function isGaeaProcessRunning(goodsId: string): boolean {
    const entry = _registry.get(goodsId);
    if (entry && entry.proc && !entry.proc.killed) return true;
    // ★ 跨窗口（同绿色包）：通过 PID 文件检测其他窗口启动的进程
    const meta = _goodsMeta.get(goodsId);
    if (meta && !meta.allowMultiple && _userDataPath) {
        const existing = _checkExistingInstance(_userDataPath, goodsId);
        if (existing.running) return true;
    }
    // ★ 跨绿色包：通过 OS 级状态文件检测其他绿色包启动的进程
    if (meta && !meta.allowMultiple) {
        const osCheck = _checkOsState(goodsId);
        if (osCheck.running) return true;
    }
    // ★ 终极兜底：扫全量 Python 进程（OS 级状态文件缺失/过期时的最后防线）
    if (meta && !meta.allowMultiple && process.platform === 'win32') {
        for (const p of _enumPythonProcs()) {
            if ((p.cmdline.includes(goodsId + '/q3.py') || p.cmdline.includes(goodsId + '\\q3.py'))
                && _isPidAlive(p.pid)) {
                return true;
            }
        }
    }
    return false;
}

export function getGaeaProcessPid(goodsId: string): number | null {
    const entry = _registry.get(goodsId);
    if (entry && entry.pid) return entry.pid;
    // ★ 从 OS 级状态文件获取 PID（跨绿色包）
    const osState = _readOsState(goodsId);
    if (osState && _isPidAlive(osState.pid)) return osState.pid;
    // ★ 进程枚举兜底（wmic → PS 双级链）
    if (process.platform === 'win32') {
        for (const p of _enumPythonProcs()) {
            if (p.cmdline.includes(goodsId + '/q3.py') || p.cmdline.includes(goodsId + '\\q3.py')) {
                return p.pid;
            }
        }
    }
    return null;
}

export function cleanupAllGaeaProcesses(): void {
    console.log('[gaea-process] cleanupAll — ' + _registry.size + ' process(es)');
    stopAllGaeaWatchdogs();
    // 停所有 OS 级心跳 + 状态文件监听
    _osHeartbeats.forEach((timer, goodsId) => {
        clearInterval(timer);
        // ★ 2026-08-09 会话恢复记忆: attached 且本进程存活 → runningAtExit=true（下次启动恢复运行）;
        //   independent（detached 仍存活）→ 文件原样保留（pid 有效, 其他实例仍可追踪）
        const entry = _registry.get(goodsId);
        if (entry && entry.proc && !entry.proc.killed && entry.lifecycle === 'attached') {
            _rewriteOsState(goodsId, { pid: 0, runningAtExit: true });
        }
    });
    _osHeartbeats.clear();
    _osWatchers.forEach((_w, goodsId) => _stopOsStateWatch(goodsId));
    _registry.forEach((entry, goodsId) => {
        // ★ 跨绿色包：远端实例（proc=null）不属于本 IDE，退出时禁止连带杀死
        if (entry.proc) {
            console.log('[gaea-process] cleaning ' + goodsId + ' (pid=' + entry.pid + ', lifecycle=' + entry.lifecycle + ')');
            // ★ rememberExitState=false: 状态记忆已由上方心跳循环写好, stop 不再覆盖
            stopGaeaProcess(goodsId, false);
        } else {
            console.log('[gaea-process] cleanup skip remote-owned: ' + goodsId + ' pid=' + entry.pid);
            _registry.delete(goodsId);
        }
    });
    // ★ 兜底：遍历所有已知 process-type goods，无论是否在 _registry 中，确保 path B/C 能杀到
    //    （远端实例在跑 → 跳过，跨绿色包共存）
    const ALL_PROCESS_GOODS = ['kope-a', 'window-there'];
    for (const gid of ALL_PROCESS_GOODS) {
        if (!_registry.has(gid)) {
            // ★ 远端实例在跑 → 跳过，跨绿色包共存
            if (_checkOsState(gid).running) {
                console.log('[gaea-process] cleanupAll skip remote-owned: ' + gid);
                continue;
            }
            console.log('[gaea-process] cleanupAll brute-force: ' + gid);
            // ★ 会话恢复标记仅在进程真实运行中时写入（F118）:
            //   已手动停止/从未启动 → 绝不标记，否则下次启动又把进程拉回来
            const osState = _readOsState(gid);
            const wasRunning = !!(osState && osState.pid > 0 && _isPidAlive(osState.pid));
            if (gid === 'window-there' && wasRunning) {
                _rewriteOsState(gid, { pid: 0, runningAtExit: true });
            }
            try { stopGaeaProcess(gid, false); } catch { /* ignore */ }
        }
    }
    // ★ 最终兜底：直接杀所有 kope-a/window-there 的 python 进程（防 detached 残留）
    if (process.platform === 'win32') {
        for (const p of _enumPythonProcs()) {
            const lower = p.cmdline.toLowerCase();
            if (lower.includes('kope-a') || lower.includes('window-there')) {
                // ★ 远端实例在跑 → 不杀（跨绿色包共存）
                const gid = lower.includes('kope-a') ? 'kope-a' : 'window-there';
                if (_checkOsState(gid).running) continue;
                try {
                    execSync(`taskkill /F /PID ${p.pid}`, { windowsHide: true, timeout: 10000 });
                    console.log('[gaea-process] cleanupAll final-kill pid=' + p.pid + ' (' + p.cmdline.trim() + ')');
                } catch { /* ignore */ }
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════
// Watchdog 高可用 — 对 allowMultiple=false 且自启动的 goods
// ═══════════════════════════════════════════════════════════════

/**
 * 启动看门狗：每 5s 检查进程是否存活，死亡则自动重启。
 * 仅对 allowMultiple=false 的 goods 有意义（单例 + 高可用）。
 */
export function startGaeaWatchdog(
    portableRoot: string,
    goodsId: string,
    scriptPath: string,
    runtime: string = 'python',
    lifecycle: GaeaLifecycle = 'attached'
): void {
    const userData = getDataDir();

    // 防重复
    stopGaeaWatchdog(goodsId);

    const timer = setInterval(() => {
        // ★ 最终意图门（F118）: 任一窗口最后一次人工操作把 autoStart 设为 false
        //   → 本看门狗立即自卸，绝不违逆用户意图反复拉活（旧代码：● 永远关不掉）
        const osAuto = getOsGaeaAutoStart(goodsId);
        if (osAuto === false) {
            console.log('[watchdog:' + goodsId + '] final intent autoStart=false — self-disarm');
            stopGaeaWatchdog(goodsId);
            return;
        }
        // ★ 单例冲突冷却中 → 不重试（30s 冷却防频闪）
        const conflictTs = _singletonConflicts.get(goodsId);
        if (conflictTs && (Date.now() - conflictTs) < SINGLETON_CONFLICT_COOLDOWN_MS) {
            return;
        }
        // ★ 冷却过期 → 清除标记，允许下次尝试
        if (conflictTs) {
            _singletonConflicts.delete(goodsId);
        }
        // ★ 先检查 OS 级状态（跨绿色包），再检查本地 PID 文件
        const osCheck = _checkOsState(goodsId);
        const existing = _checkExistingInstance(userData, goodsId);
        // ★ OS 级状态显示另一实例在运行 → 不重启，仅同步外观
        if (osCheck.running) {
            _evaluateOsState(goodsId); // 值比对去重，秒级推送 ●
            return;
        }
        if (!existing.running && !osCheck.running) {
            console.log('[watchdog:' + goodsId + '] process not running, restarting...');
            _removePidFile(userData, goodsId);
            _rewriteOsState(goodsId, { pid: 0 }); // ★ 保留 autoStart 记忆 (2026-08-09)
            _registry.delete(goodsId);
            const result = startGaeaProcess(portableRoot, goodsId, scriptPath, runtime, lifecycle, false);
            if (result.ok) {
                console.log('[watchdog:' + goodsId + '] restarted pid=' + result.pid);
            } else {
                console.log('[watchdog:' + goodsId + '] restart failed:', result.error);
            }
        }
    }, 5000);

    _watchdogs.set(goodsId, timer);
    console.log('[watchdog:' + goodsId + '] started');
}

export function stopGaeaWatchdog(goodsId: string): void {
    const timer = _watchdogs.get(goodsId);
    if (timer) {
        clearInterval(timer);
        _watchdogs.delete(goodsId);
        console.log('[watchdog:' + goodsId + '] stopped');
    }
}

export function stopAllGaeaWatchdogs(): void {
    _watchdogs.forEach((timer, goodsId) => {
        clearInterval(timer);
        console.log('[watchdog:' + goodsId + '] stopped (cleanup)');
    });
    _watchdogs.clear();
}
