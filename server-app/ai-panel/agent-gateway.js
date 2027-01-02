// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// agent-gateway.js — 网关调用（双线路 + 重试 + 故障切换）
// 从 agent-loop.js 拆分，为 AgentLoop.prototype 添加 _callGateway 方法
// 依赖：AgentLoop（由 agent-loop.js 定义），GATEWAY_URL（由 system-prompt.js 定义）
// ============================================================================

// ═══ 一键部署容忍窗口（2026-12-27）═══
// 背景：一键 deploy 最后一步 `systemctl restart dgs`（关停看门狗 ≤18s + 启动）→ 全站 ~20s 不可用：
//   nginx 对 /api/v3/ai/chat 回 502；在飞 SSE 连接被切断。
//   旧行为：502 走「线路切换」——两条线（direct-cn / cnk）解析到同一台机器，切=空转 + 弹两次提示，
//   6 秒内耗尽两次切换就报「所有线路均未可达」把楼层 fatal；在飞流被切且已有正文 → 直接 fatal。
//   实测：每次一键部署，正在建楼的楼层几乎必中断，用户得手工点「继续任务」。
//   现规则：「服务器暂时不在」（502/503/504、传输层失败、流被切断 code=0）在 40s 窗口内按
//   「等待」处理：每 2.5s 原样重试，不消耗 retry / 线路切换预算（也不弹线路切换提示）；
//   窗口耗尽 → 落回原有终态（该报错报错）。窗口锚 = ag._gwRestartSince（跨 agent-loop 重试共享），
//   拿到完整响应即清，每层楼开头复位；用户 Stop 在每次等待后立即生效。
// ═══ SD 系统闸门（年龄申报 / 任意阻塞式交互；2027-01-02）═══
// 服务端 428 回包里带 {code:"NEED_SD", kind} 或 {code:"NEED_AGE_DECLARE"} → 开一场 SD 会话
// （独立沙箱窗里的签名文档；画面 / 流程 / 判定全在服务端）→ 回执 ok = 放行，调用方原样重试请求。
// 以后服务端加任何新闸门（实名 / 验证码 / 同意新条款）只要 kind 在 gaea sdKinds 里，这里一个字不用改。
// 窗开不起来（未登录 / 无桥 / 文档拉不到）→ 年龄申报回落到本机原生对话框（保证不被卡死）；其它闸门直接否。
async function _sdGateAsk(json) {
    var kind = _gateKindOf(json);
    if (!kind) return false;
    try {
        var pw = parent && parent.window;
        // 解析 + 跑会话都在主窗 sd-surface（qqqSd.intercept = 唯一入口）；本处只管开不起来时的回落
        if (pw && pw.qqqSd && typeof pw.qqqSd.intercept === 'function') {
            var sd = await pw.qqqSd.intercept(json);
            if (sd && !sd.unavailable) return !!(sd.ok);
        }
    } catch (_) { }
    if (kind !== 'age') return false;
    var br = null;
    try { br = parent.window.qqqideBridge; } catch (_) { br = null; }
    if (!br || !br.dialog || typeof br.dialog.message !== 'function') return false;
    var r = await br.dialog.message({
        type: 'question',
        buttons: ['已满 18 周岁', '未满 18 周岁', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        title: '年龄申报',
        message: '您是否已满 18 周岁？',
        detail: '首次使用生成式功能需申报年龄，仅用于未成年人模式判定；不收集出生日期、身份证件号码。\n'
            + '未满 18 周岁将进入未成年人模式：不开放付费，每日累计使用 2 小时。'
    });
    if (!r || (r.response !== 0 && r.response !== 1)) return false;
    try {
        if (typeof AiGateway !== 'undefined' && AiGateway.ageDeclare) {
            return !!(await AiGateway.ageDeclare(r.response === 0));
        }
    } catch (_) { }
    return false;
}

// 闸门回包 → kind（空串 = 不是闸门）。解析只在主窗 sd-surface.js（qqqSd.gateKind）一处，这里只取用。
function _gateKindOf(json) {
    try {
        var pw = parent && parent.window;
        if (pw && pw.qqqSd && typeof pw.qqqSd.gateKind === 'function') return String(pw.qqqSd.gateKind(json) || '');
    } catch (_) { }
    return '';
}

// 等 SD 会话的同时盯着 Stop / fetch deadline：用户点停止 → 立刻退出等待
// （旧实现 await 到底：窗口一旦没内容，就一直守到 20 分钟 fetch_deadline 才能停，Stop 无效）
function _awaitSdGate(ag, p) {
    return new Promise(function (resolve) {
        var done = false;
        function fin(v) { if (done) { return; } done = true; resolve(v); }
        var sigs = [ag && ag._stopCtrl && ag._stopCtrl.signal, ag && ag.abortController && ag.abortController.signal];
        for (var i = 0; i < sigs.length; i++) {
            var s = sigs[i];
            if (!s) { continue; }
            if (s.aborted) { fin({ aborted: true }); return; }
            try { s.addEventListener('abort', function () { fin({ aborted: true }); }, { once: true }); } catch (_) { }
        }
        Promise.resolve(p).then(function (ok) { fin({ ok: !!ok }); }, function () { fin({ ok: false }); });
    });
}

var GW_RESTART_TOLERANCE_MS = 40000;
var GW_RESTART_RETRY_MS = 2500;

// 容忍窗口：首次调用即起锚；仍在窗口内 → true（窗口已过 → false，落回原逻辑）
function _gwRestartTolerate(ag) {
    if (!ag._gwRestartSince) ag._gwRestartSince = Date.now();
    return (Date.now() - ag._gwRestartSince) < GW_RESTART_TOLERANCE_MS;
}

// 窗口已耗尽（有锚且超时）→ true：agent-loop 用它跳过外层无意义重试，防 40s×N 叠加
function _gwRestartExpired(ag) {
    return !!(ag._gwRestartSince && (Date.now() - ag._gwRestartSince) >= GW_RESTART_TOLERANCE_MS);
}

// 传输层失败（连接被拒/重置/断开、流被切断）——服务器不在的典型表现；业务/鉴权错误不算
function _gwIsTransportErr(msg) {
    return /Failed to fetch|NetworkError|network error|ERR_[A-Z0-9_]+|Stream interrupted|connection (?:refused|reset|closed|lost)|socket hang up/i.test(String(msg || ''));
}

// ═══ 楼层归属（任务编号 / 任务名 / 楼层编号）═══
// 服务端 floor_meta 的唯一来源：客户端把任务/楼层目录删了，服务端那条对应关系依然在
// （监控面板悬停的「任务」行）。任务名可能晚于第一间 house 才定（首问后自动命名）→ 每间都带，
// 服务端只在值变化时补写一次。
function _floorQuestInfo(ag) {
    if (!ag) return null;
    var qid = String(ag._questId || '').trim();
    if (!qid) return null;
    var fnum = 0;
    if (typeof ag._currentFloorNum === 'number' && ag._currentFloorNum > 0) fnum = ag._currentFloorNum;
    else if (ag._ctx && ag._ctx.totalFloors > 0) fnum = ag._ctx.totalFloors;
    var title = '';
    try { if (typeof _favQuestTitle === 'function') title = String(_favQuestTitle(qid) || ''); } catch (_) { }
    if (!title) {
        try {
            var idx = parent && parent.__qqq_questIndex;
            if (Array.isArray(idx)) {
                for (var i = 0; i < idx.length; i++) {
                    var e = idx[i];
                    if (!e || e.id !== qid) continue;
                    title = String(e.title || '');
                    if (!title && e.dirName) {
                        var dn = String(e.dirName), k = dn.indexOf('.');
                        if (k > 0) title = dn.slice(k + 1);
                    }
                    break;
                }
            }
        } catch (_) { }
    }
    if (title.length > 80) title = title.slice(0, 80);
    return { qid: qid, qname: title, fnum: fnum | 0 };
}

// ═══ 上游等待可视化（2026-10-01 A 方案：聚合细条）═══
// 背景：上游高峰期 TTFB 可达 15min，服务器每 25s 心跳保活 → 客户端三道防线全被合法绕过
//   → 楼层"假死"：钟在走、无报错、无输出（多客户机实锤）。本模块纯展示零副作用：
//   - 请求发出 → 1s 检查链；120s 无任何首字输出 → 任务坞亮「聚合等待细条」（N 个楼层只出一条，
//     展开明细逐行 ■ 停止 = 真停该楼层；✕ = 本轮静默，出现新等待楼层才再提示）
//   - 首字输出（agent-sse 置 _gwGotContent）/ 流结束 / 任何出口（_gwEndWait）→ 摘条自停
//   - 服务器 B+（qwait 心跳）部署后 _upstreamWaitSec = 上游权威等待秒数（取大显示）
//   不声称"排队"（证据不足）——"无响应"在任何真实原因下都成立，零误报。
var GW_WAIT_SHOW_SEC = 120;

function _gwCardId(ag) {
    return 'gw-wait-' + (ag._questId || 'q') + '-' + (ag._currentFloorNum || 'f');
}

function _gwRemoveCard(ag) {
    if (!ag || !ag._gwCardShown) return;
    try {
        var io = window.parent && window.parent.qqqideIoast;
        if (io && io.waitBar) io.waitBar.clear(_gwCardId(ag));
    } catch (_) { }
    ag._gwCardShown = false;
}

function _gwEndWait(ag) {
    if (!ag) return;
    ag._gwWaitStart = 0;
    ag._gwGotContent = false;
    _gwRemoveCard(ag);
}

function _gwWaitTick(ag) {
    if (!ag || !ag._gwWaitStart || ag._gwGotContent || ag._stopState !== 'sending') {
        if (ag) _gwRemoveCard(ag);
        if (ag && ag._gwUiTimer) { clearInterval(ag._gwUiTimer); ag._gwUiTimer = null; }
        return;
    }
    var localS = Math.floor((Date.now() - ag._gwWaitStart) / 1000);
    var waitS = Math.max(localS, ag._upstreamWaitSec || 0);
    if (waitS < GW_WAIT_SHOW_SEC) {
        if (ag._gwCardShown) _gwRemoveCard(ag);
        return;
    }
    try {
        var io = window.parent && window.parent.qqqideIoast;
        if (!io || !io.waitBar) return;
        io.waitBar.set(_gwCardId(ag), {
            text: _qq('ai.gwWait.rowLabel', '{0} 第 {1} 层', { 0: (ag._questId || '?'), 1: (ag._currentFloorNum || '?') }),
            durS: waitS,
            note: ag._upstreamWaitSec > 0 ? _qq('ai.gwWait.serverAck', '服务器确认等待中') : _qq('ai.gwWait.firstToken', '等待首字输出'),
            onStop: function () { try { ag.stop(); } catch (_) { } }
        });
        ag._gwCardShown = true;
    } catch (_) { }
}

function _gwStartWaitLoop(ag) {
    if (ag._gwUiTimer) clearInterval(ag._gwUiTimer);
    ag._gwUiTimer = setInterval(function () { _gwWaitTick(ag); }, 1000);
    _gwWaitTick(ag);
}

// ═══ 实时分段阶段机（唯一记账/写入口；消费端 = panel-clock.js _liveSegs）═══
// 阶段 = ag._livePhase { k: 'network' | 'ai' | 'other', t0 }（wall-clock ms）。
// 切换即「结算」：把上一阶段实测时长累加进 _floorTiming.networkMs / aiMs
//   （'other' 无独立桶 → 落饼图余量段）；非结算型打点（工具/本地）只换阶段。
// 打点：请求发出 → network；首字节到达 → ai；流结束 / 工具执行 / 本地处理 → other。
// 意义：饼图与悬停第一行在轮次进行中即可实时增长（等于累计值 + 进行中阶段未入账时长），
//   且任何阶段切换都不倒跳——轮次实测时长的入账全部归此一处，禁再散落 deferred 累加。
function _livePhaseSet(ag, kind) {
    if (!ag) return;
    var ph = ag._livePhase;
    var now = Date.now();
    if (ph && ph.t0 > 0 && ag._floorTiming) {
        var dt = now - ph.t0;
        if (dt > 0) {
            if (ph.k === 'ai') ag._floorTiming.aiMs = (ag._floorTiming.aiMs || 0) + dt;
            else if (ph.k === 'network') ag._floorTiming.networkMs = (ag._floorTiming.networkMs || 0) + dt;
        }
    }
    ag._livePhase = { k: kind, t0: now };
}

// ═══ 上下文硬墙自愈（2026-09-22 q263 f233 实锤）═══
// 背景：对话逼近 1M 窗口时请求总额 = prompt + max_tokens(恒 393216) 超窗 → 上游 400 →
//   楼层必死；恢复楼层携带同一超长对话 → 连环撞墙（f233/f234/f235 三连 http_400）。
// 三层自愈（均非破坏性：不改 messages / 不弹组 / 不弃历史）：
//   ① _capMaxTokensForCtx：主动帽——上一请求 usage 精确 prompt 计数 × 字符增长比外推本请求
//      prompt，max_tokens = min(申请值, 窗口 − 外推 − 安全余量)；正常楼层余量充足时零变化。
//   ② _sniffCtxOverflow + agent-loop 重试：上游 400 报文自带精确数字（"(M in the messages,
//      C in the completion)"）→ max_tokens = limit − M − 512 原样重试（精确必过）。
//   ③ _rsStripClosed：贴墙思考链剥离——默认输出帽首次被挤压（cap 绑定）即武装，把「已闭合
//      调用链」的 reasoning_content 从发送视图剥离（最后一条 assistant = 在飞链，永远原样
//      保留——q178 f29 教训）；仅改发送副本零落盘影响；上游若因 reasoning 报错自动熔断。
//      实证：落盘链（cleanConv/cleanHouses）本就剥离推理，恢复续跑在 Deep+Max 下常年无
//      400（q263 f238 实锤：463K prompt 装 f233 全部 294 条无推理消息，houses 1→56 零错误）；
//      差集实测：f233 死亡 prompt 656K − f238 重挂 463K = 193K tokens（= 被剥推理的量级）。
function _capMaxTokensForCtx(self, apiMessages, reqMaxTokens) {
    var out = reqMaxTokens;
    try {
        var CG = (typeof ContentGateway !== 'undefined') ? ContentGateway : null;
        if (!CG || !apiMessages || !apiMessages.length) return out;
        var lim = CG.CTX_MAX_TOKENS || 1048565;
        var safe = CG.MAX_TOKENS_SAFETY || 10000;
        var chars = 0;
        for (var i = 0; i < apiMessages.length; i++) {
            var m = apiMessages[i];
            if (!m) continue;
            if (typeof m.content === 'string') chars += m.content.length;
            if (m.reasoning_content) chars += m.reasoning_content.length;
            if (m.tool_calls) { try { chars += JSON.stringify(m.tool_calls).length; } catch (_) { } }
        }
        if (chars <= 0) return out;
        var est = 0;
        if (self._lastApiPromptTokens > 0 && self._lastApiPromptChars > 0) {
            // 比率外推：字符增长比 × 上次精确 token 数（token 密度自适应，免固定系数在高密度内容上的低估）
            est = Math.round(self._lastApiPromptTokens * chars / self._lastApiPromptChars);
        }
        var estLocal = Math.ceil(chars / (CG.CHAR_PER_TOKEN || 2.5));
        if (estLocal > est) est = estLocal;
        self._lastApiPromptChars = chars;  // 与下一响应 usage 精确值配对（供下轮比率外推）
        var cap = lim - est - safe;
        if (cap < 1024) cap = 1024;
        if (self._ctxMaxTokensOverride > 0 && self._ctxMaxTokensOverride < cap) cap = self._ctxMaxTokensOverride;
        if (cap < out) {
            try { self._log('◆ max_tokens cap: ' + out + ' → ' + cap + ' (est prompt ' + est + ' chars ' + chars + ')'); } catch (_) { }
            return cap;
        }
    } catch (_) { }
    return out;
}

// 解析上游 400 上下文超限报文的精确数字（上下文硬墙自愈的反馈回路；命中才写 self._ctxOverflow）
function _sniffCtxOverflow(self, text) {
    try {
        if (!text || typeof text !== 'string' || text.indexOf('context length') < 0) return;
        var m2 = text.match(/you requested (\d+) tokens \((\d+) in the messages, (\d+) in the completion\)/);
        if (!m2) return;
        var m1 = text.match(/maximum context length is (\d+) tokens/);
        var info = {
            limit: m1 ? parseInt(m1[1], 10) : 1048576,
            requested: parseInt(m2[1], 10),
            msgs: parseInt(m2[2], 10),
            completion: parseInt(m2[3], 10)
        };
        self._ctxOverflow = info;       // 待处理：agent-loop 精确修正 max_tokens 后原样重试
        self._lastCtxOverflow = info;   // 诊断快照（_buildDiagnosis 红框文案）
        // 用上游精确 msgs 校准本请求 token 计数（下一轮比率外推立即精确）
        try { self._lastApiPromptTokens = info.msgs; } catch (_) { }
        try { self._log('⚠ ctx-overflow captured: msgs=' + info.msgs + ' completion=' + info.completion + ' limit=' + info.limit); } catch (_) { }
    } catch (_) { }
}

// 贴墙思考链剥离（③）：发送视图剥离已闭合调用链的 reasoning_content——保留最后一条 assistant
//   （在飞链：缺 reasoning 有 400 前科 q178 f29，永远不动）；仅副本、不落盘（落盘链本就剥离）。
function _rsStripClosed(self, apiMessages) {
    try {
        var lastA = -1;
        for (var i = 0; i < apiMessages.length; i++) {
            var m = apiMessages[i];
            if (m && m.role === 'assistant') lastA = i;
        }
        if (lastA < 0) return apiMessages;
        var n = 0, chars = 0, changed = false;
        var out = new Array(apiMessages.length);
        for (var j = 0; j < apiMessages.length; j++) {
            var mm = apiMessages[j];
            if (mm && mm.role === 'assistant' && j !== lastA && typeof mm.reasoning_content === 'string' && mm.reasoning_content.length > 0) {
                var c = Object.assign({}, mm);
                delete c.reasoning_content;   // ★ 绝不原地改——conversation 共享引用，原件保持原样
                out[j] = c;
                n++; chars += mm.reasoning_content.length; changed = true;
            } else {
                out[j] = mm;
            }
        }
        if (changed) {
            try {
                self._log('✂ reasoning-strip: ' + n + ' closed-chain msgs, ' + Math.round(chars / 1000) + 'K chars off send view (last assistant kept)');
                if (typeof self._writeFileLog === 'function') self._writeFileLog('✂ reasoning-strip floor=' + ((self._ctx && self._ctx.totalFloors) || '?') + ' msgs=' + n + ' chars=' + chars);
            } catch (_) { }
        }
        return out;
    } catch (_) { return apiMessages; }
}

// 贴墙判定 + 楼层级粘性：cap 首次绑定（默认输出帽被挤压）即武装；本楼层此后恒剥（发送前缀
//   稳定，防每 house 翻转致缓存反复失效）；新楼层重新决议；_rsPoison 熔断后永不剥。
function _rsEngage(self, effMax, reqMax) {
    try {
        if (self._rsPoison) return false;
        var fl = (self._ctx && self._ctx.totalFloors) || 0;
        if (self._rsStrip && self._rsFloor === fl) return true;
        if (self._rsStrip && self._rsFloor !== fl) self._rsStrip = false;   // 新楼层重新决议
        if (effMax < reqMax) {
            self._rsStrip = true;
            self._rsFloor = fl;
            try { self._log('◆ reasoning-strip armed: cap ' + effMax + ' < req ' + reqMax + ' (floor ' + fl + ')'); } catch (_) { }
            return true;
        }
    } catch (_) { }
    return false;
}

// ---- 网关调用 ----
AgentLoop.prototype._callGateway = async function (messages, opts) {

    var self = this;
    self._lastGatewayError = 0;  // ★ 重置，防上一 floor 错误码污染 _exitReason
    self._lastGatewayMessage = '';  // ★ 重置延迟报错消息
    self._lastUpstreamErrorText = '';  // ★ 重置：上游 400 原文（每次调用重新采集）
    var onToken = opts.onToken;
    var onReasoning = opts.onReasoning;
    var onError = opts.onError;
    var tier = opts.tier || TIER_PRO;
    var noTools = opts.noTools || false;

    // ★ 主动预检：发请求前先修一遍孤儿 tool_calls，防 400
    //    优化：若 conversation 未变化且上次修复无发现，跳过（省 O(n) 扫描）
    var _convLen = (self.conversation && self.conversation.length) || 0;
    if (typeof self._repairOrphanedToolCalls === 'function' && (_convLen !== self._lastRepairLen || self._lastRepairHadWork)) {
        self._repairOrphanedToolCalls();
    }

    // ★ 兜底：在备用线路超过 5 分钟，本次请求尝试主线路
    var _gwTryingPrimary = (typeof _gwTryPrimary === 'function') ? _gwTryPrimary() : false;

    // ★ 号池：从 opts.token 获取初始 key，支持 429 自动切换
    var _currentToken = opts.token || '';

    // ★ 自带 API Key 通道（byok.js）判定：key 轮换 / 线路切换 / 欠费换 key 均为平台专属语义，BYOK 下全部跳过
    var _isByok = false;
    try { _isByok = !!(window.qqqByok && window.qqqByok.isActive && window.qqqByok.isActive(self._questId)); } catch (_) { }

    self.abortController = new AbortController();

    // ★ 自适应超时：唯一真理在 ContentGateway（content-gateway.js，现为 1000s 慢速兜底——深思考
    //   TTFB 12min+ 实测；hang 兜底真值 = HARD_FETCH_DEADLINE_MS 220s）。此处 98/180s 仅是
    //   ContentGateway 缺载时的兜底默认，勿据此推断运行时行为。
    var _deadlinePrimary = (typeof ContentGateway !== 'undefined' ? ContentGateway.FETCH_DEADLINE_PRIMARY_MS : 98000);
    var _deadlineFallback = (typeof ContentGateway !== 'undefined' ? ContentGateway.FETCH_DEADLINE_FALLBACK_MS : 180000);
    var _deadlineMs = (GATEWAY_URL === GATEWAY_URL_FALLBACK) ? _deadlineFallback : _deadlinePrimary;
    var _fetchDeadline = setTimeout(function () {
        if (self.abortController) {
            self._abortSource = 'fetch_deadline';
            self._log('⏰ fetch deadline ' + (_deadlineMs / 1000) + 's reached — aborting to prevent hang');
            self.abortController.abort();
        }
    }, _deadlineMs);
    // 包装：每次进入 retry 重置 deadline
    function _resetFetchDeadline() {
        clearTimeout(_fetchDeadline);
        _deadlineMs = (GATEWAY_URL === GATEWAY_URL_FALLBACK) ? _deadlineFallback : _deadlinePrimary;
        _fetchDeadline = setTimeout(function () {
            if (self.abortController) {
                self._abortSource = 'fetch_deadline';
                self._log('⏰ fetch deadline ' + (_deadlineMs / 1000) + 's reached — aborting to prevent hang');
                self.abortController.abort();
            }
        }, _deadlineMs);
    }

    // 注入动态上下文（叙事摘要 + 相关事实）
    // ★ 始终创建副本：时间上下文的 push 不能污染 self.conversation
    var apiMessages = messages.slice();
    // ★ only facts 提取楼层（_compressFloor）：发送视图剥离饼干消息（_biscuit）——提取视野 = 甲壳 + Z + fx
    //   + 📎喂料子弹；保留半段（rText，压缩瞬间已替换进饼干）绝不可进请求（q263 f188 实锤：F187 条目
    //   从饼干漏成 facts → 重复 + 抢密度/专注度）。纯发送视图过滤（filter 返回新数组）：不改 conversation /
    //   不改饼干本体 / body 建一次全重试与多 house 一致；非压缩楼层零影响。
    if (self._compressFloor) {
        apiMessages = apiMessages.filter(function (m) { return !(m && m._biscuit); });
    }
    // 提取最后一轮用户查询用于相关事实检索
    var lastUserQuery = '';
    for (var qi = messages.length - 1; qi >= 0; qi--) {
        var _qmsg = messages[qi];
        if (!_qmsg) continue;
        if (_qmsg.role === 'user') {
            lastUserQuery = typeof _qmsg.content === 'string' ? _qmsg.content : '';
            break;
        }
    }
    var dynamicCtx = (typeof self._buildDynamicContext === 'function') ? self._buildDynamicContext() : '';
    if (dynamicCtx) {
        // ★ 压缩历史作为独立 system 消息插在 persistent 消息之后、真实对话之前
        var insertIdx = self._persistentCount || 0;
        apiMessages.splice(insertIdx, 0, { role: 'system', content: dynamicCtx, _dynamic: true });
    }

    // ★ 2026-08-11: reasoning_content 必须原样回传（q178 f29 http_400 事故：thinking 模式上游
    //   校验 assistant 消息缺 reasoning_content → 400 invalid_request_error）。旧「净化」删除——
    //   agent-loop 现在把 reasoning_content 挂到 assistant 消息上，此处再 strip 会自毁修复。
    //   带宽成本：thinking 档的思维链会重复传输，这是 API 规范要求的正确性代价。

    // ★ 时间上下文已嵌在用户消息末尾（agent-loop.js send()），不在网关重复注入

    // 语言检测已移至 a1 审计按钮（后翻译方案），此处不再强制注入语言指令
    // ★ house_hint：每间 house 推理前 30 字，供服务器账单按 house 区分
    var houseHint = '';
    var _lh = self._houses[self._houses.length - 1];
    if (_lh && _lh.reasoning) {
        var _chars = Array.from(_lh.reasoning);
        houseHint = _chars.slice(0, 30).join('');
    } else if (_lh && _lh.type === 'guide_ack') {
        houseHint = '引导确认';
    }
    // ★ max_tokens 动态帽（2026-09-22 1M 硬墙修复，详文件头「上下文硬墙自愈」）：申请值恒
    //   393216 → prompt > 655K（= 窗口 − 393216）时请求总额必超窗 → 上游 400 → 楼层必死；
    //   现按精确外推收帽（余量充足时零变化），漏网者由 400 精确修正回路（agent-loop）兜底。
    var _reqMaxTokens = tier.maxTokens || ContentGateway.MAX_RESPONSE_TOKENS;
    var _effectiveMaxTokens = _capMaxTokensForCtx(self, apiMessages, _reqMaxTokens);
    // ★ 2026-09-22: 贴墙思考链剥离（硬墙自愈 ③）——cap 首绑即武装；剥离后重算帽（思考腾出的
    //   空间直接还给输出预算）。仅动发送副本：conversation / 落盘 / 恢复链路零影响。
    if (_rsEngage(self, _effectiveMaxTokens, _reqMaxTokens)) {
        apiMessages = _rsStripClosed(self, apiMessages);
        _effectiveMaxTokens = _capMaxTokensForCtx(self, apiMessages, _reqMaxTokens);
    }
    var body = {
        messages: apiMessages,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: _effectiveMaxTokens,
        floor_id: self._floorId,
        house_hint: houseHint
    };
    // ★ 楼层归属（任务编号 / 任务名 / 楼层编号）→ 服务端 floor_meta
    var _qinfo = _floorQuestInfo(self);
    if (_qinfo) {
        body.quest_id = _qinfo.qid;
        body.quest_name = _qinfo.qname;
        body.floor_num = _qinfo.fnum;
    }

    // ★ 始终发送工具定义：即使 noTools 为 true，也要传 tools 防止模型退化为文本格式
    if (typeof getTools === 'function') {
        var _tools = getTools();
        if (_tools && _tools.length) {
            body.tools = _tools;
            if (noTools) {
                body.tool_choice = 'none';
            }
        }
    }
    if (tier.thinking) body.thinking = tier.thinking;
    if (tier.effort) body.reasoning_effort = tier.effort;

    // ★ 自适应节流：距上次 API 调用不足 MIN_API_INTERVAL_MS 则等待
    var MIN_API_INTERVAL_MS = 600;
    var _now2 = performance.now();
    if (self._lastApiCallTs) {
        var _elapsedSinceLastCall = _now2 - self._lastApiCallTs;
        if (_elapsedSinceLastCall < MIN_API_INTERVAL_MS) {
            var _waitMs = MIN_API_INTERVAL_MS - _elapsedSinceLastCall;
            await new Promise(function (r) { setTimeout(r, _waitMs); });
            if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
        }
    }
    self._lastApiCallTs = performance.now();

    // ★ 上下文快照：对比本次与上次发送的消息，诊断缓存命中/未命中根因
    var _cacheDiag = null;
    if (self._billingDebug && apiMessages && apiMessages.length > 0) {
        _cacheDiag = _snapshotMessages(apiMessages, self._lastSentSnapshot);
        self._lastSentSnapshot = _cacheDiag.currSnapshot;
        self._lastCacheDiag = _cacheDiag;
    }

    var MAX_RETRIES = 3;  // ★ 同 URL 最多重试 3 次（第4次失败才考虑切线路）
    var MAX_KEY_ROTATIONS = 3;  // 最多切换 3 次 key
    var MAX_LINE_SWITCHES = 2;  // ★ 单次 _callGateway 最多切换 2 次线路（防 ping-pong）
    var _keyRotations = 0;
    var _lineSwitches = 0;
    var _ttfbAccum = 0;
    var _dBusyTried = 0;  // D 线并发满（429 D_BUSY）只补一次重试（禁落入通用 429 退避风暴）
    for (var retry = 0; retry <= MAX_RETRIES; retry++) {
        // ★ Stop 守卫：_stopCtrl 已 abort → 立即退出（替代散落 _floorKilled）
        if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
        _resetFetchDeadline();  // ★ 每次 retry 重置 deadline
        // ★ 2026-09-06 等待可视化：每轮请求起点（wall-clock）+ 重启 1s 检查链（幂等）
        self._gwWaitStart = Date.now();
        self._gwGotContent = false;
        self._upstreamWaitSec = 0;
        _gwStartWaitLoop(self);
        // ★ 每轮 retry 创建 _retryCtrl，级联到 _stopCtrl
        //   用户 Stop → _stopCtrl.abort() → 级联 → _retryCtrl.abort() → fetch 立即断
        self.abortController = new AbortController();
        self._stopCtrl.signal.addEventListener('abort', function () {
            // ★ Chromium 108: abortController.abort() 对 HTTP/2 死连接无效 → reader.cancel() 本地逃生
            try { if (self._sseReader) self._sseReader.cancel('user_stop'); } catch (_) { }
            try { self.abortController.abort(); } catch (_) { }
        }, { once: true });
        self._abortSource = '';  // ★ 重置探针
        // ★ 实时分段阶段：请求已发出 → 等首字节 = network（红）
        _livePhaseSet(self, 'network');
        try {
            var _fetchStart = performance.now();
            // ★ 经 AiGateway 统一执行 fetch（模型映射 + 线路选择 + auth）
            var resp;
            // ★ 硬超时守卫：Promise.race 保证 await 必定 resolve
            //   Chromium 108 HTTP/2 死连接上 AbortController.abort() 不生效 → fetch 永久挂死
            //   此 race 是唯一不依赖 abort 的逃生通道（abort 只作辅助信号，不依赖它生效）
            var _chatFetchPromise;
            if (typeof AiGateway !== 'undefined' && AiGateway.chatFetch) {
                _chatFetchPromise = AiGateway.chatFetch(body, {
                    token: _currentToken,
                    signal: self.abortController.signal,
                    tier: parseInt(tier.label) || 6,
                    isFallback: GATEWAY_URL === GATEWAY_URL_FALLBACK,
                    keySlot: self._questKeySlot,  // ★ quest 级固定 key，不随 URL 线路变化
                    questId: self._questId        // ★ Z 按任务：BYOK 判定取本任务的选择（后台任务不受面板切任务影响）
                });
            } else {
                // 兜底：AiGateway 未加载（不应发生）
                _chatFetchPromise = fetch(GATEWAY_URL, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + _currentToken,
                        'X-Floor-Id': self._floorId || ''
                    },
                    body: JSON.stringify(body),
                    signal: self.abortController.signal
                });
            }
            var _hardDeadlineMs = (typeof ContentGateway !== 'undefined' && typeof ContentGateway.HARD_FETCH_DEADLINE_MS === 'number') ? ContentGateway.HARD_FETCH_DEADLINE_MS : 220000;  // ★ 唯一真理源 220s，主备统一（防 ContentGateway 未热更时字段缺失）
            var _hardDeadlinePromise = new Promise(function (resolve) {
                setTimeout(function () {
                    resolve({ _hardDeadline: true, _msg: 'HARD_DEADLINE' });
                }, _hardDeadlineMs);
            });
            // ★ 2026-09-04 请求起点落盘（q257/q260 20min 静默事故）：旧实现只有失败路径（SSE error/HARD）落盘，
            //   请求何时发出、重试了几轮零痕迹 → 静默时无法区分卡在 网关前/fetch/SSE 哪一段。
            //   此点 fetch 已启动 + hard deadline 已武装，此后每 220s 必有 HARD 行 → 时间线可完整还原。
            try {
                if (typeof self._writeFileLog === 'function') {
                    self._writeFileLog('→ GW req floor=' + (self._ctx ? self._ctx.totalFloors : '?') + ' house=' + (self._houseIndex || '?') + ' retry=' + retry + ' line=' + (GATEWAY_URL === GATEWAY_URL_FALLBACK ? 'L2' : 'L1') + ' hd=' + Math.round(_hardDeadlineMs / 1000) + 's');
                }
            } catch (_) { }
            resp = await Promise.race([_chatFetchPromise, _hardDeadlinePromise]);
            if (resp && resp._hardDeadline) {
                // ★ HTTP/2 死连接：abort 已尝试（_fetchDeadline 触发过）但 Chromium 108 不响应
                //   唯一逃生：Promise.race 硬超时。
                //   ★ 2026-09-03 修复：旧实现直接 return null → 死连接属连接池级（同 URL
                //     重试无意义正确，但换 URL = 换连接池即可绕过）→ 永不换线 → 用户每次
                //     「继续任务」都再卡 220s 无限循环（q249 f2/f3 反复卡死 11:42→12:43 实锤）。
                //     现切线路重试一轮，两线皆 hang（网络服务级坏死）才结束楼层。
                var _hangMsg = '⏰ HARD fetch deadline ' + (_hardDeadlineMs / 1000) + 's — HTTP/2 connection hung, abort unresponsive (Chromium 108) → line switch attempt #' + (_lineSwitches + 1) + '/' + MAX_LINE_SWITCHES;
                self._log(_hangMsg);
                if (typeof self._writeFileLog === 'function') self._writeFileLog(_hangMsg);
                self._lastGatewayError = -1;  // ★ -1 跳过 SSE 无意义重试
                clearTimeout(_fetchDeadline);
                var _didHangSwitch = false;
                if (typeof _gwSwitch === 'function' && _lineSwitches < MAX_LINE_SWITCHES) {
                    if (GATEWAY_URL === GATEWAY_URL_PRIMARY) { _gwSwitch(true); _didHangSwitch = true; }
                    else if (GATEWAY_URL === GATEWAY_URL_FALLBACK) { _gwSwitch(false); _didHangSwitch = true; }
                }
                if (_didHangSwitch) {
                    _lineSwitches++;
                    retry = -1;
                    self._consecutiveFetchErrors = 0;
                    var _hangSwitchMsg = '  ↳ hang recovery: line switch #' + _lineSwitches + ' → ' + GATEWAY_URL.replace('https://', '').split('/')[0] + ' (new connection pool)';
                    self._log(_hangSwitchMsg);
                    if (typeof self._writeFileLog === 'function') self._writeFileLog(_hangSwitchMsg);
                    if (self._stopCtrl.signal.aborted) return null;
                    continue;
                }
                // ★ 两线皆 hang = 连接池/网络服务级坏死，同渲染进程继续也大概率复卡 → 明确提示刷新
                self._aiHangCount = (self._aiHangCount || 0) + 1;
                try {
                    if (window.__crashNet) window.__crashNet.throttled('ai-hang', 10000, { kind: 'ai-hang', count: self._aiHangCount, floor: self._ctx ? self._ctx.totalFloors : '?' });
                } catch (_) { }
                var _nowMs = Date.now();
                if (!self._hangQoastAt || _nowMs - self._hangQoastAt > 600000) {
                    self._hangQoastAt = _nowMs;
                    var _hangNote = self._aiHangCount >= 2 ? _qq('ai.gwWait.hangCount', '（第 {0} 次）', { 0: self._aiHangCount }) : '';
                    self._log('✗ HANG EXHAUSTED: both lines hung, count=' + self._aiHangCount + ' — suggest Ctrl+R');
                    try { if (window.parent && window.parent.qqqideQoast) window.parent.qqqideQoast.show(_qq('ai.gwWait.hangBroken', '网络通道疑似损坏{0}，已自动尝试全部线路。楼层已保存，建议 Ctrl+R 刷新窗口后点击「继续任务」', { 0: _hangNote }), { type: 'warning', duration: 9000 }); } catch (_) { }
                }
                self._lastGatewayMessage = _qq('ai.gw.hangTimeout', '连接超时（已自动尝试全部线路，对话完整保留，可点击「继续任务」重试）');
                self._exitReason = 'deadline';
                _gwEndWait(self);
                return null;
            }
            // ★ BYOK 通道标记（byok.js 在响应对象挂 _byokRoute）：本楼层以自带密钥服务
            //   → 楼层费用后缀 ' BYOK' + 详单行为标记依据（平台通道路径零影响）
            if (resp && resp._byokRoute) { self._floorByokUsed = true; self._floorByokRoute = resp._byokRoute; }
            var _ttfbMs = performance.now() - _fetchStart;
            _ttfbAccum += _ttfbMs;
            if (!resp.ok) {
                // ★ 2026-09-04 非 200 响应落盘：与 req start 行配对，静默事故可还原完整重试链
                try {
                    if (typeof self._writeFileLog === 'function') {
                        self._writeFileLog('✗ GW http ' + resp.status + ' floor=' + (self._ctx ? self._ctx.totalFloors : '?') + ' house=' + (self._houseIndex || '?') + ' retry=' + retry + ' ttfb=' + Math.round(_ttfbMs) + 'ms');
                    }
                } catch (_) { }
                var text = await resp.text();
                _sniffCtxOverflow(self, text);  // ★ 上下文超限精确数字捕获（HTTP 400 直返路径）
                // ★ reasoning-strip 熔断（防御性）：strip 后上游若仍抱怨 reasoning（落盘剥离链路
                //   已在 Deep+Max 下野生验证，理论不该发生）→ 本 quest 永久停剥，防连撞
                if (self._rsStrip && text && text.indexOf('reasoning') >= 0) {
                    self._rsPoison = true;
                    try { self._log('⚠ reasoning-strip poison: upstream error mentions reasoning — strip disabled for this quest'); } catch (_) { }
                }
                // ★ 从 Go 服务器 JSON 响应体提取人类可读消息（计费/配额等）— 优先，所有错误处理共享
                var _serverMsg = '';
                try {
                    var _json = JSON.parse(text || '{}');
                    _serverMsg = _json.error || _json.message || '';
                    if (_serverMsg && _serverMsg.length > 120) _serverMsg = _serverMsg.substring(0, 120) + '…';
                } catch (_) { }
                // ★ 一键部署容忍：502/503/504 = 服务器正在重启（停启 ≈20s）→ 窗口内原样重试，
                //   不切线路（两线同机，切了也白切 + 弹提示）、不耗 retry 预算；窗口耗尽才落回下方原终态。
                //   BYOK 直连用户端点不在此列（那是用户侧服务，不是我们的部署窗）。
                if (!_isByok && ContentGateway.HttpError.isGatewayDown(resp.status) && _gwRestartTolerate(self)) {
                    var _tolElapsed1 = Math.round((Date.now() - self._gwRestartSince) / 1000);
                    self._log('⏳ gateway ' + resp.status + ' (server restarting?) — retry in ' + (GW_RESTART_RETRY_MS / 1000) + 's [' + _tolElapsed1 + 's/' + (GW_RESTART_TOLERANCE_MS / 1000) + 's]');
                    if (typeof self._writeFileLog === 'function') self._writeFileLog('⏳ GW ' + resp.status + ' deploy-tolerance retry ' + _tolElapsed1 + 's/' + (GW_RESTART_TOLERANCE_MS / 1000) + 's floor=' + (self._ctx ? self._ctx.totalFloors : '?'));
                    clearTimeout(_fetchDeadline);
                    await new Promise(function (r) { setTimeout(r, GW_RESTART_RETRY_MS); });
                    if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                    retry = -1;
                    continue;
                }
                // ★ 未成年人模式每日上限（429 MINOR_TIME_LIMIT）：楼层终态（禁换 key、禁重试）
                //   —— 服务端 aiAgeGate 返回该码；不拦就会被下面当成限流换 key / 退避重试
                if (resp.status === 429 && _json && _json.code === 'MINOR_TIME_LIMIT') {
                    self._lastGatewayError = 429;
                    self._sendTerminated = true;
                    self._exitReason = 'minor_time_limit';
                    self._lastGatewayMessage = _qq('ai.age.minorTimeLimit', '未成年人模式每日累计使用已达 2 小时，请明日再试');
                    clearTimeout(_fetchDeadline);
                    _gwEndWait(self);
                    return null;
                }
                // ★ D 线并发满（429 D_BUSY）：只在服务端排队超时才会出现 → 最多补一次重试（服务端再排 ≤20s）；
                //   第二次仍满 = 楼层终态，把服务端原文如实上屏并停止（旧：被当普通 429 → 换 key + 4 轮退避 × 60s
                //   排队 = 最坏 5 分钟静默等待，且最后只显示“请求过于频繁”）
                if (!_isByok && resp.status === 429 && _json && _json.code === 'D_BUSY') {
                    if (_dBusyTried < 1) {
                        _dBusyTried++;
                        retry = -1;  // 不耗常规重试预算
                        self._log('  gateway 429 D_BUSY → retry once');
                        if (typeof self._writeFileLog === 'function') self._writeFileLog('↻ GW 429 D_BUSY retry-once floor=' + (self._ctx ? self._ctx.totalFloors : '?'));
                        if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                        continue;
                    }
                    self._lastGatewayError = 429;
                    self._lastHttpStatus = 429;
                    self._exitReason = 'd_busy';
                    self._sendTerminated = true;
                    self._lastGatewayMessage = _serverMsg || _qq('ai.gw.tooFrequent', '请求过于频繁，请稍后再试');
                    clearTimeout(_fetchDeadline);
                    _gwEndWait(self);
                    return null;
                }
                // ★ 429 限流：先换 key slot（0 → 1，与 402 同一套机制），换到就重来；
                //   两把都在限流 → 落入下方普通退避重试（自带密钥无 slot 可换 → 直接退避）
                if (!_isByok && resp.status === 429 && _keyRotations < MAX_KEY_ROTATIONS && self._questKeySlot === 0) {
                    _keyRotations++;
                    self._questKeySlot = 1;
                    retry = -1;  // 重置重试计数（新 key 新机会）
                    var _rotateWait = 1000;
                    self._log('  gateway 429 → key slot switched to 1, retry in ' + _rotateWait + 'ms');
                    await new Promise(function (r) { setTimeout(r, _rotateWait); });
                    if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                    continue;
                }
                if (ContentGateway.HttpError.isRetryable(resp.status) && retry < MAX_RETRIES) {
                    // ★ 502/503/504: retry 前半段重试同 URL（可能瞬态），后半段切线路
                    if (ContentGateway.HttpError.isGatewayDown(resp.status)) {
                        if (retry < Math.floor(MAX_RETRIES / 2)) {
                            var waitMsGw = 2000 * Math.pow(2, retry);
                            self._log('  gateway ' + resp.status + ' retry #' + (retry + 1) + ' in ' + waitMsGw + 'ms (transient?)');
                            await new Promise(function (r) { setTimeout(r, waitMsGw); });
                            if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                            continue;
                        }
                        // 后半段重试 → 跳过 retry，落入下方线路切换
                    } else {
                        var waitMsGw = 3000 * Math.pow(2, retry);
                        self._log('  gateway ' + resp.status + ' retry #' + (retry + 1) + ' in ' + waitMsGw + 'ms');
                        await new Promise(function (r) { setTimeout(r, waitMsGw); });
                        if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                        continue;
                    }
                }
                // ★ SD 系统闸门（年龄申报 / 任意阻塞式交互）：428 + NEED_* → 跑一场 SD 会话 → 原样重试
                //   只有带 X-AgeUI:1 的新客户端会拿到 428（老客户端直通）
                var _sdKind = resp.status === 428 ? _gateKindOf(_json) : '';
                if (_sdKind) {
                    var _sdR = await _awaitSdGate(self, _sdGateAsk(_json));
                    if (_sdR.aborted) { clearTimeout(_fetchDeadline); return null; }
                    if (_sdR.ok) {
                        retry = -1;  // 回执 ok → 原样重试，不耗重试预算
                        continue;
                    }
                    self._lastGatewayError = 428;
                    self._exitReason = _sdKind === 'age' ? 'age_declare_declined' : 'sd_gate_declined';
                    self._sendTerminated = true;
                    self._lastGatewayMessage = _sdKind === 'age'
                        ? _qq('ai.age.needDeclare', '首次使用生成式功能需先申报是否已满 18 周岁')
                        : (_serverMsg || _qq('ai.gw.needAction', '请先完成所需的确认后再继续'));
                    clearTimeout(_fetchDeadline);
                    _gwEndWait(self);
                    return null;
                }

                // ★ 402：账号级欠费（服务器 INSUFFICIENT_GE）= 楼层终态（2026-09-17 修复）
                //   旧实现 return null 时漏设 _lastGatewayError → agent-loop 误判「网络掉线」无限自动重试
                //   （实锤：账户欠费后 718 发 / 32 分钟风暴，只能靠 20min 停滞看门狗强杀）；
                //   欠费换 key slot 亦无意义——slot 只切平台上游 key，改不了用户余额。
                if (resp.status === 402) {
                    var _geEmpty = !!(_json && _json.code === 'INSUFFICIENT_GE');
                    if (_isByok || _geEmpty) {
                        self._lastGatewayError = 402;  // ★ 必设：防 agent-loop 当网络掉线无限重试
                        self._sendTerminated = true;
                        self._exitReason = _geEmpty ? 'insufficient_ge' : 'http_' + resp.status;
                        if (_isByok && !_geEmpty) {
                            self._lastGatewayMessage = _serverMsg || _qq('ai.byok.balance', '你的 API Key 余额不足（自带密钥）');
                        } else {
                            self._lastGatewayMessage = (_serverMsg || _qq('ai.gw.geInsufficient', 'ge 余额不足，请赞助'))
                                + _qq('ai.gw.geTopupHint', '（充值后点击「继续任务」可从断点续跑）');
                        }
                        clearTimeout(_fetchDeadline);  // ★ 全路径清理（防幽灵中断）
                        _gwEndWait(self);
                        return null;
                    }
                    if (self._questKeySlot === 0) {
                        self._questKeySlot = 1;
                        self._log('  key depleted — switched to fallback key (slot 1), cache reset unavoidable');
                        retry = -1;
                        continue;
                    }
                    // 两把 key 都欠费（历史语义兜底：非 INSUFFICIENT_GE 的 402）
                    self._lastGatewayError = 402;  // ★ 必设：防无限重试风暴
                    clearTimeout(_fetchDeadline);  // ★ 全路径清理（防幽灵中断）
                    self._exitReason = 'http_' + resp.status;
                    self._lastGatewayMessage = _serverMsg || _qq('ai.gw.keysDepleted', 'AI 服务暂时未可用，请稍后再试（所有 API key 余额已耗尽）');
                    _gwEndWait(self);
                    return null;
                }

                // ★ 二次认证裁决（2026-08-26）：401 + code=SECOND_AUTH_REQUIRED → 自动触发正常登录流程（同右上角登录按钮）
                if (resp.status === 401 && _json && _json.code === 'SECOND_AUTH_REQUIRED') {
                    self._lastHttpStatus = 401;
                    self._lastGatewayError = 401;
                    self._exitReason = 'second_auth_required';
                    self._sendTerminated = true;
                    self._lastGatewayMessage = _qq('ai.secondAuth.continueMsg', '需进行二次认证，完成验证后即可继续使用');
                    try {
                        if (window.parent && window.parent.qqqLogin && window.parent.qqqLogin.login) {
                            window.parent.qqqLogin.login();
                        } else if (window.parent && window.parent.qqqideQoast) {
                            window.parent.qqqideQoast.show(_qq('ai.secondAuth.qoast', '需进行二次认证：请点击右上角登录按钮完成验证'), { type: 'warn', duration: 0 });
                        }
                    } catch (_) {}
                    clearTimeout(_fetchDeadline);  // ★ 全路径清理（防幽灵中断：漏 clear → 1000s 后炸掉任意在飞请求）
                    _gwEndWait(self);
                    return null;
                }
                var friendly = resp.status === 401 ? (_isByok ? (_serverMsg || _qq('ai.byok.authFail', '自带密钥认证失败（API Key 无效或无权限）')) : _qq('ai.gw.authFail', '认证失败，请检查 Token'))
                    : resp.status === 402 ? (_serverMsg || _qq('ai.gw.geInsufficient', 'ge 余额不足，请赞助'))
                        : resp.status === 429 ? _qq('ai.gw.tooFrequent', '请求过于频繁，请稍后再试')
                            : ContentGateway.HttpError.isGatewayDown(resp.status)
                                ? (_serverMsg
                                    ? _serverMsg + ' (' + resp.status + ')'
                                    : _qq('ai.gw.serviceUnavailable', '服务暂时不可用 ({0}) — 可能是计费/配额耗尽或服务器过载', { 0: resp.status }))
                                : (_serverMsg || 'Server error (' + resp.status + ')');
                try { if (window.parent && window.parent.qqqideQoast) window.parent.qqqideQoast.show(friendly, { type: resp.status === 429 ? 'warning' : 'error' }); } catch (_) { }
                // ★ 502/503/504: 切线路（带防 ping-pong）
                if (ContentGateway.HttpError.isGatewayDown(resp.status)) {
                    self._lastGatewayError = resp.status;
                    clearTimeout(_fetchDeadline);
                    var _didSwitch502 = false;
                    if (_gwTryingPrimary) {
                        if (typeof _gwPrimaryFailed === 'function') _gwPrimaryFailed();
                        _gwTryingPrimary = false;
                        _didSwitch502 = true;
                    } else if (typeof _gwSwitch === 'function') {
                        if (GATEWAY_URL === GATEWAY_URL_PRIMARY) {
                            _gwSwitch(true);  // → 备用
                            _didSwitch502 = true;
                        } else if (GATEWAY_URL === GATEWAY_URL_FALLBACK && _lineSwitches < MAX_LINE_SWITCHES) {
                            _gwSwitch(false);  // ★ 备用也挂了 → 切回主线路
                            _didSwitch502 = true;
                        }
                    }
                    if (_didSwitch502 && _lineSwitches < MAX_LINE_SWITCHES) {
                        _lineSwitches++;
                        retry = -1;
                        self._log('  ↳ line switch #' + _lineSwitches + ' (HTTP ' + resp.status + ') → ' + GATEWAY_URL);
                        continue;
                    }
                    // 无可切换线路 或 已达切换上限 → 交给上层 auto-repair 处理
                    self._exitReason = 'http_' + resp.status;
                    self._lastGatewayMessage = friendly + (_isByok ? '' : _qq('ai.gw.allLinesDown', '，所有线路均未可达'));


                    // ★ 不在此处 onError / _sendTerminated — 让 agent loop 的 auto-repair 先尝试修复
                    _gwEndWait(self);
                    return null;
                }
                // ★ 其他 HTTP 错误（401/402/429等）— 终端错误，统一延迟报错
                self._lastHttpStatus = resp.status;
                self._lastGatewayError = resp.status;  // ★ 标记错误码，防 agent-loop 无意义重试
                self._exitReason = 'http_' + resp.status;
                clearTimeout(_fetchDeadline);
                self._sendTerminated = true;  // ★ 标记终止
                self._lastGatewayMessage = friendly + ' Conversation saved.';
                // ★ 不在此处调 onError — 静默返回 null，交给 agent-loop 统一调（防双重报错）
                _gwEndWait(self);
                return null;
            }

            var _serverDateHdr = resp.headers.get('Date');
            if (_serverDateHdr) {
                self._serverDrift = new Date(_serverDateHdr).getTime() - Date.now();
                // 单调时钟锚点：performance.now() 不受系统时间/变速齿轮影响
                var anchor = {
                    perfNow: performance.now(),
                    utcMs: new Date(_serverDateHdr).getTime()
                };
                window._serverTimeAnchor = anchor;
                // 推送父窗口（shell 状态栏），作为最高优先级时间源
                try {
                    if (window.parent && window.parent !== window) {
                        window.parent._sseTimeAnchor = anchor;
                    }
                } catch (_) { }
            }
            self._log('✓ gateway ' + resp.status + ' streaming...');
            clearTimeout(_fetchDeadline);  // ★ SSE 流开始，取消 fetch deadline
            // ★ 实时分段阶段：首字节到达 → 流式接收 = ai（绿）
            _livePhaseSet(self, 'ai');
            var _result = await self._parseSSE(resp.body, onToken, onReasoning);
            _gwEndWait(self);  // ★ 流结束（成败皆清）：摘卡，等待态归零
            // ★ 实时分段阶段：流结束 → 回本地处理（工具/组装 = 余量）
            _livePhaseSet(self, 'other');
            if (_result) {
                // ★ 部署容忍收口：拿到完整响应 → 清窗口锚（下一次故障重新计时）
                if (self._gwRestartSince && !_result._truncatedByError) {
                    try { self._log('✓ gateway back after ' + Math.round((Date.now() - self._gwRestartSince) / 1000) + 's — floor continues'); } catch (_) { }
                    if (typeof self._writeFileLog === 'function') self._writeFileLog('✓ GW recovered after ' + Math.round((Date.now() - self._gwRestartSince) / 1000) + 's outage');
                    self._gwRestartSince = 0;
                }
                _result._ttfbMs = _ttfbAccum;
                _result._streamMs = _result._streamMs || 0;
                self._synthByokBilling(_result);  // ★ BYOK：从上游 usage 合成详单口径（平台事件缺位时）
            } else if (self._sseError) {
                // ★ SSE 流中断（非 AbortError）= 连接断开
                //    把错误详情写入 _lastGatewayMessage，避免 UI 显示泛泛的 "Unexpected response"
                self._lastGatewayMessage = 'SSE connection lost: ' + (self._sseError.message || 'unknown');
                self._log('✗ ' + self._lastGatewayMessage);
                self._sseError = null;
            }
            self._consecutiveFetchErrors = 0;  // ★ 整个 fetch+SSE 周期成功后才清零
            // （CHAR_PER_TOKEN 为恒定估算系数，禁运行时校准 — 铁律附录表2）

            // ★ 兜底：尝试主线路成功 → 正式切回
            if (_gwTryingPrimary && typeof _gwSwitch === 'function') {
                _gwSwitch(false);  // 切回主线路 + qoast 提示
            }
            clearTimeout(_fetchDeadline);
            return _result;
        } catch (err) {
            _gwEndWait(self);  // ★ 任何异常出口先清等待态（1s tick 内摘卡自停）
            // ★ 实时分段阶段：异常退出 → 回本地处理（防阶段悬挂在 ai/network）
            _livePhaseSet(self, 'other');
            if (err.name === 'AbortError') {
                clearTimeout(_fetchDeadline);
                self._log('■ aborted');
                if (self._guidePending) {
                    self._abortedByGuide = true;
                    return { _abortedForGuide: true };
                }
                // ★ Stop 闭环：用户 Stop 引起的 abort → 不做任何恢复，直接返回
                if (self._stopState === 'stopping') {
                    self._exitReason = 'user_kill';
                    self._log('■ user stopped — no recovery');
                    return null;
                }
                // ★ 非引导中断 = 看门狗/超时/网络问题
                // 设置探针：区分 abort 来源
                if (self._abortSource === 'stream_watchdog') self._exitReason = 'watchdog_stream';
                else if (self._abortSource === 'fetch_deadline') self._exitReason = 'deadline';
                else self._exitReason = 'unknown';

                // ★ 超时桩日志：记录本次 abort 的完整上下文
                var _abortCtx = {
                    source: self._exitReason,
                    panel: (typeof _panelId !== 'undefined' ? _panelId : '?'),
                    floor: self._ctx.totalFloors,
                    house: self._houseIndex,
                    url: GATEWAY_URL,
                    retry: retry,
                    abortRetries: (self._abortRetries || 0),
                    lineSwitches: _lineSwitches,
                    elapsed: Math.round(performance.now() - (_fetchStart || 0))
                };
                var _abortSummary = '⏰ ABORT [' + _abortCtx.source + '] panel=' + _abortCtx.panel + ' floor=' + _abortCtx.floor + ' house=' + _abortCtx.house + ' url=' + _abortCtx.url.replace('https://', '').split('/')[0] + ' retry=' + _abortCtx.retry + '/' + MAX_RETRIES + ' abortRetries=' + _abortCtx.abortRetries + ' lineSwitches=' + _abortCtx.lineSwitches + '/' + MAX_LINE_SWITCHES + ' elapsed=' + _abortCtx.elapsed + 'ms';
                self._log(_abortSummary);
                if (typeof self._writeFileLog === 'function') self._writeFileLog(_abortSummary);

                // ★ 超时恢复：先同 URL 退避重试（最多 3 次），再切线路
                // ★ Stop 守卫：用户点停止后立即退出，不做任何恢复
                if (self._stopCtrl.signal.aborted) {
                    self._log('■ abort recovery skipped: user killed');
                    clearTimeout(_fetchDeadline);
                    return null;
                }
                self._abortRetries = (self._abortRetries || 0) + 1;
                if (self._abortRetries <= 3) {
                    var _abortWait = 2000 * Math.pow(2, self._abortRetries - 1);  // 2s, 4s, 8s
                    var _retryMsg = '  ⏳ abort retry #' + self._abortRetries + '/3 in ' + (_abortWait / 1000) + 's (same URL: ' + GATEWAY_URL.replace('https://', '').split('/')[0] + ')';
                    self._log(_retryMsg);
                    if (typeof self._writeFileLog === 'function') self._writeFileLog(_retryMsg);
                    // ★ 退避等待归入网络时间（红）——阶段机结算
                    _livePhaseSet(self, 'network');
                    await new Promise(function (r) { setTimeout(r, _abortWait); });
                    if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                    continue;  // 回到 retry 循环顶部，同 URL 重试
                }
                self._abortRetries = 0;
                // 同 URL 重试 3 次仍超时 → 切线路
                if (typeof _gwSwitch === 'function' && _lineSwitches < MAX_LINE_SWITCHES) {
                    var _oldUrl = GATEWAY_URL.replace('https://', '').split('/')[0];
                    if (GATEWAY_URL === GATEWAY_URL_PRIMARY) {
                        _gwSwitch(true);
                        _lineSwitches++;
                    } else if (GATEWAY_URL === GATEWAY_URL_FALLBACK) {
                        _gwSwitch(false);
                        _lineSwitches++;
                    }
                    retry = -1;
                    self._consecutiveFetchErrors = 0;
                    var _newUrl = GATEWAY_URL.replace('https://', '').split('/')[0];
                    var _switchMsg = '  ↳ abort recovery: line switch #' + _lineSwitches + '/' + MAX_LINE_SWITCHES + ' ' + _oldUrl + ' → ' + _newUrl;
                    self._log(_switchMsg);
                    if (typeof self._writeFileLog === 'function') self._writeFileLog(_switchMsg);
                    if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                    continue;
                }
                // ★ 所有恢复手段耗尽 → 记录最终失败
                var _finalMsg = '✗ TIMEOUT EXHAUSTED: all ' + MAX_LINE_SWITCHES + ' line switches + 3 abort retries per URL exhausted. Final URL=' + GATEWAY_URL.replace('https://', '').split('/')[0] + ' panel=' + (typeof _panelId !== 'undefined' ? _panelId : '?') + ' floor=' + self._ctx.totalFloors;
                self._log(_finalMsg);
                if (typeof self._writeFileLog === 'function') self._writeFileLog(_finalMsg);
                var _errDetail = 'Connection timed out. Retried 3x + switched 2x lines. All recovery exhausted.';
                if (self._abortSource) _errDetail += ' Trigger: ' + self._abortSource + '.';
                _errDetail += ' Conversation saved.';
                self._lastGatewayMessage = _errDetail;
                return null;
            }
            var msg = err.message || '';
            _sniffCtxOverflow(self, msg);  // ★ 上下文超限精确数字捕获（硬墙自愈反馈回路）
            if (self._rsStrip && msg && msg.indexOf('reasoning') >= 0) { self._rsPoison = true; try { self._log('⚠ reasoning-strip poison (fetch): ' + String(msg).slice(0, 160)); } catch (_) { } }

            // ★ AI 上游错误（400/422）：请求体/上下文有问题，重试/切线路均无效 → 直接返回 null
            if (self._lastGatewayError === 400 || self._lastGatewayError === 422) {
                self._log('  AI upstream ' + self._lastGatewayError + ' — unrecoverable, skipping retries');
                clearTimeout(_fetchDeadline);
                self._exitReason = 'http_' + self._lastGatewayError;
                // ★ 上游原文留存：auto-repair 需按真因分流（上下文硬墙 / 推理回传 / 孤儿 tool 各不同修法）
                self._lastUpstreamErrorText = String(msg || '').slice(0, 2000);
                self._lastGatewayMessage = 'AI upstream returned ' + self._lastGatewayError + ' (bad request or context limit). Auto-repair attempted.';
                return null;
            }

            // ★ 402（key 欠费）：切换 key slot（自带密钥无 key 可换 → 直接如实报错）
            if (self._lastGatewayError === 402) {
                if (_isByok) {
                    clearTimeout(_fetchDeadline);
                    self._exitReason = 'http_402';
                    self._lastGatewayMessage = _qq('ai.byok.balance', '你的 API Key 余额不足（自带密钥）');
                    return null;
                }
                if (self._questKeySlot === 0) {
                    self._questKeySlot = 1;
                    self._log('  key depleted — switched to fallback key (slot 1)');
                    retry = -1;
                    clearTimeout(_fetchDeadline);
                    continue;
                }
                self._log('  AI upstream 402 — both keys depleted');
                clearTimeout(_fetchDeadline);
                self._exitReason = 'http_402';
                self._lastGatewayMessage = _qq('ai.gw.keysDepleted', 'AI 服务暂时未可用，请稍后再试（所有 API key 余额已耗尽）');
                return null;
            } else {
                var _isHttp2Like = msg.indexOf("ERR_HTTP2") >= 0
                    || msg.indexOf("ERR_CONNECTION_CLOSED") >= 0
                    || msg === 'Failed to fetch'
                    || msg.indexOf('network error') >= 0;

                // ★ 一键部署容忍：传输层失败（连接被拒/重置、流被切断）同样按「服务器暂时不在」处理——
                //   窗口内原样重试（不切线路、不弹提示）；窗口耗尽才落回下方原逻辑。
                if (!_isByok && !self._lastGatewayError && _gwIsTransportErr(msg) && _gwRestartTolerate(self)) {
                    var _tolElapsed2 = Math.round((Date.now() - self._gwRestartSince) / 1000);
                    self._log('⏳ gateway transport error (' + String(msg).slice(0, 80) + ') — retry in ' + (GW_RESTART_RETRY_MS / 1000) + 's [' + _tolElapsed2 + 's/' + (GW_RESTART_TOLERANCE_MS / 1000) + 's]');
                    if (typeof self._writeFileLog === 'function') self._writeFileLog('⏳ GW transport deploy-tolerance retry ' + _tolElapsed2 + 's/' + (GW_RESTART_TOLERANCE_MS / 1000) + 's floor=' + (self._ctx ? self._ctx.totalFloors : '?') + ' msg=' + String(msg).slice(0, 80));
                    _livePhaseSet(self, 'network');
                    await new Promise(function (r) { setTimeout(r, GW_RESTART_RETRY_MS); });
                    if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                    retry = -1;
                    continue;
                }

                if (retry < MAX_RETRIES) {
                    // ★ HTTP/2 连接级错误：优先切线路（连接池问题不会因重试恢复）
                    if (_isHttp2Like && retry >= Math.floor(MAX_RETRIES / 2)) {
                        var _h2Msg = '  HTTP/2-like error (retry ' + retry + '/' + MAX_RETRIES + '), skipping remaining → line switch | msg=' + msg + ' | panel=' + (typeof _panelId !== 'undefined' ? _panelId : '?');
                        self._log(_h2Msg);
                        if (typeof self._writeFileLog === 'function') self._writeFileLog(_h2Msg);
                        // 不 continue，直接落入下方线路切换逻辑
                    } else {
                        var waitMsF = _isHttp2Like ? 2000 : 1000;  // HTTP/2 多等 1s 让 Chromium 回收连接
                        self._log('  fetch error retry #' + (retry + 1) + ' in ' + waitMsF + 'ms: ' + msg);
                        await new Promise(function (r) { setTimeout(r, waitMsF); });
                        if (self._stopCtrl.signal.aborted) { clearTimeout(_fetchDeadline); return null; }
                        continue;
                    }
                }
            } // end else (non-402)

            // 重试耗尽 — 先尝试切换线路，最后手段才 reload
            clearTimeout(_fetchDeadline);
            self._consecutiveFetchErrors = (self._consecutiveFetchErrors || 0) + 1;
            self._lastFetchError = msg;
            if (self._lastGatewayError) {
                self._exitReason = 'http_' + self._lastGatewayError;
            } else {
                self._exitReason = 'fetch_error';
            }
            var _exhaustedMsg = '✗ fetch exhausted: ' + msg + ' (consecutive=' + self._consecutiveFetchErrors + ', panel=' + (typeof _panelId !== 'undefined' ? _panelId : '?') + ')';
            self._log(_exhaustedMsg);
            if (typeof self._writeFileLog === 'function') self._writeFileLog(_exhaustedMsg);

            // ★ 线路切换决策（带防 ping-pong 计数器）
            var _canSwitchUrl = false;
            if (_gwTryingPrimary) {
                // 尝试主线路失败 → 无声退回备用
                if (typeof _gwPrimaryFailed === 'function') _gwPrimaryFailed();
                _gwTryingPrimary = false;  // 已退回备用
                _canSwitchUrl = true;
            } else if (typeof _gwSwitch === 'function') {
                if (GATEWAY_URL === GATEWAY_URL_PRIMARY) {
                    // 主线路连接坏 → 切备用 + qoast 提示
                    _gwSwitch(true);
                    _canSwitchUrl = true;
                } else if (GATEWAY_URL === GATEWAY_URL_FALLBACK) {
                    // ★ 备用线路也失败 → 尝试切回主线路（不自锁）
                    _gwSwitch(false);
                    _canSwitchUrl = true;
                }
            }
            // ★ 网络耗尽：绝不 reload（毁 DOM 毁计时器毁一次渲染铁律）
            // 恢复策略：线路切换 > 静默返回 null（agent loop 自然结束楼层，对话完整保留）
            if (_canSwitchUrl && _lineSwitches < MAX_LINE_SWITCHES) {
                _lineSwitches++;
                retry = -1;
                self._consecutiveFetchErrors = 0;
                var _switchMsg = '  ↳ line switch #' + _lineSwitches + ' → ' + GATEWAY_URL + ' (panel=' + (typeof _panelId !== 'undefined' ? _panelId : '?') + ', floor=' + self._ctx.totalFloors + ')';
                self._log(_switchMsg);
                if (typeof self._writeFileLog === 'function') self._writeFileLog(_switchMsg);
                continue;
            }
            // 无可切换线路 或 已达切换上限 → 交给上层处理
            if (!self._lastGatewayMessage) {
                // ★ 如果 _lastGatewayError 已设（SSE/上游错误），优先用原始错误消息，不套泛泛网络失败壳
                if (self._lastGatewayError && msg && msg !== 'Failed to fetch' && msg.indexOf('Network request failed') < 0) {
                    self._lastGatewayMessage = msg + _qq('ai.gw.retriedSuffix', '（已重试{0}次 + 切换{1}条线路，对话已保存）', { 0: MAX_RETRIES, 1: MAX_LINE_SWITCHES });
                } else {
                    var _errDet = 'Network request failed. Retried ' + MAX_RETRIES + 'x + switched ' + MAX_LINE_SWITCHES + 'x lines. All recovery exhausted.';
                    if (msg) _errDet += ' Error: ' + msg + '.';
                    _errDet += ' Conversation preserved.';
                    self._lastGatewayMessage = _errDet;
                }
            }


            // ★ 不在此处 onError / _sendTerminated — 让 agent loop 统一处理
            return null;
        }
    } // retry loop
    // ★ 兜底（理论不可达——循环内一切出口均 return/continue）：最终防漏网清定时器 + 空返回
    clearTimeout(_fetchDeadline);
    return null;
};
