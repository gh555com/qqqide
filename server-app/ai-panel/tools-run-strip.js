// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tools-run-strip.js — 在飞命令的实时条（唯一实现）
//
// 语义（「命令卡实时计时 + 单条命令停止钮」的唯一落地点）：
//   一条 run_command 在飞时，AI 回答底部出现一条实时条：
//     ● 运行中 12s · 静默 3s · 输出 1.2 KB   [结束]
//   数字全部来自壳层在飞作业表（bridge.qz.job status），不是本地估算；
//   点「结束」只结束这一条命令（树杀 + 验活），不结束整个任务。
//
// 铁律：
//   ① 只显示事实：壳层给什么显示什么；壳层没有作业表（旧包）→ 只显示本地秒表 + 走按标签树杀；
//   ② 楼层/卡被驱逐 → 自动停表（禁后台空转：一秒一次 IPC 的泄漏点必须自己收）；
//   ③ 结束 ≠ 失败：结局（用户结束/超时/被杀）由工具结果如实回传，本文件不编结论；
//   ④ 禁第二个实现：面板里任何「运行中」的实时 UI 都从这里出。
// ============================================================================

var RUN_STRIP_POLL_MS = 1000;

function _rsBridge() {
    try { return (typeof getBridge === 'function') ? getBridge() : null; } catch (_) { return null; }
}

function _rsT(key, fb, params) {
    try { if (typeof _i === 'function') return _i(key, fb, params); } catch (_) { }
    var s = fb || key;
    if (params) { Object.keys(params).forEach(function (k) { s = s.split('{' + k + '}').join(String(params[k])); }); }
    return s;
}

/** 毫秒 → 12s / 1m05s / 1h02m */
function _rsFmtMs(ms) {
    var s = Math.max(0, Math.round((ms || 0) / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm' + (s % 60 < 10 ? '0' : '') + (s % 60) + 's';
    var h = Math.floor(m / 60);
    return h + 'h' + (m % 60 < 10 ? '0' : '') + (m % 60) + 'm';
}

/** 字节 → 0 B / 1.2 KB / 3.4 MB */
function _rsFmtBytes(n) {
    n = n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
}

/** 实时条的宿主 = 该任务正在显示的回答 DOM（必须有 _contentWrap；没有就不显示） */
function _rsHost(agent) {
    try {
        var d = agent && agent._activeAiDiv;
        if (d && d._contentWrap) return d;
    } catch (_) { }
    return null;
}

/**
 * 挂一条实时条。
 * @param agent  所属任务（取 DOM 锚点）
 * @param opts   { jobId, cmd }
 * @return { end(): void, el: HTMLElement|null } | null
 */
function runStripBegin(agent, opts) {
    var jobId = String((opts && opts.jobId) || '').trim();
    if (!jobId) return null;
    var host = _rsHost(agent);
    if (!host || typeof document === 'undefined') return null;

    var startedAt = Date.now();
    var done = false;
    var stopping = false;
    var timer = null;
    var last = null;         // 最近一次壳层状态
    var shellSeen = false;   // 是否拿到过壳层实时状态（旧包拿不到 → 只有本地秒表）
    var bg = false;          // 预算到点转后台（条子留下继续计时 + 照旧能结束）

    var el = document.createElement('div');
    el.className = 'run-strip';
    el.setAttribute('data-job', jobId);
    el.title = String((opts && opts.cmd) || '');
    var dot = document.createElement('span');
    dot.className = 'rs-dot';
    var tEl = document.createElement('span');
    tEl.className = 'rs-t';
    var mEl = document.createElement('span');
    mEl.className = 'rs-m';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rs-stop';
    btn.textContent = _rsT('ai.run.stop', '结束');
    el.appendChild(dot); el.appendChild(tEl); el.appendChild(mEl); el.appendChild(btn);

    function render() {
        var elapsed = last && shellSeen ? last.elapsedMs : (Date.now() - startedAt);
        tEl.textContent = bg
            ? _rsT('ai.run.bg', '后台运行中 {t}', { t: _rsFmtMs(elapsed) })
            : _rsT('ai.run.running', '运行中 {t}', { t: _rsFmtMs(elapsed) });
        if (stopping) {
            mEl.textContent = _rsT('ai.run.stopping', '正在结束这条命令…');
            return;
        }
        var parts = [];
        if (shellSeen && last) {
            parts.push(_rsT('ai.run.silent', '静默 {t}', { t: _rsFmtMs(last.silentMs) }));
            parts.push(_rsT('ai.run.bytes', '输出 {n}', { n: _rsFmtBytes(last.stdoutBytes) }));
        }
        mEl.textContent = parts.join(' · ');
    }

    function attach() {
        try {
            var p = host._contentWrap;
            if (!p) return;
            // 恒贴在实时打字块上方（_doStreamRender 只改 _lastParaEl 的 innerHTML，不动兄弟节点）
            if (host._lastParaEl && host._lastParaEl.parentNode === p) p.insertBefore(el, host._lastParaEl);
            else p.appendChild(el);
        } catch (_) { }
    }

    function tick() {
        if (done) return;
        // 楼层/卡被驱逐（元素脱离文档）→ 自己收表（禁后台空转）
        if (!el.parentNode) { end(); return; }
        var br = _rsBridge();
        if (!br || !br.qz || !br.qz.job) { render(); return; }
        try {
            br.qz.job({ op: 'status', jobId: jobId }).then(function (r) {
                if (done) return;
                if (r && r.ok !== false) { shellSeen = true; last = r; }
                else { shellSeen = false; }
                render();
                // 后台模式：作业自己跑完 → 收回条子（不留下永远“运行中”的假状态）
                if (bg && shellSeen && last && last.running === false) { end(); }
            }).catch(function () { if (!done) { shellSeen = false; render(); } });
        } catch (_) { render(); }
    }

    function stopNow() {
        if (done || stopping) return;
        stopping = true;
        btn.disabled = true;
        btn.textContent = _rsT('ai.run.stopping', '正在结束…');
        render();
        var br = _rsBridge();
        var p = null;
        try { p = (br && br.qz && br.qz.job) ? br.qz.job({ op: 'kill', jobId: jobId }) : null; } catch (_) { p = null; }
        Promise.resolve(p).then(function (r) {
            if (r && r.ok === false) {
                // 壳层还没有在飞作业表（旧包）或作业已自然结束 → 退回「按标签树杀」这条老通道
                try {
                    if (br && br.qz && br.qz.kill) {
                        return br.qz.kill(jobId).then(function (hit) {
                            if (!hit && !done) { mEl.textContent = _rsT('ai.run.gone', '这条命令已经结束了'); }
                        });
                    }
                } catch (_) { }
                if (!done) { mEl.textContent = _rsT('ai.run.gone', '这条命令已经结束了'); }
            }
        }).catch(function () { /* 失败由工具结果如实回传，这里不编结论 */ });
    }

    function end() {
        if (done) return;
        done = true;
        if (timer) { clearInterval(timer); timer = null; }
        try { if (el.parentNode) el.parentNode.removeChild(el); } catch (_) { }
    }

    btn.addEventListener('click', function (e) {
        try { e.preventDefault(); e.stopPropagation(); } catch (_) { }
        stopNow();
    });
    // 点条子本身不冒泡到消息（防误触选中/折叠）
    el.addEventListener('click', function (e) { try { e.stopPropagation(); } catch (_) { } });

    /** 预算到点（park）：条子不撒，改口径为「后台运行中」——这是用户最需要“结束”的时刻 */
    function toBackground() {
        bg = true;
        render();
    }

    attach();
    render();
    timer = setInterval(tick, RUN_STRIP_POLL_MS);
    tick();
    return { end: end, el: el, stop: stopNow, toBackground: toBackground };
}

/**
 * 带实时条的一次 spawn（run_command 四条路径的统一入口）。
 * 预算到点 park 时实时条随之撤掉（后台作业改用 run_status 追问）。
 */
async function runStripSpawn(agent, brief, label) {
    var strip = null;
    try { strip = runStripBegin(agent, { jobId: brief && brief.jobId, cmd: label || (brief && brief.cmd) }); } catch (_) { strip = null; }
    var keep = false;
    try {
        var br = _rsBridge();
        var r = await br.qz.spawn(brief);
        // 预算到点 = 转后台（命令还在跑）：条子留着，改口径继续计时 + 照旧能一键结束；
        // 作业自己跑完时条子自己收（禁留一个永远“运行中”的假状态）。
        if (r && r.status === 'parked' && strip && strip.toBackground) { keep = true; strip.toBackground(); }
        return r;
    } finally {
        if (strip && !keep) { try { strip.end(); } catch (_) { } }
    }
}
