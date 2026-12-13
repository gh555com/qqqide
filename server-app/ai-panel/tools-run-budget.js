// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tools-run-budget.js — 工具调用的「有界等待」内核（run_command 的预算/后台/追问）
//
// 铁律（改这里先读）：
//   ① 工具调用不许无界空等 —— 预算内跑完原样返回；到点仍在跑 = 转后台作业（不杀）
//   ② 结果恒带证据 —— 日志先落盘，parked/被杀两种结局都回 jobId + logPath + 尾巴
//   ③ 命令还在跑 ≠ 失败 —— 工具文本必须显式写「不要重跑」，否则模型会重复副作用
//
// 依赖：tools-defs.js（getBridge）+ 壳层 qqqide:qz:job（status / kill / list）
// ============================================================================

var RUN_BUDGET_DEFAULT_MS = 120000;   // 默认 2 分钟交还控制权（长命令由模型显式声明）
var RUN_BUDGET_MAX_MS = 7200000;      // 机器上限（与 qz-spawn SYSTEM_MAX_TIMEOUT 同值）

/**
 * 设置里的「单条命令上限」（秒）——ai.runBudgetSec。
 * 缺省/读不到 = 120s。这是产品取舍旋钮，不是物理定律：改它只影响「多久交还控制权」，
 * 不影响机器上限（2h）与失速判死。
 */
function _runBudgetSettingMs() {
    try {
        var w = (typeof window !== 'undefined') ? window : null;
        var pw = (w && w.parent && w.parent !== w) ? w.parent : w;
        var raw = (pw && pw.qqqSettings && pw.qqqSettings.get) ? pw.qqqSettings.get('ai.runBudgetSec', '') : '';
        var n = Number(raw);
        if (raw !== '' && raw != null && isFinite(n) && n >= 0) {
            if (n === 0) return 0;                       // 0 = 不限（仍受 2h 机器上限）
            return Math.min(Math.max(15, n), 3600) * 1000;
        }
    } catch (_) { }
    return RUN_BUDGET_DEFAULT_MS;
}

/** 工具参数 → 预算毫秒。args.timeout 按「秒」理解（<1000 的数），0 = 不限（仍受 2h 机器上限）。 */
function _runBudgetMs(args) {
    var raw = (args && args.timeout != null) ? args.timeout : (args ? args.budget : null);
    if (raw === 0 || raw === '0') return 0;
    if (raw == null || raw === '') return _runBudgetSettingMs();
    var n = Number(raw);
    if (!isFinite(n) || n <= 0) return RUN_BUDGET_DEFAULT_MS;
    if (n < 1000) n = n * 1000;
    return Math.min(Math.max(1000, n), RUN_BUDGET_MAX_MS);
}

/** 本次运行的日志落点（{项目根}/_qqq/tmp/run-<stamp>-<rnd>.log）；无项目根则不落盘。 */
function _runLogPath() {
    var root = '';
    try { if (typeof questStore !== 'undefined' && questStore.getProjectRoot) root = questStore.getProjectRoot() || ''; } catch (_) { }
    if (!root) { try { root = (window.parent && window.parent.__qqq_projectRoot) || ''; } catch (_) { } }
    if (!root) return '';
    root = String(root).replace(/[\\/]+$/, '');
    var ts = new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var stamp = '' + ts.getFullYear() + pad(ts.getMonth() + 1) + pad(ts.getDate()) + '-' + pad(ts.getHours()) + pad(ts.getMinutes()) + pad(ts.getSeconds());
    return root + '/_qqq/tmp/run-' + stamp + '-' + Math.random().toString(36).slice(2, 6) + '.log';
}

function _fmtMs(ms) {
    var s = Math.max(0, Math.round((ms || 0) / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    return m + 'm' + (s % 60) + 's';
}

/** parked 结果 → 工具文本：还在跑 / 不是失败 / 别重跑 / 怎么追问。 */
function _fmtParked(result, budgetMs) {
    var tail = String(result.stdout || '');
    if (tail.length > 2000) tail = '…（截断）\n' + tail.slice(-2000);
    var errTail = String(result.stderr || '');
    if (errTail.length > 800) errTail = '…（截断）\n' + errTail.slice(-800);
    var lines = [];
    lines.push('[STILL RUNNING] 命令在 ' + _fmtMs(budgetMs) + ' 内没有结束，已转入后台继续运行。');
    lines.push('这不是失败——**不要重跑**（重跑会产生第二份副作用）。');
    lines.push('pid=' + (result.pid || 0) + ' · 已运行 ' + _fmtMs(result.durationMs) + ' · 已静默 ' + _fmtMs(result.silentMs || 0));
    if (result.jobId) lines.push('job_id=' + result.jobId);
    // ★ 后台作业必须能自报「我是哪条命令、当初为什么跑」（2026-12-11）：后面追问时不再靠猜
    if (result.cmd) lines.push('命令: ' + String(result.cmd));
    if (result.purpose) lines.push('目的: ' + String(result.purpose));
    if (result.logPath) lines.push('日志: ' + result.logPath + (result.logErrPath ? '（stderr: ' + result.logErrPath + '）' : ''));
    if (tail) lines.push('--- stdout 尾巴 ---\n' + tail);
    if (errTail) lines.push('--- stderr 尾巴 ---\n' + errTail);
    if (result.jobId) {
        lines.push('下一步：run_status({"job_id":"' + result.jobId + '"}) 查看进度；run_kill({"job_id":"' + result.jobId + '"}) 结束它。');
    }
    // ★ 2026-12-10：不要用「再等一次」代替「过一会儿再看」——那正是 18 分钟 / 33 分钟空等的成因
    lines.push('如果只是「过一阵再看结果」：用 schedule_at({"when":"+5m","title":"回看 job ' + (result.jobId || '<id>') + '"}) 登记到期提醒，然后结束这一轮——禁写 sleep 脚本等待。');
    return lines.join('\n');
}

/** 统一文本：作业状态（run_status 的返回体） */
function _fmtJobStatus(r) {
    if (!r || r.ok === false) return 'Error: ' + ((r && r.error) || 'job not found');
    var lines = [];
    lines.push(r.running ? '[RUNNING] 作业仍在运行' : '[EXITED] 作业已结束');
    lines.push('job_id=' + r.jobId + ' · pid=' + (r.pid || 0));
    if (r.cmd) lines.push('命令: ' + String(r.cmd));
    if (r.purpose) lines.push('目的: ' + String(r.purpose));
    lines.push('已运行 ' + _fmtMs(r.elapsedMs) + ' · 已静默 ' + _fmtMs(r.silentMs) + (r.running ? '' : ' · exitCode=' + r.exitCode));
    if (r.killReason) lines.push('killReason=' + r.killReason);
    if (r.stillAlive === true) lines.push('⚠ 树杀后进程仍在（可能杀不干净），pid=' + (r.pid || 0));
    if (r.logPath) lines.push('日志: ' + r.logPath + (r.logErrPath ? '（stderr: ' + r.logErrPath + '）' : ''));
    var out = String(r.stdoutTail || '');
    if (out.length > 3000) out = '…（截断）\n' + out.slice(-3000);
    if (out) lines.push('--- stdout 尾巴 ---\n' + out);
    var err = String(r.stderrTail || '');
    if (err.length > 1200) err = '…（截断）\n' + err.slice(-1200);
    if (err) lines.push('--- stderr 尾巴 ---\n' + err);
    return lines.join('\n');
}

// ============================================================
// run_status — 追问一条转入后台的命令（立即返回，永不空等）
// ============================================================
async function executeRunStatus(args) {
    var bridge = getBridge();
    if (!bridge || !bridge.qz || !bridge.qz.job) return 'Error: bridge not available (qz.job missing)';
    var id = (args && (args.job_id || args.jobId || args.id)) || '';
    if (!id) return 'Error: job_id is required';
    if (id === '*' || id === 'all') {
        var l = await bridge.qz.job({ op: 'list' });
        if (!l || l.ok === false) return 'Error: ' + ((l && l.error) || 'list failed');
        if (!l.items || !l.items.length) return '(no background jobs)';
        return l.items.map(function (it) {
            var s = (it.running ? '[RUNNING] ' : '[EXITED] ') + it.jobId + ' · pid=' + it.pid + ' · ' + _fmtMs(it.elapsedMs) + ' · 静默 ' + _fmtMs(it.silentMs);
            if (it.cmd) { var c = String(it.cmd); s += ' · ' + (c.length > 80 ? c.slice(0, 80) + '…' : c); }
            return s;
        }).join('\n');
    }
    var r = await bridge.qz.job({ op: 'status', jobId: id });
    return _fmtJobStatus(r);
}

// ============================================================
// run_kill — 结束一条转入后台的命令（树杀 + 验活，杀不干净如实报）
// ============================================================
async function executeRunKill(args) {
    var bridge = getBridge();
    if (!bridge || !bridge.qz || !bridge.qz.job) return 'Error: bridge not available (qz.job missing)';
    var id = (args && (args.job_id || args.jobId || args.id)) || '';
    if (!id) return 'Error: job_id is required';
    var r = await bridge.qz.job({ op: 'kill', jobId: id });
    return _fmtJobStatus(r);
}
