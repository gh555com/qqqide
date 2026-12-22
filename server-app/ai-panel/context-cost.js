// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// context-cost.js — 上下文成本台账（入账 → 判形 → 提醒 → 用户决策，唯一实现）
//
//   挂点只有两处：ContentGateway.gateForAI 尾部（工具结果 + 附件）·
//                 规则预加载（rule 预加载 / global.txt / project.txt）。
//   只判形不判值：不改写、不截断、不拦任何一次读取、不改任何返回语义。
//   · 账本：localStorage qqq-ctxcost-v1（按 questId 分桶）；丢了只少一次提醒。
//   · 提醒行：尾部追加一行 [CTX-COST] 纯数字（每指纹每桶最多一次）。
//   · 决策通知：命中时弹一张不自动关的 qoast —— 告知哪份内容贵、为什么不是一次性、
//     之后每一楼还要重付多少；两个按钮 = ①有意为之，保持现状（按内容指纹记，内容一改自动失效）
//     ②交给 AI 处理（发一条普通用户消息，请它独立审计 + 给解 + 做到底）。
//   字符→token 系数唯一真理源 = ContentGateway.CHAR_PER_TOKEN。
// ============================================================================

(function () {
    'use strict';

    var STORE_KEY = 'qqq-ctxcost-v1';

    var MIN_RECORD_TOKENS = 1000;   // 低于此量级不记账（防账本被碎片读挤爆）
    var MIN_NOTE_TOKENS = 8000;     // 出提醒 / 出决策通知的绝对量门槛
    var BIG_SINGLE_TOKENS = 40000;  // 单次就有这么大 → 不看形状，直接命中

    var MIN_COMMENT_SHARE = 0.70;
    var MIN_DUP_SHARE = 0.50;
    var MIN_DUP_LINE_LEN = 8;       // 短行（} / }); / 空行）不算重复
    var MIN_AVG_LINE = 400;
    var MIN_LONGEST_LINE = 5000;
    var MAX_PER_SCOPE = 150;
    var MAX_SCOPES = 20;
    var MAX_DECISIONS = 300;        // 决策表上限（按内容指纹记；满了丢最老）

    // ═══ 注释语法族（按扩展名判；不认识 = 不判注释占比） ═══
    var FAM_SLASH = { line: '//', block: ['/*', '*/'] };
    var FAM_HASH = { line: '#' };
    var FAM_HTML = { block: ['<!--', '-->'] };
    var FAM_DASH = { line: '--' };

    var EXT_FAM = {};
    function _map(fam, exts) {
        var a = exts.split(' ');
        for (var i = 0; i < a.length; i++) EXT_FAM[a[i]] = fam;
    }
    _map(FAM_SLASH, 'js mjs cjs ts tsx jsx c h cc cpp cxx hpp hh cs java go rs swift kt kts dart scala gradle proto scss less css vue svelte m mm php');
    _map(FAM_HASH, 'py pyw sh bash zsh ps1 psm1 yml yaml toml rb r pl pm mk ini conf cfg tf hcl dockerfile makefile');
    _map(FAM_HTML, 'html htm xml svg xsl xslt md markdown');
    _map(FAM_DASH, 'sql lua');

    function familyOf(sourcePath) {
        if (!sourcePath) return null;
        var base = String(sourcePath).replace(/\\/g, '/');
        base = base.slice(base.lastIndexOf('/') + 1).toLowerCase();
        if (base === 'dockerfile' || base === 'makefile') return FAM_HASH;
        var dot = base.lastIndexOf('.');
        if (dot < 0) return null;
        return EXT_FAM[base.slice(dot + 1)] || null;
    }

    function charPerToken() {
        try {
            if (typeof ContentGateway !== 'undefined' && ContentGateway && ContentGateway.CHAR_PER_TOKEN) return ContentGateway.CHAR_PER_TOKEN;
        } catch (_) { /* 未加载 → 回落默认 */ }
        return 2.5;
    }

    function normalize(str) {
        var s = String(str);
        if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
        if (s.indexOf('\r') !== -1) s = s.replace(/\r\n?/g, '\n');
        return s;
    }

    function hashText(str) {
        var h1 = 0x811c9dc5, h2 = 0x1b873593;
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
            h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
        }
        return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
    }

    // ═══ 判形（一次线性扫描；只出比例，不判价值） ═══
    function commentShare(lines, fam) {
        if (!fam) return 0;
        var lineTok = fam.line || '';
        var bStart = fam.block ? fam.block[0] : '';
        var bEnd = fam.block ? fam.block[1] : '';
        var total = 0, comment = 0, inBlock = false;
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            var len = line.length;
            if (!len) continue;
            total += len;
            if (inBlock) {
                var e = line.indexOf(bEnd);
                if (e === -1) { comment += len; continue; }
                inBlock = false;
                comment += e + bEnd.length;
                var rest = line.slice(e + bEnd.length).trim();
                if (lineTok && rest && rest.indexOf(lineTok) === 0) comment += rest.length;
                continue;
            }
            var t = line.trim();
            if (!t) continue;
            if (lineTok && t.indexOf(lineTok) === 0) { comment += len; continue; }
            if (bStart && t.indexOf(bStart) === 0) {
                var endIdx = line.indexOf(bEnd, line.indexOf(bStart) + bStart.length);
                if (endIdx === -1) { inBlock = true; comment += len; }
                else comment += endIdx + bEnd.length;
            }
        }
        return total > 0 ? Math.min(1, comment / total) : 0;
    }

    function analyze(text, opts) {
        var norm = normalize(text);
        var lines = norm.split('\n');
        var chars = norm.length;
        var longest = 0, sum = 0;
        var dupMap = {}, dupTotal = 0;
        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i];
            if (ln.length > longest) longest = ln.length;
            sum += ln.length;
            var t = ln.trim();
            if (t.length >= MIN_DUP_LINE_LEN) {
                dupMap[t] = (dupMap[t] || 0) + 1;
                dupTotal += t.length;
            }
        }
        var dupChars = 0;
        for (var k in dupMap) if (dupMap[k] > 1) dupChars += (dupMap[k] - 1) * k.length;
        var avg = lines.length ? sum / lines.length : 0;
        var cShare = commentShare(lines, familyOf(opts && opts.sourcePath));
        var dShare = dupTotal > 0 ? Math.min(1, dupChars / dupTotal) : 0;
        return {
            norm: norm,
            chars: chars,
            tokens: Math.ceil(chars / charPerToken()),
            commentShare: cShare,
            dupShare: dShare,
            avgLineLen: Math.round(avg),
            longestLine: longest,
            heavyComment: cShare >= MIN_COMMENT_SHARE,
            heavyDup: dShare >= MIN_DUP_SHARE,
            minified: longest >= MIN_LONGEST_LINE || (lines.length > 0 && avg >= MIN_AVG_LINE)
        };
    }

    // ═══ 账本（localStorage；按 quest 分桶，桶内按内容指纹记次数；d = 用户已裁决的内容指纹） ═══
    function emptyLedger() { return { v: 1, q: {}, d: {} }; }

    function readLedger() {
        try {
            if (typeof localStorage === 'undefined') return emptyLedger();
            var raw = localStorage.getItem(STORE_KEY);
            if (!raw) return emptyLedger();
            var o = JSON.parse(raw);
            if (!o || typeof o !== 'object' || !o.q || typeof o.q !== 'object') return emptyLedger();
            if (!o.d || typeof o.d !== 'object') o.d = {};
            return o;
        } catch (_) { return emptyLedger(); }
    }

    function writeLedger(led, scope) {
        try {
            if (typeof localStorage === 'undefined') return;
            var names = Object.keys(led.q);
            if (names.length > MAX_SCOPES) {
                names.sort(function (a, b) { return (led.q[a].ts || 0) - (led.q[b].ts || 0); });
                for (var i = 0; i < names.length - MAX_SCOPES; i++) {
                    if (names[i] !== scope) delete led.q[names[i]];
                }
            }
            var b = led.q[scope];
            if (b) {
                var ks = Object.keys(b.m);
                if (ks.length > MAX_PER_SCOPE) {
                    ks.sort(function (x, y) { return (b.m[x][3] || 0) - (b.m[y][3] || 0); });
                    for (var j = 0; j < ks.length - MAX_PER_SCOPE; j++) delete b.m[ks[j]];
                }
            }
            if (led.d) {
                var dk = Object.keys(led.d);
                if (dk.length > MAX_DECISIONS) {
                    dk.sort(function (x, y) { return (led.d[x] || 0) - (led.d[y] || 0); });
                    for (var di = 0; di < dk.length - MAX_DECISIONS; di++) delete led.d[dk[di]];
                }
            }
            localStorage.setItem(STORE_KEY, JSON.stringify(led));
        } catch (_) { /* 写不进就丢：少一次提醒，绝不拦内容 */ }
    }

    function scopeOf(opts) {
        if (opts && opts.scope) return String(opts.scope);
        var q = (opts && opts.questId) ? String(opts.questId) : '';
        if (!q) {
            try { if (typeof questActiveId !== 'undefined' && questActiveId) q = String(questActiveId); } catch (_) { /* 无全局 quest → 用默认桶 */ }
        }
        return q || '_';
    }

    function questIdOf(opts) {
        try {
            if (opts && opts.questId) return String(opts.questId);
            if (typeof questActiveId !== 'undefined' && questActiveId) return String(questActiveId);
        } catch (_) { /* 无全局 quest */ }
        return '';
    }

    // ═══ 用户裁决（按内容指纹；内容一改指纹变 → 旧裁决自动失效，无需清理任务） ═══
    function isDecided(hash) {
        try {
            if (!hash) return false;
            var led = readLedger();
            return !!(led.d && led.d[hash]);
        } catch (_) { return false; }
    }

    function markDecided(hash) {
        try {
            if (!hash) return;
            var led = readLedger();
            if (!led.d) led.d = {};
            led.d[hash] = Date.now();
            writeLedger(led, '');
        } catch (_) { }
    }

    // ═══ 文本格式化 ═══
    function tr(key, fallback, params) {
        var s = null;
        try { if (typeof window !== 'undefined' && typeof window._qq === 'function') s = window._qq(key, fallback, params); } catch (_) { }
        if (!s) s = fallback;
        if (params && typeof s === 'string') {
            for (var k in params) s = s.split('{' + k + '}').join(String(params[k]));
        }
        return s;
    }

    function fmtTok(n) {
        if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
        if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
        return String(n);
    }

    function fmtInt(n) {
        return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    function shortPath(p) {
        var s = String(p || '').replace(/\\/g, '/');
        if (s.length <= 90) return s;
        return '…' + s.slice(s.length - 89);
    }

    // 提醒行（英文、给模型看的形状词，保持原样）
    function shapeWords(f) {
        var w = [];
        if (f.heavyComment) w.push(Math.round(f.commentShare * 100) + '% comments');
        if (f.heavyDup) w.push(Math.round(f.dupShare * 100) + '% duplicate lines');
        if (f.minified) {
            w.push(f.longestLine >= MIN_LONGEST_LINE
                ? ('longest line ' + fmtInt(f.longestLine) + ' chars')
                : ('avg line ' + fmtInt(f.avgLineLen) + ' chars'));
        }
        return w.join(', ');
    }

    // 决策通知里的形状词（本地化、给人看）
    function shapeText(f) {
        var w = [];
        if (f.heavyComment) w.push(tr('ai.pipeline.ctxCostShapeComment', '注释占 {0}%', { 0: Math.round(f.commentShare * 100) }));
        if (f.heavyDup) w.push(tr('ai.pipeline.ctxCostShapeDup', '重复行占 {0}%', { 0: Math.round(f.dupShare * 100) }));
        if (f.minified) {
            if (f.longestLine >= MIN_LONGEST_LINE) w.push(tr('ai.pipeline.ctxCostShapeLongest', '最长行 {0} 字符', { 0: fmtInt(f.longestLine) }));
            else w.push(tr('ai.pipeline.ctxCostShapeAvg', '平均行 {0} 字符', { 0: fmtInt(f.avgLineLen) }));
        }
        return w.join(' · ');
    }

    function noteOf(f, info) {
        var parts = ['~' + fmtTok(f.tokens) + ' tok', fmtInt(f.chars) + ' chars'];
        var sw = shapeWords(f);
        if (sw) parts.push(sw);
        if (info.path) parts.push(shortPath(info.path));
        parts.push(info.repeat
            ? ('load #' + info.count + ' in this quest, cumulative ~' + fmtTok(info.total) + ' tok')
            : 'first load in this quest');
        return '[CTX-COST] ' + parts.join(' · ');
    }

    // ═══ 决策通知（不自动关的 qoast：哪份内容贵 / 为什么不是一次性 / 之后每楼还要重付多少） ═══
    function buildNotice(d) {
        var shape = d.shape ? (' · ' + d.shape) : '';
        var lines = [];
        lines.push(tr('ai.pipeline.ctxCostTitle', '上下文成本 · 一件高代价内容已进入本任务历史'));
        if (d.path) lines.push(shortPath(d.path));
        lines.push(tr('ai.pipeline.ctxCostSize', '≈{0} token（{1} 字符{2}）', { 0: d.tokStr, 1: d.charStr, 2: shape }));
        if (d.count > 1) lines.push(tr('ai.pipeline.ctxCostRepeat', '本任务已注入 {0} 次，累计 ≈{1} token', { 0: d.count, 1: fmtTok(d.total) }));
        lines.push(tr('ai.pipeline.ctxCostNotOnce', '它不是一次性的：之后每一楼都会整份重发（再做 10 楼 ≈ {0} token、30 楼 ≈ {1}；直到上下文压缩把它移出历史）', { 0: fmtTok(d.tokens * 10), 1: fmtTok(d.tokens * 30) }));
        return lines.join('\n');
    }

    function buildAiPrompt(d) {
        var shape = d.shape ? (' · ' + d.shape) : '';
        return tr('ai.pipeline.ctxCostAiPrompt',
            '[上下文成本 · 交给 AI 处理]\n我选择让你独立审计并处理下面这件高代价内容（它已在本任务的对话历史里，之后每一楼都会被整份重发）：\n\n来源：{path}\n体积：≈{tok} token（{chars} 字符{shape}）\n注入：本任务第 {count} 次\n\n要求：\n1. 先自己读它，独立判断它为什么这么大、这个体积是否必要——不要只信我的描述。\n2. 给出冠军解：在不削减任何能力、不丢任何上下文的前提下，把它「每一楼都要重付」的成本降下来。能治本就别打补丁（例如把历史流水/日志搬去归档文件并留指针、拆掉冗余、必要时连生成它的流程一起改）。\n3. 直接动手做到底并验证（语法 / 测试 / 相关检查），如实报告改了什么、省了多少。\n4. 如果这个体积确实是有意为之、不能动，直接说明理由并停手——不要为了省 token 硬改。',
            { path: d.path || '(unknown)', tok: d.tokStr, chars: d.charStr, shape: shape, count: d.count || 1 }
        );
    }

    var _openNotice = {};

    function qoastHost() {
        try {
            if (typeof window === 'undefined') return null;
            var p = window.parent;
            if (p && p.qqqideQoast) return p.qqqideQoast;
            if (window.qqqideQoast) return window.qqqideQoast;
        } catch (_) { }
        return null;
    }

    function toast(msg, type, duration) {
        try {
            var h = qoastHost();
            if (h && h.show) h.show(msg, { type: type || 'info', duration: (duration === undefined ? 4500 : duration) });
        } catch (_) { }
    }

    // 交给 AI 处理：发一条普通用户消息（与打字发送同一条管线；这一楼还没完时它默认排在链尾等收尾）
    function handToAI(d) {
        var qid = d && d.questId ? String(d.questId) : '';
        if (!qid) {
            try { if (typeof questActiveId !== 'undefined' && questActiveId) qid = String(questActiveId); } catch (_) { }
        }
        var code = '';
        try { if (typeof _sendGateCode === 'function') code = _sendGateCode(qid) || ''; } catch (_) { }
        if (code && code !== 'busy') {
            toast(tr('ai.pipeline.ctxCostHandAiFail', '现在无法交给 AI：请先处理当前阻塞（登录 / 中断的任务）后再试'), 'warning', 5000);
            return false;
        }
        try {
            if (typeof sendMessage !== 'function') return false;
            sendMessage(buildAiPrompt(d), { questId: qid });
        } catch (_) { return false; }
        toast(tr('ai.pipeline.ctxCostHandAiQueued', '已交给 AI：它会独立审计并做到底'), 'success', 4000);
        return true;
    }

    function showNotice(d) {
        if (!d || !d.hash) return false;
        if (isDecided(d.hash)) return false;
        if (_openNotice[d.hash]) return false;
        var host = qoastHost();
        if (!host || !host.show) return false;
        var settled = false;
        try {
            var h = host.show(buildNotice(d), {
                type: 'warning',
                duration: 0,
                onDismiss: function () {
                    delete _openNotice[d.hash];
                    if (!settled) markDecided(d.hash);   // 直接关掉 = 保持现状（同一内容不再打扰）
                },
                actions: [
                    { label: tr('ai.pipeline.ctxCostKeep', '有意为之，保持现状'), onClick: function () { if (settled) return; settled = true; markDecided(d.hash); } },
                    { label: tr('ai.pipeline.ctxCostHandAi', '交给 AI 降低成本'), onClick: function () { if (settled) return; settled = true; if (handToAI(d)) markDecided(d.hash); } }
                ]
            });
            _openNotice[d.hash] = h || true;
            return true;
        } catch (_) { return false; }
    }

    // ═══ 入账 + 判形 + 提醒（返回原文本或「原文本 + 一行提醒」） ═══
    function annotate(text, opts) {
        try {
            if (typeof text !== 'string') return text;
            if (Math.ceil(text.length / charPerToken()) < MIN_RECORD_TOKENS) return text;
            var f = analyze(text, opts);
            if (f.tokens < MIN_RECORD_TOKENS) return text;
            var led = readLedger();
            var scope = scopeOf(opts);
            var bucket = led.q[scope] || (led.q[scope] = { ts: 0, m: {} });
            if (!bucket.m) bucket.m = {};
            var hash = hashText(f.norm);
            var ent = bucket.m[hash];
            var count = ent ? ((ent[0] | 0) + 1) : 1;
            var total = f.tokens * count;
            var emitted = ent ? !!ent[2] : false;
            var hit = false;
            if (!emitted && total >= MIN_NOTE_TOKENS) {
                if (f.tokens >= BIG_SINGLE_TOKENS) hit = true;
                else if (f.heavyComment || f.heavyDup || f.minified) hit = true;
                else if (count >= 2) hit = true;
            }
            bucket.m[hash] = [count, f.tokens, (emitted || hit) ? 1 : 0, Date.now()];
            bucket.ts = Date.now();
            writeLedger(led, scope);
            if (!hit) return text;
            var qid = questIdOf(opts);
            var note = noteOf(f, {
                path: (opts && opts.sourcePath) || '',
                count: count,
                total: total,
                repeat: count > 1
            });
            // 决策通知：只在命中那一刻弹（同一内容指纹只弹一次；用户裁决后永不再弹）
            try {
                showNotice({
                    hash: hash,
                    path: (opts && opts.sourcePath) || '',
                    tokens: f.tokens,
                    chars: f.chars,
                    tokStr: fmtTok(f.tokens),
                    charStr: fmtInt(f.chars),
                    shape: shapeText(f),
                    count: count,
                    total: total,
                    questId: qid
                });
            } catch (_) { /* 通知自身任何异常都不许影响内容放行 */ }
            // ★ noteOut：调用方要把内容包进代码栏（附件）时，提醒行不能落在栏内（否则它会被当成文件正文）。
            if (opts && opts.noteOut) { opts.noteOut.note = note; return text; }
            return text + '\n\n' + note;
        } catch (_) {
            return text;   // 台账自身任何异常都不许影响内容放行
        }
    }

    var api = {
        annotate: annotate,
        analyze: analyze,
        buildNotice: buildNotice,
        buildAiPrompt: buildAiPrompt,
        showNotice: showNotice,
        handToAI: handToAI,
        shapeText: shapeText,
        isDecided: isDecided,
        markDecided: markDecided,
        hashText: hashText,
        charPerToken: charPerToken,
        STORE_KEY: STORE_KEY,
        MIN_RECORD_TOKENS: MIN_RECORD_TOKENS,
        MIN_NOTE_TOKENS: MIN_NOTE_TOKENS,
        BIG_SINGLE_TOKENS: BIG_SINGLE_TOKENS
    };
    if (typeof window !== 'undefined') window.QQQContextCost = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
