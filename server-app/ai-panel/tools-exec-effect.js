// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tools-exec-effect.js — EFFECT 类工具 + 语义搜索 + 媒体工具执行器
// 从 tools.js 拆分而来。依赖 tools-defs.js 中的 helper 函数。
// ============================================================================

// ═══ search_smart — 语义搜索 (BM25 + Embedding 混合 + 正则 + 符号) ═══
async function executeSearchSmart(args) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';

    // ★ 参数别名
    args.query = args.query || args.q || '';
    args.path = args.path || args.directory || null;

    var query = args.query || '';
    if (!query) return 'Error: query is required';

    var topK = args.top_k || 10;
    var searchPath = args.path || null;

    // ★ 走主进程 IPC (请求结构化结果用于 embedding 重排)
    if (bridge.ai && bridge.ai.search_smart) {
        try {
            var _r = await bridge.ai.search_smart({
                query: query,
                topK: topK,
                path: searchPath,
                regex: args.regex || null,
                returnStructured: true  // ★ 请求结构化 BM25 结果
            });

            // ── Embedding 混合重排 ──
            var _textResult = typeof _r === 'string' ? _r : (_r.text || '');
            if (_r && _r.bm25 && _r.bm25.length > 0) {
                try {
                    var _hybridText = await _tryEmbeddingRerank(query, _r);
                    if (_hybridText) {
                        // ★ 重排成功：用混合结果替换 BM25 部分
                        _textResult = _hybridText;
                    }
                } catch (_embErr) {
                    // ★ embedding 失败静默降级：保留原始 BM25 结果
                }
            }

            // content-gateway.js 自动截断
            return _textResult;
        } catch (_) { /* fallback to search_text */ }
    }

    // Fallback: 降级为 search_text
    try {
        var _fb = await bridge.ai.search_text({
            query: query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            path: searchPath
        });
        return '[FALLBACK — search_smart IPC unavailable, using search_text]\n' + _fb;
    } catch (_) {
        return 'Error: search_smart IPC not available and fallback failed.';
    }
}

// ═══ Embedding 混合重排：query embedding × BM25 snippets → hybrid score ═══
var _EMBEDDING_LOG = false; // ★ 开关：设 true 开启全链路日志（DevTools console 实时设）
function _embLog(msg) { if (_EMBEDDING_LOG) console.log('[_emb]', msg); }

async function _tryEmbeddingRerank(query, structuredResult) {
    var _t0 = _EMBEDDING_LOG ? performance.now() : 0;

    var _emb = (typeof window !== 'undefined') ? window._qqqEmbedding : null;
    if (!_emb || !_emb.embedBatch || !_emb.rerankWithEmbedding) {
        _embLog('SKIP: _qqqEmbedding not loaded');
        return null;
    }

    // ★ 多源取 token + floor_id（防 _activeAgent 在间 house 切换时丢失）
    var token = '';
    var floorId = '';
    try { var _ag8 = (typeof _activeAgent !== 'undefined') ? _activeAgent : null; if (_ag8 && _ag8._token) token = _ag8._token; if (_ag8 && _ag8._floorId) floorId = _ag8._floorId; } catch (_) { }
    if (!token && typeof window !== 'undefined' && window.__qqq_floorToken) { token = window.__qqq_floorToken; }
    if (!token) { try { var _pool4 = (typeof window !== 'undefined' && window.parent && window.parent.__qqq_agentPool) ? window.parent.__qqq_agentPool : null; if (_pool4) { for (var _qId4 in _pool4) { var _ag9 = _pool4[_qId4]; if (_ag9 && _ag9._token) { token = _ag9._token; if (!floorId && _ag9._floorId) floorId = _ag9._floorId; break; } } } } catch (_) { } }
    if (!token) { _embLog('SKIP: no auth token'); return null; }
    _embLog('auth: token=' + (token ? 'yes' : 'no') + ' floor=' + (floorId || '(new quest)'));

    var bm25Results = structuredResult.bm25 || [];
    _embLog('BM25 raw: ' + bm25Results.length + ' results');

    // ★ 分离 BM25 和符号结果
    var bm25Only = [];
    var symbolOnly = [];
    for (var i = 0; i < bm25Results.length; i++) {
        if (bm25Results[i].matchType === 'symbol') {
            symbolOnly.push(bm25Results[i]);
        } else {
            bm25Only.push(bm25Results[i]);
        }
    }
    _embLog('split: BM25=' + bm25Only.length + ' symbols=' + symbolOnly.length);

    var topN = Math.min(bm25Only.length, 10);
    if (topN === 0) { _embLog('SKIP: no BM25 results for rerank'); return null; }

    // 构建 snippet 列表（截断至 200 字符）
    var snippets = [];
    for (var i = 0; i < topN; i++) {
        var s = bm25Only[i].snippet || '';
        if (s.length > 200) s = s.slice(0, 200);
        snippets.push(s);
    }
    _embLog('batch: ' + snippets.length + ' snippets, total chars=' + snippets.reduce(function (a, b) { return a + b.length; }, 0));

    // ★ 调用 embedding API：[query, ...snippets] → 计费自动发生
    _embLog('API call → embedding...');
    var _apiT0 = _EMBEDDING_LOG ? performance.now() : 0;
    var embResult = await _emb.embedBatch([query].concat(snippets), token, floorId);
    if (_EMBEDDING_LOG) _embLog('API done: ' + (performance.now() - _apiT0).toFixed(0) + 'ms');

    if (!embResult || !embResult.vectors || embResult.vectors.length < 2) {
        _embLog('SKIP: invalid response, vectors=' + (embResult && embResult.vectors ? embResult.vectors.length : 0));
        return null;
    }
    _embLog('vectors: ' + embResult.vectors.length + ' (' + (embResult.vectors[0] && embResult.vectors[0].length || 0) + 'd), tokens=' + embResult.tokenCount);

    var queryVec = embResult.vectors[0];
    var docVecs = embResult.vectors.slice(1);

    // ★ 混合重排
    _embLog('rerank: ' + docVecs.length + ' docs vs query (alpha=0.3)');
    var reranked = _emb.rerankWithEmbedding(queryVec, bm25Only.slice(0, topN), docVecs);
    if (reranked.length > 0) {
        _embLog('top hybrid score: ' + reranked[0]._hybridScore.toFixed(3) + ' | bm25=' + reranked[0]._bm25Score.toFixed(3) + ' emb=' + reranked[0]._embScore.toFixed(3));
    }

    // 构建混合结果输出
    var out = [];
    out.push('══════ SEARCH SMART: "' + query + '" ══════');
    out.push('');
    out.push('── Hybrid (BM25 + Embedding) ──');

    for (var ri = 0; ri < reranked.length; ri++) {
        var r = reranked[ri];
        var lineInfo = r.filePath + (r.line ? ':' + r.line : '');
        var snippet = (r.snippet || '').length > 200 ? r.snippet.slice(0, 200) + '...' : (r.snippet || '');
        out.push('[' + (r.matchType || 'CONTENT').toUpperCase() + '] ' + lineInfo + ' (hybrid:' + r._hybridScore.toFixed(2) + ' bm25:' + r._bm25Score.toFixed(2) + ' emb:' + r._embScore.toFixed(2) + ')');
        out.push('  ' + snippet);
    }
    out.push('');

    // ★ 附加符号匹配结果（不被 embedding 重排影响）
    if (symbolOnly.length > 0) {
        _embLog('symbols: ' + symbolOnly.length + ' appended');
        out.push('── Symbol Matches ──');
        for (var si = 0; si < symbolOnly.length; si++) {
            var sr = symbolOnly[si];
            out.push('[SYMBOL] ' + sr.filePath + ' (score:' + sr.score.toFixed(1) + ')');
            out.push('  ' + sr.snippet);
        }
        out.push('');

        // ★ P3: 符号图 — 每个匹配符号的引用关系
        if (structuredResult.symbolGraph && structuredResult.symbolGraph.length > 0) {
            _embLog('symbolGraph: ' + structuredResult.symbolGraph.length + ' entries');
            out.push('── Symbol Graph ──');
            for (var gi = 0; gi < structuredResult.symbolGraph.length; gi++) {
                var g = structuredResult.symbolGraph[gi];
                var parts = [];
                if (g.definingFiles.length > 0) parts.push('defines: [' + g.definingFiles.join(', ') + ']');
                if (g.exportingFiles.length > 0) parts.push('exports: [' + g.exportingFiles.join(', ') + ']');
                if (g.importingFiles.length > 0) parts.push('imported by: [' + g.importingFiles.slice(0, 5).join(', ') + (g.importingFiles.length > 5 ? ', +' + (g.importingFiles.length - 5) + ' more' : '') + ']');
                if (parts.length > 0) {
                    out.push('  ' + g.symbol + ' [' + g.kind + '] → ' + parts.join(' | '));
                }
            }
            out.push('');
        }
    }

    // 附加 Stats
    out.push('── Stats ──');
    if (structuredResult.fileCount) {
        out.push('Index: ' + structuredResult.fileCount + ' files, ' + structuredResult.chunkCount + ' chunks');
    }
    out.push('BM25: ' + bm25Results.length + ' results');
    out.push('Semantic rerank: ' + embResult.tokenCount + ' tokens');

    if (_EMBEDDING_LOG) _embLog('DONE: ' + out.length + ' lines, total ' + (performance.now() - _t0).toFixed(0) + 'ms');
    return out.join('\n');
}

// ============================================================
// run_command
// ============================================================

// ═══ Windows cmd 引号地狱专用分词（2026-08-24）═══
// cmd 引号地狱（F11/F146 教训）: cmd 不认反斜杠转义，\" 是字面反斜杠+引号，
// 其引号参与配对 → python -c "...\"..." 配对错乱 → 静默失败/乱串（q153 实测）。
// 状态机按 POSIX 转义语义扫描: 引号段内 \" 不关闭引号段；无 \" 时与旧正则逐 token 等价。
// 同时收集引号外字符（cmd 元字符检测用，正确处理 \" 段）。
function _splitCmdLine(s) {
    var toks = [], cur = '', outer = '', i = 0, n = s.length;
    while (i < n) {
        var c = s[i];
        if (c === '"' || c === "'") {
            if (cur) { toks.push(cur); cur = ''; }
            var q = c, j = i + 1, seg = q;
            while (j < n) {
                var ch = s[j];
                if (q === '"' && ch === '\\' && j + 1 < n) {
                    seg += ch + s[j + 1]; j += 2; continue;
                }
                if (ch === q) { seg += ch; j += 1; break; }
                seg += ch; j += 1;
            }
            toks.push(seg);
            i = j;
        } else if (c === ' ' || c === '\t') {
            if (cur) { toks.push(cur); cur = ''; }
            i += 1;
        } else {
            cur += c; outer += c; i += 1;
        }
    }
    if (cur) toks.push(cur);
    return { toks: toks, outer: outer };
}

// 剥引号 + 双引号段内 \" → " 解转义（仅此一种；\\ 保留——Windows 路径/cmd 语义零破坏）
function _unquoteCmdTok(s) {
    if (s.length >= 2) {
        var f = s[0], l = s[s.length - 1];
        if (f === '"' && l === '"') {
            var inner = s.slice(1, -1), out = '', i = 0, n = inner.length;
            while (i < n) {
                if (inner[i] === '\\' && inner[i + 1] === '"') { out += '"'; i += 2; }
                else { out += inner[i]; i += 1; }
            }
            return out;
        }
        if (f === "'" && l === "'") return s.slice(1, -1);
    }
    return s;
}

// cmd 内部命令黑名单（无对应 .exe，CreateProcess 找不到）
var _CMD_BUILTINS = {
    assoc: 1, break: 1, call: 1, cd: 1, chdir: 1, cls: 1, color: 1, copy: 1,
    date: 1, del: 1, dir: 1, dpath: 1, echo: 1, endlocal: 1, erase: 1, exit: 1,
    for: 1, ftype: 1, goto: 1, if: 1, md: 1, mkdir: 1, mklink: 1, move: 1,
    path: 1, pause: 1, popd: 1, prompt: 1, pushd: 1, rd: 1, rem: 1, ren: 1,
    rename: 1, rmdir: 1, set: 1, setlocal: 1, shift: 1, start: 1, time: 1,
    title: 1, type: 1, ver: 1, verify: 1, vol: 1
};

// 数组 spawn 裁决（唯一裁决点，单测钩）:「多行 / 含 \"」命令可安全走 CreateProcess
//   直传时返回 {cmd, args}（head 剥引号，args 逐个剥引号 + \" 解转义）；否则返回 null
//   （调用方回落整串 shell:true）。守卫: 引号外无 cmd 元字符（& | < > ^ %）+ 非 cd 开头
//   + 非 cmd 内部命令 + 非 .bat/.cmd。
function _cmdArrayEligible(cmd) {
    var sp = _splitCmdLine(cmd);
    var toks = sp.toks;
    var metaOut = /[&|<>^%]/.test(sp.outer) || /^cd\s+/i.test(toks[0] || '');
    if (metaOut || toks.length < 2) return null;
    var head = _unquoteCmdTok(toks[0]);
    var isBuiltin = _CMD_BUILTINS[head.toLowerCase()] === 1 || /\.(bat|cmd)$/i.test(head);
    if (isBuiltin) return null;
    return { cmd: head, args: toks.slice(1).map(_unquoteCmdTok) };
}

// ═══ 在飞工具进程登记（停止任务 = 树杀在飞命令，不等失速看门狗）═══
//   标签随 spawn brief 过 IPC → 壳层 qz 注册表登记树杀句柄；用户停止/强杀时
//   _killAgentLiveSpawns(agent) 经 qqqide:qz:kill 秒杀。正常返回自动摘除。
var _spawnTagSeq = 0;
function _newSpawnTag(agent) {
    _spawnTagSeq++;
    var _rnd = Math.random().toString(36).slice(2, 6);
    return 'ai-' + ((agent && agent._questId) || 'x') + '-' + _spawnTagSeq + '-' + _rnd;
}
// 停止/强杀入口调用：把该 agent 全部在飞工具进程树杀（返回命中数）
function _killAgentLiveSpawns(agent) {
    try {
        if (!agent || !agent._liveSpawnTags) return 0;
        var _b = (typeof getBridge === 'function') ? getBridge() : null;
        var _n = 0;
        for (var _t in agent._liveSpawnTags) {
            if (!Object.prototype.hasOwnProperty.call(agent._liveSpawnTags, _t)) continue;
            try {
                if (_b && _b.qz && _b.qz.kill) {
                    var _p = _b.qz.kill(_t);
                    if (_p && _p.catch) _p.catch(function () { });
                    _n++;
                }
            } catch (_) { }
        }
        agent._liveSpawnTags = {};
        return _n;
    } catch (_) { return 0; }
}

async function executeRunCommand(args, ownerAgent) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';

    // ★ 参数别名
    args.command = args.command || args.cmd || '';
    args.cwd = args.cwd || args.workdir || '';

    // ★ 实时条要回答的三个问题（2026-12-11 用户现场）：跑的是哪条命令 / 为什么跑 / 大概多久。
    //   三样都来自「这一次工具调用自己」：命令原文 + 模型写下的一句话（用户语言）+ 自报预估。
    //   刻意不额外发一次模型调用：模型本来就知道自己为什么跑这条命令，多问一遍只会多等一个来回
    //   且更容易编；而命令原文与预估是请求里现成的事实。
    var _dispCmd = String(args.command || '').trim();
    if (args.ssh) _dispCmd = 'ssh ' + String(args.ssh).trim() + ' › ' + _dispCmd;
    var _purpose = String(args.purpose || args.why || args.reason || '').replace(/\s+/g, ' ').trim();
    if (_purpose.length > 200) _purpose = _purpose.slice(0, 200) + '…';
    var _etaSec = Number(args.etaSec != null ? args.etaSec : args.eta);
    if (!isFinite(_etaSec) || _etaSec <= 0) _etaSec = 0;

    // ★ 在飞登记：本次命令的标签挂到 agent（停止按钮/强杀可按标签树杀底层进程）
    var _spawnTag = '';
    if (ownerAgent) {
        try {
            _spawnTag = _newSpawnTag(ownerAgent);
            ownerAgent._liveSpawnTags = ownerAgent._liveSpawnTags || {};
            ownerAgent._liveSpawnTags[_spawnTag] = 1;
        } catch (_) { _spawnTag = ''; }
    }
    // ★ 运行预算与日志（预算到点 park，不杀；日志先落盘 = 证据先行）
    var _budgetMs = _runBudgetMs(args);
    var _logPath = _runLogPath();

    try {
        // ═══ SSH wrapping: base64-encode remote commands to eliminate quoting hell ═══
        // When args.ssh is set, the command runs on the remote host.
        // The AI writes the remote command naturally — ALL quoting/escaping is automatic.
        // We build a shell script, base64-encode it (A-Za-z0-9+/= only, zero shell-special chars),
        // then SSH it as a single arg: ssh host "echo B64 | base64 -d | sh"
        // shell:false because the pipe belongs to the remote shell, not the local one.
        var _sshMode = !!(args.ssh);
        var _b64 = '';
        if (_sshMode) {
            var _sshDest = args.ssh.trim();
            var _sshPort = '';
            var _portMatch = _sshDest.match(/^(.+):(\d+)$/);
            if (_portMatch) { _sshDest = _portMatch[1]; _sshPort = _portMatch[2]; }

            // Build a self-contained shell script: cd → command
            var _script = '#!/bin/sh\n';
            if (args.cwd) {
                // cwd is inside double quotes; only " needs escaping for the shell script
                // ★ 2026-08-18: cd 失败不再静默（旧 2>/dev/null || true 吞错误 → 命令在错误目录执行无提示）
                _script += 'cd "' + args.cwd.replace(/"/g, '\\"') + '" || { echo "[ssh] cd failed: ' + args.cwd.replace(/"/g, '\\"') + '" >&2; exit 2; }\n';
            }
            _script += (args.command || 'true') + '\n';
            // UTF-8 → base64 (no shell-special chars: only A-Za-z0-9+/=)
            // btoa(unescape(encodeURIComponent(s))) handles all Unicode correctly
            _b64 = btoa(unescape(encodeURIComponent(_script)));
        }

        var result;
        if (_sshMode) {
            // Build args array: shell:false ensures local shell does NOT interpret | < > etc.
            var _sshArgs = ['-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=10'];
            if (args.sshJump) { _sshArgs.push('-J', args.sshJump.trim()); }
            if (_sshPort) { _sshArgs.push('-p', _sshPort); }
            _sshArgs.push(_sshDest);
            _sshArgs.push('echo ' + _b64 + ' | base64 -d | sh');

            result = await runStripSpawn(ownerAgent, {
                cmd: 'ssh',
                args: _sshArgs,
                cwd: '',
                timeout: 0,
                stallMs: 900000,
                tag: _spawnTag,
                jobId: _spawnTag,
                budgetMs: _budgetMs,
                logPath: _logPath,
                shell: false
            }, _dispCmd, { purpose: _purpose, etaSec: _etaSec, budgetMs: _budgetMs });
        } else {
            // Normal (non-SSH) mode
            var cmd = args.command || '';
            var isWin = (typeof navigator !== 'undefined' && /Win/.test(navigator.platform || ''))
                || (typeof process !== 'undefined' && process.platform === 'win32');
            if (isWin) {
                // ★ Windows: 整串交给 cmd 解析（不拆 cmd/args）。
                //   拆分 + shell:true 会让 Node 二次拼装 → 嵌套 cmd /c → cd /d 失效、
                //   相对路径落盘基于 spawn cwd（绿色包根）→ 文件污染（F79 事故）。
                //   整串 + shell:true → cmd.exe /d /s /c "整串" 单层引号 → cd 生效。
                // ★ 2026-08-18: 多行命令（python -c / node -e 换行脚本）整串交给 cmd 会引号配对错乱——
                //   cmd /d /s /c "python -c "a\nb"" 的嵌套引号把 & 吞进参数 → 整个命令静默失败
                //   （无输出、后续命令不执行，F146 实测复现）。多行脚本 = 数组 spawn（shell:false）
                //   CreateProcess 直传，换行在参数里合法零 cmd 解析。仅引号外无 cmd 语义元字符时走数组。
                // ★ 2026-08-24: 引号地狱扩展——单行含 \"（反斜杠引号）同样触发数组路径。
                //   cmd 下 \" 必然配对错乱（F11 教训，q153 静默失败实锤）；状态机按 POSIX 语义
                //   识别 \" 段，CreateProcess 直传 + 仅 \"→" 解转义（\\ 保留防破坏 Windows 路径）。
                //   守卫: 引号外无 &|<>^% 元字符 + 非 cmd 内部命令 + 非 cd 开头 + 非 .bat/.cmd。
                var _hasNL = cmd.indexOf('\n') !== -1;
                var _escDQ = new RegExp('\\\\"').test(cmd);
                var _arrOk = false;
                var _arrArgs = [];
                if (_hasNL || _escDQ) {
                    var _plan = _cmdArrayEligible(cmd);
                    if (_plan) {
                        cmd = _plan.cmd;
                        _arrArgs = _plan.args;
                        _arrOk = true;
                    }
                }
                if (_arrOk) {
                    result = await runStripSpawn(ownerAgent, {
                        cmd: cmd,
                        args: _arrArgs,
                        cwd: args.cwd || '',
                        timeout: 0,
                        stallMs: 900000,
                        tag: _spawnTag,
                        jobId: _spawnTag,
                        budgetMs: _budgetMs,
                        logPath: _logPath,
                        shell: false
                    }, _dispCmd, { purpose: _purpose, etaSec: _etaSec, budgetMs: _budgetMs });
                } else {
                    result = await runStripSpawn(ownerAgent, {
                        cmd: cmd,
                        args: [],
                        cwd: args.cwd || '',
                        timeout: 0,
                        stallMs: 900000,
                        tag: _spawnTag,
                        jobId: _spawnTag,
                        budgetMs: _budgetMs,
                        logPath: _logPath,
                        shell: true
                    }, _dispCmd, { purpose: _purpose, etaSec: _etaSec, budgetMs: _budgetMs });
                }
            } else {
                // POSIX: parse command into cmd + args for proper spawn (shell:false)
                var cmdArgs = [];
                if (cmd.includes(' ')) {
                    var parts = cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [cmd];
                    cmd = parts[0];
                    cmdArgs = parts.slice(1).map(function (s) {
                        if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
                            return s.slice(1, -1);
                        }
                        return s;
                    });
                }
                result = await runStripSpawn(ownerAgent, {
                    cmd: cmd,
                    args: cmdArgs,
                    cwd: args.cwd || '',
                    timeout: 0,
                    stallMs: 900000,
                    tag: _spawnTag,
                    jobId: _spawnTag,
                    budgetMs: _budgetMs,
                    logPath: _logPath,
                    shell: false
                }, _dispCmd, { purpose: _purpose, etaSec: _etaSec, budgetMs: _budgetMs });
            }
        }

        // ★ 预算到点 = 命令转后台（没死、没失败）——先落这一条，不进 exitCode 判定
        if (result && result.status === 'parked') {
            return _fmtParked(result, _budgetMs);
        }

        // ★ 钩子 Q（_a4WrappedExecuteTool）统一处理 run_command 的扫描+记录
        // 此处不再重复 captureChanged + _a4RecordSnapshot

        // ★ 能力闸：探活已证明这个解释器本机起不来/不退——当场换路，禁重试
        if (result && result.killReason === 'unavailable') {
            return '[UNAVAILABLE] 这条命令在本机不可用（探活已证明它在这台机器上起不来/退不掉）。\n' +
                (result.hint || '') +
                '\n不要重试同一条命令 —— 直接按上面的建议换一条路。';
        }

        // ★ 结局注记：被杀要说清是被（谁）杀的；树杀不干净的 pid 必须上屏；毒名单/画像命中带 hint
        var _kr = (result && result.killReason) || '';
        var _killText = '';
        if (_kr === 'stall') { _killText = '\n[KILLED] 命令长时间零输出，已被判死并结束（不是它自己退出的）'; }
        else if (_kr === 'deadline') { _killText = '\n[KILLED] 到达硬性截止时间，已被结束'; }
        else if (_kr === 'mem-guard') { _killText = '\n[KILLED] 内存超限，已被结束'; }
        else if (_kr === 'spawn-error') { _killText = '\n[SPAWN-ERROR] 进程没起来（命令不存在或无法执行）'; }
        else if (_kr === 'user') { _killText = '\n[STOPPED] 已由用户结束（进程树已杀；上面的输出是它结束前的全部证据）'; }
        var _surv = (result && result.survivedPids && result.survivedPids.length)
            ? ('\n⚠ 树杀后仍在运行的 pid: ' + result.survivedPids.join(', ')) : '';
        var _hintTail = (result && result.hint) ? ('\n' + result.hint) : '';

        // ★ 零自截断：统一内容门 ContentGateway.gate() 处理
        if (result.exitCode === 0) {
            return ((result.stdout || '') + (result.stderr || '') || '(no output)') + _hintTail;
        } else {
            return 'Command failed (exit ' + result.exitCode + '):\n' + ((result.stdout || '') + (result.stderr || '')) + _killText + _surv + _hintTail;
        }
    } catch (err) {
        return 'Error running command: ' + (err.message || err);
    } finally {
        // ★ 在飞摘除（正常返回/异常/中止三路统一）
        if (_spawnTag && ownerAgent && ownerAgent._liveSpawnTags) {
            try { delete ownerAgent._liveSpawnTags[_spawnTag]; } catch (_) { }
        }
    }
}

// ============================================================
// _waitForTaskStream — SSE stream 等待异步任务完成（generate/vision 共用）
// ============================================================
// ★ 已废弃：由 AiGateway.pollTaskStream 替代
async function _waitForTaskStream(streamUrl, token) {
    var streamResp = await fetch(streamUrl, {
        headers: { 'Authorization': 'Bearer ' + token }
    });
    if (!streamResp.ok) {
        return { _httpError: streamResp.status };
    }

    var reader = streamResp.body.getReader();
    var decoder = new TextDecoder();
    var buf = '';
    var result = null;

    while (true) {
        var rd = await reader.read();
        if (rd.done) break;
        buf += decoder.decode(rd.value, { stream: true });
        var lines = buf.split('\n');
        buf = lines.pop() || '';
        for (var li = 0; li < lines.length; li++) {
            var line = lines[li];
            if (line.charAt(0) === ':') continue;
            if (line.slice(0, 7) !== 'data: ') continue;
            try {
                var parsed = JSON.parse(line.slice(7));
                if (parsed.status === 'done' || parsed.status === 'error') {
                    result = parsed;
                }
            } catch (_) { }
        }
    }
    reader.releaseLock();
    return result;
}

// ============================================================
// generate_image — AI 图像生成（全走 Go 代理）
// ============================================================

// ★ 简单 prompt 哈希（8 字符，用于文件名去重 + 追溯）
function _hashPrompt8(p) {
    var h = 0;
    for (var i = 0; i < p.length; i++) {
        h = ((h << 5) - h) + p.charCodeAt(i);
        h |= 0;
    }
    return ('0000000' + Math.abs(h).toString(36)).slice(-8);
}

// ★ effect house 统一入口（数组 push，防同批次覆盖；0-cost 也建 house）
function _addEffectCost(effectType, geCost, billingRequestId, geList) {
    if (geCost && typeof _addToolWgeCost === 'function') {
        _addToolWgeCost(geCost, geList);
    }
    try {
        var _ag = (typeof _activeAgent !== 'undefined') ? _activeAgent : null;
        if (_ag) {
            _ag._effectCostStore = _ag._effectCostStore || [];
            _ag._effectCostStore.push({
                effectType: effectType,
                wgeCost: geCost || 0,
                wgeList: geList || 0,
                billingRequestId: billingRequestId || 0,
                ts: new Date().toISOString()
            });
        }
    } catch (_) { }
}

async function executeGenerateImage(args, ownerAgent) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';

    var prompt = args.prompt || '';
    if (!prompt.trim()) return 'Error: prompt is required';

    // 归一化 out_dir（直接读 _workspaceRoot，不依赖跨 iframe）
    try {
        if (typeof _workspaceRoot === 'undefined' || !_workspaceRoot) {
            args.out_dir = '';
        } else {
            var _root = _workspaceRoot.replace(/\\/g, '/').replace(/\/$/, '');
            var _od = args.out_dir ? String(args.out_dir).trim().replace(/["']/g, '').replace(/\\/g, '/').replace(/\/+$/, '') : '';
            var _odNorm = _od.replace(/^\.{1,2}\//, '');
            // 旧家目录 qqq/genera（相对或绝对结尾）→ 重定向 _qqq/genera
            if (!_od || /(^|\/)qqq\/genera$/i.test(_odNorm)) {
                args.out_dir = _root + '/_qqq/genera';
            } else if (!/^[a-zA-Z]:\//.test(_od) && !/^\//.test(_od)) {
                // 其它相对路径 → 解析到项目根
                args.out_dir = _root + '/' + _od;
            } else {
                args.out_dir = _od;
            }
        }
    } catch (_) { }

    var token = _getAuthToken();
    if (!token) return 'Error: no auth token — try restarting the chat or logging in again';

    var outDir = args.out_dir || '';

    // ★ 图生图：读取参考图片 → base64
    var imagesBase64 = [];
    var images = args.images;
    if (images && Array.isArray(images) && images.length > 0) {
        for (var im = 0; im < images.length; im++) {
            try {
                var b64 = await _readImageBase64(bridge, images[im]);
                if (b64) imagesBase64.push(b64);
            } catch (_) { }
        }
    }

    try {
        // 1. 经 AiGateway 创建绘图任务
        if (typeof AiGateway === 'undefined' || !AiGateway.imageGenSubmit) {
            return 'Error: AiGateway not available';
        }
        var submitResult = await AiGateway.imageGenSubmit(prompt, {
            style: args.style,
            size: args.size,
            n: args.n,
            images: imagesBase64.length > 0 ? imagesBase64 : undefined,
            floorId: _resolveFloorId(ownerAgent),
            token: token
        });
        if (submitResult && submitResult.error) {
            return 'Image generation failed: ' + submitResult.error;
        }
        if (!submitResult || !submitResult.task_id) {
            return 'Image generation failed: could not create task';
        }

        // 2. 经 AiGateway 轮询 SSE 结果
        var result = await AiGateway.imageGenPoll(submitResult.task_id, token);
        if (!result) {
            return 'Image generation failed: no result from stream';
        }
        if (result.error) {
            return 'Image generation failed: ' + result.error;
        }
        if (!result.urls || result.urls.length === 0) {
            return 'Image generation failed: no image URLs returned';
        }

        // ★ 计费延后到本地下载成功之后（防止生成成功但下载失败仍扣费）

        // 3. 并行下载图片到本地
        if (outDir) {
            try { await bridge.fs.mkdir(outDir); } catch (_) { }
        } else {
            outDir = '.';
        }

        // ★ 文件名格式：gen_img_{年月日}_{时分秒}_{promptHash8}_{序号}.png
        var _ts = _fmtTime(new Date()).replace(/[- :]/g, '');
        var _dateStr = _ts.slice(0, 8);
        var _timeStr = _ts.slice(8, 14);
        var _phash8 = _hashPrompt8(prompt);

        // ★ 落盘走壳层进程内下载通道（不依赖任何外部程序；Win7 没有 curl）
        var dlPromises = result.urls.map(function (url, u) {
            var fname = 'gen_img_' + _dateStr + '_' + _timeStr + '_' + _phash8 + '_' + u + '.png';
            var fpath = outDir.replace(/\\/g, '/').replace(/\/$/, '') + '/' + fname;
            return _dlToFile(bridge, url, fpath, { timeoutMs: 60000, maxBytes: 48 * 1024 * 1024 })
                .then(function (r) {
                    return { path: fpath, ok: !!(r && r.ok), code: (r && r.code) || '', message: (r && r.message) || '', status: (r && r.status) || 0 };
                });
        });
        var dlResults = await Promise.all(dlPromises);
        var paths = dlResults.filter(function (r) { return r.ok; }).map(function (r) { return r.path; });

        if (paths.length === 0) {
            var _why = _dlFailText(dlResults[0]);
            return 'Image generation finished on the server but the result could not be saved locally: ' + _why +
                (result.urls.length > 1 ? '（共 ' + result.urls.length + ' 张全部失败）' : '');
        }
        if (paths.length < result.urls.length) {
            // 部分失败必上屏（禁假成功：用户要能看到少了几张）
            try { console.warn('[generate_image] partial download: ' + paths.length + '/' + result.urls.length); } catch (_) { }
        }

        // ★ 下载成功后才记录费用（防止服务端生成成功但本地下载失败仍扣费）
        _addEffectCost('generate_image', result.ge_cost || 0, result.billing_request_id || 0, result.ge_list || 0);

        // ★ stat 每个下载成功的文件，写入全局缓存供 hover 显示文件大小
        if (!window.__qqqImgSizes) window.__qqqImgSizes = {};
        for (var _si = 0; _si < paths.length; _si++) {
            try {
                var _st = await bridge.fs.stat(paths[_si]);
                if (_st && _st.size > 0) {
                    var _normPath = paths[_si].replace(/\\/g, '/');
                    window.__qqqImgSizes[_normPath] = _st.size;
                }
            } catch (__) { }
        }

        // ★ 写元数据索引（_index.json，NDJSON 格式，每批一行）
        try {
            var _indexEntry = JSON.stringify({
                ts: _now.toISOString(),
                prompt: prompt.slice(0, 200),
                style: args.style || '',
                size: args.size || '2K',
                n: paths.length,
                phash: _phash8,
                paths: paths,
                ge_cost: result.ge_cost || 0
            });
            var _indexPath = outDir.replace(/\\/g, '/').replace(/\/$/, '') + '/_index.json';
            // NDJSON 追加：读→追加→写（原子写，防并发竞态）
            var _existing = '';
            try { _existing = await bridge.fs.read(_indexPath); } catch (__) { }
            _existing = (typeof _existing === 'string') ? _existing.trimEnd() : '';
            var _newContent = (_existing ? _existing + '\n' : '') + _indexEntry + '\n';
            await bridge.fs.write(_indexPath, _newContent).catch(function () { });
        } catch (__) { /* 索引非致命 */ }

        return paths.map(function (p) { return '![](' + window.qqqFileUrl(p) + ')'; }).join('\n');

    } catch (err) {
        return 'Error running image generation: ' + (err.message || err);
    }
}

// ============================================================
// analyze_image — AI 视觉分析（全走 Go 代理）
// ★ 2026-07-01 重构：借鉴 openhanako VisionBridge，结构化 prompt + confidence + norm-1000
// ============================================================

// ═══ MIME 魔术字节检测 — 借鉴 openhanako shared/image-mime.ts ═══
var _IMAGE_MAGIC = {
    'image/png': [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
    'image/jpeg': [0xFF, 0xD8, 0xFF],
    'image/gif': [0x47, 0x49, 0x46, 0x38],
    'image/webp': [0x52, 0x49, 0x46, 0x46]
};
var _IMAGE_MIME_NAMES = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/gif': 'GIF', 'image/webp': 'WebP' };

function _sniffImageMime(b64) {
    // 从 base64 头几个字符反推 MIME（大文件 base64 不解码全部）
    if (!b64 || b64.length < 16) return null;
    try {
        // base64 的前 12 字符足够覆盖 8 字节魔术
        var head = atob(b64.slice(0, 12));
        var bytes = [];
        for (var i = 0; i < head.length; i++) bytes.push(head.charCodeAt(i) & 0xFF);
        for (var mime in _IMAGE_MAGIC) {
            var mag = _IMAGE_MAGIC[mime];
            if (bytes.length >= mag.length) {
                var match = true;
                for (var j = 0; j < mag.length; j++) {
                    if (bytes[j] !== mag[j]) { match = false; break; }
                }
                if (match) return { mime: mime, name: _IMAGE_MIME_NAMES[mime] };
            }
        }
    } catch (_) { }
    return null;
}

// ═══ 结构化视觉 prompt 模板 — 借鉴 openhanako formatStructuredVisionNote ═══
function _buildStructuredDescribePrompt(detail) {
    var sections = [
        'image_overview: 整体画面描述（1-2句话概括）',
        'visible_text: 画面中可见的文字内容（无则写 "none"）',
        'objects_and_layout: 物体及其空间排列关系',
        'colors_and_lighting: 主色调、光影特征',
        'style_and_atmosphere: 风格流派与整体氛围',
        'charts_or_data: 如有图表/数据，描述关键信息（无则写 "none"）'
    ];
    var detailLabel = { brief: '简要', standard: '标准', detailed: '详尽' };
    var label = detailLabel[detail] || '标准';
    return '请' + label + '分析这张图片。按以下格式输出，每行以 "field_name: value" 形式：\n\n' +
        sections.join('\n') + '\n\n只输出上述字段，不要额外解释。';
}

function _buildLocatePrompt(targets, detail) {
    var targetsStr = targets.join('、');
    var isDetailed = detail === 'detailed';
    return '在这张图片中定位以下物体：' + targetsStr + '。\n' +
        '坐标使用 norm-1000 归一化坐标系：图片宽高均映射到 0~1000。\n' +
        'box: [x1, y1, x2, y2]，(x1,y1)=左上角，(x2,y2)=右下角。\n' +
        (isDetailed ? 'confidence: 0.0~1.0 置信度，表示定位把握程度。\n' : '') +
        '返回严格 JSON 数组：\n' +
        '[{"label":"物体名","box":[x1,y1,x2,y2],"confidence":0.0}]\n\n' +
        '—— 注意 ——\n' +
        '1. 坐标是 norm-1000，不是像素。图片左上角=(0,0)，右下角=(1000,1000)\n' +
        '2. confidence 必填，0.0=完全不确定，1.0=绝对确定\n' +
        '3. 只返回 JSON 数组，不要 markdown 围栅，不要解释文字';
}

function _buildAskPrompt(question) {
    return '请基于这张图片回答以下问题：\n\n' + question.trim() + '\n\n' +
        '如有不确定性请明确说明。如有可定位的物体/区域，用 norm-1000 坐标 (x1,y1,x2,y2) 标注位置。';
}

// ═══ JSON 清洗 — 借鉴 openhanako extractJsonObject ═══
function _extractJsonFromVision(output) {
    var raw = output.trim();
    // 移除 markdown 围栅
    var fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) raw = fenced[1].trim();
    try {
        return JSON.parse(raw);
    } catch (_) {
        // 尝试提取最外层 {...} 或 [...]
        var start = raw.indexOf('{');
        var end = raw.lastIndexOf('}');
        var arrStart = raw.indexOf('[');
        var arrEnd = raw.lastIndexOf(']');
        if (arrStart !== -1 && arrEnd > arrStart && (arrStart < start || start === -1)) {
            try { return JSON.parse(raw.slice(arrStart, arrEnd + 1)); } catch (_2) { }
        }
        if (start !== -1 && end > start) {
            try { return JSON.parse(raw.slice(start, end + 1)); } catch (_2) { }
        }
        return null;
    }
}

function _normalizeLocateBoxes(boxes) {
    if (!Array.isArray(boxes)) return null;
    var out = [];
    for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        if (!b || typeof b.label !== 'string') continue;
        var box = b.box || b.bbox || b.bbox_2d || b.box_2d || [];
        if (!Array.isArray(box) || box.length < 4) continue;
        var x1 = Number(box[0]), y1 = Number(box[1]), x2 = Number(box[2]), y2 = Number(box[3]);
        if (!isFinite(x1) || !isFinite(y1) || !isFinite(x2) || !isFinite(y2)) continue;
        // 确保 left<right, top<bottom
        var item = {
            label: String(b.label),
            box: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
        };
        // 置信度（借鉴 openhanako normalizeConfidence）
        if (b.confidence !== undefined && b.confidence !== null) {
            var cf = Number(b.confidence);
            item.confidence = isFinite(cf) ? Math.max(0, Math.min(1, Math.round(cf * 100) / 100)) : null;
        }
        // 识别 grounding 来源（借鉴 openhanako groundingMode）
        if (b.grounding) item.grounding = String(b.grounding);
        out.push(item);
    }
    return out.length > 0 ? out : null;
}

async function executeAnalyzeImage(args, ownerAgent) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';

    var image = args.image || '';
    if (!image.trim()) return 'Error: image path is required';

    var action = args.action || 'describe';

    var token = _getAuthToken();
    if (!token) return 'Error: no auth token — try restarting the chat or logging in again';

    try {
        var b64 = await _readImageBase64(bridge, image);
        if (!b64) return 'Error: could not read image: ' + image;

        // ★ 1b. MIME 魔术字节校验（借鉴 openhanako sniffImageMimeType）
        var mimeInfo = _sniffImageMime(b64);
        if (!mimeInfo && b64.length > 100000) {
            return 'Error: file does not appear to be a supported image (PNG/JPEG/GIF/WebP). First 12 base64 chars: ' + b64.slice(0, 12);
        }

        // 2. 构建问题（★ 借鉴 openhanako 结构化 prompt）
        var question;
        if (action === 'describe') {
            question = _buildStructuredDescribePrompt(args.detail);
        } else if (action === 'locate') {
            var targets = (args.targets || '').split(',').map(function (t) { return t.trim(); }).filter(Boolean);
            if (targets.length === 0) return 'Error: --targets required for locate action';
            question = _buildLocatePrompt(targets, args.detail);
        } else if (action === 'ask') {
            if (!args.question) return 'Error: --question required for ask action';
            question = _buildAskPrompt(args.question);
        } else {
            return 'Error: unknown action: ' + action;
        }

        // 3. 取视觉结果：「你的模型」通道优先（BYOK 多模态，2026-10-14），失败如实回落云端
        //    开启条件：自带密钥已启用 + 勾选「视觉走你的模型」（自带密钥面板 Z 按钮）
        var content = '';
        if (typeof qqqByok !== 'undefined' && qqqByok && qqqByok.visionActive && qqqByok.visionActive(ownerAgent && ownerAgent._questId)) {
            // 信号唯一源：本楼层 _stopCtrl（agent-loop 每层楼在预分析前创建）——abortController 仅兜底
            //   （agent-gateway 逐请求重建，可能带上一个请求的残留状态；2026-10-14 与贴图预分析同式）
            var _floorSig = null;
            try {
                var _fAg = ownerAgent || ((typeof _activeAgent !== 'undefined') ? _activeAgent : null);
                _floorSig = (_fAg && _fAg._stopCtrl && _fAg._stopCtrl.signal)
                    || (_fAg && _fAg.abortController && _fAg.abortController.signal) || null;
            } catch (_) { }
            var _vr = await qqqByok.visionChat({
                base64: b64,
                mime: (mimeInfo && mimeInfo.mime) || undefined,
                prompt: question,
                questId: (ownerAgent && ownerAgent._questId) || '',
                floorId: _resolveFloorId(ownerAgent),
                signal: _floorSig || undefined
            });
            if (_vr && _vr.ok && _vr.text) {
                content = _vr.text;
                try {
                    if (ownerAgent) { ownerAgent._floorByokUsed = true; ownerAgent._floorByokRoute = _vr.route || 'direct'; }
                } catch (_) { }
                if (typeof console !== 'undefined') console.log('[analyze_image] byok-vision ok: ' + _vr.model + ' (' + (_vr.route || 'direct') + ', 0 ge)');
            } else if (_vr && _vr.error === 'aborted') {
                return 'Image analysis aborted';
            } else {
                if (typeof console !== 'undefined') console.warn('[analyze_image] byok-vision failed, fallback to cloud: ' + ((_vr && _vr.error) || 'unknown'));
            }
        }

        // 4. 云端通道（未勾选视觉走你的模型 / 你的模型本次失败）
        if (!content) {
            if (typeof AiGateway === 'undefined' || !AiGateway.visionSubmit) {
                return 'Error: AiGateway not available';
            }
            var submitResult = await AiGateway.visionSubmit(b64, token, {
                prompt: question,
                summary: (action === 'ask' ? question : question.slice(0, 60)),
                floorId: _resolveFloorId(ownerAgent),
            });
            if (!submitResult) {
                return 'Image analysis failed: could not create task';
            }

            // 缓存命中
            content = submitResult.description || '';
            if (submitResult.description !== undefined && !submitResult.task_id) {
                _addEffectCost('analyze_image', submitResult.ge_cost || 0, submitResult.billing_request_id || 0, submitResult.ge_list || 0);
                if (!content) return 'Image analysis returned empty result';
            } else if (submitResult.task_id) {
                // 经 AiGateway 轮询 SSE 结果
                var pollResult = await AiGateway.visionPoll(submitResult.task_id, token);
                if (!pollResult || !pollResult.description) {
                    return 'Image analysis failed: ' + ((pollResult && pollResult.error) || 'no result from stream');
                }
                content = pollResult.description;

                _addEffectCost('analyze_image', pollResult.ge_cost || 0, pollResult.billing_request_id || 0, pollResult.ge_list || 0);
            } else {
                return 'Image analysis failed: unexpected response';
            }
        }

        // 5. 按 action 处理结果
        if (action === 'locate') {
            var parsed = _extractJsonFromVision(content);
            if (parsed) {
                var normalized = _normalizeLocateBoxes(Array.isArray(parsed) ? parsed : [parsed]);
                if (normalized) {
                    return JSON.stringify({ objects: normalized, coord: 'norm-1000', count: normalized.length }, null, 2);
                }
            }
            return 'Image locate failed: could not parse bounding boxes from response. Raw: ' + content.slice(0, 500);
        }

        // describe / ask → 直接返回内容
        return content;

    } catch (err) {
        return 'Error running image analysis: ' + (err.message || err);
    }
}

// ============================================================
// search_web — 经 AiGateway 统一代理
// ============================================================

// ★ 多源取 auth token（防 _activeAgent 在间 house 切换时丢失）
function _getAuthToken() {
    try { var _a = (typeof _activeAgent !== 'undefined') ? _activeAgent : null; if (_a && _a._token) return _a._token; } catch (_) { }
    if (typeof window !== 'undefined' && window.__qqq_floorToken) return window.__qqq_floorToken;
    try {
        var _p = (typeof window !== 'undefined' && window.parent && window.parent.__qqq_agentPool) ? window.parent.__qqq_agentPool : null;
        if (_p) { for (var _k in _p) { var _ag = _p[_k]; if (_ag && _ag._token) return _ag._token; } }
    } catch (_) { }
    return '';
}

// ★ 多源取 floor_id（ownerAgent 优先；_activeAgent / agentPool 兜底——防间 house 切换丢失）
function _resolveFloorId(ownerAgent) {
    try { if (ownerAgent && ownerAgent._floorId) return ownerAgent._floorId; } catch (_) { }
    try { var _a = (typeof _activeAgent !== 'undefined') ? _activeAgent : null; if (_a && _a._floorId) return _a._floorId; } catch (_) { }
    try {
        var _p = (typeof window !== 'undefined' && window.parent && window.parent.__qqq_agentPool) ? window.parent.__qqq_agentPool : null;
        if (_p) { for (var _k in _p) { var _ag = _p[_k]; if (_ag && _ag._floorId) return _ag._floorId; } }
    } catch (_) { }
    return '';
}

// ★ 读图片 → base64（bridge.fs.readBase64 走主进程 1 IPC，绕过 ghrun 64KB 硬截断）
async function _readImageBase64(bridge, image) {
    try {
        if (typeof bridge.fs.readBase64 === 'function') {
            var _b64 = await bridge.fs.readBase64(image);
            if (_b64) return _b64;
        }
    } catch (_) { }
    try {
        var raw = await bridge.fs.read(image);
        if (raw && raw.length > 0) return _binaryToBase64(raw);
    } catch (_) { }
    return '';
}

// ★ binary → base64（绕过 ghrun 64KB IPC 截断）
function _binaryToBase64(bytes) {
    if (!bytes || bytes.length === 0) return '';
    // bytes 可能是 ArrayBuffer / Uint8Array / Array-like
    var arr = new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.length);
    var len = arr.length;
    var chars = [];
    for (var i = 0; i < len; i += 3) {
        var a = arr[i];
        var b = i + 1 < len ? arr[i + 1] : 0;
        var c = i + 2 < len ? arr[i + 2] : 0;
        var n = (a << 16) | (b << 8) | c;
        chars.push(
            'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(n >> 18) & 63],
            'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(n >> 12) & 63],
            i + 1 < len ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(n >> 6) & 63] : '=',
            i + 2 < len ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[n & 63] : '='
        );
    }
    return chars.join('');
}

async function executeRemoveBackground(args, ownerAgent) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';

    var image = args.image || '';
    if (!image.trim()) return 'Error: image path is required';

    var token = _getAuthToken();
    if (!token) return 'Error: no auth token — try restarting the chat or logging in again';

    var quality = args.quality || 'auto';

    try {
        var b64 = await _readImageBase64(bridge, image);
        if (!b64) return 'Error: could not read image: ' + image;

        // 2. 调用 Go API（★ 经 AiGateway 双线路 failover）
        var floorId = _resolveFloorId(ownerAgent);
        var segResult = null;
        if (typeof AiGateway !== 'undefined' && typeof AiGateway.segmentSubmit === 'function') {
            segResult = await AiGateway.segmentSubmit({ image: b64, quality: quality, token: token, floorId: floorId });
        } else {
            // 兜底：直接 fetch（AiGateway 未加载时）
            var resp = await fetch('https://direct-cn.gh555.com/api/v3/ai/segment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ image: b64, quality: quality, floor_id: floorId })
            });
            var data = await resp.json();
            segResult = { ok: data.ok, image_url: data.image_url, width: data.width, height: data.height, model: data.model, ge_cost: data.ge_cost || 0, ge_list: data.ge_list || 0, error: data.error || data.code };
        }

        if (!segResult || !segResult.ok || !segResult.image_url) {
            return 'Remove background failed: ' + ((segResult && segResult.error) || 'no result');
        }

        _addEffectCost('remove_background', segResult.ge_cost || 0, segResult.billing_request_id || 0, segResult.ge_list || 0);

        // 3. 下载结果图片到本地
        var outDir = '';
        try {
            if (typeof _workspaceRoot !== 'undefined' && _workspaceRoot) {
                outDir = _workspaceRoot.replace(/\\/g, '/').replace(/\/$/, '') + '/_qqq/genera';
            }
        } catch (_) { }
        if (outDir) {
            try { await bridge.fs.mkdir(outDir); } catch (_) { }
        } else {
            outDir = '.';
        }

        // ★ 2026-08-31 修复：b64 前缀可能含 /（JPEG 以 /9j/ 开头）→ 拼入文件名即被拆成子目录 → curl -o 静默失败假成功（5 连实锤；PNG 前缀 iVBORw0K 无斜杠故历史正常）
        var imgHash = b64.slice(0, 8).replace(/[\/\\]/g, '_') + Date.now().toString(36);
        var fileName = 'remove_bg_' + imgHash + '.png';
        var outPath = outDir + '/' + fileName;

        // 落盘走壳层进程内下载通道（下载失败必须报真错，禁假成功）
        var dlResult = await _dlToFile(bridge, segResult.image_url, outPath, { timeoutMs: 60000, maxBytes: 48 * 1024 * 1024 });
        var dlFailed = !dlResult || !dlResult.ok;
        if (!dlFailed) {
            try {
                var _st = await bridge.fs.stat(outPath);
                dlFailed = !_st || !_st.size;
            } catch (_) { dlFailed = true; }
        }
        if (dlFailed) {
            return 'Error removing background: could not save result — ' + _dlFailText(dlResult);
        }

        return 'Background removed successfully. Output: ![](' + window.qqqFileUrl(outPath) + ')';

    } catch (err) {
        return 'Error removing background: ' + (err.message || err);
    }
}

// ★ 本地搜索引擎（engines/websearch.py，直连 bing/yandex，零服务器依赖零成本）
// 返回: {results:[...]} 成功（含空数组） / null 无法执行（→兜底服务器） / 'failed' 执行出错（→兜底服务器）
async function _localWebSearch(query, maxResults) {
    var bridge = getBridge();
    if (!bridge || !bridge.app || typeof bridge.app.root !== 'function') return null;
    if (!bridge.fs || typeof bridge.fs.exists !== 'function') return null;
    if (!bridge.qz || !bridge.qz.spawn) return null;
    var root = '';
    try { root = await bridge.app.root(); } catch (_) { return null; }
    if (!root) return null;
    root = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
    // ★ 候选序（mac 适配）：① 托管数据根同级 engines（win/mac/linux 全平台真值——mac 上 engines 实体在
    //   {宿主}/qqqide-data/engines，经 bundle 内符号链接桥接）② dev 项目根 ③ 绿色包 resources/app（audio-engine 同款解析）
    var _ud = '';
    try {
        if (bridge.boot && bridge.boot.getInfo) {
            var _bi = await bridge.boot.getInfo();
            if (_bi && _bi.userData) _ud = String(_bi.userData).replace(/\\/g, '/').replace(/\/+$/, '');
        }
    } catch (_) { }
    var candidates = [];
    if (_ud) candidates.push(_ud.replace(/\/Data$/, '') + '/engines/websearch.py');
    candidates.push(root + '/engines/websearch.py');
    candidates.push(root + '/gh555.com/resources/app/engines/websearch.py');
    var scriptPath = null;
    for (var i = 0; i < candidates.length; i++) {
        try {
            if (await bridge.fs.exists(candidates[i])) { scriptPath = candidates[i]; break; }
        } catch (_) { }
    }
    if (!scriptPath) return null;
    var lang = /[\u4e00-\u9fff]/.test(query) ? 'zh' : 'en';
    try {
        var result = await bridge.qz.spawn({
            cmd: 'python',
            args: ['-X', 'utf8', scriptPath, '--engines', 'bing,yandex',
                   '--max', String(maxResults || 20), '--lang', lang, query],
            timeout: 25000
        });
        if (!result || result.exitCode !== 0) return 'failed';
        var data = JSON.parse(result.stdout || '');
        if (!data || data.ok !== true) return 'failed';
        return { results: data.results || [] };
    } catch (err) {
        if (typeof console !== 'undefined') console.log('[search] local failed: ' + (err && err.message || err));
        return 'failed';
    }
}

function _formatSearchResults(query, results) {
    var lines = ['═══ Web Search: "' + query + '" ═══', ''];
    for (var i = 0; i < results.length; i++) {
        var r = results[i];
        lines.push((i + 1) + '. ' + r.title);
        lines.push('   ' + r.url);
        if (r.snippet) lines.push('   ' + r.snippet);
        lines.push('');
    }
    lines.push('── ' + results.length + ' results ──');
    return lines.join('\n');
}

async function executeSearchWeb(args, ownerAgent) {
    // ★ 参数别名
    args.query = args.query || args.q || '';

    var query = args.query || '';
    if (!query.trim()) return 'Error: query is required';

    // ═══ 主路：本地搜索引擎（零服务器依赖，零计费） ═══
    try {
        var local = await _localWebSearch(query, args.maxResults || 20);
        if (local && local.results) {
            if (local.results.length === 0) {
                return 'No results found for: ' + query;
            }
            var text = _formatSearchResults(query, local.results);
            // ★ Land to floor dir → sha256 reference for biscuit
            if (typeof _landToFloorDir === 'function') {
                var _stampL = await _landToFloorDir(text, 'web_search', ownerAgent);
                text = text + _stampL;
            }
            return text;
        }
        // local === null / 'failed' → 兜底服务器（旧绿色包无 websearch.py 等场景）
    } catch (err) {
        if (typeof console !== 'undefined') console.log('[search] local error, fallback: ' + (err && err.message || err));
    }

    var token = _getAuthToken();
    if (!token) return 'Error: no auth token — try restarting the chat or logging in again';

    try {
        if (typeof AiGateway === 'undefined' || !AiGateway.searchWeb) {
            return 'Error: AiGateway not available';
        }
        var data = await AiGateway.searchWeb(query, { token: token, maxResults: args.maxResults || 20, floorId: _resolveFloorId(ownerAgent) });
        if (!data || data.length === 0) {
            return 'Search returned no results.';
        }
        if (!data.ok) {
            return 'Search failed: ' + (data.error || 'unknown error');
        }

        _addEffectCost('search_web', data.ge_cost || 0, data.billing_request_id || 0, data.ge_list || 0);

        var results = data.results || [];
        if (results.length === 0) {
            return 'No results found for: ' + query;
        }

        var text2 = _formatSearchResults(query, results);
        // ★ Land to floor dir → sha256 reference for biscuit
        if (typeof _landToFloorDir === 'function') {
            var _stamp = await _landToFloorDir(text2, 'web_search', ownerAgent);
            text2 = text2 + _stamp;
        }
        return text2;

    } catch (err) {
        return 'Error searching web: ' + (err.message || err);
    }
}


// ═══ sys_python — 系统 Python 解释器（.py 双击关联 → 绿色包内置 Python） ═══
//   唯一后端 = bridge.sysPy（壳层 shell/ipc-syspy.ts）。
//   check 只读；apply 系统级写入——检测到其他解释器时复用设置面板同一确认弹框
//   （window.qqqSysPyConfirm，主窗口），用户确认后才执行（与按钮语义一致）。
async function executeSysPython(args) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';
    var sysPy = bridge.sysPy;
    if (!sysPy || !sysPy.check) {
        return 'Error: sys_python is not available on this client build (bridge missing). It ships with newer qqqide versions; on recent versions the same capability is the Settings panel button "Set as System Python Interpreter".';
    }
    function _codeText(code) {
        var map = {
            'no-python': 'built-in Python is not present in this installation',
            'denied': 'permission denied (security software may be blocking)',
            'verify-failed': 'the write did not take effect',
            'uac-cancelled': 'system authorization was cancelled by the user',
            'busy': 'another sys_python operation is in progress — retry in a moment',
            'unsupported': 'this operating system is not supported',
            'timeout': 'operation timed out',
            'spawn-failed': 'failed to launch a system component',
            'check-failed': 'state check failed',
            'remove-failed': 'the cleanup did not complete',
            'ps-init-failed': 'system component failed to initialize'
        };
        return map[code] || ('unknown error (' + code + ')');
    }
    var action = String((args && args.action) || 'check').toLowerCase();

    var st = null;
    try { st = await sysPy.check(); }
    catch (e) { return 'Error: sys_python check failed: ' + ((e && e.message) || e); }
    if (!st || !st.ok) return 'Error: sys_python check failed — ' + _codeText(st && st.code);
    if (st.mode === 'unsupported') return 'sys_python: mode=unsupported — this OS is not supported yet.';

    if (action === 'check') {
        var lines = [];
        lines.push('sys_python state: mode=' + st.mode);
        if (st.mode === 'ours') lines.push('- .py double-click already runs the qqqide built-in Python');
        else if (st.mode === 'other') lines.push('- another interpreter is currently registered for .py files');
        else lines.push('- no system .py interpreter is set up yet');
        if (st.aq) lines.push('- current target: ' + st.aq);
        lines.push('- built-in Python: ' + (st.exeOk ? 'present' : 'MISSING'));
        if (st.mode === 'ours') lines.push('- the "remove" action can uninstall it (clean back to a blank state; a confirmation dialog appears first)');
        else lines.push('- the "apply" action can set it up (a confirmation dialog appears first when another interpreter exists)');
        return lines.join('\n');
    }

    if (action === 'apply') {
        if (!st.exeOk) return 'Error: the built-in Python is not present in this installation — cannot set it up (component missing).';
        if (st.mode === 'other') {
            var confirmFn = null;
            try {
                // 2026-09-26：优先走统一出口 qqqSysInterpAsk（标题行「你选择了「做系统 Python 解释器」」+ 正文「将覆盖当前系统解释器」）；旧壳层回退裸确认框
                if (window.parent && typeof window.parent.qqqSysInterpAsk === 'function') confirmFn = function () { return window.parent.qqqSysInterpAsk('python', 'override'); };
                else if (window.parent && typeof window.parent.qqqSysPyConfirm === 'function') confirmFn = window.parent.qqqSysPyConfirm;
            } catch (_) { /* ignore */ }
            if (!confirmFn) return 'Error: the confirmation dialog is unavailable (window out of sync). Ask the user to use the Settings panel button "Set as System Python Interpreter" instead, or restart the window.';
            var go = false;
            try { go = await confirmFn(); } catch (_) { go = false; }
            if (!go) return 'User declined the overwrite confirmation — nothing was changed.';
        }
        var res = null;
        try { res = await sysPy.apply(); }
        catch (e2) { return 'Error: sys_python setup failed: ' + ((e2 && e2.message) || e2); }
        if (res && res.ok) {
            var out = 'sys_python apply: result=ok';
            out += '\n- .py double-click now runs the qqqide built-in Python (output window stays open after the run)';
            out += '\n- `python` in newly opened terminals resolves to the built-in Python';
            if (st.mode === 'other') out += '\n- the previous interpreter was replaced (original values backed up to Data/alphal/syspy-backup.json)';
            out += '\n- one-time setup: if the installation is moved later, run apply once more to refresh';
            return out;
        }
        if (res && res.blocked && sysPy.picker) {
            // ★ 引导流（2026-10-02）：Windows 用户选择保护拦截——自动拉起系统选择窗口并给出指引
            var pkP = null;
            try { pkP = await sysPy.picker('python'); } catch (_p) { pkP = null; }
            var msgP = 'sys_python apply: result=blocked-by-system';
            msgP += '\n- This Windows version protects .py file associations (user-choice protection): a programmatic write cannot take effect, and only a one-time manual pick by the user is accepted.';
            if (pkP && pkP.ok) msgP += '\n- A system window ("How do you want to open this file?") has just been opened on the user\'s screen: ask the user to choose "Python (qd)" and click Always. The choice is permanent (one-time action).';
            else msgP += '\n- Open the Settings panel (General tab) and click the "Set as System Python Interpreter" button to trigger the one-time system window.';
            return msgP;
        }
        return 'Error: sys_python setup failed — ' + _codeText(res && res.code);
    }

    if (action === 'remove') {
        if (!sysPy.remove) return 'Error: sys_python remove is not available on this client build (shell out of date). Ask the user to use the Settings panel button instead, or restart the window.';
        if (st.mode !== 'ours') return 'sys_python remove: nothing to clean up — the built-in Python is not the current system interpreter (mode=' + st.mode + ').';
        var askFn = null;
        try {
            if (window.parent && typeof window.parent.qqqSysInterpAsk === 'function') askFn = function () { return window.parent.qqqSysInterpAsk('python', 'remove'); };
            else if (window.parent && typeof window.parent.qqqSysPyConfirm === 'function') askFn = window.parent.qqqSysPyConfirm;
        } catch (_) { /* ignore */ }
        if (!askFn) return 'Error: the confirmation dialog is unavailable (window out of sync). Ask the user to use the Settings panel button "Set as System Python Interpreter" instead, or restart the window.';
        var goR = false;
        try { goR = await askFn(); } catch (_) { goR = false; }
        if (!goR) return 'User declined the uninstall confirmation — nothing was changed.';
        var resR = null;
        try { resR = await sysPy.remove('python'); }
        catch (eR) { return 'Error: sys_python remove failed: ' + ((eR && eR.message) || eR); }
        if (resR && resR.ok) {
            var outR = 'sys_python remove: result=ok';
            outR += '\n- the qqqide entries were cleared back to a blank state (no previous interpreter is restored)';
            outR += '\n- double-clicking .py no longer runs the built-in Python';
            outR += '\n- run apply again if the user wants to set it up once more';
            return outR;
        }
        return 'Error: sys_python remove failed — ' + _codeText(resR && resR.code);
    }

    return 'Error: unknown action "' + action + '" — use "check", "apply" or "remove".';
}

// ═══ sys_node — 系统 Node 解释器（.js 双击关联 → 内置 Node 门面，与 IDE 同源引擎） ═══
//   唯一后端 = bridge.sysPy（壳层 shell/ipc-syspy.ts，target='node'）。
//   check 只读；apply 系统级写入——检测到其他处理器时复用设置面板同一确认弹框
//   （window.qqqSysInterpConfirm / 旧出口 qqqSysPyConfirm，主窗口）。
async function executeSysNode(args) {
    var bridge = getBridge();
    if (!bridge) return 'Error: bridge not available';
    var sysPy = bridge.sysPy;
    if (!sysPy || !sysPy.check) {
        return 'Error: sys_node is not available on this client build (bridge missing). It ships with newer qqqide versions; on recent versions the same capability is the Settings panel button "Set as System Node Interpreter".';
    }
    function _codeText(code) {
        var map = {
            'no-node': 'built-in Node is not present in this installation',
            'denied': 'permission denied (security software may be blocking)',
            'verify-failed': 'the write did not take effect',
            'uac-cancelled': 'system authorization was cancelled by the user',
            'busy': 'another sys_node operation is in progress — retry in a moment',
            'unsupported': 'this operating system is not supported',
            'timeout': 'operation timed out',
            'spawn-failed': 'failed to launch a system component',
            'check-failed': 'state check failed',
            'remove-failed': 'the cleanup did not complete',
            'ps-init-failed': 'system component failed to initialize'
        };
        return map[code] || ('unknown error (' + code + ')');
    }
    var action = String((args && args.action) || 'check').toLowerCase();

    var st = null;
    try { st = await sysPy.check('node'); }
    catch (e) { return 'Error: sys_node check failed: ' + ((e && e.message) || e); }
    if (!st || !st.ok) return 'Error: sys_node check failed — ' + _codeText(st && st.code);
    if (st.mode === 'unsupported') return 'sys_node: mode=unsupported — this OS is not supported yet.';

    if (action === 'check') {
        var lines = [];
        lines.push('sys_node state: mode=' + st.mode);
        if (st.mode === 'ours') lines.push('- .js double-click already runs the qqqide built-in Node');
        else if (st.mode === 'other') lines.push('- another handler is currently registered for .js files');
        else lines.push('- no system .js handler is set up yet');
        if (st.aq) lines.push('- current target: ' + st.aq);
        lines.push('- built-in Node: ' + (st.exeOk ? 'present' : 'MISSING'));
        if (st.mode === 'ours') lines.push('- the "remove" action can uninstall it (clean back to a blank state; a confirmation dialog appears first)');
        else lines.push('- the "apply" action can set it up (a confirmation dialog appears first when another handler exists)');
        return lines.join('\n');
    }

    if (action === 'apply') {
        if (!st.exeOk) return 'Error: the built-in Node is not present in this installation — cannot set it up (component missing).';
        if (st.mode === 'other') {
            var confirmFn = null;
            try {
                // 2026-09-26：优先走统一出口 qqqSysInterpAsk（标题行「你选择了「做系统 Node 解释器」」+ 正文「将覆盖当前系统解释器」）；旧壳层回退裸确认框
                if (window.parent && typeof window.parent.qqqSysInterpAsk === 'function') confirmFn = function () { return window.parent.qqqSysInterpAsk('node', 'override'); };
                else if (window.parent && typeof window.parent.qqqSysInterpConfirm === 'function') confirmFn = window.parent.qqqSysInterpConfirm;
                else if (window.parent && typeof window.parent.qqqSysPyConfirm === 'function') confirmFn = window.parent.qqqSysPyConfirm;
            } catch (_) { /* ignore */ }
            if (!confirmFn) return 'Error: the confirmation dialog is unavailable (window out of sync). Ask the user to use the Settings panel button "Set as System Node Interpreter" instead, or restart the window.';
            var go = false;
            try { go = await confirmFn(); } catch (_) { go = false; }
            if (!go) return 'User declined the overwrite confirmation — nothing was changed.';
        }
        var res = null;
        try { res = await sysPy.apply('node'); }
        catch (e2) { return 'Error: sys_node setup failed: ' + ((e2 && e2.message) || e2); }
        if (res && res.ok) {
            var out = 'sys_node apply: result=ok';
            out += '\n- .js double-click now runs the qqqide built-in Node (same engine as the IDE; the output window stays open after the run)';
            out += '\n- `node` in newly opened terminals resolves to the built-in Node';
            if (st.mode === 'other') out += '\n- the previous handler was replaced (original values backed up to Data/alphal/sysnode-backup.json)';
            out += '\n- one-time setup: if the installation is moved later, run apply once more to refresh';
            return out;
        }
        if (res && res.blocked && sysPy.picker) {
            // ★ 引导流（2026-10-02）：Windows 用户选择保护拦截（.js 已知）——自动拉起系统选择窗口并给出指引
            var pkN = null;
            try { pkN = await sysPy.picker('node'); } catch (_pn) { pkN = null; }
            var msgN = 'sys_node apply: result=blocked-by-system';
            msgN += '\n- This Windows version protects .js file associations (user-choice protection): a programmatic write cannot take effect, and only a one-time manual pick by the user is accepted.';
            if (pkN && pkN.ok) msgN += '\n- A system window ("How do you want to open this file?") has just been opened on the user\'s screen: ask the user to choose "Node (qd)" and click Always. The choice is permanent (one-time action).';
            else msgN += '\n- Open the Settings panel (General tab) and click the "Set as System Node Interpreter" button to trigger the one-time system window.';
            return msgN;
        }
        return 'Error: sys_node setup failed — ' + _codeText(res && res.code);
    }

    if (action === 'remove') {
        if (!sysPy.remove) return 'Error: sys_node remove is not available on this client build (shell out of date). Ask the user to use the Settings panel button instead, or restart the window.';
        if (st.mode !== 'ours') return 'sys_node remove: nothing to clean up — the built-in Node is not the current system interpreter (mode=' + st.mode + ').';
        var askFn = null;
        try {
            if (window.parent && typeof window.parent.qqqSysInterpAsk === 'function') askFn = function () { return window.parent.qqqSysInterpAsk('node', 'remove'); };
            else if (window.parent && typeof window.parent.qqqSysInterpConfirm === 'function') askFn = window.parent.qqqSysInterpConfirm;
        } catch (_) { /* ignore */ }
        if (!askFn) return 'Error: the confirmation dialog is unavailable (window out of sync). Ask the user to use the Settings panel button "Set as System Node Interpreter" instead, or restart the window.';
        var goR = false;
        try { goR = await askFn(); } catch (_) { goR = false; }
        if (!goR) return 'User declined the uninstall confirmation — nothing was changed.';
        var resR = null;
        try { resR = await sysPy.remove('node'); }
        catch (eR) { return 'Error: sys_node remove failed: ' + ((eR && eR.message) || eR); }
        if (resR && resR.ok) {
            var outR = 'sys_node remove: result=ok';
            outR += '\n- the qqqide entries were cleared back to a blank state (no previous handler is restored)';
            outR += '\n- double-clicking .js no longer runs the built-in Node';
            outR += '\n- run apply again if the user wants to set it up once more';
            return outR;
        }
        return 'Error: sys_node remove failed — ' + _codeText(resR && resR.code);
    }

    return 'Error: unknown action "' + action + '" — use "check", "apply" or "remove".';
}

// ============================================================
// 导出（Node.js 兼容）
// ============================================================

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        TOOL_DEFINITIONS: (typeof TOOL_DEFINITIONS !== 'undefined' ? TOOL_DEFINITIONS : []),
        TOOL_CATEGORY: (typeof TOOL_CATEGORY !== 'undefined' ? TOOL_CATEGORY : {}),
        getTools: (typeof getTools === 'function' ? getTools : function () { return []; }),
        executeTool: (typeof executeTool === 'function' ? executeTool : null),
        // 单测钩（Node-only；浏览器零影响）: 纯函数直出
        _splitCmdLine: _splitCmdLine,
        _unquoteCmdTok: _unquoteCmdTok,
        _cmdArrayEligible: _cmdArrayEligible
    };
}
