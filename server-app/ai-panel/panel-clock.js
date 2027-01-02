// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

'use strict';
// \u2550\u2550\u2550 panel-clock.js \u2550\u2550\u2550
// Floor timer, pie chart, autoSave, quest dropdown, tofu, boot

// ★ 全局变量已移除：_floorTimerId / _floorStartPerf / _floorCurrentTiming / _activeAiDiv
//   全部移入 agent 对象（agent._floorTimerId / agent._floorStartPerf 等）
//   保留：_autoSaveTimer（面板级）
//   饼图去重缓存已改为 per-canvas（canvas._drawn）——模块级单缓存会跨 canvas 互相误跳过
var _autoSaveTimer = null;

// ── 保存单个 agent 的当前楼层到 all.json（auto-save + beforeunload 共用）──
//   force: true → 跳过去重检查（beforeunload 用）
function _saveAgentFloor(ag, questId, force) {
    if (!ag || !ag._currentFloorNum || ag._currentFloorNum <= 0) return;
    if (typeof questStore === 'undefined' || !questStore || !questStore.saveFloor) return;
    var floorNum = ag._currentFloorNum;
    // ★ 完结密封守卫（2026-08-08 F10 根因）：已完结楼层禁止 auto-save 覆盖
    //   （压缩后 slice 出空 conversation → conv=0 覆盖完整保存 → 楼层"只剩气泡"）
    if (ag._floorSealed && ag._floorSealed[floorNum]) return;

    // ★ 安全网：_houses 为空且非新楼层时跳过，防重启后覆盖已有数据
    //   _lastAutoSaveLen === 0 仅在新楼层初始化时设置（panel-send.js），是唯一准入空 houses 的路径
    if ((!ag._houses || ag._houses.length === 0) && ag._lastAutoSaveLen !== 0) return;
    // ★ 跨面板写保护：只有建楼中的 agent（stopState='sending'）有权 auto-save
    //   非建楼面板的 agent（从 all.json 恢复，stopState='idle'）禁止写盘，防止覆盖真理数据
    //   force=true（beforeunload）绕过此限制
    if (!force && ag._stopState !== 'sending') return;
    // ★ 恢复态禁强制重写（计费明细整列 0 / conv=0 事故根因）：beforeunload 的 force 一度绕过上面的写保护，
    //   拿恢复来的 conversation（压缩层已跳过 → 可能为空）与 houses（tools 已删、只剩 toolCount）
    //   原地重写磁盘 → 楼层被刷成 conversation=[] + 每个 house 工具数 0（room_count 仍是真值）。
    //   恢复态没有任何未保存数据，恒跳过；真在建的楼层 stopState 必为 'sending'，不受影响。
    if (force && ag._restoredClean && ag._stopState !== 'sending') return;
    if (!force) {
        // ★ 去重：仅在 conversation 增长时才写盘（避免无变化的 O(n) slice + payload 构建）
        var convLen = ag.conversation ? ag.conversation.length : 0;
        if (ag._lastAutoSaveLen && convLen <= ag._lastAutoSaveLen) return;
        ag._lastAutoSaveLen = convLen;
    }
    // ★ payload 构建走防炸入口（builder 抛错 = 整层楼不落盘；炸了就退最小 payload）
    var _fallbackFloorPayload = function () {
        return {
            question: (ag._lastUserInput && ag._lastUserInput.text) || '',
            conversation: ag.conversation ? ag.conversation.slice() : [],
            houses: (ag._houses || []).slice(),
            costWge: ag._floorCostWge,
            listWge: ag._floorListMiss ? 0 : (ag._floorListWge || 0),
            lastUserInput: ag._lastUserInput,
            passbyHouses: (ag._passbyBaseHouses || 0) + (ag._houses ? ag._houses.length : 0),
            passbyTokens: (ag._passbyBaseTokens || 0) + (typeof _computeFloorTokens === 'function' ? _computeFloorTokens(ag) : 0),
            passbyWge: (ag._passbyBaseWge || 0) + (ag._floorCostWge || 0),
            passbyTime: Date.now() + (ag._serverDrift || 0),
            passbyCity: ag._serverCity || '',
            createdAt: Date.now()
        };
    };
    var payload;
    if (typeof _safeBuildFloorPayload === 'function') {
        payload = _safeBuildFloorPayload(ag, floorNum, { skipDomFlush: true }, _fallbackFloorPayload);
    } else {
        try { payload = (typeof window._a4BuildCompleteFloorPayload === 'function') ? window._a4BuildCompleteFloorPayload(ag, floorNum, { skipDomFlush: true }) : null; } catch (_pbErr) { payload = null; }
        if (!payload) payload = _fallbackFloorPayload();
    }
    questStore.saveFloor(questId, floorNum, payload).then(function (_autoOk) {
        // ★ 拒写（false）= 楼层目录已不在磁盘 → 只留痕（终局保存那边会给用户可见提示）
        if (_autoOk === false && !(ag._floorSaveWarned && ag._floorSaveWarned[floorNum])) {
            if (!ag._floorSaveWarned) ag._floorSaveWarned = {};
            ag._floorSaveWarned[floorNum] = 1;
            console.warn('[auto-save] saveFloor refused for q=' + questId + ' f=' + floorNum + ' (floor dir gone)');
            if (typeof _writeFileLog === 'function') _writeFileLog('⚠ auto-save refused q=' + questId + ' f=' + floorNum + ' (floor dir gone on disk)');
        }
    }).catch(function (e) {
        console.warn('[auto-save] saveFloor failed for q=' + questId + ' f=' + floorNum + ': ' + (e && e.message || e));
        if (typeof _writeFileLog === 'function') _writeFileLog('⚠ auto-save fail q=' + questId + ' f=' + floorNum + ': ' + (e && e.message || e));
    });
}

var _AUTOSAVE_INTERVAL = 5000;
var _autoSaveRunning = false;
// ★ 三面板均运行 auto-save，遍历共享 agentPool
//   _saveAgentFloor 内置 stopState/_lastAutoSaveLen 二重守卫：
//   主面板正常时侧面板被 _lastAutoSaveLen 去重跳过（零额外写盘）
//   主面板 crash → 侧面板自然接管（agent stopState 仍为 'sending'）
function _ensureAutoSave() {
    if (_autoSaveRunning) return;
    _autoSaveRunning = true;
    _autoSaveTimer = setInterval(function () {
        var pool = parent.__qqq_agentPool;
        if (!pool) return;
        var ids = Object.keys(pool);
        for (var i = 0; i < ids.length; i++) {
            _saveAgentFloor(pool[ids[i]], ids[i]);
        }
    }, _AUTOSAVE_INTERVAL);
}

// ── beforeunload：保存所有在建楼层（防崩溃丢数据）──
function _saveAllBeforeUnload() {
    var pool = parent.__qqq_agentPool;
    if (!pool) return;
    var ids = Object.keys(pool);
    for (var i = 0; i < ids.length; i++) {
        _saveAgentFloor(pool[ids[i]], ids[i], true);
    }
}
if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', _saveAllBeforeUnload);
    // ★ auto-save 面板级持久 timer：模块加载即启动，永不停止
    _ensureAutoSave();
}

function _showPieTooltip(html, cx, cy) {
    _postToHost({ type: 'qqq-pie-tooltip', action: 'show', html: html, clientX: cx, clientY: cy });
}
function _hidePieTooltip() {
    _postToHost({ type: 'qqq-pie-tooltip', action: 'hide' });
}

// ── 悬停第二行时间文本（饼图 hover）──
//   已完结 → 完结时刻（年月日 + 时分秒，_floorDoneApprox 为近似值时前缀 ≈）
//   未完结 → AI 最近一次文字变化时刻（仅时分秒）；尚无任何文字变化时用楼层开始时刻兜底
//   数据源：_floorDoneTs（终结时刻）/ _floorTextTs（正文区文字变化时刻）/ _floorStartMs（楼层开始时刻）
function _floorTipTimeText(aiDiv) {
    if (!aiDiv) return '';
    var _done = aiDiv._floorDoneTs || 0;
    if (_done > 0) {
        if (typeof _fmtDateClock !== 'function') return '';
        return (aiDiv._floorDoneApprox ? '\u2248' : '') + _fmtDateClock(new Date(_done));
    }
    var _live = aiDiv._floorTextTs || aiDiv._floorStartMs || 0;
    if (_live > 0 && typeof _fmtClock === 'function') return _fmtClock(new Date(_live));
    return '';
}

// ── 实时分段（饼图 + 悬停第一行唯一数据源）──
//   累计值（轮次结束入账的 networkMs/aiMs）+ 当前进行中阶段「尚未入账」的时长：
//   阶段 = ag._livePhase { k: 'network' | 'ai' | 'other', t0 }，由 AI 侧打点
//     （请求发出 → network；首字节到达 → ai；工具执行/本地处理 → other）
//   live 恒被「未入账余量」封印：pend = elapsed - n - d，live = min(pend, now - t0)
//   → 阶段打点漏挂/异常时自动退回旧行为（余量全落 other），绝不虚增分段、绝不越过 elapsed
//   → 完结楼无打点（stopFloorTimer 清零）→ 返回纯累计值 = 定格
function _liveSegs(ag, elapsed) {
    var at = ag && ag._floorTiming;
    var n = (at && at.networkMs) || 0;
    var d = (at && at.aiMs) || 0;
    var live = 0;
    var pend = elapsed - n - d;
    var ph = ag && ag._livePhase;
    if (ph && pend > 0) {
        var dt = Date.now() - (ph.t0 || 0);
        if (dt > 0) live = Math.min(pend, dt);
    }
    if (live > 0) {
        if (ph.k === 'ai') d += live;
        else if (ph.k === 'network') n += live;
    }
    return { networkMs: n, aiMs: d, otherMs: 0 };
}

function drawPie(canvas, timing) {
    var n = timing.networkMs || 0;
    var d = timing.aiMs || 0;
    var total = timing.totalMs;
    // ★ 防御（2026-09-06）：NaN/负/0 totalMs → 回落真实分段和（跨轴/损坏 record 曾致灰饼假象）
    if (!(total > 0)) total = (n + d + (timing.otherMs || 0));
    // ★ 越界归一（恒不骗人）：分段和 > 整圈（恢复/跨纪元残留数据）→ 几何按比分缩回整圈。
    //   旧实现网络段起画位置在绿段之后、n/total 超 1 时绕整圈盖掉全部 = 恒定「百分百全红」假象（客户实锤）；
    //   仅缩几何切片，_segments.ms 保留原值供悬停黑框显示真实秒数。
    var _dn = d, _nn = n;
    if (total > 0 && n + d > total) { var _gk = total / (n + d); _dn = d * _gk; _nn = n * _gk; }
    var t = Math.max(0, total - _dn - _nn);
    // ★ 懒重绘（per-canvas，2026-10-05）：按「最终落屏值」四元组去重——余量段随 elapsed 每秒增长，
    //   活楼必每秒重绘（饼图 + 悬停第一行靠它实时跳动）；完结楼四值冻结 → 恒跳过，零无效重绘。
    //   旧实现：模块级单缓存 + 只比入参三元组（不含 total）→ 活楼每秒全等被 early-return（饼图与悬停数字冻结一整轮）。
    var _pv = canvas._drawn;
    if (_pv && _pv.networkMs === n && _pv.aiMs === d && _pv.otherMs === t && _pv.totalMs === total) return;
    canvas._drawn = { networkMs: n, aiMs: d, otherMs: t, totalMs: total };
    var ctx = canvas.getContext('2d');
    var w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (total <= 0) { ctx.fillStyle = '#555'; ctx.beginPath(); ctx.arc(w / 2, h / 2, w / 2 - 3, 0, Math.PI * 2); ctx.fill(); canvas._segments = null; return; }
    var parts = [
        { val: _dn, raw: d, color: '#859900', label: 'AI', key: 'ai' },
        { val: _nn, raw: n, color: '#cb4b16', label: 'Network', key: 'network' },
        { val: t, raw: t, color: '#e6b800', label: 'Other', key: 'other' }
    ];
    var start = -Math.PI / 2;
    var segments = [];
    for (var i = 0; i < parts.length; i++) {
        if (parts[i].val <= 0) continue;
        var slice = (parts[i].val / total) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(w / 2, h / 2);
        ctx.arc(w / 2, h / 2, w / 2 - 3, start, start + slice);
        ctx.fillStyle = parts[i].color;
        ctx.fill();
        segments.push({ startAngle: start, endAngle: start + slice, label: parts[i].label, key: parts[i].key, ms: parts[i].raw, color: parts[i].color });
        start += slice;
    }
    canvas._segments = segments;
    canvas._total = total;
}

// ── ge 显示格式化：2位小数，四舍五入，最小0.01 ──
function _formatGeDisplay(rawValue) {
    if (rawValue <= 0) return '0.00';
    var rounded = Math.round(rawValue * 100) / 100;
    if (rounded < 0.01) return '0.01';
    return rounded.toFixed(2);
}
function _formatGeRaw(rawValue) {
    // 保留最多6位小数，去尾零
    return rawValue.toFixed(6).replace(/\.?0+$/, '') || '0';
}

// ── 楼层费用悬停文本：无折扣 = 只印实付（原样）；有折扣 = 三段式（原价 / 省 / 实付） ──
//   牌价由服务端随计费下发（ge_list），客户端只累加不推算；_floorListMiss = 有一笔未带牌价 → 不展开。
function _formatGeCostTip(el) {
    var _i2 = window._i || function (k, f) { return f; };
    var raw = el && el._rawGe;
    if (raw === undefined || raw === null) return '';
    var paid = parseFloat(raw);
    var list = parseFloat(el._rawListGe);
    if (!el._floorListMiss && isFinite(list) && isFinite(paid) && list > paid) {
        return '<div style="display:flex;flex-direction:column;align-items:center;gap:2px;line-height:1.45;white-space:nowrap">'
            + '<div style="color:#b8b8b8">' + _i2('ai.billing.listPrice', '原价') + ' ' + _formatGeRaw(list) + ' ge</div>'
            + '<div style="color:#e6b800">' + _i2('ai.billing.savedGe', '省') + ' −' + _formatGeRaw(list - paid) + ' ge</div>'
            + '<div style="color:#fff;font-weight:700">' + _i2('ai.billing.paidGe', '实付') + ' ' + _formatGeRaw(paid) + ' ge</div>'
            + '</div>';
    }
    return '<span style="color:#fff">' + raw + ' ge</span>';
}

// ── 计费明细表格（点击 ge 消费区弹出悬浮层）──
function _buildBillingTable(houses, passby) {
    var _i2 = window._i || function (k, f) { return f; };
    var _fNum = passby ? passby.floorNum : 0;
    // ★ 列序：House → type → 工具数 → AI Lv → 时间消耗 → wge → 缓存命中率 → prompt_tokens → completion_tokens → total_tokens → 查账凭据
    var headers = [
        'House',
        'type',
        _i2('ai.billing.toolCount', '工具数'),
        'AI Lv',
        _i2('ai.billing.time', '时间消耗'),
        _i2('ai.billing.wge', 'wge'),
        _i2('ai.billing.cacheHit', '缓存命中率'),
        'prompt<br>tokens',
        'compl<br>tokens',
        'total<br>tokens',
        _i2('ai.billing.receipt', '查账凭据')
    ];
    // 表头：居中 + 自动换行（overlay 会跳过已设 whiteSpace）
    var html = '<table><thead><tr>';
    for (var i = 0; i < headers.length; i++) {
        var _thStyle = 'text-align:center;white-space:normal';
        if (i === 5) _thStyle += ';background:rgba(133,153,0,0.08)';
        html += '<th style="' + _thStyle + '">' + headers[i] + '</th>';
    }
    html += '</tr></thead><tbody>';
    for (var j = 0; j < houses.length; j++) {
        var h = houses[j];
        // ★ House 列：本层楼内编号 1 2 3 4 ...
        var houseLabel = (j + 1);
        var type = h.type === 'effect' ? (h.effectType || 'effect') : (h.type || '?');
        // toolCount: 运行时是 tools 数组，恢复后是 toolCount 数字；两者皆无 = 未知（禁假 0）
        var toolCount = (h.tools && Array.isArray(h.tools)) ? h.tools.length : (typeof h.toolCount === 'number' ? h.toolCount : '-');
        // ★ AI Lv（2026-09-17）：BYOK 行显 'Z'——自带密钥通道下平台档位对请求零参与，
        //   与 aq 楼层标签 / 费用后缀 ' BYOK' 三处同源；平台行提取 wire 档位并映射三键显示（⌈n/2⌉）
        var aiLv = '?';
        if (h.byok) {
            aiLv = 'Z';
        } else if (h.tier) {
            var parsed = parseInt(h.tier, 10);
            // ★ 三键档位（2026-09-26）：显示恒 ⌈wire/2⌉（1..3）——与 aq 标签同一映射（_tierUiOf）
            if (!isNaN(parsed)) aiLv = String((typeof _tierUiOf === 'function') ? _tierUiOf(parsed) : parsed);
        }
        // 时间消耗：ms → 四舍五入到整数 s
        var ms = h.ms || 0;
        var timeStr = Math.round(ms / 1000) + 's';
        var wge = h.wgeCost || 0;
        var wgeShow = h.byok ? '-' : wge;   // ★ BYOK 行：平台 wge 不适用（你自付服务商）
        // 缓存命中率 / tokens / 查账凭据：effect 类型无 LLM 概念，统一 —
        var isEffect = h.type === 'effect';
        // ★ cacheHitLabel：服务端 conf hit_label 下发的任意字符串（优先于数字命中率）；先转义再拼 HTML
        var _hitLabel = (typeof h.cacheHitLabel === 'string' && h.cacheHitLabel) ? h.cacheHitLabel : '';
        var cacheHit = isEffect ? '-' : (_hitLabel ? String(_hitLabel).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : (h.cacheHitRate >= 0 ? h.cacheHitRate.toFixed(1) + '%' : '-'));
        var usage = h.usage;
        var promptTokens, completionTokens, totalTokens;
        var _complCell = '-';
        if (isEffect || !usage) {
            // effect 无 LLM 概念；BYOK 上游未回传 usage → 统一 '-'（区分「无数据」与「真 0」）
            promptTokens = '-';
            completionTokens = '-';
            totalTokens = '-';
        } else {
            promptTokens = usage.prompt_tokens || 0;
            completionTokens = usage.completion_tokens || 0;
            totalTokens = promptTokens + completionTokens;
            // ★ 思考 token：completion 内含思考（上游 completion_tokens_details.reasoning_tokens）
            //   → compl 格显示「N（思考 M）」；旧楼层 / 不回传的供应商无该字段 → 只显 N，不编造
            var _rt = (typeof usage.reasoning_tokens === 'number' && usage.reasoning_tokens >= 0) ? usage.reasoning_tokens : -1;
            _complCell = (_rt >= 0)
                ? String(completionTokens) + '<span style="font-size:11px;color:var(--text-secondary,#888)">（' + _i2('ai.billing.reasoning', '思考') + ' ' + _rt + '）</span>'
                : String(completionTokens);
        }
        var _cacheStyle = 'text-align:right';
        if (!isEffect && h.cacheHitRate >= 0 && h.cacheHitRate < 90) _cacheStyle += ';background:rgba(203,75,22,0.10)';
        var receipt = h.byok ? '-' : (h.billingRequestId || '');
        html += '<tr>'
            + '<td style="text-align:right">' + houseLabel + '</td>'
            + '<td style="text-align:right">' + type + '</td>'
            + '<td style="text-align:right">' + toolCount + '</td>'
            + '<td style="text-align:right">' + aiLv + '</td>'
            + '<td style="text-align:right">' + timeStr + '</td>'
            + '<td style="text-align:right;background:rgba(133,153,0,0.08)">' + wgeShow + '</td>'
            + '<td style="' + _cacheStyle + '">' + cacheHit + '</td>'
            + '<td style="text-align:right">' + promptTokens + '</td>'
            + '<td style="text-align:right">' + _complCell + '</td>'
            + '<td style="text-align:right">' + totalTokens + '</td>'
            + '<td style="text-align:left">' + receipt + '</td>'
            + '</tr>';
    }
    html += '</tbody></table>';
    // ★ passby 行  "at 2026-07-03 12:23:17  Chengdu  ▶  q64.f12 passby: 6houses, 52k tokens, 9595 wge ≈ 1.0 ge"
    if (passby && passby.questId) {
        var _pbHouses = passby.houses || 0;
        var _pbTokens = passby.tokens || 0;
        var _pbWge = passby.wge || 0;
        var _pbGe = (_pbWge / 10000).toFixed(1);
        var _qNum = passby.questId.replace('q', '');
        var _fNum = passby.floorNum || 0;
        var _pbServerMs = passby.time || (Date.now() + (passby.drift || 0));
        var _pbTimeStr = _fmtTime(new Date(_pbServerMs));
        var _pbTokenStr = String(_pbTokens);
        html += '<div class="billing-passby" style="margin-top:8px;font-size:13px;color:var(--text-secondary,#888);text-align:center">'
            + '<span style="color:var(--text-tertiary,#666)">at ' + _pbTimeStr + '</span>'
            + (passby.city ? '\u3000<span style="color:var(--text-tertiary,#666)">' + passby.city + '</span>' : '')
            + '\u3000\u25b6\u3000q <span style="color:#cb4b16">' + _qNum + '</span> f <span style="color:#cb4b16">' + _fNum + '</span>'
            + ' passby: ' + _pbHouses + ' houses;\u3000'
            + _pbTokenStr + ' tokens;\u3000'
            + _pbWge + ' wge'
            + ' \u2248 ' + _pbGe + ' ge'
            + '</div>';
    }
    // ★ BYOK 注记：本层对话走自带密钥（平台计费零参与——ge 只算平台通道）
    var _byokRoute = '';
    for (var _bk = 0; _bk < houses.length; _bk++) {
        if (houses[_bk].byok) { _byokRoute = houses[_bk].byok; if (_byokRoute === 'relay') break; }
    }
    if (_byokRoute) {
        html += '<div class="billing-byok-note" style="margin-top:8px;font-size:13px;color:var(--text-secondary,#888);text-align:center">'
            + (_byokRoute === 'relay'
         ? _i2('ai.billing.byokNoteRelay', '本层对话经平台代理转发（你自付服务商；ge 仅计平台通道）')
        : _i2('ai.billing.byokNote', '本层对话走自带密钥（你自付服务商；ge 仅计平台通道）'))
            + '</div>';
    }
    return html;
}

function _initClockBlock(aiDiv) {
    if (aiDiv._clockBlock) return;
    var block = document.createElement('div');
    block.className = 'msg-ai-clock';
    // ★ 两层结构（恒此顺序）：
    //   ① .ai-acts-row 动作行（在时钟行上方、自最左边起）：〔复制 分享〕· ☆收藏 · 生成来源标识
    //   ② .ai-az-row 时钟行：时间 · 饼图 · ge（ge 恒贴右端，margin-left:auto）
    //   插入点/顺序契约唯一构建点 = 本行；其他模块禁自建第二套。
    block.innerHTML = '<div class="ai-acts-row"><span class="msg-ai-acts"></span><button type="button" tabindex="-1" class="clock-fav"><span class="qqi qqi-act-star"></span></button><span class="ai-gen-mark" data-i18n="ai.share.genmark">内容由人工智能生成</span></div><div class="ai-az-row"><span class="clock"><span class="clock-min">0m</span><span class="clock-sec">:0s</span></span><canvas width="112" height="112"></canvas><span class="clock-cost" style="display:none;font-family:ui-monospace,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;font-weight:700;font-size:18px;color:var(--text-primary)">0.00 ge</span></div>';
    aiDiv.appendChild(block);
    aiDiv._clockBlock = block;
    aiDiv._clockMin = block.querySelector('.clock-min');
    aiDiv._clockSec = block.querySelector('.clock-sec');
    aiDiv._clockCanvas = block.querySelector('canvas');
    aiDiv._clockCost = block.querySelector('.clock-cost');
    aiDiv._clockFav = block.querySelector('.clock-fav');
    // ★ 楼层收藏：星标接线（panel-fav.js 唯一实现）——建楼/历史恢复两条路径同此一处汇入
    try { if (typeof window._favHookStar === 'function') window._favHookStar(aiDiv); } catch (_eFav) { }
    // ★ 楼层动作：复制/分享归位到动作行 .ai-acts-row（panel-render.js _ensureAiActs 唯一实现）
    //   历史恢复路径会在时钟创建前先挂过一份独立动作组 → 这里就地收养并迁移进动作行。
    try { if (typeof _ensureAiActs === 'function') _ensureAiActs(aiDiv); } catch (_eActs) { }
    var clockCost = aiDiv._clockCost;
    clockCost.addEventListener('mouseenter', function (e) {
        var raw = clockCost._rawGe;
        if (raw === undefined || raw === null) return;
        _showPieTooltip(_formatGeCostTip(clockCost), e.clientX, e.clientY);
    });
    clockCost.addEventListener('mouseleave', function () { _hidePieTooltip(); });
    // ★ 点击 ge 消费区 → 悬浮层打开计费明细表格
    clockCost.addEventListener('click', function (e) {
        var houses = clockCost._houses;
        if (!houses || !houses.length) return;
        var html = _buildBillingTable(houses, clockCost._passby);
        if (html && typeof _postToHost === 'function') {
            _postToHost({ type: 'qqqide-overlay', action: 'open-table', html: '<div class="msg-ai">' + html + '</div>' });
        }
    });
    clockCost.style.cursor = 'pointer';
    var canvas = aiDiv._clockCanvas;
    // ★ 楼层文字变化时刻（悬停第二行数据源）：本楼层 AI 正文区（_contentWrap）内任何可见文字变化 → 记下时刻。
    //   结构增删（house 分隔条 / 空容器 / 图片框）不含文字 → 不算；电子钟走秒 / A1 计数 / A4 块在正文区之外 → 不算。
    //   观察挂 aiDiv 且按 _contentWrap 归属过滤：草稿晋升等祖先迁移不丢观察。
    if (!aiDiv._textWatch && aiDiv._contentWrap) {
        try {
            var _cwRef = aiDiv._contentWrap;
            aiDiv._textWatch = new MutationObserver(function (recs) {
                for (var _ri = 0; _ri < recs.length; _ri++) {
                    var _tg = recs[_ri].target;
                    if (_tg && _cwRef.contains(_tg)) { aiDiv._floorTextTs = Date.now(); _tooltipPoke(); return; }
                }
            });
            aiDiv._textWatch.observe(aiDiv, { childList: true, subtree: true, characterData: true });
        } catch (_) { }
    }
    var _tipOn = false, _tipX = 0, _tipY = 0, _tipTimer = null;
    function _tooltipHtml() {
        var parts = [
            { key: 'ai', color: '#859900' },
            { key: 'network', color: '#cb4b16' },
            { key: 'other', color: '#e6b800' }
        ];
        var segs = canvas._segments || [];
        var map = {};
        for (var si = 0; si < segs.length; si++) { map[segs[si].key] = segs[si]; }
        var row = '';
        for (var pi = 0; pi < parts.length; pi++) {
            var p = parts[pi];
            var s = map[p.key];
            var ms = s ? s.ms : 0;
            row += '<span style="display:inline-flex;align-items:center;gap:8px;margin-right:16px">'
                + '<svg width="20" height="20" style="flex-shrink:0"><circle cx="10" cy="10" r="9" fill="' + p.color + '"/></svg>'
                + '<span style="color:#fff">' + Math.round(ms / 1000) + 's</span></span>';
        }
        var _t2 = _floorTipTimeText(aiDiv);
        return '<div style="display:flex;flex-direction:column;align-items:center;gap:4px">'
            + '<div style="display:inline-flex;align-items:center">' + row + '</div>'
            + (_t2 ? '<div style="font-size:16px;color:#b8b8b8;letter-spacing:1px">' + _t2 + '</div>' : '')
            + '</div>';
    }
    function _tooltipPost() { _showPieTooltip(_tooltipHtml(), _tipX, _tipY); }
    // 文字变化 → 立即刷新（不等心跳 / 鼠标移动）
    function _tooltipPoke() { if (_tipOn) _tooltipPost(); }
    function _tooltipTickerStart() {
        _tipOn = true;
        if (_tipTimer) return;
        _tipTimer = setInterval(function () {
            // 卡片被裁/重建（鼠标没机会 mouseleave）→ 自灭，不留幽灵框
            if (!aiDiv._clockBlock || !aiDiv._clockBlock.isConnected) { _tooltipEnd(); _hidePieTooltip(); return; }
            if (_tipOn) _tooltipPost();   // 心跳：未完结→完结 的换行瞬间不漏（那一刻可能无文字变化）
        }, 1000);
    }
    function _tooltipEnd() {
        _tipOn = false;
        if (_tipTimer) { clearInterval(_tipTimer); _tipTimer = null; }
    }
    canvas.addEventListener('mousemove', function (e) {
        if (!canvas._segments || !canvas._total) { _hidePieTooltip(); _tooltipEnd(); return; }
        _tipX = e.clientX; _tipY = e.clientY;
        _tooltipPost();
        _tooltipTickerStart();
    });
    canvas.addEventListener('mouseleave', function () { _hidePieTooltip(); _tooltipEnd(); });
}

// ═══ 楼层时钟多目标集（唯一写入口）═══
// 旧写法：时钟/费用只认 agent._activeAiDiv 这「一个可变指针」——切 quest / 跨面板重建卡片 /
// 面板同步等事件都能在建楼中途把它搬走或置空；被留下、屏上正显示的那块钟表从此无人更新：
// 秒针冻结、封顶「变黑定格」也打到了被搬走的指针上 → 楼层建完仍停在绿色建楼态（客户截图实锤：
// 钟值卡在建楼第 11 分钟的某一秒、费用卡在同刻，而 House/Room/FILE 早已是终值）。
// 定案：起楼时把本层的全部钟表元素登记成【多目标集】；一切书写（秒跳/费用/收官变黑）恒遍历全集。
// 元素一旦收官即打钉（_floorDoneTs）——任何迟到者（跨面板重建 tick / 幽灵钟）永不再把它染回建楼色。
function _floorClockElsOf(ag) {
    if (!ag) return [];
    if (ag._floorClockEls && ag._floorClockEls.length) return ag._floorClockEls;
    return ag._activeAiDiv ? [ag._activeAiDiv] : [];
}

// ═══ 在建判据（唯一实现）：这一层楼此刻是不是正在建 ═══
//   任何「按计时记录改写字幕」的兜底（巡检 / 收官重放）都必须先问它：
//   活楼归秒针独占，第三方一改写就是把钟钉死（客户实锤：点「继续任务」后钟停在中断值，建完才跳到总时长）。
function _floorIsBuilding(ag, fNum, card) {
    if (!ag || !(fNum > 0)) return false;
    // ★ agent 状态是必要条件：只有真在开工的 agent 才可能「正在建楼」。
    //   card.buildingFloor 只当第二线索——它一旦泄漏未清，单独信它 = 把巡检对这一层永久关死。
    var st = ag._stopState;
    if (st !== 'sending' && st !== 'streaming' && st !== 'stopping') return false;
    if (ag._currentFloorNum === fNum) return true;                 // 后台/跨面板：agent 自己在盖这层
    return !!(card && card.buildingFloor === fNum);                // 本面板卡片声称在盖这层（_currentFloorNum 未及更新）
}

// ═══ 作废本层楼「上一纪元」的完结计时记录（唯一收口点；返回被作废的最后一条）═══
//   不变式：一层楼 = 一条计时记录。
//   楼层被打断（onError → stopFloorTimer 写一条含 finishedAt）后再点「继续任务」，楼层号还是这个号，
//   但计时表里已经是「已完结」——两个读者据此把活楼当死楼：
//     ① 巡检 _healFinishedFloorClocks（3s）→ 把钟涂黑 + 钉 _floorDoneTs + 写回旧时长；
//     ② 秒针 tick 见 _floorDoneTs 就 continue → 从此不再走字。
//   症状 = 客户实锤：续建后钟钉在中断那一刻（如 8m），建完瞬间跳到总时长（如 32m）。
//   定式：楼一旦（重新）开建，它的「已完结」记号必须同批作废——只由 startFloorTimer 调用。
function _invalidateFinishedRecords(ag, floorNum) {
    if (!ag || !(floorNum > 0) || !ag._floorTimings || !ag._floorTimings.length) return null;
    var kept = [], dropped = null, n = 0;
    for (var i = 0; i < ag._floorTimings.length; i++) {
        var r = ag._floorTimings[i];
        if (r && r.finishedAt && Number(r.floorIndex) === floorNum) { dropped = r; n++; continue; }
        kept.push(r);
    }
    if (!n) return null;
    ag._floorTimings = kept;   // 同一楼层号不再保留第二份「我已完结」，重试多少次都只留最后一条
    try { if (typeof ag._writeFileLog === 'function') ag._writeFileLog('⚑ CLOCK-REARM floor=' + floorNum + ' dropped ' + n + ' stale finish record(s)'); } catch (_) { }
    return dropped;
}

// 收官变黑（多目标版）：黑钟 + 完结戳 + 定格时长（非 stopFloorTimer 的收尾路径兜底调用；幂等）
function _blackenFloorClockEls(ag) {
    if (!ag) return;
    var els = _floorClockElsOf(ag);
    var _doneMs = Date.now();
    for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (!el || !el._clockBlock) continue;
        el._clockBlock.className = 'msg-ai-clock';
        if (!el._floorDoneTs) { el._floorDoneTs = _doneMs; el._floorDoneApprox = false; }
        if (ag._floorStartPerf > 0 && el._clockMin) {
            var _s = Math.floor(Math.max(0, _doneMs - ag._floorStartPerf) / 1000);
            el._clockMin.textContent = Math.floor(_s / 60) + 'm';
            if (el._clockSec) el._clockSec.textContent = ':' + (_s % 60 < 10 ? '0' : '') + (_s % 60) + 's';
        }
    }
}

// 收官重放巡检（兜底自愈；轻节拍）：凡有完结记录（_floorTimings 含 finishedAt）的楼层，
// 其钟表若仍停留建楼态（未变黑 / 无完结戳）→ 就地重放收官（黑钟 + 定格时长 + 完结时刻 + 定格饼图）。
// 与一切正常收官路径幂等；未完结楼层永不触碰（活楼由秒针驱动）。
var _clockHealAt = 0;
function _healFinishedFloorClocks() {
    if (document.hidden) return;            // ★ 隐藏期不扫（托盘驻留窗关了后台节流）：屏上看不见的钟不值得巡检，回到可见后一个节拍内自愈
    var now = Date.now();
    if (now - _clockHealAt < 2000) return;   // 节流（多入口调用共用）
    _clockHealAt = now;
    if (typeof cardPool === 'undefined' || !cardPool || !cardPool._cards) return;
    var pool = window.parent && window.parent.__qqq_agentPool;
    if (!pool) return;
    var ids = Object.keys(cardPool._cards);
    for (var ci = 0; ci < ids.length; ci++) {
        var card = cardPool._cards[ids[ci]];
        var ag = pool[ids[ci]];
        if (!card || !card.floorDOM || !ag) continue;
        var timings = ag._floorTimings || [];
        for (var fKey in card.floorDOM) {
            var fDom = card.floorDOM[fKey];
            var el = fDom && fDom.aiEl;
            if (!el || !el._clockBlock) continue;
            // ★ 在建楼禁触碰（唯一判据 _floorIsBuilding）：巡检只服务「已经不再建」的楼层。
            //   续建时计时表里还躺着上一纪元的 finishedAt——旧实现据此把正在走字的钟涂黑、
            //   钉上 _floorDoneTs 并写回旧时长（秒针 tick 见钉即跳过）→ 钟停在中断值不再走字。
            if (_floorIsBuilding(ag, Number(fKey), card)) continue;
            var rec = null;
            for (var ti = timings.length - 1; ti >= 0; ti--) {
                if (timings[ti] && timings[ti].floorIndex === Number(fKey) && timings[ti].finishedAt) { rec = timings[ti]; break; }
            }
            if (!rec) continue;   // 未完结 → 不碰
            // ★ 全量对账（不只看类名）：黑钟 + 定格文本 双项都对才算已收官——
            //   碎片场景（跨面板重建把在飞楼渲染成黑态/陈旧时长等）残下的错文本也能纠回
            var _msChk = (typeof rec.durationMs === 'number' && isFinite(rec.durationMs)) ? Math.max(0, rec.durationMs) : 0;
            var _tsChk = Math.floor(_msChk / 1000);
            var _expMin = Math.floor(_tsChk / 60) + 'm';
            var _expSec = ':' + (_tsChk % 60 < 10 ? '0' : '') + _tsChk % 60 + 's';
            var _okCls = (el._clockBlock.className === 'msg-ai-clock');
            var _okTxt = (!el._clockMin || el._clockMin.textContent === _expMin) && (!el._clockSec || el._clockSec.textContent === _expSec);
            if (el._floorDoneTs && _okCls && _okTxt) continue;   // 已正确收官
            el._clockBlock.className = 'msg-ai-clock';
            var _ms = (typeof rec.durationMs === 'number' && isFinite(rec.durationMs)) ? Math.max(0, rec.durationMs) : 0;
            var _s = Math.floor(_ms / 1000);
            if (el._clockMin) el._clockMin.textContent = Math.floor(_s / 60) + 'm';
            if (el._clockSec) el._clockSec.textContent = ':' + (_s % 60 < 10 ? '0' : '') + _s % 60 + 's';
            var _dt = Date.parse(rec.finishedAt);
            if (isFinite(_dt) && _dt > 0) { el._floorDoneTs = _dt; el._floorDoneApprox = false; }
            else { el._floorDoneTs = now; el._floorDoneApprox = true; }
            if (el._clockCanvas && _ms > 0 && typeof drawPie === 'function') {
                el._clockCanvas.style.visibility = 'visible';
                drawPie(el._clockCanvas, { networkMs: rec.networkMs || 0, aiMs: rec.aiMs || 0, otherMs: rec.otherMs || 0, totalMs: _ms });
            }
        }
    }
}
if (typeof window !== 'undefined') {
    // 轻巡检：几毫秒级（已收官元素快跳）；漏网绿钟最多存活一个节拍
    setInterval(_healFinishedFloorClocks, 3000);
}

function startFloorTimer(aiDiv, ag, resume) {
    ag._activeAiDiv = aiDiv;
    ag._floorEndSfxDone = false;  // ★ 新楼层开始 → 复位尘埃落定音效标记（每层一响）
    // ★ 本层楼号（元素自述优先：建楼时 card-pool 给 aiEl 打戳 _floor）
    var _buildFloorNum = (aiDiv && aiDiv._floor) || ag._currentFloorNum || 0;
    // ★ 基准归属：_floorStartPerf 是「某一层楼」的起跑线，不是 quest 的。
    //   resume=true 有两种含义，旧实现分不开：
    //     ① 同一层楼重连/同层重试（跨面板重建、热重载、0-house 继续任务）→ 沿用原基准（时间连续）；
    //     ② 「继续任务」建了新楼层（N-house 路径）→ 必须重置，否则新楼一出生就背着旧楼的时长。
    //   ② 的实锤（全部来自磁盘计时记录，后一层「开始」早于前一层「结束」）：
    //     q508 f41(9.5m)→f42(15.0m) 重叠 9.5m；q508 f49(6.3m)→f50(26.7m)；
    //     q263 f233/f234/f235 = 33.0/33.5/34.6m 一串继承（4 任务共 16 例）。
    var _baseFloorNum = ag._floorStartFloor || 0;
    var _baseForeign = !!(_buildFloorNum > 0 && _baseFloorNum > 0 && _baseFloorNum !== _buildFloorNum);
    var _freshBase = (!resume || !ag._floorStartPerf || _baseForeign);   // ★ 基准重置 = 记账新纪元（详下方旧桶归零）
    if (_freshBase) {
        // ★ wall-clock 基准（2026-09-06 跨轴事故修复）：performance.now() 是 per-document 时间轴——
        //   Ctrl+R 热重载归零 / 跨面板 A2 tick 用各自轴相减 → elapsed 巨大负数（-480m 型）
        //   → 负号横杠 + 数字乱跳 + 48px 大字超宽 → 横向滚动条 + 整个 UI 左右横跳。
        //   Date.now() 全文档同轴，reload/跨 iframe 天然一致。
        ag._floorStartPerf = Date.now();
    }
    if (_buildFloorNum > 0) ag._floorStartFloor = _buildFloorNum;   // 基准归属戳（下一次对比靠它）
    // ★ 时钟多目标集登记：新纪元重置全集；续建（resume：跨面板重建/热重载/恢复）追加——
    //   此后秒跳/费用/收官变黑一律遍历全集，活动指针被夺也不丢可见钟表（详多目标机说明）
    if (_freshBase || !ag._floorClockEls) ag._floorClockEls = [];
    if (aiDiv && ag._floorClockEls.indexOf(aiDiv) < 0) ag._floorClockEls.push(aiDiv);
    // ★★ 本层楼（重新）开建 ⇒ 上一纪元的「已完结」记号同批作废（详 _invalidateFinishedRecords）
    //   不顺带把「中断 → 点继续任务」这段空档从基准里推掉的话，续建一开屏就会跳过等待时长：
    //   推掉空档 ⇒ 钟从停住的那个值接着走（零落差），落盘 durationMs = 真实在建时长（不含等待）。
    //   返回非 null ⇒ 本次刚作废过（每纪元只消费一次，重复 resume 不会重复扣减）。
    var _staleRec = _invalidateFinishedRecords(ag, _buildFloorNum);
    ag._floorTimingCarry = null;
    if (_staleRec && !_freshBase) {
        var _staleEnd = Date.parse(_staleRec.finishedAt || '');
        var _deadMs = (_staleEnd > 0) ? (Date.now() - _staleEnd) : 0;
        if (_deadMs > 1000) {
            ag._floorStartPerf += _deadMs;
            try { if (typeof ag._writeFileLog === 'function') ag._writeFileLog('⚑ CLOCK-GAP-SKIP floor=' + _buildFloorNum + ' dead=' + Math.round(_deadMs / 1000) + 's'); } catch (_) { }
        }
        // ★ 分段桶接力：agent.send 每次尝试都会重建 _floorTiming（networkMs/aiMs 归零），
        //   推掉空档后 elapsed 已含中断前的在建时长 → 不把旧段搬回来，整段会被算成「本地处理」（黄饼吞掉红绿）。
        //   开楼在 agent.send 之前 → 种子挂 _floorTimingCarry，由 send 建新 _floorTiming 时取走；
        //   以记录自身 durationMs 封顶，防旧脏数据把 n+d 顶过 elapsed（饼图越界）。
        var _prevDur = (typeof _staleRec.durationMs === 'number' && isFinite(_staleRec.durationMs)) ? Math.max(0, _staleRec.durationMs) : 0;
        var _seedN = Math.min(Math.max(0, _staleRec.networkMs || 0), _prevDur);
        var _seedD = Math.min(Math.max(0, _staleRec.aiMs || 0), Math.max(0, _prevDur - _seedN));
        ag._floorTimingCarry = { networkMs: _seedN, aiMs: _seedD };
    }
    ag._floorCurrentTiming = null;
    // ★ 悬停第二行时间态（详 _initClockBlock/_floorTipTimeText）：新楼/续建 = 未完态
    //   （完结时刻复位）；起点 = 楼层开始时刻，文字一有变化由 _floorTextTs 接管
    aiDiv._floorDoneTs = 0;
    aiDiv._floorDoneApprox = false;
    aiDiv._floorStartMs = ag._floorStartPerf || 0;
    // ★ 实时分段阶段起点（详 _liveSegs / agent-gateway.js _livePhaseSet）：楼层起始 = 本地处理（other）
    //   请求发出 / 首字节到达 / 工具执行 三处由 AI 侧改写
    _livePhaseSet(ag, 'other');
    // ★ 新纪元桶归零（恢复计时失配根治）：基准已重置而旧累计桶残留 → n+d 顶过 elapsed（饼图越界全红实锤载体）
    //   → 基准重置时旧桶一并清零（resume 续建＝基准连续，不清桶）；置后于阶段结算 = 结算出的旧纪元时长一并作废。
    if (_freshBase && ag._floorTiming) { ag._floorTiming.networkMs = 0; ag._floorTiming.aiMs = 0; }
    _initClockBlock(aiDiv);
    // ★ 多目标初绘：新入列副本（跨面板重建/恢复）与既有副本同帧复位到建楼态
    var _els0 = _floorClockElsOf(ag);
    var elapsed = Math.max(0, Date.now() - ag._floorStartPerf);
    var totalS = Math.floor(elapsed / 1000);
    var min = Math.floor(totalS / 60);
    var sec = totalS % 60;
    for (var _e0 = 0; _e0 < _els0.length; _e0++) {
        var _el0 = _els0[_e0];
        if (!_el0) continue;
        // ★ 收官钉必须整集同批拔掉：漏一个副本 → 它永久停在旧值（tick 见 _floorDoneTs 即跳过），
        //   跨面板重建/续建时屏上那块钟就再也不动（客户实锤：8m 定住）。旧实现只拔了入参 aiDiv 那一个。
        _el0._floorDoneTs = 0;
        _el0._floorDoneApprox = false;
        if (!_el0._clockBlock) continue;
        if (_el0._clockMin) _el0._clockMin.textContent = min + 'm';
        if (_el0._clockSec) _el0._clockSec.textContent = ':' + (sec < 10 ? '0' : '') + sec + 's';
        _el0._clockBlock.className = 'msg-ai-clock clock-ai';
        if (_el0._clockCanvas) _el0._clockCanvas.style.visibility = 'hidden';
        if (_el0._clockCost) {
            _el0._clockCost.textContent = '0.00 ge';
            _el0._clockCost.style.display = 'inline';
            _el0._clockCost._rawGe = null;
            _el0._clockCost._houses = null;
            _el0._clockCost._floorNum = null;
            _el0._clockCost._passby = null;
        }
    }
    ag._xPieShown = false;
    ag._xLastN = 0; ag._xLastD = 0; ag._xLastT = 0;
    var _ag = ag;
    // ★ 防御：先清除可能残存的旧 timer（防止重复 start 产生僵尸）
    if (ag._floorTimerId) { clearInterval(ag._floorTimerId); ag._floorTimerId = null; }
    // ★★ 电子钟幽灵自愈（2026-09-27 q368 f9 实锤）：agent 是跨 iframe realm 共享的对象，
    //   而 setInterval/clearInterval 的 id 是 realm 局部量——跨面板重开卡片/迁移时
    //   「别的 realm 创建的 id」在本 realm clearInterval 静默失效（同号还会误杀本 realm 无辜 timer），
    //   钟一旦漏杀即永久走字（陈旧 _lastProgressPerf → 常亮红色 clock-stall；实测楼层完结后走 84 分钟）。
    //   → 钟不再信任外部 kill：每 tick 先验①本代令牌 ②楼层是否仍在建楼，任一不符用「自己的 id」自停。
    var _clockTok = {};
    ag._clockToken = _clockTok;
    var _myId = setInterval(function () {
        // ① 代际易主（新钟/stopFloorTimer 已接管）或 ② 楼层已尘埃落定 → 自停，绝不续写（保留定格显示）
        if (_ag._clockToken !== _clockTok || (_ag._stopState !== 'sending' && _ag._stopState !== 'streaming' && _ag._stopState !== 'stopping')) {
            clearInterval(_myId);
            if (_ag._floorTimerId === _myId) _ag._floorTimerId = null;
            return;
        }
        // ★ 守卫（多目标版）：全集全部脱离 DOM（Card 被驱逐/整卡重建）才自停——
        //   单个元素被替换不再误杀整层钟表（旧守卫盯本地闭包 aiDiv，元素一换即死）
        //   ★ 只清自己的 id（旧实现清共享字段 _ag._floorTimerId —— 会误杀别的活跃钟/null 掉共享字段）
        var _els = _floorClockElsOf(_ag);
        var _anyLive = false;
        for (var _ec = 0; _ec < _els.length; _ec++) {
            if (_els[_ec] && _els[_ec]._clockBlock && _els[_ec]._clockBlock.isConnected) { _anyLive = true; break; }
        }
        if (!_anyLive) {
            clearInterval(_myId);
            if (_ag._floorTimerId === _myId) _ag._floorTimerId = null;
            return;
        }
        var elapsed = Math.max(0, Date.now() - _ag._floorStartPerf);  // ★ wall-clock（2026-09-06）
        var totalS = Math.floor(elapsed / 1000);
        var min = Math.floor(totalS / 60);
        var sec = totalS % 60;
        // ★ 实时分段（详 _liveSegs）：累计 + 进行中阶段未入账时长 → 饼图与悬停第一行每秒自跳
        var _seg = _liveSegs(_ag, elapsed);
        var n = _seg.networkMs;
        var d = _seg.aiMs;
        var t = Math.max(0, elapsed - n - d);   // 余量段 = 未入账余量（工具/本地处理）——钟色 tool 判据
        if (!_ag._xPieShown && (n > 0 || d > 0 || t > 0)) _ag._xPieShown = true;
        var state = 'ai';
        if (t > _ag._xLastT) state = 'tool';
        else if (d > _ag._xLastD) state = 'ai';
        else if (n > _ag._xLastN) state = 'network';
        _ag._xLastN = n; _ag._xLastD = d; _ag._xLastT = t;
        var _silenceS = 0;
        if (!_ag._toolExecActive) {
            // 2026-08-12: clock color warning on silence (no progress = no token/tool/cost, not tool execution)
            // ★ 工具执行期间 _toolExecActive=true → 跳过 silence 检查（长工具如 git_fetch/pack 是正常进展，非停滞）
            _silenceS = _ag._lastProgressPerf ? (performance.now() - _ag._lastProgressPerf) / 1000 : 0;
        }
        // ★ 多目标书写：秒值/阶段色/饼图/停滞色 一次遍历写全本层所有钟表副本
        for (var _ep = 0; _ep < _els.length; _ep++) {
            var _el = _els[_ep];
            if (!_el || !_el._clockBlock) continue;
            if (_el._floorDoneTs) continue;   // 已收官钉：绝不再染回建楼色
            if (_el._clockMin) _el._clockMin.textContent = min + 'm';
            if (_el._clockSec) _el._clockSec.textContent = ':' + (sec < 10 ? '0' : '') + sec + 's';
            if (!_ag._xPieShown) continue;
            _el._clockBlock.className = 'msg-ai-clock clock-' + state;
            if (_el._clockCanvas) {
                _el._clockCanvas.style.visibility = 'visible';
                drawPie(_el._clockCanvas, { networkMs: n, aiMs: d, otherMs: t, totalMs: elapsed });
            }
            if (!_ag._toolExecActive) {
                if (_silenceS > 300) _el._clockBlock.classList.add('clock-stall');
                else if (_silenceS > 120) _el._clockBlock.classList.add('clock-slow');
            }
        }
    }, 1000);
    ag._floorTimerId = _myId;
}

// ★ 楼层尘埃落定音效 — 唯一权威触发点 = 电子钟变黑瞬间（stopFloorTimer，2026-09-03 用户定案）
//   正常建完（ag._floorCompletedCleanly）→ ok endfloor；除此之外滴一切尘埃落定（异常/用户停止/停滞/后台失败）→ bad endfloor
//   去重：agent._floorEndSfxDone（startFloorTimer 新楼层清零）——panel-pipeline finally/_capAbort 同标记仅兜底，全局单响
var _chimeTraceFile = function (_tline) {
    try {
        // ★ F92 降噪: console 输出移除（诊断保留 chime-trace.jsonl 文件通道, 下行）
        var _tp = '';
        try { if (typeof questStore !== 'undefined' && questStore.getProjectRoot) _tp = questStore.getProjectRoot(); } catch (_) { }
        if (!_tp) { try { if (parent && parent.__qqq_projectRoot) _tp = parent.__qqq_projectRoot; } catch (_) { } }
        if (_tp && parent.window && parent.window.qqqideBridge && parent.window.qqqideBridge.fs && typeof parent.window.qqqideBridge.fs.append === 'function') {
            parent.window.qqqideBridge.fs.append(_tp + '/_qqq/logs/chime-trace.jsonl', new Date().toISOString() + ' ' + _tline + '\n').catch(function () { });
        }
    } catch (_) { }
};
function _playFloorEndSfx(ag) {
    try {
        if (!ag || ag._floorEndSfxDone) return;
        if (!(ag._currentFloorNum > 0) || !ag._floorStartPerf) return;  // 楼层真正建过才响
        ag._floorEndSfxDone = true;  // ★ 先置位：无论成败仅试一次，杜绝一切路径双响
        var _bridge = parent.window && parent.window.qqqideBridge;
        if (!_bridge || !_bridge.audio || typeof _bridge.audio.play !== 'function') {
            _chimeTraceFile('NO_BRIDGE kind=' + (ag._floorCompletedCleanly ? 'ok' : 'bad') + ' floor=' + ag._currentFloorNum);
            return;
        }
        var _vol = 1.0;
        try { _vol = (parent.window.qqqAudio && parent.window.qqqAudio.getMainVolume) ? parent.window.qqqAudio.getMainVolume() : 1.0; } catch (_) { }
        var _file = ag._floorCompletedCleanly ? 'yz:ok endfloor.mp3' : 'yz:bad endfloor.mp3';
        _chimeTraceFile('fire kind=' + (ag._floorCompletedCleanly ? 'ok' : 'bad') + ' floor=' + ag._currentFloorNum + ' vol=' + _vol + ' file=' + _file);
        _bridge.audio.play(_file, { volume: _vol }).then(function (_r) {
            _chimeTraceFile('RESULT ' + JSON.stringify(_r));
        }).catch(function (_e) {
            _chimeTraceFile('ERR ' + _e);
        });
    } catch (_ce) {
        try { if (typeof console !== 'undefined') console.log('[endfloor] CATCH ' + _ce); } catch (_) { }
    }
}

function stopFloorTimer(timing, ag) {
    if (ag._floorTimerId) { clearInterval(ag._floorTimerId); ag._floorTimerId = null; }
    // ★ 幽灵钟令牌作废（2026-09-27）：本 realm 清不掉的跨 realm 钟，最迟 1s 内自行验令牌自停
    ag._clockToken = null;
    // ★ 完结：最后一笔未入账阶段就地结算（中途叫停/停滞时在飞流式段不被吞 → 分段定格不回落），再清零
    _livePhaseSet(ag, 'other');
    ag._livePhase = null;
    // ★ 异常收尾（onError / 停滞终止）调用方传 null：旧实现照 null 记 → 记录里 networkMs/aiMs 恒 0（阶段机明明有累计）
    if (!timing) timing = ag._floorTiming || null;
    ag._floorCurrentTiming = timing;
    // ★ wall-clock 基准（2026-09-06）：与 startFloorTimer 同轴；从未 start（perf=0）→ 0，防 epoch/NaN 写盘
    var _doneMs = Date.now();   // ★ 尘埃落定时刻（悬停第二行 + timing 记录同源同刻）
    var elapsed = (ag._floorStartPerf > 0) ? Math.max(0, _doneMs - ag._floorStartPerf) : 0;
    var totalS = Math.floor(elapsed / 1000);
    var min = Math.floor(totalS / 60);
    var sec = totalS % 60;
    // ★ 收官 = 多目标全集变黑定格：活动指针可能已被切 quest/跨面板事件夺走——
    //   旧单指针写法会把「变黑+定格」打到别的元素上，屏上钟表永远停在绿色建楼态（客户实锤）；
    //   此处恒遍历本层钟表全集（兜底并入 _activeAiDiv），元素打「已收官」钉，此后迟到书写不再染绿。
    var _elsDone = _floorClockElsOf(ag);
    var aiDiv = ag._activeAiDiv;
    if (aiDiv && _elsDone.indexOf(aiDiv) < 0) _elsDone = _elsDone.concat([aiDiv]);
    var _tmDone = timing || { networkMs: 0, aiMs: 0, otherMs: 0 };
    _tmDone.totalMs = elapsed;
    for (var _ed = 0; _ed < _elsDone.length; _ed++) {
        var _elD = _elsDone[_ed];
        if (!_elD || !_elD._clockBlock) continue;
        _elD._floorDoneTs = _doneMs;   // ★ 完结时刻 → 悬停第二行转「年月日+时分秒」；收官钉
        _elD._floorDoneApprox = false;
        _elD._clockBlock.className = 'msg-ai-clock';  // ★ 电子钟变黑 = 尘埃落定 → 音效权威触发点
        if (_elD._clockMin) _elD._clockMin.textContent = min + 'm';
        if (_elD._clockSec) _elD._clockSec.textContent = ':' + (sec < 10 ? '0' : '') + sec + 's';
        if (_elD._clockCanvas && elapsed > 0) {
            _elD._clockCanvas.style.visibility = 'visible';
            drawPie(_elD._clockCanvas, _tmDone);
        }
    }
    _playFloorEndSfx(ag);
    // ★ 不再清空 _activeAiDiv：它是 agent 与 Card DOM 的永久绑定，切 quest 时 switchQuest 负责重绑
    var durationMs = Math.round(elapsed);
    var record = {
        floorIndex: ag._ctx.totalFloors,
        durationMs: durationMs,
        networkMs: (timing && timing.networkMs) || 0,
        aiMs: (timing && timing.aiMs) || 0,
        otherMs: (timing && timing.otherMs) || 0,
        finishedAt: new Date(_doneMs).toISOString()
    };
    ag._floorTimings = ag._floorTimings || [];
    ag._floorTimings.push(record);
    ag._lastFloorTimingRecord = record;
}

// ── Quest 豆腐块 + hover 下拉 ──
var _questDrop = null;
var _q2Shimmer = null;
var _questDropTimer = null;
var _questSearchText = '';   // ★ 跨收起保留（2026-10-04 用户定案）：下拉收起不清空、重新展开接着编辑；清空仅归用户手动（closeQuestDrop 禁清）
var _questDropLimit = 20;
var _questSearchFocused = false;  // ★ 搜索框焦点追踪
var _questDropPinned = false;     // ★ 点击钉住（2026-09-26）：单击豆腐块区（改名笔以左）= 打开且永不自动关闭，收起仅认显式手势
var _q2PinSuppressUntil = 0;      // ★ 改名提交收尾窗（2026-09-28）：改名完成后同一次点击不重开/不翻转钉住（350ms）
var _q2PenGhostClick = false;     // ★ 笔区点击隔离（2026-09-30）：笔在 mousedown 即隐藏 → 其 click 目标漂移到豆腐块祖先——本标记识别幽灵 click 并整击忽略（点笔 = 纯改名：不钉住/不重开/不弹提示）
function closeQuestDrop() {
    clearTimeout(_questDropTimer);
    if (_questDrop) { _questDrop.remove(); _questDrop = null; }
    if (_q2Shimmer) { _q2Shimmer.remove(); _q2Shimmer = null; }
    // ★ 搜索文本跨收起保留（2026-10-04 用户定案）：一切收起路径（指针移出面板 / 窗口失焦 / 点区域外 / Esc / 选条目 / 新建）
    //   都不清空输入框——重新 hover 展开由 openQuestDrop 原样预填（search.value=_questSearchText）+ 列表续用同一筛选，
    //   用户可直接接着编辑；清空仅归用户手动删除。旧实现此处恒 _questSearchText=''（收起即丢字）已删，禁加回。
    _questDropLimit = 20;
    _questSearchFocused = false;
    _questDropPinned = false;
    var bar = document.getElementById('quest-bar');
    if (bar) bar.classList.remove('quest-expanded');
    // ★ 筛选文本自动清空挂起结算（2026-10-11 用户定案）：到点时下拉仍开着 → 挂起；此刻关闭 = 静默清空（绝不在用户注视下突变列表）
    if (_q2FilterClearPending) _q2FilterClearNow();
    // ★ 筛选记忆浮层随下拉生灭（2026-12-12）：收起即销毁元素——不留残影遮挡下一轮
    _q2HistHide();
    if (_q2HistEl) { _q2HistEl.remove(); _q2HistEl = null; }
}
// ★ 悬浮守卫 v2（2026-09-26 F4）：双诉求并治——① 一楼问题：光标豆腐块→列表迁移途中不误关
//   ② 离开意图：离开区域 / 离开整个面板 / 区域外点按 / 窗口失焦 → 尽快收（不无限续期）。
//   ★ 编辑姿态例外（2026-10-11 用户定案）：筛选框持有焦点 = 一切自动收失效（光标去到哪都不收，含离开整个面板）；
//     关闭只认显式手势——点菜单外（mousedown 捕捉/窗口失焦兜底）瞬间收 + Esc/选条目/加号照常。
//   实探 = 纯几何（豆腐块矩形 ∪ 下拉矩形 ∪ 生长走廊），替掉 elementFromPoint 陈旧坐标
//   （旧法指针离面板后坐标冻结在边缘，恒判「在区域内」→ 无限续期，表现为「半天不隐藏」）。
var _q2LastMX = -1, _q2LastMY = -1;
var _q2PtrOutDoc = false;    // ★ 指针已离开整个面板（跨 iframe 边界）——明确离开意图
document.addEventListener('mousemove', function (e) {
    _q2LastMX = e.clientX; _q2LastMY = e.clientY;
    _q2PtrOutDoc = false;
}, { passive: true });
document.documentElement.addEventListener('mouseleave', function () {
    _q2PtrOutDoc = true;
    // ★ 指针离开整个面板 → 离开意图，走 160ms 实探倒计时（overshoot 快回可自愈；钉住态不收）
    if (_questDrop) _q2ArmClose();
});
document.documentElement.addEventListener('mouseenter', function () {
    _q2PtrOutDoc = false;
});
// ★ 最近一次 mousedown 落点（2026-09-28）：改名提交时判定「点在下拉内/外」——下拉内部点按不因改名收下拉
var _q2LastMdown = { t: 0, target: null };
document.addEventListener('mousedown', function (e) {
    _q2LastMdown = { t: Date.now(), target: e.target };
    // ★ 笔区幽灵 click 守卫（2026-09-30）：非笔落点的 mousedown 一律作废未消费的标记——守卫精准绑定「笔 mousedown → 其幽灵 click」这一对，绝不悬挂吃掉后续点击
    if (!(e.target && e.target.closest && e.target.closest('.quest-tofu-pen'))) _q2PenGhostClick = false;
}, true);
function _q2InRect(x, y, r, tol) {
    return !!(r && x >= r.left - tol && x <= r.right + tol && y >= r.top - tol && y <= r.bottom + tol);
}
function _q2PointerInsideZone() {
    if (_q2LastMX < 0) return false;
    try {
        var tol = 6;
        var bar = document.getElementById('quest-bar');
        var br = bar ? bar.getBoundingClientRect() : null;
        if (_q2InRect(_q2LastMX, _q2LastMY, br, tol)) return true;
        if (_questDrop) {
            var dr = _questDrop.getBoundingClientRect();
            if (_q2InRect(_q2LastMX, _q2LastMY, dr, tol)) return true;
            // 豆腐块底 → 列表顶 的走廊（列表生长间隙）——横向取两矩形交集
            if (br && _q2LastMY >= br.bottom - tol && _q2LastMY <= dr.top + tol) {
                if (_q2LastMX >= Math.max(br.left, dr.left) - tol && _q2LastMX <= Math.min(br.right, dr.right) + tol) return true;
            }
        }
    } catch (_) { }
    return false;
}
var _q2SearchBlurAt = 0;     // ★ 编辑姿态收尾戳（2026-10-11）：筛选框失焦时刻——跨帧点击时窗口失焦与元素失焦顺序不定，400ms 收尾窗兜底
// ★ 编辑姿态判定（2026-10-11 用户定案）：筛选框持有焦点（或刚失焦 400ms 内）——点菜单外/窗口失焦的处理按「编辑中」走（钉住豁免失效）
function _q2SearchEditing() { return _questSearchFocused || (Date.now() - _q2SearchBlurAt) < 400; }
// ★ 筛选文本自动清空（2026-10-11 用户定案）：筛选后选中条目 → 起 60s 表；期间未回到筛选框（未获焦点）
//   → 判「用户找到了要召回的条目」自动清空（允许点错后继续扫——不清得早，也不永远赖着）。
//   回到筛选框（focus）= 撤销；点错再选一条 = 重新起表；到点时下拉开着 → 挂起（绝不在用户注视下突变列表），
//   关闭时由 closeQuestDrop 静默结算。
var Q2_FILTER_AUTOCLEAR_MS = 60000;        // 判定窗（一分钟）
var _q2FilterClearTimer = null;            // 60s 表句柄
var _q2FilterClearPending = false;         // 到期但下拉开着 → 挂起标记（closeQuestDrop 结算；focus 撤销）
function _q2FilterClearNow() {
    _q2FilterClearPending = false;
    if (!_questSearchText) return;
    _questSearchText = '';
    if (_questDrop) {
        var inp = _questDrop.querySelector('.quest-drop-search');
        if (inp) inp.value = '';
        renderQuestDrop();
    }
}
function _q2CancelFilterClear() {
    clearTimeout(_q2FilterClearTimer);
    _q2FilterClearTimer = null;
    _q2FilterClearPending = false;
}
function _q2ArmFilterClear() {
    _q2CancelFilterClear();
    if (!_questSearchText) return;   // 未用筛选（文本空）→ 无可清
    _q2FilterClearTimer = setTimeout(function () {
        _q2FilterClearTimer = null;
        if (!_questSearchText) return;
        if (_questSearchFocused) return;                             // 编辑姿态（focus 撤销已覆盖，双保险）
        if (_questDrop) { _q2FilterClearPending = true; return; }    // 下拉仍开着 → 挂起到关闭时静默清
        _q2FilterClearNow();
    }, Q2_FILTER_AUTOCLEAR_MS);
}
// ═══ 筛选框记忆（2026-12-12）：q2 下拉筛选框的历史筛选词 ═══
// 与 goods search 填空框同一套记忆语义（OS 级 ai.sq3 · 跨窗口秒级同步 · 行首 × 删单条）：
//   聚焦且输入为空 → 浮出历史（绝对定位盖住列表体，不改布局）；点一条 = 回填并置顶；↑↓ 选 / Enter 取。
//   写入时机只认「这个词真的被用过」：① 从历史回填 ② Enter 提交 ③ 带着筛选词选中了条目。
//   ★ 键入中不浮历史：下拉体本身在实时筛选，浮层会盖住用户正要看的命中列表。
var Q2_HIST_KEY = 'ai.questDropFilterHistory';
var Q2_HIST_MAX = 50;            // 记忆条数上限（新→旧）
var Q2_HIST_SHOW = 12;           // 一次最多浮出几条（余量走内滚）
var _q2Hist = [];                // 内存副本（本面板即唯一写者）
var _q2HistLoaded = false;       // 首次读盘完成标记（桥未就绪不置位 → 下次聚焦重试）
var _q2HistSubscribed = false;   // 跨窗口同步只订一次
var _q2HistEl = null;            // 浮层 DOM（随下拉生灭）
var _q2HistSel = -1;             // 键盘选中行（-1 = 无）

function _q2HistBridge() {
    try {
        var b = (window.parent && window.parent.qqqideBridge) || window.qqqideBridge;
        return (b && b.aiState && typeof b.aiState.get === 'function') ? b.aiState : null;
    } catch (_) { return null; }
}
function _q2HistClean(arr) {
    var out = [];
    for (var i = 0; i < arr.length && out.length < Q2_HIST_MAX; i++) {
        var v = String(arr[i] == null ? '' : arr[i]).trim();
        if (v && out.indexOf(v) === -1) out.push(v);
    }
    return out;
}
function _q2HistLoad() {
    if (_q2HistLoaded) return;
    var st = _q2HistBridge();
    if (!st) return;                       // 桥未就绪：本次不加载，下次聚焦再试
    _q2HistLoaded = true;
    if (!_q2HistSubscribed && typeof st.onChanged === 'function') {
        _q2HistSubscribed = true;
        try {
            st.onChanged(function (msg) {   // 别的窗口写了历史 → 本窗口内存刷新（多窗口大脑不分裂）
                if (!msg || msg.key !== Q2_HIST_KEY || msg.deleted) return;
                if (!Array.isArray(msg.value)) return;
                _q2Hist = _q2HistClean(msg.value);
                if (_q2HistShown()) _q2HistRender();
            });
        } catch (_) { }
    }
    Promise.resolve(st.get(Q2_HIST_KEY)).then(function (v) {
        if (Array.isArray(v) && !_q2Hist.length) _q2Hist = _q2HistClean(v);
        _q2HistShow();                     // 读盘晚于聚焦 → 仍在筛选框里就补显（否则等下次聚焦）
    }).catch(function () { });
}
function _q2HistSave() {
    var st = _q2HistBridge();
    if (!st || typeof st.set !== 'function') return;
    try { Promise.resolve(st.set(Q2_HIST_KEY, _q2Hist.slice())).catch(function () { }); } catch (_) { }
}
function _q2HistPush(v) {
    v = String(v == null ? '' : v).trim();
    if (!v) return;
    var arr = _q2Hist.filter(function (x) { return x !== v; });   // 同词去重后置顶
    arr.unshift(v);
    if (arr.length > Q2_HIST_MAX) arr.length = Q2_HIST_MAX;
    _q2Hist = arr;
    _q2HistSave();
}
function _q2HistShown() { return !!(_q2HistEl && _q2HistEl.classList.contains('show')); }
function _q2HistHide() {
    _q2HistSel = -1;
    if (!_q2HistEl) return;
    _q2HistEl.classList.remove('show');
    _q2HistEl.innerHTML = '';
}
function _q2HistEnsure() {
    if (_q2HistEl && _q2HistEl.parentNode) return _q2HistEl;
    if (!_questDrop) return null;
    var head = _questDrop.querySelector('.quest-drop-head');
    if (!head) return null;
    var el = document.createElement('div');
    el.className = 'quest-drop-hist';
    el.addEventListener('mousedown', function (e) { e.stopPropagation(); });   // 行内自己裁决；空白处不下沉到列表体
    head.appendChild(el);
    _q2HistEl = el;
    return el;
}
function _q2HistShow() {
    // 只在「筛选框持有焦点 + 输入为空 + 下拉开着」时浮出（编辑姿态以外一律不打扰）
    if (!_questDrop || !_questSearchFocused || _questSearchText) { _q2HistHide(); return; }
    _q2HistLoad();
    if (!_q2Hist.length) { _q2HistHide(); return; }
    var el = _q2HistEnsure();
    if (!el) return;
    _q2HistRender();
    if (!_q2Hist.length) { _q2HistHide(); return; }
    el.classList.add('show');
    // 高度按下拉可视余量收敛（浮层在头部之下，超出会被 .quest-drop 的 overflow 裁掉）
    var head = el.parentNode;
    var avail = _questDrop.clientHeight - (head ? head.offsetHeight : 0) - 6;
    el.style.maxHeight = Math.max(72, Math.min(300, avail)) + 'px';
}
function _q2HistRender() {
    if (!_q2HistEl) return;
    var el = _q2HistEl;
    el.innerHTML = '';
    _q2HistSel = -1;
    var n = Math.min(_q2Hist.length, Q2_HIST_SHOW);
    for (var i = 0; i < n; i++) {
        (function (val) {
            var row = document.createElement('div');
            row.className = 'quest-drop-hist-item';
            row.setAttribute('data-v', val);
            var gx = document.createElement('span');
            gx.className = 'quest-drop-hist-x';   // 行首 × = 删这一条记忆（就地重绘：焦点留在筛选框、浮层照旧展开）
            gx.title = _qq('common.delete', '\u5220\u9664');
            gx.setAttribute('data-i18n-title', 'common.delete');
            if (window.qqqIcons && window.qqqIcons.el) gx.appendChild(window.qqqIcons.el('close'));
            gx.addEventListener('mousedown', function (e) {
                e.preventDefault();      // 不许失焦（焦点留在筛选框，浮层照旧展开）
                e.stopPropagation();     // 不许变成「选中该条并回填」
                _q2Hist = _q2Hist.filter(function (y) { return y !== val; });
                _q2HistSave();
                if (!_q2Hist.length) { _q2HistHide(); var d = _questDrop && _questDrop.querySelector('.quest-drop-search'); if (d) { try { d.focus(); } catch (_) { } } return; }
                _q2HistRender();
            });
            row.appendChild(gx);
            var tx = document.createElement('span');
            tx.className = 'quest-drop-hist-t';
            tx.textContent = val;
            row.appendChild(tx);
            row.addEventListener('mousedown', function (e) {
                e.preventDefault();
                e.stopPropagation();
                _q2HistApply(val);
            });
            el.appendChild(row);
        })(_q2Hist[i]);
    }
}
function _q2HistApply(val) {
    if (!_questDrop) return;
    var inp = _questDrop.querySelector('.quest-drop-search');
    if (!inp) return;
    inp.value = val;
    _questSearchText = val;
    _q2HistPush(val);                 // 用过的置顶
    _q2HistHide();
    _q2CancelFilterClear();           // 人回到筛选流：撤销上一轮待清空
    renderQuestDrop();
    try { inp.focus(); } catch (_) { }
}
function _q2HistNav(dir) {
    if (!_q2HistShown() || !_q2HistEl) return;
    var rows = _q2HistEl.children;
    if (!rows.length) return;
    _q2HistSel += dir;
    if (_q2HistSel < 0) _q2HistSel = rows.length - 1;
    if (_q2HistSel >= rows.length) _q2HistSel = 0;
    for (var i = 0; i < rows.length; i++) rows[i].classList[i === _q2HistSel ? 'add' : 'remove']('sel');
}
function _q2HistPick() {
    if (!_q2HistShown() || !_q2HistEl || _q2HistSel < 0) return false;
    var row = _q2HistEl.children[_q2HistSel];
    if (!row) return false;
    var val = row.getAttribute('data-v');
    if (!val) return false;
    _q2HistApply(val);
    return true;
}

function _q2ArmClose() {
    if (_questDropPinned) return;                       // ★ 钉住态：永不进入自动关闭倒计时
    clearTimeout(_questDropTimer);
    _questDropTimer = setTimeout(function tick() {
        if (!_questDrop) return;                        // 已关闭（点击/切换）→ 停止续期
        if (_questDropPinned) return;                   // ★ 钉住态兜底：ticking 中也不关
        if (_questSearchFocused) {
            _questDropTimer = setTimeout(tick, 200);    // ★ 编辑姿态优先于指针位置（2026-10-11）：筛选框持有焦点 = 永不自动收（指针停在哪都不收，含离开整个面板）——
            return;                                     //   关闭仅认显式手势：点菜单外（瞬间收）/ Esc / 选条目 / 加号；防「输入框中途被移除 → 焦点落回 body → 按键漏给面板」的整链事故
        }
        if (_q2PtrOutDoc) { closeQuestDrop(); return; } // ★ 指针在面板外 → 立即收，不续期
        if (_q2PointerInsideZone()) {                   // 指针仍在区域/走廊（迁移 / 列表生长）→ 续期
            _questDropTimer = setTimeout(tick, 200);
            return;
        }
        if (_questDrop._pending && (Date.now() - (_questDrop._openTs || 0)) < 2500) {
            _questDropTimer = setTimeout(tick, 200);    // 冷索引体部在飞：限时续期（防异常卡死永不隐藏）
            return;
        }
        closeQuestDrop();
    }, 160);
}
// ★ 下拉已开 → 原地刷新（跨面板同步事件禁止关闭下拉——用户正 hover 时会被「面板自己消失」击中）
function refreshQuestDropIfOpen() {
    if (_questDrop) renderQuestDrop();
}
function _matchQuest(query, title) {
    if (!query) return true;
    var tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    var lower = title.toLowerCase();
    for (var i = 0; i < tokens.length; i++) {
        var t = tokens[i];
        var pos = 0;
        var matched = true;
        for (var ci = 0; ci < t.length; ci++) {
            pos = lower.indexOf(t[ci], pos);
            if (pos === -1) { matched = false; break; }
            pos++;
        }
        if (!matched) return false;
    }
    return true;
}
// ★ 同步快取（2026-09-26）：同窗口共享 quest 索引非空 → 同步出列表，下拉一开即全高。
//   消灭「异步生长期内下拉只有头行 → 光标划出短框被判离开 → 自动关闭」竞态。
//   与 questStore.list() 恒等：list = ensureIndex + idx.slice().sort（同比较器）。
function _q2QuickList() {
    try {
        var arr = window.parent && window.parent.__qqq_questIndex;
        if (Array.isArray(arr) && arr.length > 0) {
            return arr.slice().sort(function (a, b) {
                var ta = a.lastActiveAt || 0, tb = b.lastActiveAt || 0;
                if (ta !== tb) return tb - ta;
                return (b.numericId || 0) - (a.numericId || 0);
            });
        }
    } catch (_) { }
    return null;
}
async function renderQuestDrop() {
    if (!_questDrop) return;
    var dropEl = _questDrop;
    var allQuests = _q2QuickList();
    if (!allQuests) {
        dropEl._pending = true;   // ★ 冷索引：体部在飞期间禁止自动关闭（_q2ArmClose 会续期）
        try { allQuests = await questStore.list(); } finally { dropEl._pending = false; }
    }
    if (!_questDrop || _questDrop !== dropEl) return;   // 已关闭/已换新 → 本次渲染作废
    var query = _questSearchText;
    var filtered = query
        ? allQuests.filter(function (q) {
            var displayName = 'q' + (q.numericId || '?') + '.' + (q.title || '');
            return _matchQuest(query, displayName);
        })
        : allQuests;
    var displayCount = Math.min(filtered.length, _questDropLimit);
    var oldBody = _questDrop.querySelector('.quest-drop-body');
    if (oldBody) oldBody.remove();
    var body = document.createElement('div');
    body.className = 'quest-drop-body';
    for (var i = 0; i < displayCount; i++) {
        (function (s) {
            var item = document.createElement('div');
            item.className = 'quest-drop-item' + (s.id === questActiveId ? ' active' : '');
            var line = document.createElement('span');
            line.className = 'quest-drop-line';
            var prefix = document.createElement('span');
            prefix.className = 'quest-drop-prefix';
            prefix.textContent = 'q' + (s.numericId || '?') + '.  ';
            var title = document.createElement('span');
            title.className = 'quest-drop-title';
            title.textContent = s.title || '';
            line.appendChild(prefix);
            line.appendChild(title);
            item.appendChild(line);
            item.onclick = function (e) {
                e.stopPropagation();
                _q2CancelFilterClear();   // ★ 选中 = 仍在筛选流：先撤销上一轮待清空（防 closeQuestDrop 结算掉），选定后重新起表
                if (_questSearchText) _q2HistPush(_questSearchText);   // ★ 带着筛选词选中 = 这个词有用 → 记进记忆（2026-12-12）
                closeQuestDrop();
                switchQuest(s.id);
                _q2ArmFilterClear();      // ★ 筛选后选中起表（2026-10-11 用户定案）：60s 未回筛选框 → 判「找到了」自动清空
            };
            body.appendChild(item);
            // ★ 彗星电子钟：必须在 body.appendChild 之后插入，确保时钟在 document 中。
            //    否则 _tickCometClocks 在 _ensureCometClockTicking 的首次 tick 中 querySelectorAll 找不到。
            var _bq = window.__qqq_localBuildingQuests || {};
            var _reg = window.parent && window.parent.__qqq_buildingRegistry;
            var _isBld = _bq[s.id] || (_reg && _reg[s.id] && _reg[s.id].stopState === 'sending');
            if (_isBld) {
                _insertCometClock(prefix, s.id, item);
            }
            // ★ 豆沙包：未发送草稿标记，item 最右侧
            if (typeof _hasDraftFlag === 'function' && _hasDraftFlag(s.id)) {
                var bean = document.createElement('span');
                bean.className = 'quest-drop-draft-bean';
                bean.title = (typeof _i === 'function') ? _i('ai.draftBean', '有未发送的编辑内容') : '有未发送的编辑内容';
                bean.setAttribute('data-i18n-title', 'ai.draftBean');   // ★ 语言切换自动保鲜（父窗 updateDom 直刷）
                item.appendChild(bean);
            }
        })(filtered[i]);
    }
    if (displayCount < filtered.length) {
        var more = document.createElement('div');
        more.className = 'quest-drop-item';
        more.style.cssText = 'color:var(--base01);font-style:italic;text-align:center;pointer-events:none';
        more.textContent = _qq('ai.questDropMore', '… 还有 {0} 条 …', { 0: filtered.length - displayCount });
        body.appendChild(more);
    }
    if (filtered.length === 0) {
        var empty = document.createElement('div');
        empty.className = 'quest-drop-item';
        empty.style.cssText = 'color:var(--base01);font-style:italic';
        empty.textContent = query ? _qq('ai.questDropNoMatch', '（无匹配）') : _qq('ai.questDropEmpty', '（空）');
        body.appendChild(empty);
    }
    _questDrop.appendChild(body);
    _questDrop._hasScrollbar = _questDrop.scrollHeight > _questDrop.clientHeight + 2;
    // ★ 更新悬浮层流光高度（豆腐块+下拉可视区，滚动加载更多时变高）
    if (_q2Shimmer) {
        var tofu2 = document.getElementById('quest-tofu');
        if (tofu2 && _questDrop) _q2Shimmer.style.height = (tofu2.offsetHeight + _questDrop.clientHeight) + 'px';
    }
}
async function openQuestDrop() {
    closeQuestDrop();
    _questDropLimit = 20;
    var tofu = document.getElementById('quest-tofu');
    if (!tofu) return;
    var bar = document.getElementById('quest-bar');
    var drop = document.createElement('div');
    drop.className = 'quest-drop show';
    drop._openTs = Date.now();   // ★ 关闭倒计时续期上限基准（冷索引 pending 限时保护）
    var head = document.createElement('div');
    head.className = 'quest-drop-head';
    var addBtn = document.createElement('div');
    addBtn.className = 'quest-drop-add';
    addBtn.textContent = '+';
    addBtn.title = _qq('ai.questDropNew', '新建 Quest');
    addBtn.onclick = function (e) { e.stopPropagation(); closeQuestDrop(); createNewQuest(); };
    head.appendChild(addBtn);
    var search = document.createElement('input');
    search.className = 'quest-drop-search';
    search.placeholder = _qq('ai.questDropFilterPh', '筛选...');
    search.value = _questSearchText;
    search.oninput = function () {
        _questSearchText = search.value;
        if (!_questSearchText) { _q2CancelFilterClear(); _q2HistShow(); }   // 已手动清空 → 撤销待清任务（空文本无可清）+ 浮出记忆
        else _q2HistHide();                                                 // 键入中让位给实时筛选结果
        renderQuestDrop();
    };
    // ★ 搜索框获得焦点 = 编辑姿态（2026-10-11 用户定案）：光标移出下拉/离开整个面板都不自动收；
    //   关闭仅认显式手势——点菜单外（瞬间）/ Esc / 选条目 / 加号
    search.addEventListener('focus', function () {
        _questSearchFocused = true;
        _q2CancelFilterClear();   // ★ 回到筛选框（2026-10-11 用户定案）：撤销待清空——用户仍在扫，筛选文本保留
        _q2HistShow();            // ★ 聚焦且空 → 浮出历史筛选词（2026-12-12）
    });
    // ★ 记忆浮层的键盘操作（2026-12-12）：↑↓ 选 / Enter 取 / Esc 只收浮层（下拉保持）
    search.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!_q2HistShown()) return;
            e.preventDefault();
            _q2HistNav(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Enter') {
            if (_q2HistPick()) { e.preventDefault(); return; }
            if (_questSearchText) _q2HistPush(_questSearchText);   // Enter = 有意提交 → 记进记忆
        } else if (e.key === 'Escape') {
            if (!_q2HistShown()) return;
            e.preventDefault();
            e.stopPropagation();   // 只收浮层：不下沉到「Esc 收整个下拉」
            _q2HistHide();
        }
    });
    search.addEventListener('blur', function () {
        _questSearchFocused = false;
        _q2HistHide();
        _q2SearchBlurAt = Date.now();   // ★ 编辑姿态收尾戳（跨帧点击时窗口失焦与元素失焦顺序不定，400ms 收尾窗兜底）
        // ★ 失焦不再直接关（2026-10-11）：交还指针裁决——指针仍在区域内则保持（点菜单内空白不误关），指针在外由倒计时尽快收
        setTimeout(function () {
            if (!_questSearchFocused && _questDrop && !_questDropPinned) {
                _q2ArmClose();
            }
        }, 150);
    });
    head.appendChild(search);
    drop.appendChild(head);
    bar.appendChild(drop);
    _questDrop = drop;
    // ★ 展开统一虚线框
    bar.classList.add('quest-expanded');
    // ★ 悬浮进/出与关闭倒计时统一挂 #quest-bar 容器（豆腐块+下拉同为其后代）——见文件底部 IIFE，此处不再重复绑定
    drop.addEventListener('click', function (e) { e.stopPropagation(); });
    drop.addEventListener('wheel', function (e) {
        if (_questDropLimit >= 60) return;
        if (drop._hasScrollbar) {
            if (drop.scrollTop + drop.clientHeight >= drop.scrollHeight - 4) {
                if (_questDropLimit < 40) _questDropLimit = 40;
                else _questDropLimit = 60;
                renderQuestDrop();
            }
        } else {
            if (_questDropLimit < 40) _questDropLimit = 40;
            else _questDropLimit = 60;
            renderQuestDrop();
        }
    });
    await renderQuestDrop();
    if (!_questDrop || _questDrop !== drop) return;   // ★ 已被关闭/新开取代 → 本次收尾作废（防重复流光层）
    // ★ 悬浮层流光：覆盖整个虚线框区域（豆腐块+下拉可视区）
    if (_q2Shimmer) { _q2Shimmer.remove(); _q2Shimmer = null; }
    var sOverlay = document.createElement('div');
    sOverlay.className = 'q2-shimmer-overlay';
    sOverlay.style.top = '0';
    sOverlay.style.height = (tofu.offsetHeight + drop.clientHeight) + 'px';
    bar.appendChild(sOverlay);
    _q2Shimmer = sOverlay;
}
var _tofuEntry = null;  // 当前活跃 quest 的 index 条目，供编辑用
// ★ 索引瞬时缺项守卫（2026-10-14）：跨面板索引重建/扫盘窗口里，活跃 quest 可能短暂不在列表——
//   那不是「本面板是草稿」，禁把真实 quest 闪成「~ New quest ~」：保持现状渲染 + 退避重试等索引自愈
var _tofuMissRetry = 0;
var _tofuMissTimer = null;

// ═══ 彗星电子钟：唯一真理机器驱动 ═══
// 中央真理：读 parent.__qqq_agentPool（所有面板读同一池），零脑分裂
// 位置：quest-tofu-prefix（招牌行）+ quest-drop-prefix（下拉每行）右下角
// 200ms 滴答 → 楼层封顶消失
var _cometClockTimer = null;

function _tickCometClocks() {
    var clocks = document.querySelectorAll('.comet-clock');
    var pool = window.parent && window.parent.__qqq_agentPool;
    var reg = window.parent && window.parent.__qqq_buildingRegistry;  // 兜底用
    var localBQ = window.__qqq_localBuildingQuests || {};   // ★ IPC 同步的本地集合，优先
    // ★ wall-clock（2026-09-06）：A2 跨面板循环要减「建楼面板」的 _floorStartPerf——
    //   performance.now() 各 iframe/热重载轴不同，相减即负几百 m（横杠+UI 横跳实锤）
    var now = Date.now();
    var hasVisible = false;
    for (var i = 0; i < clocks.length; i++) {
        var clk = clocks[i];
        var qid = clk.getAttribute('data-qid');
        // ★ 本地集合为主（IPC 可靠同步），注册表兜底（面板重启等错过广播场景）
        var isBuilding = localBQ[qid] || (reg && reg[qid] && reg[qid].stopState === 'sending');
        if (!pool || !isBuilding) {
            clk.style.display = 'none';
            continue;
        }
        var ag = pool[qid];
        // 计时：优先 agent._floorStartPerf，缺失则 fallback registry.startedAt
        // ★ 判空守卫（2026-09-08 日志 TypeError 实锤）：isBuilding 可来自 localBQ（本地 IPC 集合），
        //   此时 reg[qid] 可能不存在（注册表未注册/已清理）→ reg[qid].startedAt 直接崩循环。
        var regStart = (reg && reg[qid] && reg[qid].startedAt) || 0;
        var startMs = (ag && ag._floorStartPerf > 0) ? ag._floorStartPerf : regStart;
        if (startMs <= 0) {
            clk.style.display = 'none';
            continue;
        }
        var elapsed = (regStart > 0 && startMs === regStart) ? (Date.now() - startMs) : (now - startMs);
        clk.textContent = Math.floor(elapsed / 1000);
        clk.style.display = '';
        hasVisible = true;
    }
    // ★ 定时器不再自动停止。由 _maybeStopCometClockTimer 基于建楼状态显式管理。
    //    旧自动停止逻辑：无可显示时钟→停定时器，但时钟可能因 DOM 未挂载而暂时不可见，
    //    导致定时器永久死亡（_ensureCometClockTicking 的 gate 已过，无人重启）。

    // ★ A2 fix: 跨面板时钟/饼图渲染（2026-08-03）
    //   数据源：共享 agent._floorStartPerf + agent._floorTiming。
    //   各面板独立 renderLoop 读同一 agent，消解 timerID 不可跨 iframe 传递。
    for (var j = 0; j < clocks.length; j++) {
        var cj = clocks[j];
        var qj = cj.getAttribute('data-qid');
        if (!qj || !pool || !pool[qj]) continue;
        var bj = localBQ[qj] || (reg && reg[qj] && reg[qj].stopState === 'sending');
        if (!bj) continue;
        var aj = pool[qj];
        // ★ 守卫（2026-09-06）：agent 未 startFloorTimer（perf=0/未设）→ 跳过，防 epoch/NaN 值写屏（灰饼源）
        if (!(aj._floorStartPerf > 0)) continue;
        // ★ 多目标书写（详文件内多目标机）：恒遍历本层全部钟表副本——
        //   活动指针被切 quest/跨面板重建等事件夺走时，屏上留存的副本仍有人续画，不冻结
        var _aels = _floorClockElsOf(aj);
        var fela = Math.max(0, now - aj._floorStartPerf);
        var fts = Math.floor(fela / 1000);
        var _seg2 = _liveSegs(aj, fela);
        var n2 = _seg2.networkMs;
        var d2 = _seg2.aiMs;
        var t2 = Math.max(0, fela - n2 - d2);
        if (!aj._xPieShown && (n2 > 0 || d2 > 0 || t2 > 0)) aj._xPieShown = true;
        var st2 = null;
        if (aj._xPieShown) {
            var xn = aj._xLastN || 0; var xd = aj._xLastD || 0; var xt = aj._xLastT || 0;
            st2 = 'ai';
            if (t2 > xt) st2 = 'tool';
            else if (d2 > xd) st2 = 'ai';
            else if (n2 > xn) st2 = 'network';
            aj._xLastN = n2; aj._xLastD = d2; aj._xLastT = t2;
        }
        for (var _a2 = 0; _a2 < _aels.length; _a2++) {
            var aid = _aels[_a2];
            if (!aid || !aid._clockBlock || !aid._clockBlock.isConnected) continue;
            if (aid._floorDoneTs) continue;   // 已收官钉：迟到心跳不再染回建楼色
            if (aid._clockMin) aid._clockMin.textContent = Math.floor(fts / 60) + 'm';
            if (aid._clockSec) aid._clockSec.textContent = ':' + (fts % 60 < 10 ? '0' : '') + (fts % 60) + 's';
            if (!aj._xPieShown) continue;
            aid._clockBlock.className = 'msg-ai-clock clock-' + st2;
            if (typeof drawPie === 'function' && aid._clockCanvas) {
                aid._clockCanvas.style.visibility = 'visible';
                drawPie(aid._clockCanvas, { networkMs: n2, aiMs: d2, otherMs: t2, totalMs: fela });
            }
        }
    }
}

function _ensureCometClockTicking() {
    if (!_cometClockTimer) {
        _cometClockTimer = setInterval(_tickCometClocks, 200);
        // ★ 延迟 50ms 首次 tick：给 DOM 挂载留时间（renderQuestDrop 先插钟后挂 body）。
        //    tofu 路径（已挂载）50ms 延迟肉眼无感。
        setTimeout(_tickCometClocks, 50);
    }
}

// ★ 检查是否还有建楼中的 quest，没有则停止彗星电子钟定时器
function _maybeStopCometClockTimer() {
    var localBQ = window.__qqq_localBuildingQuests || {};
    var reg = window.parent && window.parent.__qqq_buildingRegistry;
    var hasAny = false;
    for (var k in localBQ) {
        if (localBQ[k]) { hasAny = true; break; }
    }
    if (!hasAny && reg) {
        for (var k2 in reg) {
            if (reg[k2] && reg[k2].stopState === 'sending') { hasAny = true; break; }
        }
    }
    if (!hasAny) {
        _stopQuestClock();
    }
}

// ★ 在 prefix 元素内插入彗星电子钟子钟
//   如已存在且 qid 不同 → 移除旧钟重建（防 data-qid 串号）
function _insertCometClock(prefixEl, qid, container) {
    if (!prefixEl) return;
    var parent = container || prefixEl;
    var existing = parent.querySelector('.comet-clock');
    if (existing) {
        if (existing.getAttribute('data-qid') === qid) return;  // 同 quest，无需重建
        existing.remove();  // 不同 quest → 移除旧钟
    }
    var clk = document.createElement('span');
    clk.className = 'comet-clock';
    clk.setAttribute('data-qid', qid);
    clk.style.display = 'none';
    parent.appendChild(clk);
    _ensureCometClockTicking();
}

// ★ 从 prefix 移除彗星电子钟
function _removeCometClock(prefixEl) {
    if (!prefixEl) return;
    var clk = prefixEl.querySelector('.comet-clock');
    if (clk) clk.remove();
}

function _startQuestClock() {
    _ensureCometClockTicking();
}

function _stopQuestClock() {
    if (_cometClockTimer) {
        clearInterval(_cometClockTimer);
        _cometClockTimer = null;
    }
    // 隐藏所有彗星电子钟（下拉关闭后 DOM 没了无所谓，豆腐块残留需清）
    var clocks = document.querySelectorAll('.comet-clock');
    for (var i = 0; i < clocks.length; i++) {
        clocks[i].style.display = 'none';
    }
}

// ★ 兼容旧调用：_updateQuestClock 由 updateQuestTofu/switchQuest 调用
function _updateQuestClock() {
    _tickCometClocks();
    _ensureCometClockTicking();
}

async function updateQuestTofu() {
    var prefixEl = document.getElementById('quest-tofu-prefix');
    var textEl = document.getElementById('quest-tofu-text');
    var pen = document.getElementById('quest-tofu-pen');
    var quests = await questStore.list();
    var entry = quests.find(function (q) { return q.id === questActiveId; });
    // ★ 守卫：真实 quest（非草稿/非空）条目暂缺 = 索引瞬时窗口 → 保持现状，不闪「~ New quest ~」
    if (!entry && questActiveId && !(typeof _isDraft === 'function' ? _isDraft(questActiveId) : ('' + questActiveId).indexOf('_draft_') === 0)) {
        if (!_tofuMissTimer && _tofuMissRetry < 3) {
            _tofuMissTimer = setTimeout(function () {
                _tofuMissTimer = null;
                _tofuMissRetry++;
                updateQuestTofu();
            }, _tofuMissRetry === 0 ? 400 : 1500);
            return;   // 重试窗内先不动 DOM（瞬时窗口常在这几拍内自愈）
        }
        // ★ 重试用尽仍缺项 → 磁盘兜底（见 _tofuResolveFromDisk）。解析不到目录才退回「保持现状」。
        var _diskFix = await _tofuResolveFromDisk(questActiveId);
        if (_diskFix) {
            if (prefixEl) prefixEl.textContent = 'q' + _diskFix.num + '.\u00a0 ';
            textEl.textContent = _diskFix.title || '';
            textEl.parentElement.classList.remove('quest-tofu-new');
            if (pen) pen.style.display = '';
            _tofuMissRetry = 0;   // 复位：索引真值回来时下一次事件就校正（磁盘值与索引值同源，不会来回跳）
        }
        return;
    }
    if (_tofuMissTimer) { clearTimeout(_tofuMissTimer); _tofuMissTimer = null; }
    _tofuMissRetry = 0;
    _tofuEntry = entry || null;
    if (entry) {
        var num = entry.numericId || '?';
        if (prefixEl) prefixEl.textContent = 'q' + num + '.\u00a0 ';
        textEl.textContent = entry.title || '';
        textEl.parentElement.classList.remove('quest-tofu-new');
        if (pen) pen.style.display = '';
        // ★ 彗星电子钟：本地集合（IPC同步）为主，注册表兜底
        var _bq2 = window.__qqq_localBuildingQuests || {};
        var _reg2 = window.parent && window.parent.__qqq_buildingRegistry;
        var isBuilding = _bq2[questActiveId] || (_reg2 && _reg2[questActiveId] && _reg2[questActiveId].stopState === 'sending');
        if (isBuilding) {
            _insertCometClock(prefixEl, questActiveId);
        } else {
            _removeCometClock(prefixEl);
        }
        _updateQuestClock();
    } else {
        if (prefixEl) prefixEl.textContent = '';
        textEl.textContent = '~ New quest ~';
        textEl.parentElement.classList.add('quest-tofu-new');
        if (pen) pen.style.display = 'none';
        _removeCometClock(prefixEl);
        _updateQuestClock();
    }
    var title = 'qd (qqqide)';
    var root = questStore.getProjectRoot();
    if (root) {
        var parts = root.replace(/\\/g, '/').split('/');
        var folderName = parts[parts.length - 1] || parts[parts.length - 2] || root;
        title = folderName;
    }
    try { document.title = title; } catch (_) { }
    try {
        var b = _getBridge();
        if (b && b.window && b.window.setTitle) b.window.setTitle(title);
    } catch (_) { }
}

// ── 豆腐块内联编辑 ──
function _tofuStartEdit() {
    if (!_tofuEntry) return;
    var textEl = document.getElementById('quest-tofu-text');
    var editEl = document.getElementById('quest-tofu-edit');
    var pen = document.getElementById('quest-tofu-pen');
    if (!textEl || !editEl) return;
    textEl.style.display = 'none';
    editEl.style.display = 'block';
    editEl.value = _tofuEntry.title || '';
    editEl.focus();
    editEl.select();
    // ★ 一次性「刚打开」时间戳（配合 mouseup）：用户习惯先点进输入框再打字——那一下就丢掉全选，
    //   打出来的是「旧名 + 新名」拼接串（真机实锤：库里这条标题成了 '默认 任务 git q'）。
    try { editEl.__qqqFreshOpen = Date.now(); } catch (_) { }
    if (pen) pen.style.display = 'none';
}
function _tofuCommitEdit() {
    var textEl = document.getElementById('quest-tofu-text');
    var editEl = document.getElementById('quest-tofu-edit');
    var pen = document.getElementById('quest-tofu-pen');
    if (!textEl || !editEl) return;
    if (editEl.style.display === 'none') return;  // 未在编辑态
    var newTitle = editEl.value.trim();
    editEl.style.display = 'none';
    textEl.style.display = '';
    if (pen && _tofuEntry) pen.style.display = '';
    if (newTitle && _tofuEntry && newTitle !== _tofuEntry.title) {
        // ★ 禁先改共享索引条目（q490 二次实锤）：_tofuEntry 就是 parent.__qqq_questIndex 里的那一个对象
        //   （questStore.list() 只 slice 数组，元素同引用）。在这里先赋值，renameQuest 拿到的 oldTitle
        //   已经等于新名 → 它原有的「同名即无事」守卫直接 return，一次写盘都不发生：名字只活在内存，
        //   重启 / 索引重载就被磁盘旧目录名打回（用户看到的就是改任务名没反应）。
        //   标题的唯一写者 = quest-store.rename()（它才会写 pendingRename 并自证落盘）。
        textEl.textContent = newTitle;
        var _id0 = _tofuEntry.id;
        Promise.resolve(renameQuest(_id0, newTitle)).then(function (ok) {
            if (ok === false) { try { updateQuestTofu(); } catch (_) { } }   // 没落盘 → 如实恢复库里的真名
        }).catch(function () { try { updateQuestTofu(); } catch (_) { } });
    } else {
        // 恢复原标题显示
        if (_tofuEntry) {
            textEl.textContent = _tofuEntry.title || '';
        }
    }
    // ★ 改名完成 = 立即收起（2026-09-28 定案）：回车 / 点区域外（blur 提交）→ 下拉立即收回，钉住态同样适用——
    //   「上一层楼」钉住豁免（点区域外不收）不适用于改名流程。唯一除外：引发本次 blur 的 mousedown 落点在下拉
    //   内部（条目/加号=其处理器自会收；搜索框=主动使用保持打开）。
    if (_questDrop) {
        var _md = _q2LastMdown;
        var _inDrop = !!(_md.target && _questDrop.contains(_md.target) && (Date.now() - _md.t) < 1200);
        if (!_inDrop) {
            _q2PinSuppressUntil = Date.now() + 350;   // 同一次点击不重开/不翻转钉住（见 bar click 处理器）
            closeQuestDrop();
        }
    }
}
function _tofuCancelEdit() {
    var textEl = document.getElementById('quest-tofu-text');
    var editEl = document.getElementById('quest-tofu-edit');
    var pen = document.getElementById('quest-tofu-pen');
    if (!textEl || !editEl) return;
    editEl.style.display = 'none';
    textEl.style.display = '';
    if (pen && _tofuEntry) pen.style.display = '';
}
// ★ 内联改名编辑是否在途（2026-09-28）：钉住豁免的例外判定——改名中「点区域外」立即收
function _q2EditActive() {
    var el = document.getElementById('quest-tofu-edit');
    return !!(el && el.style.display !== 'none');
}
// ★ 钉住开启提示机器（2026-09-28 用户定案）：点击钉住成功 → 在「改名笔以左」可点区域蒙一层
//   不透明矩形「点我关闭」，1 秒即散——教用户关法（再点同区即关）。纯提示层：pointer-events:none
//   不挡任何操作（提示期间点击照常生效）。区域 = 豆腐块笔以左（笔隐藏 = 全宽）；过窄跳过防挤压。
var _q2HintEl = null;
var _q2HintTimer = null;
function _q2ShowPinHint() {
    try {
        // ★ 改名在途零提示（2026-09-30 用户定案）：点笔改名期间绝不弹「点我关闭」（双保险）
        if (_q2EditActive()) return;
        var tofu = document.getElementById('quest-tofu');
        if (!tofu) return;
        var rT = tofu.getBoundingClientRect();
        var right = rT.right;
        var pen = document.getElementById('quest-tofu-pen');
        if (pen && pen.style.display !== 'none') {
            var rP = pen.getBoundingClientRect();
            if (rP.width > 0 && rP.left > rT.left) right = rP.left;   // 笔以左 = 钉住开关专属区
        }
        var boxW = right - rT.left, boxH = rT.height;
        if (boxW < 40 || boxH <= 0) return;   // 区域过窄：不提示（防文字挤压丑态）
        var el = _q2HintEl;
        if (!el) {
            el = document.createElement('div');
            el.className = 'quest-pin-hint';
            document.body.appendChild(el);
            _q2HintEl = el;
        }
        el.textContent = (typeof _i === 'function') ? _i('ai.quest.pinCloseHint', '\u70b9\u6211\u5173\u95ed') : '\u70b9\u6211\u5173\u95ed';
        el.style.left = rT.left + 'px';
        el.style.top = rT.top + 'px';
        el.style.width = boxW + 'px';
        el.style.height = boxH + 'px';
        el.classList.remove('show');
        void el.offsetWidth;   // 强制重排：连点也能重播渐入
        el.classList.add('show');
        clearTimeout(_q2HintTimer);
        _q2HintTimer = setTimeout(function () { el.classList.remove('show'); }, 1000);
    } catch (_) { }
}
// hover \u5c55\u5f00/\u6536\u8d77 + \u7F16\u8F91\u7B14\u7ED1\u5B9A
(function () {
    // ★ 悬浮区 = 整个 #quest-bar（2026-09-26）：豆腐块与下拉都是它的后代——在两者之间移动
    //   永不触发 mouseleave；只有真正离开整个区域才进入关闭倒计时（旧 tofu 级 leave 在
    //   「光标划过豆腐块下缘、还没进入列表」时就会误关）。
    var bar = document.getElementById('quest-bar');
    var tofu = document.getElementById('quest-tofu');
    var pen = document.getElementById('quest-tofu-pen');
    var editEl = document.getElementById('quest-tofu-edit');
    if (bar) {
        bar.addEventListener('mouseenter', function () {
            clearTimeout(_questDropTimer);
            if (!_questDrop) openQuestDrop();
        });
        bar.addEventListener('mouseleave', function () {
            _q2ArmClose();
        });
        // ★ 点击钉住（2026-09-26）：单击豆腐块区（改名笔/内联编辑框/下拉体除外）= 打开并钉住——
        //   钉住后一切自动关闭失效（mouseleave 倒计时/搜索框失焦/异步同步事件）；
        //   收起只认显式手势：本区再点 / 选条目 / 点加号 / Esc。
         // ★ 钉住态点区域外不收（2026-09-26 用户定案）——留白可截图/长时间浏览；
        //     悬停态点区域外立即收（见文件底部 mousedown 捕捉处理器）；筛选框编辑姿态例外（2026-10-11）——点区域外瞬间收。
        //   ★ 改名流程例外（2026-09-28 / 2026-09-30）：笔区不参与钉住开关——点笔 = 纯改名零干扰
        //     （幽灵 click 整击忽略：不钉住/不重开/不弹提示）；改名在途时钉住豁免失效——
        //     改名完成（回车/点区域外）立即收（唯一除外：mousedown 落点在下拉内部）。
        //   悬停已开时首击 = 钉住（绝不误关）；已钉住时再点 = 收起。
        //   ★ 钉住开启提示（2026-09-28）：钉住成功即在「笔以左」区域蒙「点我关闭」提示 1 秒（教关法）。
        bar.addEventListener('click', function (e) {
            var t = e.target;
            if (t && t.closest && (t.closest('.quest-tofu-pen') || t.closest('.quest-tofu-edit') || t.closest('.quest-drop'))) return;
            // ★ 笔区点击隔离（2026-09-30 用户定案）：笔在 mousedown 即隐藏（进入编辑态）→ click 目标漂移到豆腐块祖先。
            //   本标记 = 本次点击起自笔区 → 整击忽略：点笔 = 只改名，不钉住 / 不重开 / 不弹「点我关闭」提示（干干净净零干扰）。
            if (_q2PenGhostClick) { _q2PenGhostClick = false; return; }
            e.stopPropagation();
            if (Date.now() < _q2PinSuppressUntil) { _q2PinSuppressUntil = 0; return; }   // ★ 改名提交收尾窗：完成改名的同一次点击不重开/不翻转钉住
            clearTimeout(_questDropTimer);
            if (_questDropPinned) { closeQuestDrop(); return; }
            // openQuestDrop 内部先 closeQuestDrop（复位 flag）→ pin 必须后置
            if (!_questDrop) openQuestDrop();
            _questDropPinned = true;
            _q2ShowPinHint();   // ★ 钉住开启提示：区域蒙「点我关闭」1 秒即散（纯提示；pointer-events:none 不挡点击）
        });
    }
    // 豆腐块兜底补开：指针从未离开 bar（如列表项点击关闭后仍停在豆腐块上）→ 再进豆腐块即重开
    if (tofu) {
        tofu.addEventListener('mouseenter', function () {
            clearTimeout(_questDropTimer);
            if (!_questDrop) openQuestDrop();
        });
    }
    if (pen) {
        pen.addEventListener('mousedown', function (e) {
            e.stopPropagation();
            e.preventDefault();
            _q2PenGhostClick = true;   // ★ 笔区点击隔离（2026-09-30）：本次点击起自笔区——其幽灵 click 被 bar 处理器整击忽略（纯改名零干扰）
            _tofuStartEdit();
        });
        pen.addEventListener('click', function (e) {
            e.stopPropagation();
        });
    }
    if (editEl) {
        // ★ 刚打开就点进输入框（与打开同一拍）= 仍要全选替换，否则新名字会拼在旧名后面
        editEl.addEventListener('mouseup', function () {
            var t0 = editEl.__qqqFreshOpen || 0;
            if (t0 && (Date.now() - t0) < 600) { editEl.__qqqFreshOpen = 0; try { editEl.select(); } catch (_) { } }
        });
        editEl.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); _tofuCommitEdit(); }
            if (e.key === 'Escape') { e.preventDefault(); _tofuCancelEdit(); }
        });
        editEl.addEventListener('blur', function () { _tofuCommitEdit(); });
    }
})();

// ★ 区域外点按（mousedown 捕捉相位，先于一切子处理器）= 显式离开手势：悬停态立即收，不等任何计时器。
//   根治「外面单击了外面区域，下拉还不隐藏」（旧 click 关闭被「搜索框焦点」早退吞掉）；
//   区域 = #quest-bar 整棵（豆腐块+下拉+流光层）；钉住态不适用（2026-09-26 用户定案：留白可截图）。
//   ★ 改名在途例外（2026-09-28）：改名笔触发的内联编辑激活时钉住豁免失效——改名完成即收（用户定案）。
//   ★ 编辑姿态例外（2026-10-11）：筛选框编辑中（含失焦 400ms 收尾窗）钉住豁免同样失效——点菜单外瞬间收（用户定案）。
document.addEventListener('mousedown', function (e) {
    if (!_questDrop) return;
    var bar = document.getElementById('quest-bar');
    if (bar && e.target && bar.contains(e.target)) return;
    // ★ 改名在途例外（2026-09-28）：内联编辑激活时钉住豁免失效——改名流程不适用上一楼的钉住规则，
    //   点区域外 = 改名完成信号 → 立即收（blur 提交收尾由 _tofuCommitEdit 兜底）。
    if (_questDropPinned && !_q2EditActive() && !_q2SearchEditing()) return;
    closeQuestDrop();
}, true);

// ★ Esc = 显式收起（2026-09-26）：钉住态与悬停态通用；无下拉时不拦截
document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && _questDrop) closeQuestDrop();
});
// ★ 窗口失焦（alt-tab / 切外部应用 / 点进其他帧）= 离开意图：悬停态立即收（钉住态不收；
//   筛选框编辑姿态例外——跨帧点击收不到本帧 mousedown，这里兜底「点菜单外=瞬间收」）
window.addEventListener('blur', function () {
    if (_questDrop && (!_questDropPinned || _q2SearchEditing())) closeQuestDrop();
});

async function renderTabs() { await updateQuestTofu(); }

// ═══ Boot sequence ═══
(async function () {
    loadQqqideRules();
    await bindMainProject();
})();
