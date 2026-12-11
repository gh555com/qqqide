// ============================================================================
// qz-spawn.ts
// Unified spawn entry (qz subsystem).
//
// Tier 1: ghrun.exe  — Rust, full anti-hang, primary
// Tier 2: Node        — child_process.spawn, always-available fallback
//
// Protocol contract:
//   in : {cmd, args, cwd, env, timeout, stallMs, captureOutput}
//   out: {exitCode, stdout, stderr, killReason, tier, pid, durationMs}
//
// ghrun anti-hang (surpasses runner.py):
//   - deadline + stall watchdogs (100ms granularity)
//   - Windows: CREATE_NEW_PROCESS_GROUP + CREATE_NO_WINDOW + taskkill /F /T
//   - POSIX:   process_group(0) → killpg via kill -9 -<pid> + fallback
//   - Output safety-net at IPC level (64KB) — AI-facing limit is in tools.js
// ============================================================================

import { spawn as cpSpawn, execSync, execFile, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { ipcMain } from 'electron';
import { getPythonDir } from './py-broker';
import {
    CapProfile, ProbeRunner,
    initCapMatrix, runProbes, profileFresh, getProfile, trustedProfile,
    interpreterVerdict, poisonOf, poisonHint, effectiveDeadline, recordOutcome,
    profileText, PROBE_HARD_MS, POISON_DEADLINE_MS,
} from './cap-matrix';

// Output safety-net cap: prevents huge stdout/stderr from inflating IPC payloads.
// This is NOT the AI-facing limit — that lives in tools.js (OUTPUT_DEFAULT / OUTPUT_MAX).
// Set generously (64KB) so it never interferes with the AI-facing cap.
const MAX_OUTPUT = 65536;
function _capOutput(r: SpawnResult): SpawnResult {
    if (r.stdout.length > MAX_OUTPUT) { r.stdout = r.stdout.slice(0, MAX_OUTPUT) + '\n...(truncated)'; }
    if (r.stderr.length > MAX_OUTPUT) { r.stderr = r.stderr.slice(0, MAX_OUTPUT); }
    return r;
}

// ── 在飞调度注册表（tag → 树杀句柄）────────────────────────────────────────
//   渲染层 AI 工具（run_command）在 brief.tag 登记 → 用户停止/强杀时经
//   qqqide:qz:kill 按标签立即树杀在飞子进程（不等失速看门狗收尸）。
//   正常收尾自动注销；标签由调用方生成、全局唯一。
const _liveSpawnTags = new Map<string, () => void>();

// ── System-level hard limits (defense-in-depth against runaway commands) ──
const SYSTEM_MAX_TIMEOUT = 7_200_000;  // 2h — no command runs longer than this
const MEM_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;  // 2GB — kill if child exceeds this

// ── 进程树内存（字节）：一次枚举 + 树内求和 ─────────────────────────────
//   为什么不用 PowerShell：本机的 PowerShell 本身就可能起不来/不退（探活会告诉你），
//   拿被诊断对象给自己做体检 = 每 15s 多挂一个进程。
//   Windows 走 wmic（Win7~Win11 自带；Win11 24H2 移除后自动降级为「不体检」）；
//   POSIX 走 ps -Ao（BSD 与 GNU 同参数），深树在 JS 里求和（禁用 ps --ppid 只算一层）。
function _treeMemBytes(rootPid: number): Promise<number> {
    const isWin = process.platform === 'win32';
    const bin = isWin ? 'wmic' : 'ps';
    const args = isWin
        ? ['process', 'get', 'ProcessId,ParentProcessId,WorkingSetSize', '/format:csv']
        : ['-Ao', 'pid=,ppid=,rss='];
    return new Promise((resolve) => {
        execFile(bin, args, { windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
            (err, stdout) => {
                if (err || !stdout) { resolve(-1); return; }
                try {
                    const kids = new Map<number, number[]>();
                    const self = new Map<number, number>();
                    const lines = String(stdout).split(/\r?\n/);
                    if (isWin) {
                        // csv 表头顺序固定为字母序：Node,ParentProcessId,ProcessId,WorkingSetSize
                        for (const ln of lines) {
                            const p = ln.trim().split(',');
                            if (p.length < 4) { continue; }
                            const ppid = parseInt(p[1], 10);
                            const pid2 = parseInt(p[2], 10);
                            const ws = parseInt(p[3], 10);
                            if (!isFinite(pid2)) { continue; }
                            if (isFinite(ws)) { self.set(pid2, ws); }
                            if (isFinite(ppid)) {
                                const a = kids.get(ppid) || [];
                                a.push(pid2);
                                kids.set(ppid, a);
                            }
                        }
                    } else {
                        for (const ln of lines) {
                            const p = ln.trim().split(/\s+/);
                            if (p.length < 3) { continue; }
                            const pid2 = parseInt(p[0], 10);
                            const ppid = parseInt(p[1], 10);
                            const rssKb = parseInt(p[2], 10);
                            if (!isFinite(pid2)) { continue; }
                            if (isFinite(rssKb)) { self.set(pid2, rssKb * 1024); }
                            if (isFinite(ppid)) {
                                const a = kids.get(ppid) || [];
                                a.push(pid2);
                                kids.set(ppid, a);
                            }
                        }
                    }
                    if (!self.has(rootPid)) { resolve(-1); return; }
                    let total = 0;
                    const stack = [rootPid];
                    const seen = new Set<number>();
                    while (stack.length) {
                        const cur = stack.pop() as number;
                        if (seen.has(cur)) { continue; }
                        seen.add(cur);
                        total += self.get(cur) || 0;
                        const ch = kids.get(cur);
                        if (ch) { for (const c of ch) { stack.push(c); } }
                    }
                    resolve(total);
                } catch { resolve(-1); }
            });
    });
}

/** Memory guard: async polls process tree (5s first check, 15s subsequent).
 *  Kills if total memory > limit. Only used by nodeTier (ghrun has native Job Object).
 *  ★ 两道保险：枚举器连绡 2 次拿不到数 → 自动停用（宁可没有体检，也不要每 15s 挂一个进程）。 */
function _startMemGuard(pid: number, killFn: () => void, limit: number): { stop: () => void } | null {
    if (!pid || limit <= 0) return null;
    let stopped = false;
    let misses = 0;

    const poll = () => {
        if (stopped) return;
        _treeMemBytes(pid).then((bytes) => {
            if (stopped) { return; }
            if (bytes < 0) {
                misses++;
                if (misses >= 2) {
                    try { console.warn('[qz] mem-guard: 进程树枚举不可用，本次运行停用内存体检（截止时间保护仍然有效）'); } catch (_) { }
                    stopped = true;
                    return;
                }
            } else if (bytes > limit) {
                misses = 0;
                try { console.warn(`[qz] mem-guard: pid ${pid} tree at ${(bytes / 1024 / 1024).toFixed(0)}MB > ${(limit / 1024 / 1024).toFixed(0)}MB, killing tree`); } catch (_) { }
                killFn();
                stopped = true;
                return;
            } else {
                misses = 0;
            }
            setTimeout(poll, 15000);
        }).catch(() => { misses++; setTimeout(poll, 15000); });
    };
    setTimeout(poll, 5000);
    return { stop: () => { stopped = true; } };
}

// Windows built-in commands (not real executables; need cmd /c wrapper)
const IS_WIN = process.platform === 'win32';
const WIN_BUILTINS = new Set([
    'dir', 'type', 'echo', 'copy', 'del', 'erase', 'set', 'cd', 'chdir',
    'md', 'mkdir', 'rmdir', 'rd', 'ren', 'rename', 'move', 'cls',
    'date', 'time', 'ver', 'vol', 'path', 'prompt', 'title', 'color',
    'assoc', 'ftype', 'pushd', 'popd', 'mklink', 'fc', 'comp',
    'find', 'findstr', 'more', 'sort', 'start',
]);

// Shell metacharacters for QUOTING args (full set).
// & and ; are valid in URL query strings — we don't wrap in cmd/sh for these,
// because cmd /c strips outer quotes and exposes & as command separator.
const SHELL_META_RE = /[|&;<>]/;
// Subset that requires shell interpretation (pipe, redirect).
// Only | < > trigger wrapping in cmd /c or sh -c.
const SHELL_WRAP_RE = /[|<>]/;

/** Normalize brief before dispatch.
 *  ① Wrap commands needing shell (| < >) in cmd /c (Win) or sh -c (Unix).
 *     & and ; in args (URLs etc.) are passed directly — no shell wrapping.
 *  ② Wrap Windows builtins (dir, type, etc.) with cmd /c. */
function _normalizeBrief(brief: { cmd: string; args?: string[]; shell?: boolean }): void {
    if (!brief.cmd) { return; }

    var cmdLower = brief.cmd.toLowerCase();

    // ★ 2026-08-18: Windows shell 整串命令统一前置 chcp 65001 — 根治 GBK 乱码
    //   cmd 默认代码页 936：中文输出是 GBK 字节 → nodeTier/ghrun 按 UTF-8 解码 → �
    //   附带收益：命令不再以引号开头 → 规避 cmd /S 的引号剥离陷阱（"C:\Program Files\..." 开头类）
    //   局限：type/findstr 输出 GBK 文件内容仍按原字节（AI 读文件请用 read_file）
    if (IS_WIN && brief.shell === true && !/^chcp\s+/i.test(cmdLower)) {
        brief.cmd = 'chcp 65001 >nul & ' + brief.cmd;
        cmdLower = 'chcp 65001 >nul & ' + cmdLower;
    }

    // ① Only wrap for | < > (pipes/redirects). & ; in args pass through directly.
    var hasMeta = SHELL_WRAP_RE.test(brief.cmd);
    if (!hasMeta && brief.args) {
        for (var i = 0; i < brief.args.length; i++) {
            if (SHELL_WRAP_RE.test(brief.args[i])) { hasMeta = true; break; }
        }
    }

    // cmd/c 开头的命令（AI 显式 cmd /c "..."）不再包装——整串交给 shell:true
    // 单层引号执行（Node 拼装 cmd.exe /d /s /c "整串"），再包装会嵌套 cmd /c 崩坏
    var isSelfCmd = cmdLower === 'cmd' || cmdLower === 'cmd.exe' || /^cmd(\.exe)?\s+\/c(\s|$)/.test(cmdLower);
         if (hasMeta && !isSelfCmd && cmdLower !== 'sh' && brief.shell !== false) {
        if (IS_WIN) {
            // ★ Windows: 不再 cmd /c 包装 + ^ 转义（引号模式下 ^ 转义失效、新 cmd 实例继承
            //   spawn cwd → cd /d 失效 + 相对路径落错目录）。整串原样留在 brief.cmd 里，
            //   由执行层自己拼 cmd.exe /d /s /c "整串"（单层引号 → cd 生效）。
            //   ★ 注：整串命令实际由 node 层执行（分派器见 _spawnCore 的 shell:true 分支）。
            return;
        }
        // POSIX: sh -c 包装（argv 直传，无引号剥离问题）
        var fullCmd = brief.cmd;
        if (brief.args && brief.args.length) {
            var quoted = brief.args.map(function(a: string) {
                if (/\s/.test(a) || SHELL_META_RE.test(a)) return '"' + a.replace(/"/g, '\\"') + '"';
                return a;
            });
            fullCmd += ' ' + quoted.join(' ');
        }
        brief.cmd = 'sh';
        brief.args = ['-c', fullCmd];
        brief.shell = false;
        return;
    }

    // ② Windows builtins
    if (IS_WIN && WIN_BUILTINS.has(cmdLower)) {
        brief.args = ['/c', brief.cmd, ...(brief.args || [])];
        brief.cmd = 'cmd';
        brief.shell = false;
    }
}

export interface SpawnBrief {
    cmd: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    timeout?: number;          // hard deadline ms (default 60_000)
    stallMs?: number;          // kill when no stdout/stderr for this long
    captureOutput?: boolean;   // capture stdout/stderr (default true)
    killOnDisconnect?: boolean;// kill child when parent exits (default true)
    shell?: boolean;           // use shell=true (default false; only true when cmd contains spaces and args missing)
    inheritEnv?: boolean;      // merge process.env (default true)
    /** ★ 在飞取消标签（渲染层 AI 工具）：登记树杀句柄 → 支持 qqqide:qz:kill 立即中止 */
    tag?: string;
    /** ★ 外部取消钩子（2026-09-21）：spawn 成功即回调持有 {pid,kill}——长任务（ffmpeg 转码等）可中途树杀 */
    onProc?: (h: { pid?: number; kill: () => void }) => void;
    /** ★ 流式 stdout（2026-10-02）：逐块回传（不缓冲不截断）+ pause/resume 背压句柄；
     *  存在本钩子时强制 nodeTier（ghrun 只有终局整包，无逐块回传）。stdout 结果恒为空串。 */
    onStdoutChunk?: (d: Buffer, ctl: { pause: () => void; resume: () => void }) => void;
    /** ★ 一次性 stdin 数据（2026-12-10）：写入后立即 end；存在本字段时强制 nodeTier（ghrun 协议无 stdin 通道）。
     *  用途：把内存产物（离线渲染出的 PCM 等）直接喴给 ffmpeg，免先落一个大中间文件。 */
    stdinData?: Buffer;
    /** ★ 预算（2026-12-10）：到点仍未结束 → 不杀，交还控制权、进程转后台作业（status='parked'）。
     *  缺省/0 = 不启用（旧语义：一直等到退出）；仍受 timeout 硬上限约束。 */
    budgetMs?: number;
    /** ★ 作业 id（渲染层用 spawnTag 同值：用户点停止时同一张标签就能杀掉转入后台的那条命令） */
    jobId?: string;
    /** ★ 运行日志落点：stdout 原样追加，stderr 落 logPath+'.err'；缺省不落盘 */
    logPath?: string;
    /** ★ 跳过能力闸（仅供探活自己用：要测「能不能跑」就不能先被「上次测出不能跑」拦住） */
    noCapGate?: boolean;
}

export interface SpawnResult {
    exitCode: number;          // -1 means killed / spawn error
    stdout: string;
    stderr: string;
    /** unavailable = 探活已证明这个解释器本机起不来（没真跑，当场短路）；user = 用户点了「结束」 */
    killReason: '' | 'deadline' | 'stall' | 'disconnect' | 'mem-guard' | 'spawn-error' | 'unavailable' | 'user';
    /** 给模型的行动建议（能力画像/毒名单命中）——工具层必须原样转述 */
    hint?: string;
    tier: 'ghrun' | 'node';
    pid?: number;
    durationMs: number;
    /** 'parked' = 预算到点、进程仍在跑（结果里带 jobId，用 qqqide:qz:job 追问/结束） */
    status?: 'exited' | 'parked';
    jobId?: string;
    logPath?: string;
    logErrPath?: string;
    /** 树杀后仍确认存活的 pid（点杀失败必须报出来，禁假装杀干净） */
    survivedPids?: number[];
    /** 距最后一次输出的毫秒数（parked 结果用：静默多久 = 事实，不是猜测） */
    silentMs?: number;
}
// ── Persist mode (long-lived process, e.g. LSP servers) ──

export interface PersistBrief {
    cmd: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    /** Idle timeout ─ kill if no message received for this many ms (0 = no timeout) */
    idleTimeout?: number;
    inheritEnv?: boolean;
}

export interface PersistHandle {
    pid: number;
    alive: () => boolean;

    /** Write a line to process stdin (appends \n). */
    send: (line: string) => void;

    /** Register handler for stdout lines (one JSON-RPC message per call). */
    onData: (handler: (data: string) => void) => void;

    /** Register handler for stderr output. */
    onStderr: (handler: (data: string) => void) => void;

    /** Register handler for process exit. */
    onExit: (handler: (code: number | null) => void) => void;

    /** Graceful shutdown: close stdin, wait for exit, then force-kill. */
    shutdown: () => Promise<void>;

    /** Force-kill immediately. */
    kill: () => void;
}



// ---------------------------------------------------------------------------
// Tier resolution helpers
// ---------------------------------------------------------------------------

let _ghrunBinCache: string | null | undefined = undefined; // undefined=未探测

function resolveGhrunBin(appRoot?: string): string | null {
    if (_ghrunBinCache !== undefined) { return _ghrunBinCache; }
    const env = process.env.QQQIDE_QDIR_GHRUN;
    if (env && fs.existsSync(env)) { _ghrunBinCache = env; return env; }
    // also probe portable convention: $QQQIDE_QDIR/ghrun.exe
    const qdir = process.env.QQQIDE_QDIR;
    if (qdir) {
        const ext = process.platform === 'win32' ? '.exe' : '';
        const p = path.join(qdir, 'ghrun' + ext);
        if (fs.existsSync(p)) { _ghrunBinCache = p; return p; }
    }
    // also probe engines/ghrun.exe under app root (both layouts:
    // dev 项目根 engines/ 与绿色包 resources/app/engines/)
    if (appRoot) {
        const ext = process.platform === 'win32' ? '.exe' : '';
        for (const p of [
            path.join(appRoot, 'engines', 'ghrun' + ext),
            path.join(appRoot, 'resources', 'app', 'engines', 'ghrun' + ext),
        ]) {
            if (fs.existsSync(p)) { _ghrunBinCache = p; return p; }
        }
    }
    // ★ mac .app 布局兜底（2026-09-19）: getAppRoot()=Contents/MacOS → 上面两候选全落空
    //   （engines 实挂 Contents/Resources/app/engines，相对符号链接 → qqqide-data/engines）。
    //   缺此兜底 → mac 上 ghrun 恒 null → 全部命令落 nodeTier（Job Object 内存保护失效）。
    try {
        const ap = require('electron').app.getAppPath();
        const ext = process.platform === 'win32' ? '.exe' : '';
        const p = path.join(ap, 'engines', 'ghrun' + ext);
        if (fs.existsSync(p)) { _ghrunBinCache = p; return p; }
    } catch { /* electron 不可用（dev 早期）忽略 */ }
    _ghrunBinCache = null;
    return null;
}

// ---------------------------------------------------------------------------
// 运行日志 + 后台作业（唯一内核）
//   三条不变量（改这里先读）：
//   ① 任何 await 必须有出口 —— 退出/预算/杀不动三路都能落定；
//   ② 任何 kill 之后必须有裁决 —— 验活再落定，杀不干净的 pid 如实回传；
//   ③ 任何静默必须能被读出 —— 字节边跑边落盘，结果里带 logPath + 尾巴。
// ---------------------------------------------------------------------------

interface RunJobRec {
    jobId: string;
    pid?: number;
    proc: ChildProcess;
    logPath: string;
    logErrPath: string;
    startedAt: number;
    lastIOAt: number;
    tag?: string;
    exited: boolean;
    exitCode?: number | null;
    killReason?: string;
    capTimer?: NodeJS.Timeout;
    /** stdout 累计字节（在飞进度用：UI 靠它回答「到底有没有在动」） */
    stdoutBytes?: number;
    /** 在飞取消钩子（作业表里的 kill 走它 → 统一裁决机负责 killReason/验活/落定） */
    kill?: (reason?: string) => void;
}

const _runJobs = new Map<string, RunJobRec>();
const RUN_JOB_MAX = 16;

function _decodeBytes(buf: Buffer): string {
    if (process.platform !== 'win32') { return buf.toString('utf8'); }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { try { return new TextDecoder('gbk').decode(buf); } catch { return buf.toString('utf8'); } }
}

/** 读日志尾巴（用于「还在跑 / 刚死」两种状态的事实回答） */
function _tailText(p: string, maxBytes: number): string {
    if (!p) { return ''; }
    try {
        const st = fs.statSync(p);
        const from = Math.max(0, st.size - maxBytes);
        const len = st.size - from;
        if (len <= 0) { return ''; }
        const fd = fs.openSync(p, 'r');
        const buf = Buffer.alloc(len);
        try { fs.readSync(fd, buf, 0, len, from); } finally { fs.closeSync(fd); }
        return _decodeBytes(buf);
    } catch { return ''; }
}

function _pruneRunJobs(): void {
    if (_runJobs.size <= RUN_JOB_MAX) { return; }
    const dead = [..._runJobs.values()].filter(j => j.exited).sort((a, b) => a.startedAt - b.startedAt);
    for (const j of dead) {
        if (_runJobs.size <= RUN_JOB_MAX) { break; }
        _runJobs.delete(j.jobId);
    }
}

function _pidAlive(pid?: number): boolean {
    if (!pid) { return false; }
    try { process.kill(pid, 0); return true; } catch { return false; }
}

/** 按 pid 树杀（作业级；与 nodeTier 内的 killTree 同语义，供 IPC 使用） */
function _treeKillByPid(pid?: number): void {
    if (!pid) { return; }
    try {
        if (process.platform === 'win32') {
            cpSpawn('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true });
        } else {
            try { process.kill(-pid, 'SIGKILL'); }
            catch { try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ } }
        }
    } catch { /* ignore */ }
}

function _jobStatusPayload(rec: RunJobRec): any {
    const now = Date.now();
    return {
        ok: true,
        jobId: rec.jobId,
        pid: rec.pid || 0,
        running: !rec.exited,
        exitCode: rec.exited ? (rec.exitCode == null ? -1 : rec.exitCode) : null,
        killReason: rec.killReason || '',
        elapsedMs: now - rec.startedAt,
        silentMs: Math.max(0, now - rec.lastIOAt),
        stdoutBytes: rec.stdoutBytes || 0,
        logPath: rec.logPath,
        logErrPath: rec.logErrPath,
        stdoutTail: _tailText(rec.logPath, 8192),
        stderrTail: _tailText(rec.logErrPath, 4096),
    };
}

/**
 * 作业表唯一取数口（IPC · 命令卡实时条 · 真机验收 · 单测四路共用）。
 *   {op:'status', jobId} → 在飞/已结态：running / elapsedMs / silentMs / stdoutBytes / 日志与尾巴
 *   {op:'kill',   jobId} → 树杀这一条 + 验活（在飞走同一裁决机，killReason=user）
 *   {op:'list'}           → 当前作业表（上限 16，已结束的供追问）
 * 铁律：只说实话——杀不干净必回 stillAlive，查不到作业必回 ok:false（禁编造状态）。
 */
export async function qzJobOp(req: any): Promise<any> {
    const op = String((req && req.op) || '');
    const jobId = String((req && req.jobId) || '');
    if (op === 'list') {
        return {
            ok: true,
            items: [..._runJobs.values()].map(rec => ({
                jobId: rec.jobId, pid: rec.pid || 0, running: !rec.exited,
                elapsedMs: Date.now() - rec.startedAt,
                silentMs: Math.max(0, Date.now() - rec.lastIOAt),
                stdoutBytes: rec.stdoutBytes || 0,
                tag: rec.tag || '',
            })),
        };
    }
    const rec = jobId ? _runJobs.get(jobId) : undefined;
    if (!rec) { return { ok: false, error: 'no such job: ' + jobId }; }
    if (op === 'kill') {
        // 在飞作业走统一裁决机（killReason=user → 结果文本会说清「用户结束」，并带上已存输出）；
        // parked 作业的 promise 已落定，只能直接树杀（killReason 由记录带出）。
        if (rec.kill) { try { rec.kill('user'); } catch { _treeKillByPid(rec.pid); } }
        else { _treeKillByPid(rec.pid); }
        rec.killReason = rec.killReason || 'user';
        const t0 = Date.now();
        while (!rec.exited && Date.now() - t0 < 2000) {
            await new Promise(r => setTimeout(r, 100));
        }
        return { ..._jobStatusPayload(rec), killed: true, stillAlive: !rec.exited };
    }
    return _jobStatusPayload(rec);
}

/**
 * 退场收口（before-quit 调用）：把所有「在飞 / 已转后台」的作业杀掉并验活。
 *
 * 为什么必须有：park（到点交还控制权）的前提是「宿主还活着」——IDE 退出后没人能查询、
 * 没人能结束、也没人执行那 2h 硬上限；那条命令就成了无主孤儿（占文件锁、占 CPU、
 * 日志还在涨）。所以退场 = 收口，而不是「交给操作系统」。
 *
 * 铁律：杀不干净的 pid 必须如实上报（crash-net + 日志），禁假装干净。
 */
export async function killAllRunJobs(reason = 'quit'): Promise<{ total: number; killed: number; survivors: number[] }> {
    const recs = [..._runJobs.values()].filter(r => !r.exited);
    for (const rec of recs) {
        try { if (rec.kill) { rec.kill(reason); } else { _treeKillByPid(rec.pid); } }
        catch { _treeKillByPid(rec.pid); }
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 2000) {
        if (!recs.some(r => !r.exited && _pidAlive(r.pid))) { break; }
        await new Promise(r => setTimeout(r, 80));
    }
    const survivors = recs.filter(r => _pidAlive(r.pid)).map(r => Number(r.pid) || 0).filter(Boolean);
    if (survivors.length) {
        try {
            require('./crash-net').crashNetLog({
                q: 'qz-job-quit', reason, total: recs.length, survivors,
                jobs: recs.map(r => ({ id: r.jobId, pid: r.pid, tag: r.tag, log: r.logPath })),
            });
        } catch { /* 记账失败不阻断退场 */ }
        try { console.warn('[qz] quit 收口未杀干净: ' + survivors.join(',')); } catch { /* ignore */ }
    }
    return { total: recs.length, killed: recs.length - survivors.length, survivors };
}

// ---------------------------------------------------------------------------
// Tier 2: Node child_process spawn (always available)
// ---------------------------------------------------------------------------

function nodeTier(brief: SpawnBrief, appRoot: string): Promise<SpawnResult> {
    return new Promise<SpawnResult>((resolve) => {
        const start = Date.now();
        const args = brief.args || [];
        // A1: cap all timeouts at SYSTEM_MAX_TIMEOUT (2h hard ceiling)
        const rawTimeout = brief.timeout != null ? brief.timeout : 60_000;
        const timeoutMs = rawTimeout > 0 ? Math.min(rawTimeout, SYSTEM_MAX_TIMEOUT) : SYSTEM_MAX_TIMEOUT;
        const stallMs = brief.stallMs != null ? brief.stallMs : 0;
        const capture = brief.captureOutput !== false;
        const inheritEnv = brief.inheritEnv !== false;
        const useShell = brief.shell === true;

        const env: NodeJS.ProcessEnv = inheritEnv ? { ...process.env, ...(brief.env || {}) } : { ...(brief.env || {}) };

        let proc: ChildProcess;
        try {
            proc = cpSpawn(brief.cmd, args, {
                cwd: brief.cwd || appRoot,
                windowsHide: true,
                shell: useShell,
                env,
                detached: process.platform !== 'win32', // POSIX: own process group
                // ★ 2026-12-10：stdin 默认 'ignore'——旧实现是常开管道，任何读 stdin 的命令
                //   （more / pause / git 凭据提示 / 交互壳）都在等一个永远不会到来的 EOF。
                //   只有明确要喂数据（stdinData）时才开管道。
                stdio: [brief.stdinData ? 'pipe' : 'ignore', 'pipe', 'pipe'],
            });
        } catch (err: any) {
            return resolve({
                exitCode: -1,
                stdout: '',
                stderr: String(err && err.message || err),
                killReason: 'spawn-error',
                tier: 'node',
                durationMs: Date.now() - start,
            });
        }

        let killed = false;
        let killReason: SpawnResult['killReason'] = '';
        let cancelledByTag = false;
        let lastIOAt = Date.now();

        // ★ 2026-08-18: 输出改 Buffer 收集 + UTF-8→GBK 兜底解码。
        //   Windows cmd 代码页 936 时中文输出是 GBK；chcp 65001 前缀后是 UTF-8。
        //   兜底仅在 chcp 未生效/GBK 文件内容直出时兜住，杜绝 � 乱码。
        const _winDecode = (chunks: Buffer[]): string => {
            const buf = Buffer.concat(chunks);
            if (process.platform !== 'win32') { return buf.toString('utf8'); }
            try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
            catch { try { return new TextDecoder('gbk').decode(buf); } catch { return buf.toString('utf8'); } }
        };
        let stdoutBuf: Buffer[] = [];
        let stderrBuf: Buffer[] = [];

        // ★ 2026-12-10 运行日志（证据先行）：字节边跑边落盘，内存只是缓存。
        //   进程被杀 / 转后台 / shell 自己崩掉，日志都在；结果里回 logPath。
        const logPath = brief.logPath || '';
        const logErrPath = logPath ? (logPath + '.err') : '';
        let logStream: fs.WriteStream | null = null;
        let logErrStream: fs.WriteStream | null = null;
        if (logPath) {
            try {
                fs.mkdirSync(path.dirname(logPath), { recursive: true });
                logStream = fs.createWriteStream(logPath, { flags: 'a' });
                logStream.on('error', () => { /* 日志失败绝不影响命令本身 */ });
                logErrStream = fs.createWriteStream(logErrPath, { flags: 'a' });
                logErrStream.on('error', () => { /* ignore */ });
            } catch { logStream = null; logErrStream = null; }
        }

        // ★ 预算（park）：到点不杀，交还控制权，进程转后台作业
        const budgetMs = brief.budgetMs && brief.budgetMs > 0 ? brief.budgetMs : 0;
        let promiseSettled = false;   // promise 已落定（parked 之后子进程仍活）
        let childExited = false;
        let jobRec: RunJobRec | null = null;
        let reapTimer: NodeJS.Timeout | null = null;
        let budgetTimer: NodeJS.Timeout | null = null;

        // ★ 在飞登记（2026-12-10）——「一条命令能不能被看见、能不能被单独结束」的地基。
        //   旧行为：作业表只在预算到点（park）时才登记 → 命令到点前 UI 没有 id 可问，
        //   用户只能干等（这正是「命令卡实时计时 + 单条命令停止钮」做不下去的根因）。
        //   现在：带 jobId 的 spawn 一创建就进表，进度可用、可杀；退出后仍保留供追问（LRU ≤ 16）。
        const liveJobId = (brief.jobId || '').trim();
        if (liveJobId) {
            jobRec = {
                jobId: liveJobId, pid: proc.pid, proc, logPath, logErrPath,
                startedAt: start, lastIOAt, tag: brief.tag, exited: false, stdoutBytes: 0,
            };
            _runJobs.set(liveJobId, jobRec);
            _pruneRunJobs();
        }

        const killTree = () => {
            if (!proc.pid) { return; }
            try {
                if (process.platform === 'win32') {
                    // Tree kill: taskkill /F /T /PID <pid>
                    cpSpawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true });
                } else {
                    try { process.kill(-proc.pid, 'SIGKILL'); }
                    catch { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
                }
            } catch { /* ignore */ }
        };

        // ★ 外部取消钩子（2026-09-21）：调用方持有 kill 句柄（长任务中途取消 → 树杀）
        if (brief.onProc) {
            try { brief.onProc({ pid: proc.pid, kill: killTree }); } catch { /* ignore */ }
        }
        // ★ 在飞登记（tag）：停止任务时经 qqqide:qz:kill 树杀本进程（渲染层 AI 工具用）
        if (brief.tag) {
            _liveSpawnTags.set(brief.tag, () => { cancelledByTag = true; killTree(); });
        }

        if (proc.stdout) {
            if (brief.onStdoutChunk) {
                // ★ 流式模式：逐块回传（不落 stdoutBuf——大产物零内存堆积）；ctl 供消费方背压暂停/恢复
                proc.stdout.on('data', (d: Buffer) => {
                    lastIOAt = Date.now();
                    if (jobRec) { jobRec.lastIOAt = lastIOAt; }
                    try { if (logStream) { logStream.write(d); } } catch { /* ignore */ }
                    try {
                        brief.onStdoutChunk!(d, {
                            pause: () => { try { proc.stdout!.pause(); } catch { /* ignore */ } },
                            resume: () => { try { proc.stdout!.resume(); } catch { /* ignore */ } },
                        });
                    } catch { /* 消费方异常不影响进程 */ }
                });
            } else if (capture) {
                proc.stdout.on('data', (d: Buffer) => {
                    stdoutBuf.push(d); lastIOAt = Date.now();
                    if (jobRec) { jobRec.lastIOAt = lastIOAt; jobRec.stdoutBytes = (jobRec.stdoutBytes || 0) + d.length; }
                    try { if (logStream) { logStream.write(d); } } catch { /* ignore */ }
                });
            }
        }
        if (capture && proc.stderr) {
            proc.stderr.on('data', (d: Buffer) => {
                stderrBuf.push(d); lastIOAt = Date.now();
                if (jobRec) { jobRec.lastIOAt = lastIOAt; }
                try { if (logErrStream) { logErrStream.write(d); } } catch { /* ignore */ }
            });
        }

        // ★ 一次性 stdin 数据（2026-12-10）：写完即 end——大块直接喴，零临时文件。
        //   子进程早退会 EPIPE：无害且必然（真实结果由 exitCode 裁决），但必须接住，否则未捕异常会把进程打挂。
        if (brief.stdinData && proc.stdin) {
            try {
                proc.stdin.on('error', () => { /* 子进程已退（EPIPE）→ 结果看 exitCode，勿上抛 */ });
                proc.stdin.write(brief.stdinData);
                proc.stdin.end();
            } catch (e) {
                try { console.warn('[qz] stdinData write failed: ' + String((e as any) && (e as any).message)); } catch { /* ignore */ }
            }
        }

        // ── 统一裁决机（唯一出口）───────────────────────────────────────────
        //   旧实现三个坑，18 分钟就死在这里：
        //   ① 杀完只挂 proc.on('exit')——kill 失败 = promise 永不落地（只能等外层）；
        //   ② 失速探针 tick = stall/4 且判据严格大于 → 900s 实际 1125s（18m45s 的真身）；
        //   ③ 到点交结果时把已有输出丢掉（stdout:''）——手里有证据却扔掉。
        //   现在：杀完必裁决（验活 + 如实回传），预算到点不杀（park），任何路径都不丢已有输出。
        const cleanupTimers = () => {
            clearTimeout(deadlineTimer);
            if (stallTimer) { clearTimeout(stallTimer); }
            if (budgetTimer) { clearTimeout(budgetTimer); }
            if (memGuardInterval) { memGuardInterval.stop(); }
        };

        const closeLogs = () => {
            try { if (logStream) { logStream.end(); } } catch { /* ignore */ }
            try { if (logErrStream) { logErrStream.end(); } } catch { /* ignore */ }
        };

        /** 最终落定（清定时器/关日志/注销 tag）——parked 之后不再清（作业还在跑） */
        const resolveOnce = (r: SpawnResult) => {
            if (promiseSettled) { return; }
            promiseSettled = true;
            cleanupTimers();
            closeLogs();
            if (brief.tag) { _liveSpawnTags.delete(brief.tag); }
            // 作业表对账：自落定（杀不干净 / spawn 错误）也要落 exited，
            // 否则 run_status 会永远报「还在跑」（幽灵作业 = 第二次误杀）
            if (jobRec && !jobRec.exited && r.status !== 'parked') {
                jobRec.exited = true;
                jobRec.exitCode = r.exitCode;
                if (jobRec.capTimer) { clearTimeout(jobRec.capTimer); }
            }
            resolve(r);
        };

        /** 杀 + 裁决：3s 内没等到 exit 就自己落定，并把「还活着的 pid」如实报出 */
        const killNow = (reason: SpawnResult['killReason']) => {
            if (childExited || killed) { return; }
            killed = true;
            killReason = reason;
            if (jobRec) { jobRec.killReason = reason; }
            killTree();
            if (reapTimer) { return; }
            reapTimer = setTimeout(() => {
                if (childExited) { return; }
                const survivors = _pidAlive(proc.pid) ? [proc.pid as number] : [];
                resolveOnce({
                    exitCode: -1,
                    stdout: _winDecode(stdoutBuf),
                    stderr: _winDecode(stderrBuf) + `\n[killed: ${reason} after ${Date.now() - start}ms; child did not ack exit]`,
                    killReason: reason,
                    tier: 'node',
                    pid: proc.pid,
                    durationMs: Date.now() - start,
                    logPath, logErrPath,
                    survivedPids: survivors,
                    status: 'exited',
                });
            }, 3000);
            if (reapTimer.unref) { reapTimer.unref(); }
        };

        // ★ 在飞作业的 kill 出口（qqqide:qz:job op=kill → 走同一个裁决机）
        //   禁绕开 killNow 直接 taskkill：那会丢掉 killReason / 验活 / 已存输出的交回。
        if (jobRec) { jobRec.kill = (reason?: string) => killNow((reason as any) || 'user'); }

        // A4: memory guard — poll child WorkingSet64 every 5s, kill if > 2GB
        const memGuardInterval = proc.pid ? _startMemGuard(proc.pid, () => {
            killNow('mem-guard');
        }, MEM_LIMIT_BYTES) : null;

        // A1/A3: deadline timer — always active (timeoutMs guaranteed ≤ SYSTEM_MAX_TIMEOUT)
        const deadlineTimer = setTimeout(() => { killNow('deadline'); }, timeoutMs);

        // 失速看门狗：判据 >= stallMs，探针 ≤ 1s（旧实现 900s 实杀 1125s）
        let stallTimer: NodeJS.Timeout | null = null;
        if (stallMs > 0) {
            const probe = Math.min(1000, Math.max(50, Math.floor(stallMs / 10)));
            const tick = () => {
                if (childExited || promiseSettled) { return; }
                if (Date.now() - lastIOAt >= stallMs) { killNow('stall'); return; }
                stallTimer = setTimeout(tick, probe);
            };
            stallTimer = setTimeout(tick, probe);
        }

        // ★ 预算到点 = park（不杀）：把控制权交还给调用方，进程转后台作业，证据已在日志里
        if (budgetMs > 0) {
            budgetTimer = setTimeout(() => {
                if (childExited || promiseSettled) { return; }
                // ★ 已在飞登记过的作业直接沿用（禁建第二条记录：否则 UI 手上的 jobId 会指向一张空表）
                if (!jobRec) {
                    const jid = liveJobId || ('run-' + (proc.pid || 0) + '-' + Date.now().toString(36));
                    jobRec = {
                        jobId: jid, pid: proc.pid, proc, logPath, logErrPath,
                        startedAt: start, lastIOAt, tag: brief.tag, exited: false, stdoutBytes: 0,
                    };
                    _runJobs.set(jid, jobRec);
                    _pruneRunJobs();
                }
                // 后台作业也必须有硬上限：到点照样树杀（否则 = 永久僵尸）
                jobRec.capTimer = setTimeout(() => { killNow('deadline'); }, SYSTEM_MAX_TIMEOUT);
                if (jobRec.capTimer.unref) { jobRec.capTimer.unref(); }
                promiseSettled = true;   // ← 只落定 promise，不清定时器/不关日志（进程还在跑）
                resolve({
                    exitCode: -1,
                    stdout: _tailText(logPath, 8192) || _winDecode(stdoutBuf),
                    stderr: _tailText(logErrPath, 4096) || _winDecode(stderrBuf),
                    killReason: '',
                    tier: 'node',
                    pid: proc.pid,
                    durationMs: Date.now() - start,
                    status: 'parked',
                    jobId: jobRec.jobId, logPath, logErrPath,
                    silentMs: Date.now() - lastIOAt,
                });
            }, budgetMs);
            if (budgetTimer.unref) { budgetTimer.unref(); }
        }

        proc.on('exit', (code) => {
            childExited = true;
            if (jobRec) {
                jobRec.exited = true;
                jobRec.exitCode = code;
                if (jobRec.capTimer) { clearTimeout(jobRec.capTimer); }
            }
            cleanupTimers();
            closeLogs();
            if (brief.tag) { _liveSpawnTags.delete(brief.tag); }
            if (promiseSettled) { return; }   // parked 的作业自己走完，不再落定 promise
            promiseSettled = true;
            const extra = killed ? `\n[killed: ${killReason} after ${Date.now() - start}ms]` : (cancelledByTag ? '\n[cancelled]' : '');
            resolve({
                exitCode: killed ? -1 : (code ?? -1),
                stdout: _winDecode(stdoutBuf),
                stderr: _winDecode(stderrBuf) + extra,
                killReason,
                tier: 'node',
                pid: proc.pid,
                durationMs: Date.now() - start,
                logPath, logErrPath,
                status: 'exited',
            });
        });
        proc.on('error', (err: Error) => {
            childExited = true;
            cleanupTimers();
            closeLogs();
            resolveOnce({
                exitCode: -1,
                stdout: _winDecode(stdoutBuf),
                stderr: _winDecode(stderrBuf) + '\n' + (err.message || String(err)),
                killReason: 'spawn-error',
                tier: 'node',
                pid: proc.pid,
                durationMs: Date.now() - start,
                logPath, logErrPath,
                status: 'exited',
            });
        });
    });
}

// ---------------------------------------------------------------------------
// Tier 1: ghrun.exe — Rust, surpasses runner.py (deadline + stall + killpg + output cap + error diff)
//
// Wire format: ghrun spawn --json, stdin one-line JSON, stdout one-line JSON.
// ---------------------------------------------------------------------------

function ghrunTier(brief: SpawnBrief, appRoot: string, ghrunBin: string): Promise<SpawnResult> {
    return new Promise<SpawnResult>((resolve) => {
        const start = Date.now();
        // A1: cap all timeouts at SYSTEM_MAX_TIMEOUT (2h hard ceiling)
        const rawTimeout = brief.timeout != null ? brief.timeout : 60_000;
        const timeoutMs = rawTimeout > 0 ? Math.min(rawTimeout, SYSTEM_MAX_TIMEOUT) : SYSTEM_MAX_TIMEOUT;
        // A2: guardMs always timeout+10s, never 24h (was: 86400000 when timeout=0)
        const guardMs = timeoutMs + 10_000;

        const payload = JSON.stringify({
            cmd: brief.cmd,
            args: brief.args || [],
            cwd: brief.cwd || appRoot,
            env: brief.env || null,
            timeout: timeoutMs,
            stallMs: brief.stallMs || 0,
            memLimitMb: Math.floor(MEM_LIMIT_BYTES / (1024 * 1024)),  // B2: native Job Object hint (honored when ghrun supports it)
            captureOutput: brief.captureOutput !== false,
            // ★ shell 通道 (ghrun v0.2.0): 整串命令交给 ghrun 走 cmd.exe /d /s /c
            //   → cd 正确 + Job Object 内核级内存保护同时拿到（F80 取舍闭环）
            shell: brief.shell === true,
        });

        let proc: ChildProcess;
        try {
            proc = cpSpawn(ghrunBin, ['spawn', '--json'], {
                cwd: appRoot,
                windowsHide: true,
                env: { ...process.env },
            });
        } catch (err: any) {
            return resolve({
                exitCode: -1, stdout: '', stderr: String(err && err.message || err),
                killReason: 'spawn-error', tier: 'ghrun', durationMs: Date.now() - start,
            });
        }

        let outBuf = '';
        let errBuf = '';
        let done = false;
        let cancelledByTag = false;
        // ★ ghrun has native Job Object memory limit — skip JS mem guard (redundant)
        const finish = (r: SpawnResult) => {
            if (done) { return; }
            done = true;
            clearTimeout(guard);
            if (brief.tag) { _liveSpawnTags.delete(brief.tag); }
            // Tree-kill ghrun + child on forced termination (mem-guard/deadline)
            if (r.killReason) {
                try {
                    if (process.platform === 'win32') {
                        cpSpawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true });
                    } else {
                        try { process.kill(-proc.pid!, 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
                    }
                } catch { /* ignore */ }
            } else {
                try { proc.kill(); } catch { /* ignore */ }
            }
            resolve(r);
        };

        // ★ 树杀 ghrun + 子进程（onProc 与 tag 取消共用句柄）：Win taskkill /T 整树；
        //   POSIX ghrun 子进程自领进程组（process_group(0)）→ 先 pgrep 定位子进程组杀之再收 ghrun（防孤儿）
        const killGhrun = () => {
            try {
                if (process.platform === 'win32') {
                    cpSpawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true });
                } else {
                    execFile('pgrep', ['-P', String(proc.pid)], { timeout: 3000 }, (_pe: any, _po: any) => {
                        var _cpid = -1;
                        try { _cpid = parseInt(String(_po || '').trim().split('\n')[0], 10); } catch { /* ignore */ }
                        if (_cpid > 0) {
                            try { process.kill(-_cpid, 'SIGKILL'); } catch { try { process.kill(_cpid, 'SIGKILL'); } catch { /* ignore */ } }
                        }
                        try { process.kill(-proc.pid!, 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
                    });
                }
            } catch { /* ignore */ }
        };
        // ★ 外部取消钩子（2026-09-21）：调用方持有 kill 句柄（树杀 ghrun+子进程）
        if (brief.onProc) {
            try { brief.onProc({ pid: proc.pid, kill: killGhrun }); } catch { /* ignore */ }
        }
        // ★ 在飞登记（tag）：停止任务时经 qqqide:qz:kill 树杀全树（渲染层 AI 工具用）
        if (brief.tag) {
            _liveSpawnTags.set(brief.tag, () => { cancelledByTag = true; killGhrun(); });
        }

        proc.stdout!.setEncoding('utf8');
        proc.stderr!.setEncoding('utf8');
        proc.stdout!.on('data', (d: string) => { outBuf += d; });
        proc.stderr!.on('data', (d: string) => { errBuf += d; });
        proc.on('exit', (code) => {
            if (done) { return; }
            const nl = outBuf.indexOf('\n');
            const line = nl >= 0 ? outBuf.slice(0, nl) : outBuf;
            try {
                const r = JSON.parse(line);
                finish({
                    exitCode: typeof r.exitCode === 'number' ? r.exitCode : (code ?? -1),
                    stdout: String(r.stdout || ''),
                    stderr: String(r.stderr || ''),
                    killReason: (r.killReason || '') as SpawnResult['killReason'],
                    tier: 'ghrun', pid: proc.pid, durationMs: Date.now() - start,
                });
            } catch {
                finish({
                    exitCode: code ?? -1, stdout: outBuf, stderr: errBuf || (cancelledByTag ? 'cancelled' : 'ghrun_bad_json'),
                    killReason: 'spawn-error', tier: 'ghrun',
                    pid: proc.pid, durationMs: Date.now() - start,
                });
            }
        });
        proc.on('error', (err: Error) => finish({
            exitCode: -1, stdout: '', stderr: String(err.message || err),
            killReason: 'spawn-error', tier: 'ghrun',
            pid: proc.pid, durationMs: Date.now() - start,
        }));

        // ★ 2026-12-10：守卫到点不再丢掉已有输出（旧实现 stdout:''——手里有证据却扔掉）
        const guard = setTimeout(() => finish({
            exitCode: -1,
            stdout: outBuf,
            stderr: (errBuf ? (errBuf + '\n') : '') + 'ghrun_guard_timeout',
            killReason: 'deadline', tier: 'ghrun',
            pid: proc.pid, durationMs: Date.now() - start,
            status: 'exited',
        }), guardMs);

        try { proc.stdin!.write(payload + '\n'); proc.stdin!.end(); }
        catch (err: any) {
            finish({
                exitCode: -1, stdout: '', stderr: String(err.message || err),
                killReason: 'spawn-error', tier: 'ghrun',
                pid: proc.pid, durationMs: Date.now() - start,
            });
        }
    });
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

export class QzSpawn {

    constructor(public appRoot: string) { }

    /** Probe ghrun availability (synchronous file check). */
    ghrunAlive(): boolean {
        return !!resolveGhrunBin(this.appRoot);
    }

    /**
     * Locate a command in $PATH (synchronous, posix `command -v` equivalent).
     * Returns absolute path or null if not found.
     */
    which(cmd: string): string | null {
        if (!cmd) { return null; }
        if (path.isAbsolute(cmd)) {
            return fs.existsSync(cmd) ? cmd : null;
        }
        const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
        const exts = process.platform === 'win32'
            ? (process.env.PATHEXT || '.EXE;.BAT;.CMD;.COM').split(';').filter(Boolean)
            : [''];
        for (const dir of dirs) {
            for (const ext of exts) {
                const p = path.join(dir, cmd + ext);
                try { if (fs.statSync(p).isFile()) { return p; } } catch { /* skip */ }
            }
        }
        return null;
    }

    /**
     * Unified spawn entry —— 三闸：能力闸 → 毒名单闸 → 执行与记账。
     *
     * 为什么闸门住在这里（改这里先读）：
     *   模型会失忆（换 house / 上下文压缩 就归零），执行层不能失忆。
     *   「这台机器的 powershell 起不来」这种事实必须由层内记住并在下一次自动生效，
     *   否则每一次都是又一个 18 分钟。
     *
     * 三条铁则：
     *   ① 能力闸只拦「探活已证明起不来」的解释器（测量，不是预测）——不确定就不拦；
     *   ② 毒名单只收紧截止时间 + 附 hint，永不拒绝执行（拒绝 = 拿旧结论替今天做决定）；
     *   ③ 任何结果都过记账（有输出的慢命令不算毒，只记静默挂死）。
     */
    async spawn(brief: SpawnBrief): Promise<SpawnResult> {
        if (!brief || !brief.cmd) {
            return {
                exitCode: -1, stdout: '', stderr: 'qz.spawn: missing brief.cmd',
                killReason: 'spawn-error', tier: 'node', durationMs: 0,
            };
        }

        // ① 能力闸（探活自己例外）
        const verdict = brief.noCapGate ? null : interpreterVerdict(trustedProfile(), brief.cmd);
        if (verdict) {
            try { console.warn('[qz] capability gate:', brief.cmd, '→', verdict.hint); } catch (_) { }
            return {
                exitCode: -1, stdout: '', stderr: '', hint: verdict.hint,
                killReason: 'unavailable', tier: 'node', durationMs: 0,
            };
        }

        // ② 毒名单闸（收紧，不拒绝）
        const hit = brief.noCapGate ? null : poisonOf(brief.cmd, brief.args);
        const wantHint = hit ? poisonHint(brief.cmd, hit) : '';
        if (hit) {
            brief.timeout = effectiveDeadline(brief.timeout || 0, hit);
            brief.stallMs = Math.min(brief.stallMs || POISON_DEADLINE_MS, POISON_DEADLINE_MS);
        }

        // ③ 执行 + 记账
        let r: SpawnResult;
        try {
            r = await this._spawnCore(brief);
        } catch (e: any) {
            r = {
                exitCode: -1, stdout: '', stderr: String((e && e.message) || e),
                killReason: 'spawn-error', tier: 'node', durationMs: 0,
            };
        }
        try {
            if (!brief.noCapGate) { recordOutcome({
                cmd: brief.cmd, args: brief.args, killReason: r.killReason,
                durationMs: r.durationMs,
                stdoutBytes: (r.stdout || '').length,
                stderrBytes: (r.stderr || '').length,
            }); }
        } catch (_) { /* 记账失败绝不阻断执行 */ }
        if (wantHint) { r.hint = r.hint ? (r.hint + '\n' + wantHint) : wantHint; }
        return r;
    }

    /** 真正的分派器（ghrun → node）—— 对外的唯一入口是 spawn() */
    private async _spawnCore(brief: SpawnBrief): Promise<SpawnResult> {
        _normalizeBrief(brief);

        // ★ 流式通道（2026-10-02）：onStdoutChunk 必须 nodeTier（逐块回传 + pause/resume 背压）——
        //   ghrun 协议只有终局整包，无法流式；此处提前短路，禁落 ghrun。
        // ★ stdin 通道（2026-12-10）：同理——ghrun 没有 stdin 管道，回退 nodeTier。
        if (brief.onStdoutChunk || brief.stdinData) {
            return _capOutput(await nodeTier(brief, this.appRoot));
        }

        // ★ 绿色包 Python 注入 PATH：确保 python 命令优先使用绿色包自带解释器
        const pyDir = getPythonDir(this.appRoot);
        if (pyDir) {
            const sep = process.platform === 'win32' ? ';' : ':';
            const basePath = brief.env?.PATH || process.env.PATH || '';
            if (!basePath.split(sep).includes(pyDir)) {
                brief.env = { ...(brief.env || {}), PATH: pyDir + sep + basePath };
            }
        }

        // ★ 快速通道：无 shell 元字符 → 直走 nodeTier，省 ghrun spawn 开销 (50-200ms)
        //   AI 高频命令 (echo/dir/cat/findstr/type) 几乎全走此路径。
        //   不 gating timeout——绝大多数命令默认 timeout=null，cap 后已是 2h。
        var _hasMeta = SHELL_META_RE.test(brief.cmd);
        if (!_hasMeta && brief.args) {
            for (var _i = 0; _i < brief.args.length; _i++) {
                if (SHELL_META_RE.test(brief.args[_i])) { _hasMeta = true; break; }
            }
        }
        if (!_hasMeta) {
            return _capOutput(await nodeTier(brief, this.appRoot));
        }

        // ★ shell:true = 整串命令（AI run_command 的主体）→ 恒走 node 层。
        //   这是取舍，不是遗漏，三条硬理由：
        //     ① 流式（onStdoutChunk）只有 node 层有——ghrun 协议是「终局整包」，
        //        整串命令全落 ghrun = 命令卡实时条（运行时长/静默/字节）直接失效；
        //     ② 一次性 stdin（stdinData）只有 node 层有，ghrun 协议无 stdin 通道；
        //     ③ park / 预算 / 毒名单 / survivedPids 都长在 node 层的裁决机上。
        //   反方向（为拿 Job Object 内核级内存保护把整串塞给 ghrun）需要先给 ghrun
        //   加流式协议——那是独立一件工程，不是改一行；在那之前，内存体检由 JS 树枚举兜（_treeMemBytes）。
        //   ghrun 仍服务于「带元字符、且不是整串」的调用（见上方 _hasMeta 分支与下方 Tier 1）。
        if (brief.shell === true) {
            return _capOutput(await nodeTier(brief, this.appRoot));
        }

        // A1: enforce system max timeout

        // A1: enforce system max timeout — no command runs longer than 10 minutes
        if (brief.timeout == null || brief.timeout <= 0 || brief.timeout > SYSTEM_MAX_TIMEOUT) {
            brief.timeout = SYSTEM_MAX_TIMEOUT;
        }

        // Tier 1: ghrun (Rust, full anti-hang: deadline + stall + tree-kill + process group isolation)
        const ghrun = resolveGhrunBin(this.appRoot);
        if (ghrun) {
            try {
                const r = await ghrunTier(brief, this.appRoot, ghrun);
                if (r.killReason !== 'spawn-error') {
                    if (r.killReason) {
                        try { console.warn('[qz] ghrun killed:', brief.cmd, 'reason:', r.killReason, r.durationMs + 'ms'); } catch (_) { }
                    } else {
                        try { console.log('[qz] ghrun OK:', brief.cmd, r.durationMs + 'ms'); } catch (_) { }
                    }
                    return _capOutput(r);
                }
                try { console.warn('[qz] ghrun spawn-error, falling back to node:', r.stderr.slice(0, 200)); } catch (_) { }
            } catch (e: any) {
                try { console.warn('[qz] ghrun threw, falling back to node:', e && e.message); } catch (_) { }
            }
        }

        // Tier 2: node (always available)
        return _capOutput(await nodeTier(brief, this.appRoot));
    }
    /** Spawn a long-lived process with persistent stdin/stdout.
     *  Used by LSP bridge — process stays alive, messages flow bidirectionally. */
    spawnPersist(brief: PersistBrief): PersistHandle | null {
        if (!brief || !brief.cmd) {
            console.error('[qz] spawnPersist: missing brief.cmd');
            return null;
        }

        const args = brief.args || [];
        const cwd = brief.cwd || this.appRoot;
        const inheritEnv = brief.inheritEnv !== false;
        const env: NodeJS.ProcessEnv = inheritEnv
            ? { ...process.env, ...(brief.env || {}) }
            : { ...(brief.env || {}) };
        const idleTimeout = brief.idleTimeout || 0;

        let proc: ChildProcess;
        try {
            proc = cpSpawn(brief.cmd, args, {
                cwd,
                windowsHide: true,
                env,
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (err: any) {
            console.error('[qz] spawnPersist error:', err?.message || err);
            return null;
        }

        if (!proc.stdin || !proc.stdout) {
            console.error('[qz] spawnPersist: no stdio pipes');
            try { proc.kill(); } catch { /* ignore */ }
            return null;
        }

        const dataHandlers: Array<(data: string) => void> = [];
        const stderrHandlers: Array<(data: string) => void> = [];
        const exitHandlers: Array<(code: number | null) => void> = [];
        let alive = true;
        let lastDataAt = Date.now();
        let idleTimer: NodeJS.Timeout | null = null;

        // --- Idle timeout watchdog ---
        if (idleTimeout > 0) {
            const tick = () => {
                if (!alive) return;
                if (Date.now() - lastDataAt > idleTimeout) {
                    try { proc.kill(); } catch { /* ignore */ }
                    try { console.warn('[qz] spawnPersist idle timeout, killing:', brief.cmd); } catch (_) { }
                    return;
                }
                idleTimer = setTimeout(tick, Math.max(5000, Math.floor(idleTimeout / 4)));
            };
            idleTimer = setTimeout(tick, Math.max(5000, Math.floor(idleTimeout / 4)));
        }

        // --- stdout: accumulate and emit line-by-line (LSP Content-Length header aware) ---
        let stdoutBuf = '';
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (chunk: string) => {
            lastDataAt = Date.now();
            stdoutBuf += chunk;
            // Try to extract complete LSP messages (Content-Length: N\r\n\r\n{...})
            // If not LSP, emit raw lines on newline boundaries
            while (stdoutBuf.length > 0) {
                const lspMatch = stdoutBuf.match(/^Content-Length: (\d+)\r\n\r\n/);
                if (lspMatch) {
                    const headerLen = lspMatch[0].length;
                    const bodyLen = parseInt(lspMatch[1], 10);
                    // Reject oversized frames (aligns with lsp_daemon.rs 50MB)
                    if (isNaN(bodyLen) || bodyLen > 50 * 1024 * 1024) {
                        stdoutBuf = ''; // discard corrupted data
                        break;
                    }
                    if (stdoutBuf.length >= headerLen + bodyLen) {
                        const body = stdoutBuf.slice(headerLen, headerLen + bodyLen);
                        stdoutBuf = stdoutBuf.slice(headerLen + bodyLen);
                        for (const h of dataHandlers) { h(body); }
                        continue;
                    } else {
                        break; // incomplete message, wait for more data
                    }
                }
                // Fallback: emit on newline boundaries
                const nl = stdoutBuf.indexOf('\n');
                if (nl >= 0) {
                    const line = stdoutBuf.slice(0, nl);
                    stdoutBuf = stdoutBuf.slice(nl + 1);
                    if (line.trim()) {
                        for (const h of dataHandlers) { h(line); }
                    }
                    continue;
                }
                break; // no complete line found
            }
        });

        // --- stderr ---
        if (proc.stderr) {
            proc.stderr.setEncoding('utf8');
            proc.stderr.on('data', (chunk: string) => {
                lastDataAt = Date.now();
                for (const h of stderrHandlers) { h(chunk); }
            });
        }

        // --- exit ---
        proc.on('exit', (code) => {
            alive = false;
            if (idleTimer) { clearTimeout(idleTimer); }
            for (const h of exitHandlers) { h(code); }
        });

        proc.on('error', (err: Error) => {
            alive = false;
            if (idleTimer) { clearTimeout(idleTimer); }
            for (const h of exitHandlers) { h(-1); }
            try { console.error('[qz] spawnPersist process error:', err?.message || err); } catch (_) { }
        });

        const handle: PersistHandle = {
            pid: proc.pid || 0,
            alive: () => alive,
            send: (line: string) => {
                if (!alive || !proc.stdin) return;
                try {
                    proc.stdin.write(line + '\n');
                } catch (e) {
                    console.error('[qz] spawnPersist write error:', e);
                }
            },
            onData: (handler) => { dataHandlers.push(handler); },
            onStderr: (handler) => { stderrHandlers.push(handler); },
            onExit: (handler) => { exitHandlers.push(handler); },
            shutdown: async () => {
                if (!alive) return;
                try { proc.stdin?.end(); } catch { /* ignore */ }
                // Wait up to 5s for graceful exit
                await new Promise<void>((resolve) => {
                    const t = setTimeout(() => { try { proc.kill(); } catch { /* */ } resolve(); }, 5000);
                    proc.on('exit', () => { clearTimeout(t); resolve(); });
                });
            },
            kill: () => {
                if (!alive) return;
                alive = false;
                if (idleTimer) { clearTimeout(idleTimer); }
                try { proc.kill(); } catch { /* ignore */ }
            },
        };

        return handle;
    }

}

/**
 * Register qz spawn IPC handler — must be called during startup.
 */
export function registerQzSpawnIpc(qzSpawn: QzSpawn): void {
    // ★ 2026-09-10: 全局命令屏障（_qgc/release）已拆——命令与写互不等待
    ipcMain.handle('qqqide:qz:spawn', async (_e, brief: any) => {
        return await qzSpawn.spawn(brief);
    });
    // ★ 在飞取消（渲染层 AI 工具停止/强杀）：按 tag 立即树杀对应在飞进程；命中返回 true
    ipcMain.handle('qqqide:qz:kill', async (_e, tag: any) => {
        if (typeof tag !== 'string' || !tag) { return false; }
        const k = _liveSpawnTags.get(tag);
        if (!k) { return false; }
        try { console.warn('[qz] kill-by-tag:', tag); } catch { /* ignore */ }
        try { k(); } catch { /* ignore */ }
        return true;
    });
    // ★ 后台作业（parked / 在飞）追问 / 结束 —— run_status · run_kill · 命令卡实时条的唯一底层通道。
    //   实现抽到 qzJobOp()（模块级）：IPC / 真机验收 / 单测三处共用同一套语义（禁第二套判定）。
    ipcMain.handle('qqqide:qz:job', async (_e, req: any) => qzJobOp(req));

    // ★ 外部程序解析阶梯（bridge.qz.which 一直悬空——这里补全，并成为唯一实现）
    //   顺序：绝对路径 → 引擎目录（发布包自带，比客户机上碰巧存在的同名程序可信）→ PATH。
    //   用途：spawn 前先问「它到底在哪」；解析不到就不 spawn（让失败发生在参数检查而不是 ENOENT）。
    ipcMain.handle('qqqide:qz:which', async (_e, cmd: any) => {
        try {
            const p = resolveBinary(String(cmd || ''), qzSpawn.appRoot);
            return p || '';
        } catch { return ''; }
    });

    // ★ 本机能力矩阵（能力画像 / 画像文本 / 重探）——AI 工具层与设置面板的唯一取数口
    ipcMain.handle('qqqide:cap:profile', async () => {
        try { return getProfile(); } catch { return null; }
    });
    ipcMain.handle('qqqide:cap:text', async () => {
        try { return profileText(trustedProfile()); } catch { return ''; }
    });
    ipcMain.handle('qqqide:cap:reprobe', async () => {
        try { return await startCapProbe(qzSpawn, { dataDir: '', appVersion: '', force: true }); } catch { return null; }
    });
}

// ── 外部程序解析阶梯 ───────────────────────────────────────────────────────

function _isFile(p: string): boolean {
    try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** 把一个裸命令名解析成绝对路径（解析不到 = null，调用方据此提前失败）。 */
export function resolveBinary(name: string, appRoot?: string): string | null {
    const raw = String(name || '').trim();
    if (!raw) { return null; }
    if (/[\\/]/.test(raw)) { return _isFile(raw) ? raw : null; }

    const isWin = process.platform === 'win32';
    const exts = isWin
        ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean).map((s) => s.toLowerCase())
        : [''];
    const names: string[] = [];
    const lower = raw.toLowerCase();
    if (isWin && exts.some((e) => e && lower.endsWith(e))) {
        names.push(raw);
    } else {
        names.push(raw);
        if (isWin) { for (const e of exts) { if (e) { names.push(raw + e); } } }
    }

    const dirs: string[] = [];
    if (appRoot) {
        dirs.push(
            path.join(appRoot, 'engines'),
            path.join(appRoot, 'engines', 'node'),
            path.join(appRoot, 'engines', 'git', 'mingw64', 'bin'),
            path.join(appRoot, 'engines', 'git', 'usr', 'bin'),
            path.join(appRoot, 'engines', 'python'),
            path.join(appRoot, 'resources', 'app', 'engines'),
        );
    }
    for (const d of String(process.env.PATH || '').split(path.delimiter)) {
        if (d) { dirs.push(d); }
    }
    for (const d of dirs) {
        for (const n of names) {
            const p = path.join(d, n);
            if (_isFile(p)) { return p; }
        }
    }
    return null;
}

// ── 启动探活（必须在 UI 就绪后跑：不得阻塞揭幕）───

/**
 * 开始/刷新能力画像。已有新鲜画像时直接返回（不重复起进程）。
 * ★ 必须由 main.ts 挂在 onUiReady 之后 —— 探活会起子进程，禁进启动关键路径。
 */
export async function startCapProbe(
    qzSpawn: QzSpawn,
    opts: { dataDir: string; appVersion: string; force?: boolean },
): Promise<CapProfile | null> {
    try {
        if (opts.dataDir) { initCapMatrix({ dataDir: opts.dataDir }); }
        const cur = getProfile();
        if (!opts.force && profileFresh(cur, opts.appVersion)) { return cur; }

        const startedAt = Date.now();
        const run: ProbeRunner = async (cmd, args, timeoutMs) => {
            const t0 = Date.now();
            // ★ 探活对象 = 应用真正会跑的那个二进制：先过解析阶梯（引擎目录优先，PATH 兜底）。
            //   探裸命令名等于只测「用户系统 PATH 里有没有它」——本机没装 git 时包内 git 被判死，
            //   能力闸再按 basename 归一，连 engines/git 的绝对路径也一起拦（2026-12-11 事故）。
            const resolved = resolveBinary(cmd, qzSpawn.appRoot) || cmd;
            const r = await qzSpawn.spawn({
                cmd: resolved, args: args.slice(),
                timeout: timeoutMs,
                stallMs: timeoutMs,
                inheritEnv: true,
                noCapGate: true,
            });
            return {
                ok: r.exitCode === 0,
                ms: Date.now() - t0,
                detail: r.killReason || String(r.stderr || '').slice(0, 120),
            };
        };
        const prof = await runProbes(run, { appVersion: opts.appVersion });
        try {
            const broken = Object.keys(prof.items).filter((k) => !prof.items[k].ok);
            console.log('[cap] probe done in ' + (Date.now() - startedAt) + 'ms; unavailable: ' + (broken.join(',') || '(none)'));
        } catch (_) { }
        return prof;
    } catch (e: any) {
        try { console.warn('[cap] probe failed (执行层按“无证据”处理，一切照常执行):', e && e.message); } catch (_) { }
        return null;
    }
}
