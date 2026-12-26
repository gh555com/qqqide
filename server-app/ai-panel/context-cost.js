// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// context-cost.js — 上下文成本台账（唯一实现）
//
//   只对「磁盘上有真身、且会重复付费」的文件开口：
//     · 没有文件路径 / 目录（run_command 输出、搜索、列目录）/ 非文件本体（fileContent=false：
//       timeline_versions 版本表、diff、诊断 …）→ 完全不看（不入账、不提醒、不弹窗）
//     · 数据文件（.json/.txt/… 认不出注释语法）→ 不判形状（不会因重复行 / 超长行误报）
//   命中 = 体积 ≥ MIN_NOTE_TOKENS 且属于下列之一：
//     ① 规则文件（scope='rules'：每轮请求都带着它）
//     ② 同一内容在本任务里被注入 ≥2 次      ③ 单次 ≥ BIG_SINGLE_TOKENS
//     ④ 代码文件且注释占比 ≥70%（搬去归档就能省）
//   提醒行：正文尾部追加一行 [CTX-COST] 纯数字（每指纹每桶一次）。
//   通知：一张 qoast —— 完整路径 / 一行数字 / 一行后果；同一内容指纹全局只弹一次；30 秒自动关。
//   不改写、不截断、不拦任何一次读、不改任何返回语义。
//   字符→token 系数唯一真理源 = ContentGateway.CHAR_PER_TOKEN。
// ============================================================================

(function () {
    'use strict';

    var STORE_KEY = 'qqq-ctxcost-v1';

    var MIN_RECORD_TOKENS = 1000;   // 低于此量级不记账（防账本被碎片读挤爆）
    var MIN_NOTE_TOKENS = 8000;     // 出提醒 / 出通知的绝对量门槛
    var BIG_SINGLE_TOKENS = 40000;  // 单次就有这么大 → 不看形状，直接命中
    var MIN_COMMENT_SHARE = 0.70;
    var MAX_PER_SCOPE = 150;
    var MAX_SCOPES = 40;
    var MAX_DECISIONS = 500;        // 已提示 / 已裁决的内容指纹上限（满了丢最老）
    var NOTICE_DURATION_MS = 30000; // 通知自动关（不点 = 保持现状，不再打扰）

    // ═══ 注释语法族（按扩展名判；认不出 = 不判注释，也不判任何形状） ═══
    var FAM_SLASH = { line: '//', block: ['/*', '*/'] };
    var FAM_HASH = { line: '#', noNum: true };   // "#1"「#2」编号行（表格 / 列表）不是注释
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

    // ═══ 判形（一次线性扫描；只判注释，不判价值） ═══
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
            if (lineTok && t.indexOf(lineTok) === 0) {
                var nc = t.charCodeAt(lineTok.length);
                if (fam.noNum && nc >= 48 && nc <= 57) continue;   // 编号行不是注释
                comment += len; continue;
            }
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
        var cShare = commentShare(lines, familyOf(opts && opts.sourcePath));
        return {
            norm: norm,
            chars: norm.length,
            tokens: Math.ceil(norm.length / charPerToken()),
            commentShare: cShare,
            heavyComment: cShare >= MIN_COMMENT_SHARE
        };
    }

    // ═══ 账本（localStorage；q = 每任务计数桶；d = 已提示 / 已裁决的内容指纹） ═══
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
            if (b && b.m) {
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

    // 已提示 / 已裁决：按内容指纹（内容一改指纹变 → 自动重新可提示，无需清理任务）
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

    function shapeOf(f) {
        if (!f.heavyComment) return '';
        return tr('ai.pipeline.ctxCostShapeComment', '注释占 {0}%', { 0: Math.round(f.commentShare * 100) });
    }

    function impactOf(d) {
        if (d.kind === 'rules') {
            return tr('ai.pipeline.ctxCostImpactRules', '每轮都会重发 · 10 楼 ≈ {0} token', { 0: fmtTok(d.tokens * 10) });
        }
        if (d.kind === 'repeat') {
            return tr('ai.pipeline.ctxCostRepeat', '已注入 {0} 次 · 累计 ≈{1} token', { 0: d.count, 1: fmtTok(d.total) });
        }
        return tr('ai.pipeline.ctxCostImpactFloor', '本楼内每间 house 重发 · 楼末压缩后消失');
    }

    // 提醒行（英文、给模型看的形状词）
    function noteOf(d) {
        var parts = ['~' + d.tokStr + ' tok', d.charStr + ' chars'];
        if (d.shape) parts.push(Math.round(d.commentShare * 100) + '% comments');
        parts.push(d.path);
        if (d.kind === 'rules') parts.push('preloaded every round');
        else if (d.count > 1) parts.push('load #' + d.count + ' in this quest, cumulative ~' + fmtTok(d.total) + ' tok');
        else parts.push('first load in this quest');
        return '[CTX-COST] ' + parts.join(' · ');
    }

    // ═══ 通知（完整路径 / 一行数字 / 一行后果；同一指纹全局只弹一张） ═══
    function buildNotice(d) {
        var size = tr('ai.pipeline.ctxCostSize', '≈{0} token · {1} 字符{2}', {
            0: d.tokStr,
            1: d.charStr,
            2: d.shape ? (' · ' + d.shape) : ''
        });
        return [
            tr('ai.pipeline.ctxCostTitle', '上下文成本'),
            d.path,
            size,
            d.impact
        ].join('\n');
    }

    function buildAiPrompt(d) {
        var shape = d.shape ? (' · ' + d.shape) : '';
        return tr('ai.pipeline.ctxCostAiPrompt',
            '[上下文成本 · 交给 AI 降低成本]\n这个文件让本任务反复付费，请独立审计并处理：\n\n文件：{path}\n体积：≈{tok} token · {chars} 字符{shape}\n情况：{impact}\n\n要求：\n1. 先自己读它，独立判断为什么这么大、是否必要——不要只信我的描述。\n2. 给出冠军解：不削减能力、不丢上下文，把反复付费的成本降下来；能治本就别打补丁。\n3. 直接动手做到底并验证（语法 / 测试 / 相关检查），如实报告改了什么、省了多少。\n4. 如果确实是有意为之、不能动，说明理由并停手。',
            { path: d.path, tok: d.tokStr, chars: d.charStr, shape: shape, impact: d.impact }
        );
    }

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

    // 同一窗口只留一张上下文成本通知（别的面板 / 别的任务留下的先收掉）
    function clearOtherNotices() {
        try {
            var docs = [];
            if (typeof document !== 'undefined') docs.push(document);
            try {
                if (typeof window !== 'undefined' && window.parent && window.parent !== window && window.parent.document) docs.push(window.parent.document);
            } catch (_) { }
            for (var di = 0; di < docs.length; di++) {
                var els = docs[di].querySelectorAll('.qqoast-ctxcost');
                for (var i = 0; i < els.length; i++) {
                    if (els[i].parentNode) els[i].parentNode.removeChild(els[i]);
                }
            }
        } catch (_) { }
    }

    // 交给 AI 降低成本：发一条普通用户消息（与打字发送同一条管线）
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
        var host = qoastHost();
        if (!host || !host.show) return false;
        markDecided(d.hash);   // 同一内容指纹全局只弹一次（内容一改指纹就变 → 自动重新可提示）
        clearOtherNotices();
        try {
            var h = host.show(buildNotice(d), {
                type: 'warning',
                duration: NOTICE_DURATION_MS,
                actions: [
                    { label: tr('ai.pipeline.ctxCostKeep', '有意为之，保持现状'), onClick: function () { } },
                    { label: tr('ai.pipeline.ctxCostHandAi', '交给 AI 降低成本'), onClick: function () { handToAI(d); } }
                ]
            });
            try { if (h && h.el && h.el.classList) h.el.classList.add('qqoast-ctxcost'); } catch (_) { }
            return true;
        } catch (_) { return false; }
    }

    // ═══ 入账 + 判形 + 提醒（返回原文本或「原文本 + 一行提醒」） ═══
    function annotate(text, opts) {
        try {
            if (typeof text !== 'string' || !opts) return text;
            if (opts.sourceIsDir) return text;
            if (opts.fileContent === false) return text;      // 非文件本体（版本表 / diff / 诊断 / 命令输出）→ 不挂账不判形
            var srcPath = opts.sourcePath ? String(opts.sourcePath) : '';
            if (!srcPath) return text;                       // 没有文件（命令输出 / 搜索 / 列目录）→ 不看
            if (Math.ceil(text.length / charPerToken()) < MIN_RECORD_TOKENS) return text;
            var f = analyze(text, opts);
            if (f.tokens < MIN_RECORD_TOKENS) return text;

            var isRules = opts.scope === 'rules';
            var led = readLedger();
            var scope = scopeOf(opts);
            var bucket = led.q[scope] || (led.q[scope] = { ts: 0, m: {} });
            if (!bucket.m) bucket.m = {};
            var hash = hashText(f.norm);
            var ent = bucket.m[hash];
            var count = ent ? ((ent[0] | 0) + 1) : 1;
            var total = f.tokens * count;
            var emitted = ent ? !!ent[2] : false;
            var kind = '';
            if (!emitted) {
                if (isRules) kind = 'rules';
                else if (count >= 2) kind = 'repeat';
                else if (f.tokens >= BIG_SINGLE_TOKENS) kind = 'huge';
                else if (f.heavyComment) kind = 'comment';
            }
            bucket.m[hash] = [count, f.tokens, (emitted || kind) ? 1 : 0, Date.now()];
            bucket.ts = Date.now();
            writeLedger(led, scope);
            if (!kind) return text;

            var d = {
                hash: hash,
                path: srcPath,
                tokens: f.tokens,
                chars: f.chars,
                tokStr: fmtTok(f.tokens),
                charStr: fmtInt(f.chars),
                shape: shapeOf(f),
                commentShare: f.commentShare,
                count: count,
                total: total,
                questId: questIdOf(opts),
                kind: kind
            };
            d.impact = impactOf(d);
            var note = noteOf(d);
            try { showNotice(d); } catch (_) { /* 通知自身任何异常都不许影响内容放行 */ }
            // ★ noteOut：附件被包进代码栏时，提醒行落在栏外（否则会被当成文件正文）
            if (opts.noteOut) { opts.noteOut.note = note; return text; }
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
        impactOf: impactOf,
        isDecided: isDecided,
        markDecided: markDecided,
        hashText: hashText,
        charPerToken: charPerToken,
        STORE_KEY: STORE_KEY,
        MIN_RECORD_TOKENS: MIN_RECORD_TOKENS,
        MIN_NOTE_TOKENS: MIN_NOTE_TOKENS,
        BIG_SINGLE_TOKENS: BIG_SINGLE_TOKENS,
        NOTICE_DURATION_MS: NOTICE_DURATION_MS
    };
    if (typeof window !== 'undefined') window.QQQContextCost = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
