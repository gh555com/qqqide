// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tools-run-strip.js — 在飞命令的实时条（唯一实现）
//
// 语义（「命令卡实时计时 + 单条命令停止钮」的唯一落地点）：
//   一条 run_command 在飞时，AI 回答底部出现一条实时条：
//     ● 运行中 12s · 静默 3s · 输出 1.2 KB · 预计 ~40s          [日志] [结束]
//       跑一遍语法检查，确认刚改的这个文件还能编过                 ← 为什么跑（模型写的一句话）
//       node ci/check-syntax.js                                    ← 正在执行哪一条命令
//   数字全部来自壳层在飞作业表（bridge.qz.job status），不是本地估算；
//   点「结束」只结束这一条命令（树杀 + 验活），不结束整个任务。
//
// 为什么要有「为什么跑」这一行（2026-12-11 用户现场）：
//   旧条子只写「运行中 12s · 静默 3s · 输出 1.2 KB」——三个数字回答的是「它还活着吗」，
//   但人要判断的是「这是在干嘛、还要等多久、要不要结束它」。所以：
//     ① 哪一条命令 = cmd 行（模型写下的原文，不是 shell 改写后的 cmd/args）
//     ② 为什么跑   = purpose 行（模型在同一个工具调用里写下的一句话，用户语言，零额外调用）
//     ③ 大概多久   = 预计（模型自报 etaSec）/ 上限（预算，到点必交还控制权）——只报事实
//   一句话的全部来源都是「执行层已经知道的东西」，不额外花钱、不额外等一个模型。
//
// 铁律：
//   ① 只显示事实：壳层给什么显示什么；壳层没有作业表（旧包）→ 只显示本地秒表 + 走按标签树杀；
//   ② 楼层/卡被驱逐 → 自动停表（禁后台空转：一秒一次 IPC 的泄漏点必须自己收）；
//   ③ 结束 ≠ 失败：结局（用户结束/超时/被杀）由工具结果如实回传，本文件不编结论；
//   ④ 禁第二个实现：面板里任何「运行中」的实时 UI 都从这里出；
//   ⑤ 全部文本走 textContent（命令原文与模型写的话都是不可信输入，禁拼 HTML）。
// ============================================================================

var RUN_STRIP_POLL_MIN_MS = 1000;   // 前 30s：每秒一拍（人最需要看到「它在动」）
var RUN_STRIP_POLL_MAX_MS = 3000;   // 2min 之后：3 秒一拍（长跑/后台禁每秒一次 IPC 拉两小时）
var RUN_STRIP_PURPOSE_MAX = 240;    // 一句话摘要上限（再长就不是「一句话」了）
var RUN_STRIP_CMD_MAX = 600;        // 命令原文上限（超出交给省略号 + title 看全文）
var RUN_STRIP_ETA_GRACE = 1.3;      // 超过预估 1.3 倍才说「已超预估」（噪声与诚实的分界）

function _rsBridge() {
    try { return (typeof getBridge === 'function') ? getBridge() : null; } catch (_) { return null; }
}

function _rsT(key, fb, params) {
    var s = null;
    try {
        if (typeof _qq === 'function') s = _qq(key, fb, params);      // 面板的带参助手（首选：译文 + 插值）
        else if (typeof _i === 'function') s = _i(key, fb, params);
    } catch (_) { s = null; }
    if (s === undefined || s === null || s === '' || s === key) s = (fb !== undefined && fb !== null) ? fb : key;
    // ★ 不论宿主给的是译文还是回退串，这里都再插一次值 —— {t}/{n} 绝不上屏。
    //   2026-12-11 现场：面板的 _i 只有两个形参 → 参数被静默丢弃 → 条子显示「运行中 {t}」。
    //   消费方不该依赖宿主版本，所以两道保险（_i 已同步修成三参，这里再兜一层）。
    if (params && typeof s === 'string') {
        Object.keys(params).forEach(function (k) { s = s.split('{' + k + '}').join(String(params[k])); });
    }
    return s;
}

/** 压成一行（命令里的换行/缩进在条子上只会变成噪声），超长留省略号 */
function _rsOneLine(v, max) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (max > 0 && s.length > max) s = s.slice(0, max) + '…';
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
 * @param opts   { jobId, cmd, purpose, etaSec, budgetMs }
 *               cmd     = 正在执行哪一条命令（模型写下的原文）
 *               purpose = 为什么跑（模型写的一句话，用户语言；空 = 不显示这一行）
 *               etaSec  = 模型自报的预计秒数（空 = 用预算当上限说事实）
 *               budgetMs= 本次调用的预算（到点交还控制权，不是杀）
 * @return { end(): void, el: HTMLElement|null } | null
 */
function runStripBegin(agent, opts) {
    var jobId = String((opts && opts.jobId) || '').trim();
    if (!jobId) return null;
    var host = _rsHost(agent);
    if (!host || typeof document === 'undefined') return null;

    var purpose = _rsOneLine(opts && (opts.purpose || opts.why), RUN_STRIP_PURPOSE_MAX);
    var cmdText = _rsOneLine(opts && (opts.cmd || opts.command), RUN_STRIP_CMD_MAX);
    var etaMs = 0;
    try {
        var _e = Number((opts && opts.etaSec != null) ? opts.etaSec : (opts && opts.eta));
        if (isFinite(_e) && _e > 0) etaMs = Math.round(_e * 1000);
    } catch (_) { etaMs = 0; }
    var budgetMs = Number((opts && opts.budgetMs) || 0);
    if (!isFinite(budgetMs) || budgetMs < 0) budgetMs = 0;

    var startedAt = Date.now();
    var done = false;
    var stopping = false;
    var stopFailed = false;  // 树杀后仍活着（杀不干净）——事实，必须上屏
    var timer = null;
    var last = null;         // 最近一次壳层状态
    var shellSeen = false;   // 是否拿到过壳层实时状态（旧包拿不到 → 只有本地秒表）
    var bg = false;          // 预算到点转后台（条子留下继续计时 + 照旧能结束）
    var logPath = '';        // 壳层给的日志落点（有才显示「日志」钮）
    var logBox = null;       // 「日志」展开后的尾巴面板（再点一次收起）

    var el = document.createElement('div');
    el.className = 'run-strip';
    el.setAttribute('data-job', jobId);
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'off');   // 每秒改写：不打断读屏，只保证可聚焦可读
    if (cmdText) el.title = cmdText;

    var dot = document.createElement('span');
    dot.className = 'rs-dot';
    dot.setAttribute('data-role', 'rs-dot');
    var tEl = document.createElement('span');
    tEl.className = 'rs-t';
    tEl.setAttribute('data-role', 'rs-t');
    var mEl = document.createElement('span');
    mEl.className = 'rs-m';
    mEl.setAttribute('data-role', 'rs-m');
    var logBtn = document.createElement('button');
    logBtn.type = 'button';
    logBtn.className = 'rs-log';
    logBtn.setAttribute('data-role', 'rs-log');
    logBtn.textContent = _rsT('ai.run.log', '日志');
    logBtn.title = _rsT('ai.run.logTip', '在文件夹里显示这一条的运行日志');
    logBtn.setAttribute('hidden', '');     // 作业还没给出日志落点前，不显示死钮
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rs-stop';
    btn.setAttribute('data-role', 'rs-stop');
    btn.textContent = _rsT('ai.run.stop', '结束');

    var whyEl = purpose ? document.createElement('div') : null;
    if (whyEl) {
        whyEl.className = 'rs-why';
        whyEl.setAttribute('data-role', 'rs-why');
        whyEl.textContent = purpose;      // 模型写的话也是不可信输入：只走 textContent
        whyEl.title = purpose;
    }
    var cmdEl = cmdText ? document.createElement('div') : null;
    if (cmdEl) {
        cmdEl.className = 'rs-cmd';
        cmdEl.setAttribute('data-role', 'rs-cmd');
        cmdEl.textContent = cmdText;
        cmdEl.title = cmdText;
        cmdEl.setAttribute('dir', 'ltr');  // 命令恒左起（阿拉伯语界面里也是）
    }

    el.appendChild(dot); el.appendChild(tEl); el.appendChild(mEl);
    el.appendChild(logBtn); el.appendChild(btn);
    if (whyEl) el.appendChild(whyEl);
    if (cmdEl) el.appendChild(cmdEl);

    /** 「大概还要多久」——只报事实：有自报预计说预计（超了如实说超了），否则说预算上限 */
    function etaFact(elapsed) {
        if (bg) return '';                     // 已转后台：预算不再是后果，说上限等于误导
        if (etaMs > 0) {
            if (elapsed > etaMs * RUN_STRIP_ETA_GRACE) {
                return _rsT('ai.run.etaOver', '已超预估（估 {t}）', { t: _rsFmtMs(etaMs) });
            }
            return _rsT('ai.run.eta', '预计 ~{t}', { t: _rsFmtMs(etaMs) });
        }
        if (budgetMs > 0) return _rsT('ai.run.limit', '上限 {t}', { t: _rsFmtMs(budgetMs) });
        return '';
    }

    function render() {
        var elapsed = last && shellSeen ? last.elapsedMs : (Date.now() - startedAt);
        tEl.textContent = bg
            ? _rsT('ai.run.bg', '后台运行中 {t}', { t: _rsFmtMs(elapsed) })
            : _rsT('ai.run.running', '运行中 {t}', { t: _rsFmtMs(elapsed) });
        if (stopping) {
            mEl.textContent = _rsT('ai.run.stopping', '正在结束…');
            return;
        }
        if (stopFailed) {
            // 杀不干净是事实：必须上屏，且允许再点一次（禁把未杀成写成「已结束」）
            mEl.textContent = _rsT('ai.run.killFail', '结束未完成，仍在运行');
            return;
        }
        var parts = [];
        var silent = 0;
        if (shellSeen && last) {
            var bytes = last.stdoutBytes || 0;
            silent = last.silentMs || 0;
            if (bytes > 0) {
                parts.push(_rsT('ai.run.silent', '静默 {t}', { t: _rsFmtMs(silent) }));
                parts.push(_rsT('ai.run.bytes', '输出 {n}', { n: _rsFmtBytes(bytes) }));
            } else {
                // 零字节时「静默 == 已运行」，两个数字并排只是重复；说事实：还没收到任何输出
                parts.push(_rsT('ai.run.noOutput', '尚无输出'));
            }
        }
        var eta = etaFact(elapsed);
        if (eta) parts.push(eta);
        mEl.textContent = parts.join(' · ');
        // ★ 静默必须「看得见」（注意时钟 10s）：空心环节点把无声本身显性化 —— 只陈述事实，不断言卡死
        try { el.setAttribute('data-idle', silent >= 10000 ? '1' : '0'); } catch (_) { }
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

    /** 下一拍间隔：1s → 30s 后 2s → 2min 后 3s；后台模式直接走 2s 档 */
    function _nextPollMs() {
        var age = Date.now() - startedAt;
        if (age > 120000) return RUN_STRIP_POLL_MAX_MS;
        if (bg || age > 30000) return 2000;
        return RUN_STRIP_POLL_MIN_MS;
    }

    function schedule() {
        if (done) return;
        if (timer) { clearTimeout(timer); timer = null; }
        timer = setTimeout(tick, _nextPollMs());
    }

    function tick() {
        if (done) return;
        // 楼层/卡被驱逐（元素脱离文档）→ 自己收表（禁后台空转）
        if (!el.parentNode) { end(); return; }
        var br = _rsBridge();
        if (!br || !br.qz || !br.qz.job) { render(); schedule(); return; }
        var p;
        try { p = br.qz.job({ op: 'status', jobId: jobId }); } catch (_) { render(); schedule(); return; }
        Promise.resolve(p).then(function (r) {
            if (done) return;
            if (r && r.ok !== false) { shellSeen = true; last = r; }
            else { shellSeen = false; }
            // 壳层给出日志落点 → 日志钮可见（没有落点就不摆一个点了没反应的钮）
            if (r && r.logPath && r.logPath !== logPath) {
                logPath = String(r.logPath);
                try { logBtn.removeAttribute('hidden'); } catch (_) { }
                if (logBox) _logPathLabel();
            }
            render();
            // 展开状态：尾巴跟着实时更新（复用这一拍已经拿到的状态，不多发一次 IPC）
            if (logBox) refreshLogTail(last);
            // 后台模式：作业自己跑完 → 收回条子（不留下永远“运行中”的假状态）
            if (bg && shellSeen && last && last.running === false) { end(); return; }
            schedule();
        }).catch(function () {
            if (done) return;
            shellSeen = false; render(); schedule();
        });
    }

    // ── 日志：点开就在条子内就地看尾巴（内容来自壳层，零 OS 依赖、三平台一致）──
    //   2026-12-11 现场：旧实现只有「调用系统定位文件」这一条路 —— Win7 上 explorer 抢不到前台、
    //   文件还没生成、或该 API 静默失败时，用户看到的就是「点了没反应」。
    //   现在主路径 = 就地看（一定有画面），副路径 = 在文件夹里打开全量日志（给要深挖的人）。
    var _tailText = function (r) {
        var out = String((r && r.stdoutTail) || '');
        var err = String((r && r.stderrTail) || '');
        if (out && err) return out + '\n--- stderr ---\n' + err;
        return out || err || '';
    };

    function _logPathLabel() {
        if (!logBox) return;
        var span = null;
        for (var i = 0; i < logBox.children.length; i++) {
            var head = logBox.children[i];
            for (var j = 0; j < (head.children || []).length; j++) {
                if (head.children[j].attrs && head.children[j].attrs['data-role'] === 'rs-logpath') span = head.children[j];
            }
        }
        if (!span) return;
        span.textContent = _rsOneLine(String(logPath || '').split(/[\\/]/).pop(), 60);
        span.title = String(logPath || '');
    }

    function refreshLogTail(r) {
        if (!logBox) return;
        var pre = null;
        for (var i = 0; i < logBox.children.length; i++) {
            if (logBox.children[i].attrs && logBox.children[i].attrs['data-role'] === 'rs-logtail') pre = logBox.children[i];
        }
        if (!pre) return;
        var txt = _tailText(r);
        if (!txt) txt = _rsT('ai.run.noOutput', '尚无输出');
        if (pre.textContent === txt) return;
        var atBottom = true;
        try { atBottom = (pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 24); } catch (_) { }
        pre.textContent = txt;   // 只走 textContent：命令输出是不可信输入
        if (atBottom) { try { pre.scrollTop = pre.scrollHeight; } catch (_) { } }
    }

    function revealLog() {
        var br = _rsBridge();
        if (!logPath) return;
        try {
            if (br && br.shell) {
                // 在文件夹里定位日志（不依赖 .log 的文件关联，Win7 上也能用）；没有就退开文件
                if (br.shell.showItemInFolder) { br.shell.showItemInFolder(logPath); return; }
                if (br.shell.openPath) { br.shell.openPath(logPath); }
            }
        } catch (_) { }
    }

    function toggleLog() {
        if (logBox) {   // 再点一次收起
            try { el.removeChild(logBox); } catch (_) { }
            logBox = null;
            return;
        }
        var box = document.createElement('div');
        box.className = 'rs-logbox';
        box.setAttribute('data-role', 'rs-logbox');
        var head = document.createElement('div');
        head.className = 'rs-loghead';
        var pth = document.createElement('span');
        pth.className = 'rs-logpath';
        pth.setAttribute('data-role', 'rs-logpath');
        pth.setAttribute('dir', 'ltr');
        var rev = document.createElement('button');
        rev.type = 'button';
        rev.className = 'rs-reveal';
        rev.setAttribute('data-role', 'rs-reveal');
        rev.textContent = _rsT('ai.run.reveal', '在文件夹');
        rev.addEventListener('click', function (e) {
            try { e.preventDefault(); e.stopPropagation(); } catch (_) { }
            revealLog();
        });
        var pre = document.createElement('pre');
        pre.className = 'rs-logtail';
        pre.setAttribute('data-role', 'rs-logtail');
        pre.setAttribute('dir', 'ltr');
        head.appendChild(pth); head.appendChild(rev);
        box.appendChild(head); box.appendChild(pre);
        logBox = box;
        el.appendChild(box);
        _logPathLabel();
        refreshLogTail(last);      // 手上已有这一拍的尾巴就立刻显示，不等下一次轮询
    }

    function stopNow() {
        if (done || stopping) return;
        stopping = true;
        stopFailed = false;
        btn.disabled = true;
        btn.textContent = _rsT('ai.run.stopping', '正在结束…');
        render();
        var br = _rsBridge();
        var p = null;
        try { p = (br && br.qz && br.qz.job) ? br.qz.job({ op: 'kill', jobId: jobId }) : null; } catch (_) { p = null; }
        Promise.resolve(p).then(function (r) {
            if (r && r.ok !== false) {
                if (r.stillAlive) {
                    // 杀不干净：允许再试，也继续盯（真退出了就收条）
                    stopping = false; stopFailed = true;
                    btn.disabled = false;
                    btn.textContent = _rsT('ai.run.stop', '结束');
                    render();
                    schedule();
                }
                return;
            }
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
        if (timer) { clearTimeout(timer); timer = null; }
        try { if (el.parentNode) el.parentNode.removeChild(el); } catch (_) { }
    }

    btn.addEventListener('click', function (e) {
        try { e.preventDefault(); e.stopPropagation(); } catch (_) { }
        stopNow();
    });
    logBtn.addEventListener('click', function (e) {
        try { e.preventDefault(); e.stopPropagation(); } catch (_) { }
        toggleLog();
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
    tick();
    return { end: end, el: el, stop: stopNow, toBackground: toBackground };
}

/**
 * 带实时条的一次 spawn（run_command 四条路径的统一入口）。
 * 预算到点 park：条子留下转「后台运行中」（命令还在跑，那正是用户最需要「结束」的时刻）。
 * 非 parked：无论成功/失败/中止，finally 一律撤条（禁留常驻元素）。
 *
 * @param label 给人看的命令原文（优先于 brief.cmd —— 后者可能已被改写成 cmd+args）
 * @param meta  { purpose, etaSec, budgetMs } 同一个工具调用里模型写下的一句话 + 预估
 */
async function runStripSpawn(agent, brief, label, meta) {
    // 同一份事实也交给壳层：run_status / 后台作业列表后来要回答「这个 job 是什么、为什么跑」
    try {
        if (brief) {
            if (label) brief.label = String(label);
            if (meta && meta.purpose) brief.purpose = String(meta.purpose);
        }
    } catch (_) { }
    var strip = null;
    try {
        strip = runStripBegin(agent, {
            jobId: brief && brief.jobId,
            cmd: label || (brief && brief.cmd) || '',
            purpose: (meta && meta.purpose) || (brief && brief.purpose) || '',
            etaSec: (meta && meta.etaSec) || 0,
            budgetMs: (meta && meta.budgetMs) || 0,
        });
    } catch (_) { strip = null; }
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
