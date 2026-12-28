// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// panel-sched.js — 定时发送（第三个发送通道）
//
// 三条通道并列，共用同一条 per-quest 串行链（_enqueueSend），互不抢占：
//   ① Send（立即：Enter / 左键）② Queue（排队：队列钮）③ Schedule（定时：右键 Send）
//
// 为什么需要第三条：前两条只能表达「现在」或「一有空就发」。真正缺的是
//   「内容我现在就写好，但必须在某个未来时刻才出现」——例如明早的日报、会前 10 分钟的提醒。
//
// ★ 铁律（改这里先读）
//  ① 时间必须活在盘上，不活在定时器里：唯一真理 = {项目}/_qqq/scheduled/sends.json。
//     壳层日程只是「唤醒闹钟」（加速器）——窗口关掉 / 机器重启 / 定时器被浏览器节流，
//     到点仍然发出（补发语义）。盘上没有的东西，就等于没发生过。
//  ② 到点必达或必有交代：每一条最终只有五种形态 —— pending / firing / blocking /
//     missed / cancelled，前三种必然收敛（自动重试），后两种必有可见交代。
//     禁静默丢弃（沉默 = 事故）。
//  ③ 定时发送绝不碰编辑框：载荷 = 右键那一刻的冻结快照（文字 + 图片各自独立落盘），
//     到点只按快照建楼。那一刻用户在打什么草稿、贴了什么图，与它无关。
//  ④ 同一条只发一次：跨面板认领（parent.__qqq_schedClaim，同线程同步置位）+ 盘上状态双闸；
//     发之前一律重读盘（防另一个面板刚撤销）。
//  ⑤ 图片是文件不是 base64：快照图落 {项目}/_qqq/scheduled/{sid}/img_N.png，
//     写盘成功之后才清编辑条 —— 任何一步失败，编辑条一个字节都不动。
//  ⑥ 一切拒绝必有可见反馈：闸门拒结 → blocking + 原因上屏 + 自动重试，永不「按了没反应」。
//  ⑦ 后台任务也要真身：目标 quest 的 agent 若只是池里的链占位对象（无 setStopState），
//     必须换成真身并从盘恢复会话 —— 空上下文开楼 = 历史丢失 + 落盘污染。
//  ⑧ 队列与定时并列但不打架：两条通道共用同一条 per-quest 串行链（_enqueueSend），
//     结构上不可能同时开两栋楼；「谁先入链谁先发」= 唯一排序规则（定时到点那一刻即入链，
//     队列要等上一栋楼收尾才入链 → 到点的定时消息会排在还没入链的队列消息之前）。
//     禁止用「有队列就不许定时」这类互斥规则代替排序——那会造出新的黑洞（队列被人为暂停 /
//     队列刚好在到点后 1 秒排空 → 定时消息既发不出、也不进 missed，用户无从得知）。
//  ⑨ 一条意图只有一次生命：每次开火生成新 tok 写盘，管线开建前复核 tok（_sdBeforeStart）。
//     撤销 / 被新一次重试取代 / 任务已删 → 意图静默退场，绝不「卡面上显示错过、楼却还在建」。
//  ⑩ 任何等待都必须有上限，任何卡片都必须能操作（2026-12-11 僵尸事故定案）：
//     _sdStarting（正在开建）与 _sdInflight（在飞）都是「暂时」状态，超时一律收回；
//     firing / 排队中的卡也必须有撤销钮、能点开改期。只要卡片还显示在屏幕上，它的每个交互
//     就必须有反应（静默 return = 僵尸）。禁再写「state==='firing' 所以不渲染按钮 / 整类拒撤」。
// ══════════════════════════════════════════════════════════════════════════════

// ═══ 常量（唯一真值，禁散落）═══
var SD_MAX_ITEMS = 20;                    // 同项目在册上限（含 missed 待裁决；超出先清理旧的）
var SD_MIN_LEAD_MS = 30 * 1000;           // 最近 30 秒（再近就该按 Send）
var SD_MAX_LEAD_MS = 400 * 24 * 3600 * 1000;  // 最远 400 天（与壳层日程上限同值）
var SD_GRACE_MS = 10 * 60 * 1000;         // 错过 ≤10 分钟 → 自动补发；更久 → 交人裁决
var SD_RETRY_MS = 5000;                   // blocking 自动重试间隔
var SD_FIRING_TIMEOUT_MS = 90000;         // firing 无回执（池里没人接）→ 判定未发出
var SD_KEEP_MS = 30 * 24 * 3600 * 1000;   // 终态条目保留期（裁决/取证窗口）
// ★ 「正在开建」的持有上限（2026-12-11 僵尸根治）：_sdStarting 只在开建前的毫秒级窗口里成立。
//   超过这个时长还挂着 = 回执丢了 / 桥路断了，必须把裁决权还给用户 —— 否则一张 firing 卡
//   永远拒绝撤销、也不让改期，就是用户在屏幕上看到的「点不动的僵尸」。
var SD_START_HOLD_MS = 120000;
// ★ 单次开火的在飞上限：_sdFire 抛异常时 _sdInflight 会永久为真 → 该条从此不再重试、
//   连「现在发」也静默无反应。超过这个时长一律视为陈旧，下一拍自动收回。
var SD_INFLIGHT_TTL_MS = 5 * 60 * 1000;
// ★ 排在别人楼后面的上限：长楼是设计内等待（不判死），但「到点发出」迟到一小时已属毁约 ——
//   宁可交人裁决（错过态可一键现在发），也不静默地在两小时后突然建楼。
var SD_QUEUE_MAX_MS = 60 * 60 * 1000;
// 壳层日程哨兵：note 以它开头 = 本模块的唤醒闹钟，不是给人看的提醒日程
// （tools-schedule.js 用同一个值把这类条目从「到期日程」列表与到期提示里滤掉）
var SD_ALARM_TAG = '[sched-send]';

// ═══ 状态 ═══
var _sdItems = [];            // 全项目条目（本面板内存副本；写盘后广播给其它面板）
var _sdRoot = '';             // 已加载时对应的项目根
var _sdLoaded = false;        // 是否已成功读过盘（false 时绝不写盘——防用空数组覆盖真理）
var _sdLoading = null;        // 装载单飞（Promise）——多面板并发读盘会把内存副本互相覆盖
var _sdWriteChain = Promise.resolve();
var _sdInflight = Object.create(null);   // sid → true（本面板已认领，正在发）
var _sdStarting = Object.create(null);   // sid → tok（已过开建前复核、楼正在物化：此刻撤销就是谎言，拒）
var _sdExpanded = Object.create(null);   // sid → true（展开编辑态）
var _sdLeftEls = Object.create(null);    // sid → 倒计时元素（tick 只改文本，不重建 DOM）
var _sdMenuEl = null;                    // 右键浮层
var _sdReplyToast = Object.create(null);// sid → 已上屏过的阻塞原因（防每 5s 刷屏）
var _sdLastQid = '';                     // 上次渲染时的面板 quest（切任务即重绘）
var _sdDirty = false;                    // 编辑态跳过的重绘请求（失焦后补）
var _sdSaveFailed = false;               // 最近一次写盘是否失败（新建时必须验：假成功 = 事故）
var _sdMissCnt = Object.create(null);    // sid → 目标 quest 连续读不到元数据的次数（2 次才判已删）
var _sdFiringAt = 0;                     // 上次开火的时刻（一拍只允许一条在飞；30s 过期自愈）

// ═══ 基础设施 ═══
function _sdBridge() {
    try { if (window.parent && window.parent.qqqideBridge) return window.parent.qqqideBridge; } catch (_) { }
    try { return window.qqqideBridge || null; } catch (_) { return null; }
}
function _sdRootNow() {
    var r = '';
    try { if (typeof questStore !== 'undefined' && questStore.getProjectRoot) r = questStore.getProjectRoot() || ''; } catch (_) { }
    if (!r) { try { r = (typeof _workspaceRoot !== 'undefined' && _workspaceRoot) ? _workspaceRoot : ''; } catch (_) { r = ''; } }
    return String(r).replace(/\\/g, '/').replace(/\/$/, '');
}
function _sdDir() { return _sdRootNow() + '/_qqq/scheduled'; }
function _sdFile() { return _sdDir() + '/sends.json'; }
function _sdImgDir(sid) { return _sdDir() + '/' + sid; }
function _sdPad(n) { return (n < 10 ? '0' : '') + n; }
function _sdLog(msg) { try { console.warn('[sched-send] ' + msg); } catch (_) { } }

function _sdQoast(msg, opt) {
    try {
        if (window.parent && window.parent.qqqideQoast) window.parent.qqqideQoast.show(msg, opt || {});
    } catch (_) { }
}

// 倒计时文本（纯拉丁单位，零 i18n 歧义）
function _sdFmtLeft(ms) {
    var s = Math.round(ms / 1000);
    if (!isFinite(s)) return '-';
    var neg = s < 0;
    if (neg) s = -s;
    var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    var t;
    if (d > 0) t = d + 'd ' + h + 'h';
    else if (h > 0) t = h + 'h ' + m + 'm';
    else if (m > 0) t = m + 'm ' + (s % 60) + 's';
    else t = s + 's';
    return neg ? ('+' + t) : t;
}
function _sdFmtAbs(ms) {
    var d = new Date(ms);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + _sdPad(d.getHours()) + ':' + _sdPad(d.getMinutes());
}
function _sdFmtAbsFull(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + _sdPad(d.getMonth() + 1) + '-' + _sdPad(d.getDate())
        + ' ' + _sdPad(d.getHours()) + ':' + _sdPad(d.getMinutes());
}
// datetime-local 的本地值（无时区后缀 = 浏览器按本地解释，DST 由平台负责）
function _sdInputValue(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + _sdPad(d.getMonth() + 1) + '-' + _sdPad(d.getDate())
        + 'T' + _sdPad(d.getHours()) + ':' + _sdPad(d.getMinutes());
}
function _sdParseInput(v) {
    if (!v) return 0;
    var t = Date.parse(String(v).replace(' ', 'T'));
    return (isFinite(t) && t > 0) ? t : 0;
}
function _sdPreview(text, imgs) {
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) t = _qq('ai.sched.imageOnly', '（仅图片）');
    if (t.length > 120) t = t.slice(0, 120) + '…';
    return t;
}
function _sdItemPreview(it) { return _sdPreview(it.text, it.images); }

// ═══ 盘上读写（唯一真理）═══
// 规范化：吃掉一切畸形（手改过的文件、旧版本、半截写入）——只保留能安全驱动的条目
function _sdNorm(raw) {
    var arr = (raw && Array.isArray(raw.items)) ? raw.items : [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
        var r = arr[i];
        if (!r || typeof r !== 'object') continue;
        var atMs = Number(r.atMs);
        var sid = String(r.sid || '');
        var qid = String(r.questId || '');
        if (!sid || !qid || !isFinite(atMs) || atMs <= 0) continue;
        var st = String(r.state || 'pending');
        if (['pending', 'firing', 'blocking', 'missed', 'cancelled', 'sent'].indexOf(st) < 0) st = 'pending';
        var imgs = [];
        if (Array.isArray(r.images)) {
            for (var j = 0; j < r.images.length; j++) {
                var im = r.images[j];
                if (!im || typeof im !== 'object') continue;
                var f = String(im.file || '');
                if (!f || f.indexOf('/') >= 0 || f.indexOf('\\') >= 0 || f.indexOf('..') >= 0) continue;
                imgs.push({ id: Number(im.id) || (j + 1), file: f, mime: String(im.mime || 'image/png') });
            }
        }
        out.push({
            sid: sid, questId: qid, atMs: Math.round(atMs),
            text: String(r.text || ''), tier: Number(r.tier) || 0,
            images: imgs, state: st, reason: String(r.reason || ''),
            overdueWhy: String(r.overdueWhy || ''),
            createdMs: Number(r.createdMs) || atMs,
            firedMs: Number(r.firedMs) || 0,
            lastTryMs: Number(r.lastTryMs) || 0,
            tries: Number(r.tries) || 0,
            tok: String(r.tok || ''),                    // ★ 本次开火的唯一凭据（见 ⑨）
            alarmId: String(r.alarmId || '')
        });
    }
    return out;
}
async function _sdReadDisk() {
    // ★ 读前先冲写（2026-12-11）：_sdSave 是链式异步写，读盘可能赶上「还没落盘」的旧文件 ——
    //   旧表会把刚撤销 / 刚改成 firing 的条目整条复活（撤销掉的消息被发出去 = 事故）。
    //   唯一读盘入口统一在这里等写链，任何调用方都不必自己记得。
    try { await _sdWriteChain; } catch (_) { }
    var b = _sdBridge();
    var root = _sdRootNow();
    if (!b || !b.fs || !b.fs.read || !root) return null;
    var raw = null;
    try { raw = await b.fs.read(root + '/_qqq/scheduled/sends.json'); } catch (_) { return null; }
    if (raw == null || String(raw).trim() === '') return [];   // 不存在 = 空（首用）
    try {
        var j = JSON.parse(raw);
        return _sdNorm(j);
    } catch (_) {
        // 文件坏了：备份一份再用空表继续（绝不覆盖成空而不留痕）
        try { await b.fs.write(root + '/_qqq/scheduled/sends.bad-' + Date.now() + '.json', String(raw)); } catch (_) { }
        _sdLog('sends.json 解析失败，已备份原文');
        return [];
    }
}
function _sdSave() {
    if (!_sdLoaded) return _sdWriteChain;      // 没读过盘 → 绝不写（防用空表覆盖真理）
    var root = _sdRootNow();
    if (!root) return _sdWriteChain;
    var body = JSON.stringify({ v: 1, items: _sdItems });
    _sdWriteChain = _sdWriteChain.then(function () {
        var b = _sdBridge();
        if (!b || !b.fs || !b.fs.write) return;
        return b.fs.write(root + '/_qqq/scheduled/sends.json', body).then(function () {
            _sdSaveFailed = false;
        }).catch(function (e) {
            _sdSaveFailed = true;
            _sdLog('写盘失败: ' + ((e && e.message) || e));
            _sdQoast(_qq('ai.sched.saveFail', '定时发送记录写入失败：{0}', { 0: ((e && e.message) || e) }), { type: 'error', duration: 6000 });
        });
    });
    return _sdWriteChain;
}
function _sdBroadcast() {
    try { if (typeof _broadcast === 'function') _broadcast('sched-changed', (typeof questActiveId !== 'undefined') ? questActiveId : '', { root: _sdRootNow() }); } catch (_) { }
}
function _sdFind(sid) {
    for (var i = 0; i < _sdItems.length; i++) if (_sdItems[i].sid === sid) return _sdItems[i];
    return null;
}
function _sdIndexOf(sid) {
    for (var i = 0; i < _sdItems.length; i++) if (_sdItems[i].sid === sid) return i;
    return -1;
}
function _sdActiveCount() {
    var n = 0;
    for (var i = 0; i < _sdItems.length; i++) {
        var st = _sdItems[i].state;
        if (st === 'pending' || st === 'blocking' || st === 'firing' || st === 'missed') n++;
    }
    return n;
}

// 装载（幂等；项目根变了才重读）——单飞：同一时刻只允许一个读盘任务
function _sdLoad(force) {
    var root = _sdRootNow();
    if (!root) return Promise.resolve(false);
    if (!force && _sdLoaded && _sdRoot === root) return Promise.resolve(true);
    if (_sdLoading) return _sdLoading;
    _sdLoading = (async function () {
        try {
            var list = await _sdReadDisk();
            if (list === null) return false;             // 读失败：保持原状，下个 tick 再试
            _sdItems = list;
            _sdRoot = root;
            _sdLoaded = true;
            _sdPruneSilent();
            _sdRender();
            _sdBindAlarm();
            return true;
        } finally {
            _sdLoading = null;
        }
    })();
    return _sdLoading;
}
function _sdMaybeLoad() {
    var root = _sdRootNow();
    if (!root) return;
    if (!_sdLoaded || _sdRoot !== root) { _sdLoad().catch(function () { }); }
    else _sdBindAlarm();
}

// 陈旧条目清理：终态超保留期 → 直接丢；超在册上限 → 先丢最老的终态
function _sdPruneSilent() {
    var now = Date.now();
    var keep = [];
    for (var i = 0; i < _sdItems.length; i++) {
        var it = _sdItems[i];
        if (it.state === 'sent' || it.state === 'cancelled') {
            var ts = it.firedMs || it.createdMs || 0;
            if (now - ts > SD_KEEP_MS) continue;
        }
        keep.push(it);
    }
    _sdItems = keep;
    if (_sdItems.length > SD_MAX_ITEMS) {
        _sdItems.sort(function (a, b) { return a.atMs - b.atMs; });
        while (_sdItems.length > SD_MAX_ITEMS) {
            var idx = -1;
            for (var k = 0; k < _sdItems.length; k++) {
                if (_sdItems[k].state === 'missed' || _sdItems[k].state === 'cancelled') { idx = k; break; }
            }
            if (idx < 0) break;                     // 只剩活条目 → 不硬丢（宁可在册多点，也不静默丢消息）
            _sdItems.splice(idx, 1);
        }
    }
}

// ═══ 壳层闹钟（加速器：定时器被节流时由壳层准点唤醒；缺失不影响正确性）═══
var _sdAlarmBound = false;
function _sdBindAlarm() {
    if (_sdAlarmBound) return;
    var b = _sdBridge();
    if (!b || !b.schedule || typeof b.schedule.onDue !== 'function') return;
    _sdAlarmBound = true;
    try {
        b.schedule.onDue(function () {
            // 壳层准点唤醒 → 立刻泵一次（不等 1s 拍，也不受隐藏节流影响）
            try { _sdTick(); } catch (_) { }
        });
    } catch (_) { _sdAlarmBound = false; }
}
function _sdArmAlarm(it) {
    var b = _sdBridge();
    if (!b || !b.schedule || !b.schedule.add) return;
    var root = _sdRootNow();
    try {
        b.schedule.add({
            when: it.atMs,
            title: _sdItemPreview(it),
            note: SD_ALARM_TAG + it.sid,          // 哨兵：这不是提醒日程，是定时发送的唤醒钟
            project_root: root,
            quest_id: it.questId
        }).then(function (r) {
            if (r && r.ok && r.item && r.item.id) {
                var cur = _sdFind(it.sid);
                if (cur && cur.state !== 'sent' && cur.state !== 'cancelled') {
                    cur.alarmId = String(r.item.id);
                    _sdSave();
                }
            }
        }).catch(function () { });
    } catch (_) { }
}
function _sdDisarmAlarm(it) {
    var b = _sdBridge();
    if (!b || !b.schedule || !b.schedule.cancel || !it || !it.alarmId) return;
    try { b.schedule.cancel(it.alarmId).catch(function () { }); } catch (_) { }
}

// ═══ 认领（同窗口三面板共享父对象，同步置位 = 原子）═══
function _sdClaim(sid) {
    try {
        if (!window.parent) return true;
        if (!window.parent.__qqq_schedClaim) window.parent.__qqq_schedClaim = Object.create(null);
        var c = window.parent.__qqq_schedClaim;
        var cur = c[sid];
        var now = Date.now();
        if (cur && cur.p !== _panelId && (now - (cur.t || 0)) < 60000) return false;   // 别的面板持有且未过期
        c[sid] = { p: _panelId, t: now };
        return true;
    } catch (_) { return true; }
}
function _sdRelease(sid) {
    try {
        if (window.parent && window.parent.__qqq_schedClaim) delete window.parent.__qqq_schedClaim[sid];
    } catch (_) { }
    delete _sdInflight[sid];
    delete _sdStarting[sid];          // ★ 本次尝试已结算 → 不再是「正在开建」（撤销闸门随之解除）
}

// 「正在开建」是否仍然新鲜（唯一判据）。旧形态 / 无时间戳一律判陈旧 → 可撤：
//   宁可让用户撤一条可能刚刚物化完的消息（下一秒会收到「已发出」），也绝不让一张卡永远点不动。
function _sdStartingFresh(sid) {
    var st = _sdStarting[sid];
    if (!st || typeof st !== 'object') return false;
    var at = Number(st.at) || 0;
    if (!at) return false;
    return (Date.now() - at) < SD_START_HOLD_MS;
}

// ═══ 载荷落盘 / 清理 ═══
function _sdMimeOf(img) {
    var m = /^data:([^;,]+)/i.exec(String((img && img.dataUrl) || ''));
    if (m && m[1]) return m[1];
    return 'image/png';
}
function _sdB64Of(img) {
    if (img && img.base64) return String(img.base64);
    var d = String((img && img.dataUrl) || '');
    var i = d.indexOf(',');
    return i >= 0 ? d.slice(i + 1) : '';
}
// 返回：数组（落盘后的图片元数据，可能为空）/ false（写失败 → 调用方必须原样留住编辑条）
async function _sdWriteImages(sid, imgs) {
    if (!imgs || imgs.length === 0) return [];
    var b = _sdBridge();
    if (!b || !b.fs || !b.fs.writeBase64) return false;
    var dir = _sdImgDir(sid);
    var meta = [];
    try {
        try { await b.fs.mkdir(dir); } catch (_) { }
        for (var i = 0; i < imgs.length; i++) {
            var img = imgs[i];
            var b64 = _sdB64Of(img);
            if (!b64) return false;
            var mime = _sdMimeOf(img);
            var ext = (mime === 'image/jpeg') ? 'jpg' : (mime === 'image/webp' ? 'webp' : (mime === 'image/gif' ? 'gif' : 'png'));
            var file = 'img_' + (img.id || (i + 1)) + '.' + ext;
            await b.fs.writeBase64(dir + '/' + file, b64);
            meta.push({ id: img.id || (i + 1), file: file, mime: mime });
        }
        return meta;
    } catch (e) {
        _sdLog('图片落盘失败: ' + ((e && e.message) || e));
        try { await b.fs.remove(dir); } catch (_) { }
        return false;
    }
}
async function _sdLoadImages(it) {
    var list = it.images || [];
    if (!list.length) return [];
    var b = _sdBridge();
    if (!b || !b.fs || !b.fs.readBase64) return null;
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var im = list[i];
        var b64 = null;
        try { b64 = await b.fs.readBase64(_sdImgDir(it.sid) + '/' + im.file); } catch (_) { b64 = null; }
        if (!b64) return null;
        out.push({ id: im.id, base64: b64, dataUrl: 'data:' + (im.mime || 'image/png') + ';base64,' + b64, fileName: '' });
    }
    return out;
}
function _sdDropImages(sid) {
    var b = _sdBridge();
    if (!b || !b.fs || !b.fs.remove) return;
    try { b.fs.remove(_sdImgDir(sid)).catch(function () { }); } catch (_) { }
}

// ═══ 创建 ═══
// 从右键浮层 / 自定义时间确认进来；一切校验在「动编辑条」之前完成
async function _sdCommit(atMs, label) {
    var root = _sdRootNow();
    if (!root) { _sdQoast(_qq('ai.sched.noProject', '还没有主文件夹：先选一个文件夹'), { type: 'warning', duration: 5000 }); return false; }
    var qid = (typeof _panelSendTarget === 'function') ? _panelSendTarget() : (typeof questActiveId !== 'undefined' ? questActiveId : '');
    if (!qid) return false;
    if (typeof _isDraft === 'function' && _isDraft(qid)) {
        // ★ 草稿任务不能定时：到点要靠 pipeline 的晋升链路，而晋升会改写 questActiveId +
        //   翻卡（用户可能正在看别的任务）→ 结构上不安全。要求先正常发一条（诚实、无隐藏副作用）。
        _sdQoast(_qq('ai.sched.draft', '该任务还没有对话：先正常发一条，之后就能定时发送'), { type: 'warning', duration: 6000 });
        return false;
    }
    var text = (typeof $input !== 'undefined' && $input) ? $input.value : '';
    var imgs = (typeof pendingImages !== 'undefined' && pendingImages && pendingImages.length)
        ? pendingImages.map(function (im) { return { id: im.id, base64: im.base64, dataUrl: im.dataUrl, fileName: im.fileName || '' }; })
        : [];
    if (!String(text || '').trim() && imgs.length === 0) {
        _sdQoast(_qq('ai.sched.empty', '编辑框为空：先写下要定时发送的内容'), { type: 'warning', duration: 4000 });
        return false;
    }
    var now = Date.now();
    if (atMs < now + SD_MIN_LEAD_MS) { _sdQoast(_qq('ai.sched.tooSoon', '太近了：至少 30 秒之后'), { type: 'warning', duration: 4000 }); return false; }
    if (atMs > now + SD_MAX_LEAD_MS) { _sdQoast(_qq('ai.sched.tooFar', '太远了：最长 400 天'), { type: 'warning', duration: 4000 }); return false; }
    if (_sdActiveCount() >= SD_MAX_ITEMS) {
        _sdQoast(_qq('ai.sched.full', '定时发送已满 {0} 条：先处理掉已到期的', { 0: SD_MAX_ITEMS }), { type: 'warning', duration: 5000 });
        return false;
    }
    if (!_sdLoaded) { var ok = await _sdLoad(); if (!ok) { _sdQoast(_qq('ai.sched.saveFail', '定时发送记录写入失败：{0}', { 0: 'no-store' }), { type: 'error', duration: 5000 }); return false; } }
    // 写前重读：别的面板/别的窗口可能刚改过这张表（全文件覆写语义 → 不重读就会把对方的改动冲掉）
    try { await _sdLoad(true); } catch (_) { }

    var sid = 'sd' + now.toString(36) + Math.random().toString(36).slice(2, 6);
    var metaOrFalse = await _sdWriteImages(sid, imgs);
    if (metaOrFalse === false) {
        _sdQoast(_qq('ai.sched.saveFail', '定时发送记录写入失败：{0}', { 0: 'image' }), { type: 'error', duration: 6000 });
        return false;   // 编辑条与图片一个字节都没动
    }
    var item = {
        sid: sid, questId: qid, atMs: Math.round(atMs),
        text: String(text || ''),
        tier: (typeof selectedTier === 'number') ? selectedTier : 0,
        images: metaOrFalse || [],
        state: 'pending', reason: '',
        createdMs: now, firedMs: 0, lastTryMs: 0, tries: 0, alarmId: ''
    };
    _sdItems.push(item);
    _sdSaveFailed = false;
    await _sdSave();
    // ★ 写盘失败 = 本条不存在（重启就没了）→ 必须诚实回滚：收回内存条目 + 留住编辑条，绝不假成功
    if (_sdSaveFailed) {
        var _ix = _sdIndexOf(sid);
        if (_ix >= 0) _sdItems.splice(_ix, 1);
        _sdDropImages(sid);
        _sdRender();
        return false;
    }
    _sdArmAlarm(item);
    _sdBroadcast();

    // ★ 落盘成功之后才消费编辑条（与「按下即冻结」同一语义：内容已离手才清空）
    if (typeof $input !== 'undefined' && $input) {
        $input.value = '';
        if ($input._resetUndo) $input._resetUndo();
    }
    if (typeof _clearDraftTextNow === 'function') { try { _clearDraftTextNow(qid); } catch (_) { } }
    if (typeof _clearDraftSnapshotNow === 'function') { try { _clearDraftSnapshotNow(qid); } catch (_) { } }
    if (imgs.length > 0 && typeof pendingImages !== 'undefined') {
        pendingImages = [];
        if (typeof renderImageStrip === 'function') renderImageStrip();
    }
    if (typeof autoResizeInput === 'function') autoResizeInput();
    if (typeof updateQueueBtn === 'function') updateQueueBtn();
    if ($input && $input.focus) $input.focus();

    _sdRender();
    var when = label || _sdFmtAbs(item.atMs);
    _sdQoast(_qq('ai.sched.ok', '已排在 {0} 发出（还有 {1}）', { 0: when, 1: _sdFmtLeft(item.atMs - Date.now()) }), {
        type: 'success', duration: 6000,
        actions: [{
            label: _qq('ai.sched.undo', '撤销'),
            onClick: function () { _sdCancel(item.sid, true); }
        }]
    });
    return true;
}

// ═══ 取消 / 丢弃 ═══
async function _sdCancel(sid, quiet) {
    var it = _sdFind(sid);
    // 条目已不在册 = 这张卡是陈旧 DOM（状态早就结束了）→ 顺手重绘，别把死按钮留在屏幕上
    if (!it) { _sdRender(); return; }
    // ★ 撤销闸门只认一件事：楼是不是已经在物化（_sdStarting）——那一刻说「已取消」就是谎言
    //   （消息照样会开楼），所以拒并说真话。
    //   旧实现把 state==='firing' 整类都拒掉 → 一条排在长楼/队列后面的定时消息既发不出去
    //   也撤不回来（用户只能等，等到错过宽限才拿到「丢弃」钮）。现在：已入链未开建 = 可撤，
    //   撤销后意图在开建前复核里发现条目已不在 → 静默退场（_sdBeforeStart = 'inert'）。
    if (_sdStartingFresh(sid)) {
        _sdQoast(_qq('ai.sched.firing', '正在发出…'), { type: 'info', duration: 3000 });
        return;
    }
    delete _sdStarting[sid];          // 陈旧持有 → 收回（撤销闸门的唯一解除点）
    it._cancelled = true;          // 内存副本可能被一次读盘换掉，双保险
    _sdItems.splice(_sdIndexOf(sid), 1);
    await _sdSave();
    _sdDropImages(sid);
    _sdDisarmAlarm(it);
    _sdRelease(sid);
    delete _sdExpanded[sid];
    delete _sdReplyToast[sid];
    _sdBroadcast();
    _sdRender();
    if (!quiet) _sdQoast(_qq('ai.sched.cancelled', '已取消定时'), { type: 'info', duration: 3000 });
}

// ═══ 到点泵 ═══
function _sdTick() {
    _sdMaybeLoad();
    if (!_sdLoaded) return;
    var now = Date.now();
    // 切任务 → 定时条要换内容（这里兜住，不依赖别的模块记得调用）
    var qid = (typeof questActiveId !== 'undefined') ? questActiveId : '';
    if (qid !== _sdLastQid) { _sdLastQid = qid; _sdRender(); }
    // ★ 延后的重绘必须有出口：焦点离开定时条后一拍内补绘。旧实现只在输入框 focusout 上补一次，
    //   节点被移除 / 焦点被脚本移走时 focusout 不触发 → _sdDirty 永久为真，卡片冻结在旧状态
    //   （屏幕上一张与真实状态不符、点哪都没变化的僵尸卡）。
    if (_sdDirty) { try { _sdRender(); } catch (_) { } }
    _sdPaintLeft(now);
    _sdPump(now);
}

// 左列每拍文本（唯一生成机：渲染与每秒重绘同源）
//   firing 前 5 秒 “···”（正常情况：楼层正在物化，一瞬就变「已发出」）
//   超过 5 秒仍 firing = 真的排在人后面（长楼 / 前面的队列消息）→ 显式「等待」，
//   否则用户看着一排点只能干等，不知道是在排队还是卡死了
function _sdLeftText(it, now) {
    if (it.state === 'firing') return ((now - (it.firedMs || 0)) > 5000) ? _qq('ai.sched.waitTag', '等待') : '···';
    if (it.state === 'missed') return _qq('ai.sched.missedTag', '错过');
    if (it.state === 'blocking') return _qq('ai.sched.waitTag', '等待');
    return _sdFmtLeft(it.atMs - now);
}

// 只改倒计时文本（不重建 DOM —— 重建会打断展开编辑态的光标/选区）
function _sdPaintLeft(now) {
    for (var sid in _sdLeftEls) {
        var el = _sdLeftEls[sid];
        if (!el || !el.isConnected) { delete _sdLeftEls[sid]; continue; }
        var it = _sdFind(sid);
        if (!it) continue;
        var txt = _sdLeftText(it, now);
        if (el.textContent !== txt) el.textContent = txt;
        // 排队中（firing 且已过 5 秒）：把「为什么还没发」写在卡片提示上（悬停可见）
        if (txt !== '···' && it.state === 'firing') {
            var _cd0 = el.parentNode && el.parentNode.parentNode;
            if (_cd0 && !_cd0.title) _cd0.title = _qq('ai.sched.blocked.busy', '上一楼层还在建：完成后自动发出');
        }
        var card = el.parentNode && el.parentNode.parentNode;
        if (card && card.classList) {
            var _imm = (it.state !== 'firing' && it.state !== 'missed' && it.state !== 'blocking' && (it.atMs - now) <= 60000);
            if (_imm !== card.classList.contains('imminent')) card.classList.toggle('imminent', _imm);
        }
    }
}

function _sdPump(now) {
    var changed = false;
    var list = _sdItems.slice();      // 快照迭代：_sdFire 异步重读盘时会整体换掉 _sdItems
    for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (it.state === 'sent' || it.state === 'cancelled' || it.state === 'missed') continue;
        if (it.state === 'firing') {
            // ★ 链还在跑 = 本意图正排在一栋楼后面（同 quest 串行链的设计内等待），不许判死：
            //   否则一栋跑超 90s 的长楼就能把一条好好排着的消息报成「未能确认」，
            //   用户再点一下「现在发」= 同一条消息两个楼层。
            //   但等待也不能无上限：过了 SD_QUEUE_MAX_MS 仍未轮到 → 交人裁决（判 missed 后
            //   排队的旧意图会在开建前复核里作废，绝不会「卡面说错过、楼却建出来」）。
            if (_sdChainBusy(it.questId)) {
                if (now - (it.firedMs || 0) > SD_QUEUE_MAX_MS) {
                    it.state = 'missed'; it.reason = 'nofire';
                    _sdRelease(it.sid);
                    changed = true;
                    _sdQoast(_qq('ai.sched.missed.nofire', '定时消息未能确认发出：{0}', { 0: _sdItemPreview(it) }), { type: 'warning', duration: 8000 });
                }
                continue;
            }
            // 回执看门狗：链已空闲仍没回执（池里没人接 / 早退 / 重启后原地 firing）→ 交人裁决
            if (now - (it.firedMs || 0) > SD_FIRING_TIMEOUT_MS) {
                it.state = 'missed'; it.reason = 'nofire';
                delete _sdInflight[it.sid];
                _sdRelease(it.sid);
                changed = true;
                _sdQoast(_qq('ai.sched.missed.nofire', '定时消息未能确认发出：{0}', { 0: _sdItemPreview(it) }), { type: 'warning', duration: 8000 });
            }
            continue;
        }
        if (_sdInflight[it.sid]) {
            // 在飞太久 = 开火抛异常 / 回执丢失 → 收回再试（否则该条永久不再开火，点也没反应）
            if ((now - _sdInflight[it.sid]) <= SD_INFLIGHT_TTL_MS) continue;
            _sdLog('在飞超时，收回: ' + it.sid);
            delete _sdInflight[it.sid];
            delete _sdStarting[it.sid];
        }
        if (now < it.atMs) continue;
        // ★ 宽限对 pending 与 blocking 一视同仁（2026-12-11 定案）：一条「到点必达」的消息如果
        //   10 分钟都发不出去，那就已经是「错过了」——继续闷着重试下去迟早会变成几小时后突然发出。
        //   到点发出才是它的意思，晚 7 小时发出不是。超过宽限 → 交人裁决（现在发/丢弃）。
        if ((it.state === 'pending' || it.state === 'blocking') && (now - it.atMs) > SD_GRACE_MS) {
            // 留下历史原因（只存盘不上卡面：blocking 的文案是「…后自动发出」的将来时，
            //   贴到一张已经不会再自动发的卡上就是假话；要查为何错过直接看 sends.json）
            if (it.state === 'blocking' && it.reason) it.overdueWhy = it.reason;
            it.state = 'missed'; it.reason = 'overdue';
            delete _sdInflight[it.sid];
            _sdRelease(it.sid);
            changed = true;
            _sdQoast(_qq('ai.sched.missed.overdue', '错过的定时消息：{0}', { 0: _sdItemPreview(it) }), { type: 'warning', duration: 8000 });
            continue;
        }
        if (it.state === 'blocking' && (now - (it.lastTryMs || 0)) < SD_RETRY_MS) continue;
        // ★ 一拍只开火一条：并发 _sdFire 会各自重读盘（_sdItems = fresh）互相覆盖，
        //   先写下去的 firing 可能被后一个的旧快照盖回 pending（断电后重发一遍 = 双楼）。
        //   30s 保险：万一某次 _sdFire 挂在桥路上，不许把整条通道永久锁死。
        if (_sdFiringAt && (now - _sdFiringAt) < 30000) continue;
        // 归属优先：任务在别的面板开着 → 让它发（同一条只发一次）
        var owner = (typeof _parentGetQuestShownOwner === 'function') ? _parentGetQuestShownOwner(it.questId) : undefined;
        if (owner !== undefined && owner !== _panelId) continue;
        if (!_sdClaim(it.sid)) continue;
        _sdInflight[it.sid] = now;        // 时间戳（不是 true）：陈旧在飞由下一拍按 TTL 收回
        _sdFiringAt = now;
        var _sidF = it.sid;
        var _pFire = _sdFire(it);
        if (_pFire && typeof _pFire.then === 'function') {
            _pFire.then(function () { _sdFiringAt = 0; }, function (e) {
                _sdFiringAt = 0;
                // ★ 开火抛异常同样要有交代：旧实现只复位 _sdFiringAt，条目永远留在 in-flight →
                //   不再重试、点「现在发」也没反应（一张彻底点不动的僵尸卡）。
                _sdLog('开火异常: ' + ((e && e.message) || e));
                try { _sdBlocked(_sidF, 'other'); } catch (_) { }
            });
        } else { _sdFiringAt = 0; }
    }
    if (changed) { _sdSave(); _sdRender(); }
    return changed;
}

// 真正发出：先重读盘（防别处刚撤销）→ 确保真身 agent → 图片回读 → 入链
async function _sdFire(item) {
    var sid = item.sid;
    // 1) 重读盘：本条还在不在、还是不是 pending（盘是唯一真理，别处可能刚撤销/改过）
    var fresh = await _sdReadDisk();
    if (fresh) {
        _sdItems = fresh;
        var f = _sdFind(sid);
        if (!f || (f.state !== 'pending' && f.state !== 'blocking')) { _sdRelease(sid); return; }
        item = f;
    }
    // 2) 目标任务必须还在（被删掉的任务不得被“自动复活”一个空壳楼层）
    //    宽容策略：元数据一次读不到不能当“已删”（桥路瞬时故障也会 null）→ 连续 2 次才判死
    if (!(await _sdQuestAlive(item.questId))) {
        _sdMissCnt[sid] = (_sdMissCnt[sid] || 0) + 1;
        if (_sdMissCnt[sid] >= 2) {
            item.state = 'missed'; item.reason = 'quest-missing';
            _sdRelease(sid);
            await _sdSave(); _sdRender();
            _sdQoast(_qq('ai.sched.blockedWith', '{0}：{1}', { 0: _sdReasonText('quest-missing'), 1: _sdItemPreview(item) }), { type: 'error', duration: 8000 });
            return;
        }
        _sdBlocked(sid, 'busy');
        return;
    }
    _sdMissCnt[sid] = 0;
    // 3) 目标 agent 必须是真身（占位对象没有 setStopState；空上下文开楼会毁历史）
    var _agErr = await _sdEnsureAgent(item.questId);
    if (_agErr) { _sdBlocked(sid, _agErr); return; }
    // 4) 图片回读（快照文件丢了 → 交人裁决，绝不发半条）
    var imgs = await _sdLoadImages(item);
    if (imgs === null) {
        item.state = 'missed'; item.reason = 'images';
        _sdRelease(sid);
        await _sdSave(); _sdRender();
        _sdQoast(_qq('ai.sched.missed.images', '快照图片缺失，无法发出：{0}', { 0: _sdItemPreview(item) }), { type: 'error', duration: 8000 });
        return;
    }
    // 5) 冻结为 firing + 落盘（firing 一旦上盘，其它面板必然让路）
    //    tok = 这一次开火的唯一凭据：撤销 / 超时判死后旧意图不得再开楼（见模块铁律 ⑨）
    // ★ 前面三步都是 await：期间可能有别的面板广播 → _sdLoad 把 _sdItems 整表换掉，
    //   手里这个 item 就成了孤儿（改不进盘 → firing 没落盘 → 下一拍再开火一次 = 两栋楼）。
    //   改动与落盘之间一律重新解析活对象，解析不到 = 本条已结束，退场。
    var _live = _sdFind(sid);
    if (!_live) { _sdRelease(sid); return; }
    item = _live;
    item.state = 'firing';
    item.firedMs = Date.now();
    item.tries = (item.tries || 0) + 1;
    item.tok = sid + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    await _sdSave();
    _sdRender();
    _sdDisarmAlarm(item);
    // 6) 入链（同 quest 串行：前面有楼在建就自然排在它后面）
    var intent = _buildSendIntent(item.questId, item.text || '', {
        images: (imgs.length > 0) ? imgs : null,
        tierIndex: item.tier || undefined,
        fromQueue: true          // 复用「不碰编辑条」语义（归队语义由 fromSchedule 关闭）
    });
    intent.fromSchedule = true;
    intent.schedSid = sid;
    intent.schedTok = item.tok;      // ★ 开建前复核凭据（_sdBeforeStart）
    _enqueueSend(item.questId, intent);
}

// 目标任务是否存在（null = 读不到；宽容：只当一次失败，由调用方计数）
async function _sdQuestAlive(qid) {
    try {
        if (typeof questStore === 'undefined' || !questStore.load) return true;   // 无存储 = 不在可判范围，不拦
        var m = await questStore.load(qid);
        return !!m;
    } catch (_) { return false; }
}

// 同 quest 的串行链是否还在跑（唯一真值 = _chainBusy；禁拿 _sendChain 判忙——它永不复位）
function _sdChainBusy(qid) {
    try {
        var pool = (window.parent && window.parent.__qqq_agentPool) ? window.parent.__qqq_agentPool : null;
        if (!pool || !qid) return false;
        var ag = pool[qid];
        return !!(ag && ag._chainBusy);
    } catch (_) { return false; }
}

// 目标 quest 的 agent 就绪（真身 + 已从盘恢复会话）
// 返回 '' = 就绪；否则 = 阻塞码（'busy' / 'noproject'）
async function _sdEnsureAgent(qid) {
    try {
        var pool = (window.parent && window.parent.__qqq_agentPool) ? window.parent.__qqq_agentPool : null;
        if (!pool) return 'noproject';
        var ag = pool[qid];
        if (ag && typeof ag.setStopState === 'function') return '';      // 真身已在（会话已恢复或正在用）
        // ★ 只认 _chainBusy：_sendChain 一旦被 _enqueueSend 赋值就永不复位（链对象，不是状态），
        //   拿它当「忙」= 命中一次就永久 busy、该任务的所有定时消息死在这儿（卡池驱逐后重建占位对象的路径可达）。
        if (ag && ag._chainBusy) return 'busy';                          // 链上确实在跑 → 稍后重试
        // 占位对象且此刻链空闲 → 换成真身，但必须**继承那条链**：同一个 quest 只能有一条串行链，
        //   否则旧链上排队的意图会跟新对象并行执行 = 同 quest 双楼（本模块存在的全部理由）。
        var _oldChain = (ag && ag._sendChain) ? ag._sendChain : null;
        delete pool[qid];
        if (typeof _getOrCreateAgent !== 'function') return 'noproject';
        var real = _getOrCreateAgent(qid);
        if (_oldChain && real && !real._sendChain) real._sendChain = _oldChain;
        if (typeof _restoreAgentFromStore === 'function') await _restoreAgentFromStore(qid, real);
        return '';
    } catch (e) {
        _sdLog('agent 就绪失败: ' + ((e && e.message) || e));
        return 'noproject';
    }
}

// ═══ 开建前复核（唯一调用方：panel-pipeline 的定时预闸门）═══
// 回答一件事：这条意图现在开楼还对不对。
//   ''              = 放行（同时标记「正在开建」→ 撤销从此拒）
//   'inert'         = 本条已作废（盘上没它 / 不是 firing / tok 不是这一次）→ 静默退场
//   'other'         = 任务元数据暂时读不到（不冤杀，稍后重试）
//   'quest-missing' = 目标任务连续两次读不到 → 判已删
// 为什么必须有它：意图可能长时间排在链上（长楼 / 前面还排着队列消息），这段时间里用户
//   可能点了 ×、点了「现在发」（= 新一次开火）、或者删了任务。没这道复核，旧意图会照常
//   开楼 —— 卡面写着「已撤销 / 已错过、等你决定」，楼却已经建出来了（假账 = 事故）。
// 读盘失败（桥路挂了）= 无法判死 → 放行：到点必达是铁律，宁可多发也不静默丢。
async function _sdBeforeStart(intent) {
    var sid = String((intent && intent.schedSid) || '');
    if (!sid) return 'inert';
    var list = await _sdReadDisk();
    if (list === null) { _sdLog('开建前复核读盘失败 → 按放行处理（不能凭“读不到”就丢消息）'); return ''; }
    var it = null;
    for (var i = 0; i < list.length; i++) if (list[i].sid === sid) { it = list[i]; break; }
    // ★ 一切 inert 都必须顺手结算在飞标记 —— 否则这条意图静默退场后 _sdInflight 永久为真，
    //   该条目从此不再开火（改期后原定时间到了也不发），是另一种僵尸。
    var _inert = function () { _sdRelease(sid); return 'inert'; };
    if (!it) return _inert();                      // 已撤销 / 已发出（终态即出册，不在册 = 已经结束了）
    if (it.state !== 'firing') return _inert();    // 被改回 pending（重改时间）或已被判 missed
    if (String(it.tok || '') !== String((intent && intent.schedTok) || '')) return _inert();   // 已被新一次开火取代
    if (!(await _sdQuestAlive(it.questId))) {
        _sdMissCnt[sid] = (_sdMissCnt[sid] || 0) + 1;
        if (_sdMissCnt[sid] >= 2) return 'quest-missing';
        return 'other';
    }
    _sdMissCnt[sid] = 0;
    _sdItems = list;                              // 盘是真理：顺手把内存副本对齐（别的面板可能刚改过）
    _sdStarting[sid] = { tok: String(it.tok || ''), at: Date.now() };   // 带时间戳：超时即视为陈旧、可撤
    _sdRender();
    return '';
}

// ═══ pipeline 回执（唯一调用方：panel-pipeline._executeSend）═══
// 楼层真的开建了 → 终态 sent（此后与本模块无关，一切交给楼层）
function _schedOnStarted(sid) {
    var it = _sdFind(sid);
    if (!it) { _sdRelease(sid); return; }
    var qid = it.questId;
    var prev = _sdItemPreview(it);
    _sdItems.splice(_sdIndexOf(sid), 1);     // 终态即出册（楼层才是它的归宿）
    _sdDropImages(sid);
    _sdDisarmAlarm(it);
    _sdRelease(sid);
    delete _sdExpanded[sid];
    delete _sdReplyToast[sid];
    _sdSave();
    _sdBroadcast();
    _sdRender();
    var _isHome = (typeof questActiveId !== 'undefined' && qid === questActiveId);
    _sdQoast(_qq('ai.sched.sent', '定时消息已发出：{0}', { 0: prev }), {
        type: 'success', duration: 6000,
        actions: _isHome ? null : [{
            label: _qq('ai.sched.view', '查看'),
            onClick: function () { try { if (typeof switchQuest === 'function') switchQuest(qid); } catch (_) { } }
        }]
    });
}
// 闸门拒结 → blocking（保留在册，5s 后自动重试；原因上屏一次）
function _schedOnBlocked(sid, code) {
    _sdBlocked(sid, code);
}
function _sdBlocked(sid, code) {
    var it = _sdFind(sid);
    if (!it) { _sdRelease(sid); return; }
    delete _sdInflight[sid];
    _sdRelease(sid);
    if (code === 'quest-missing' || code === 'images') {
        it.state = 'missed'; it.reason = code;
        _sdSave(); _sdRender();
        _sdQoast(_qq('ai.sched.blockedWith', '{0}：{1}', { 0: _sdReasonText(code), 1: _sdItemPreview(it) }), { type: 'error', duration: 8000 });
        return;
    }
    it.state = 'blocking';
    it.reason = code;
    it.lastTryMs = Date.now();
    _sdSave(); _sdRender();
    if (_sdReplyToast[sid] !== code) {
        _sdReplyToast[sid] = code;
        _sdQoast(_sdReasonText(code), { type: 'warning', duration: 7000 });
    }
}
function _sdReasonText(code) {
    switch (code) {
        case 'login': return _qq('ai.sched.blocked.login', '定时消息在等登录：登录后自动发出');
        case 'byok': return _qq('ai.sched.blocked.byok', '定时消息在等激活：自带 Key 为激活用户专享');
        case 'fatal': return _qq('ai.sched.blocked.fatal', '目标任务已中断：先点楼层红框「继续任务」，定时消息随后自动发出');
        case 'busy': return _qq('ai.sched.blocked.busy', '上一楼层还在建：完成后自动发出');
        case 'stopping': return _qq('ai.sched.blocked.stopping', '正在停止上一条：稍后自动发出');
        case 'noproject': return _qq('ai.sched.blocked.noproject', '主文件夹不可用：恢复后自动发出');
        case 'owner': return _qq('ai.sched.blocked.owner', '目标任务在其他面板：由那边发出');
        case 'switching': return _qq('ai.sched.blocked.switching', '任务切换中：稍后自动发出');
        case 'quest-missing': return _qq('ai.sched.missed.quest', '目标任务已不存在，定时消息已取消');
        case 'images': return _qq('ai.sched.missed.images', '快照图片缺失，无法发出');
        // ★ 卡面「为什么在这儿」：missed 两种由泵自动产生的原因必须自解释，
        //   否则落到 default = 「条件不足：稍后自动重试」—— 跟一个已经不会再自动重试的卡完全相反
        case 'overdue': return _qq('ai.sched.missed.cardOverdue', '已过发出时刻且没能自动发出：等你决定');
        case 'nofire': return _qq('ai.sched.missed.cardNofire', '未能确认是否已发出：等你决定');
        default: return _qq('ai.sched.blocked.other', '条件不足：稍后自动重试');
    }
}

// 闸门预检：唯一判定源 = panel-input._sendGateCode（交互发送与定时发送必须同一套条件，
// 禁两处各写一份）。此处只做「定时场景特有的适配」，不重复任何条件。
// ★ 第二个参数 = 「已在链上」：本函数只被定时通道调用，而它跑在 _enqueueSend 的链执行器里
//   （_executeSend 内部）——链忙判定查到的就是它自己。写上这个 true 才是诚实的语义，
//   否则每条定时消息都会被自己判成 busy（q503 事故，480 次重试零发出）。
function _sdGateCode(qid) {
    if (!_sdRootNow()) return 'noproject';
    var code = '';
    try { code = (typeof _sendGateCode === 'function') ? (_sendGateCode(qid, true) || '') : ''; } catch (_) { code = ''; }
    if (code === 'paste') return '';              // 粘贴在飞只影响「把图打进本条」，与定时发送无关
    if (code) return code;
    // 目标 quest 的 agent 形态：stopping 也要等（sendGateCode 只看了 fatal/busy）
    var ag = null;
    try { ag = (window.parent && window.parent.__qqq_agentPool) ? (window.parent.__qqq_agentPool[qid] || null) : null; } catch (_) { }
    if (ag && typeof ag.setStopState === 'function' && ag._stopState === 'stopping') return 'stopping';
    return '';
}

// ═══ 渲染：定时条 ═══
function _sdEl(tag, cls, txt) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (txt != null) el.textContent = txt;
    return el;
}
function _sdVisible() {
    var qid = (typeof questActiveId !== 'undefined') ? questActiveId : '';
    if (!qid) return [];
    var out = [];
    for (var i = 0; i < _sdItems.length; i++) if (_sdItems[i].questId === qid) out.push(_sdItems[i]);
    out.sort(function (a, b) { return a.atMs - b.atMs; });
    return out;
}
// 焦点是否在定时条内（编辑态判据；_sdRender 与 _sdTick 共用一份）
function _sdFocusInStrip() {
    try {
        var strip = document.getElementById('sched-strip');
        var ae = document.activeElement;
        return !!(strip && ae && strip.contains(ae));
    } catch (_) { return false; }
}
function _sdRender() {
    var strip = document.getElementById('sched-strip');
    if (!strip) return;
    // 编辑态（焦点在条内）不重建：重建会吞掉光标与未保存的输入
    if (_sdFocusInStrip()) { _sdDirty = true; return; }
    _sdDirty = false;
    _sdLeftEls = Object.create(null);
    var list = _sdVisible();
    strip.innerHTML = '';
    if (list.length === 0) { strip.style.display = 'none'; return; }
    strip.style.display = 'block';

    var hdr = _sdEl('div', 'sd-header');
    var ic = null;
    try { if (window.qqqIcons && window.qqqIcons.el) ic = window.qqqIcons.el('clock', 'width:12px;height:12px'); } catch (_) { }
    if (ic) hdr.appendChild(ic);
    hdr.appendChild(_sdEl('span', 'sd-hdr-count', _qq('ai.sched.header', '定时 ({0}/{1})', { 0: list.length, 1: SD_MAX_ITEMS })));
    hdr.appendChild(_sdEl('span', 'sd-hdr-spacer'));
    strip.appendChild(hdr);

    for (var i = 0; i < list.length; i++) strip.appendChild(_sdCard(list[i]));
}

function _sdCard(it) {
    var now = Date.now();
    var card = _sdEl('div', 'sd-card');
    card.setAttribute('data-sid', it.sid);
    if (it.state === 'missed') card.classList.add('missed');
    else if (it.state === 'blocking') card.classList.add('blocked');
    else if (it.state === 'firing') card.classList.add('firing');
    else if ((it.atMs - now) <= 60000) card.classList.add('imminent');

    var row1 = _sdEl('div', 'sd-row1');
    var left = _sdEl('span', 'sd-left', _sdLeftText(it, now));
    // firing（已入链、未开建）= 可撤销：这是「排队排很久发不出去」的唯一逃逸口
    if (it.state === 'firing') card.title = _qq('ai.sched.blocked.busy', '上一楼层还在建：完成后自动发出');
    left.title = _sdFmtAbsFull(it.atMs);
    row1.appendChild(left);
    _sdLeftEls[it.sid] = left;

    var txt = _sdEl('span', 'sd-text', _sdItemPreview(it));
    txt.title = it.text || '';
    row1.appendChild(txt);

    if (it.images && it.images.length > 0) {
        var im = _sdEl('span', 'sd-img', _qq('ai.sched.imageBadge', '图{0}', { 0: it.images.length }));
        im.title = _qq('ai.sched.imageTip', '随信图片 {0} 张', { 0: it.images.length });
        row1.appendChild(im);
    }
    // × 恒存在（含 firing）：已入链未开建必须可撤（否则一条排在长楼后的消息既发不出也撤不回）
    // 楼已经开始物化时由 _sdCancel 拒并如实说「正在发出…」——不能假装取消成功
    var x = _sdEl('button', 'sd-x', '\u00d7');
    x.title = _qq('ai.sched.cancelTip', '取消这条定时发送');
    x.onmousedown = function (e) { e.preventDefault(); e.stopPropagation(); };
    x.onclick = function (e) { e.stopPropagation(); _sdCancel(it.sid); };
    row1.appendChild(x);
    card.appendChild(row1);

    if (it.state === 'blocking' || it.state === 'missed') {
        var why = _sdEl('div', 'sd-why', _sdReasonText(it.reason));
        card.appendChild(why);
    }
    if (it.state === 'missed') {
        var acts = _sdEl('div', 'sd-actions');
        var sendNow = _sdBtn(_qq('ai.sched.sendNow', '现在发'), function () { _sdSendNow(it.sid); });
        var drop = _sdBtn(_qq('ai.sched.drop', '丢弃'), function () { _sdCancel(it.sid, false); });
        acts.appendChild(sendNow); acts.appendChild(drop);
        card.appendChild(acts);
        return card;
    }

    // ★ 任何状态都必须有反应（2026-12-11 僵尸根治）：firing / 排队中同样允许点开改期或撤回。
    //   旧实现在 firing 上既不挂 × 又不让展开，却照样挂一个「点击改时间」的 onclick ——
    //   点了只会重绘成同一张卡（假手势），于是一条排队中的消息成了完全点不动的僵尸。
    //   改期/保存 = 取消这次排队并按新时间重排（旧意图会在开建前复核里自然作废）。
    if (_sdExpanded[it.sid]) card.appendChild(_sdEditArea(it));
    else {
        card.title = _qq('ai.sched.edit', '点击改时间或内容');
        card.onclick = function () { _sdExpanded[it.sid] = true; _sdRender(); };
    }
    return card;
}

// 定时条内统一按钮（阻止冒泡到卡片的展开手势）
function _sdBtn(label, fn) {
    var b = document.createElement('button');
    b.textContent = label;
    b.onmousedown = function (e) { e.preventDefault(); e.stopPropagation(); };
    b.onclick = function (e) { e.stopPropagation(); fn(); };
    return b;
}

// 展开编辑区：文本 + 时间 + 保存/取消
function _sdEditArea(it) {
    var box = _sdEl('div', 'sd-edit');
    // 排队中也允许打开：先把「为什么还没发」写在脸上，再给改期入口
    if (it.state === 'firing') box.appendChild(_sdEl('div', 'sd-why', _qq('ai.sched.blocked.busy', '上一楼层还在建：完成后自动发出')));
    var ta = document.createElement('textarea');
    ta.className = 'sd-ta';
    ta.spellcheck = false;
    ta.value = it.text || '';
    ta.addEventListener('focusout', function () { setTimeout(function () { if (_sdDirty) _sdRender(); }, 0); });
    var time = document.createElement('input');
    time.type = 'datetime-local';
    time.className = 'sd-time';
    time.step = '60';
    time.value = _sdInputValue(it.atMs);
    time.min = _sdInputValue(Date.now() + SD_MIN_LEAD_MS);
    time.addEventListener('focusout', function () { setTimeout(function () { if (_sdDirty) _sdRender(); }, 0); });
    var acts = _sdEl('div', 'sd-actions');
    var save = _sdBtn(_qq('ai.sched.save', '保存'), function () {
        // 楼已经开始物化：此刻改期/撤回都是谎言 → 如实拒绝（并保留卡片可再操作）
        if (_sdStartingFresh(it.sid)) {
            _sdQoast(_qq('ai.sched.firing', '正在发出…'), { type: 'info', duration: 3000 });
            return;
        }
        var t = String(ta.value || '');
        if (!t.trim() && (!it.images || it.images.length === 0)) {
            _sdQoast(_qq('ai.sched.empty', '编辑框为空：先写下要定时发送的内容'), { type: 'warning', duration: 4000 });
            return;
        }
        var at = _sdParseInput(time.value);
        if (!at) { _sdQoast(_qq('ai.sched.badTime', '时间格式不对'), { type: 'warning', duration: 4000 }); return; }
        if (at < Date.now() + SD_MIN_LEAD_MS) { _sdQoast(_qq('ai.sched.tooSoon', '太近了：至少 30 秒之后'), { type: 'warning', duration: 4000 }); return; }
        if (at > Date.now() + SD_MAX_LEAD_MS) { _sdQoast(_qq('ai.sched.tooFar', '太远了：最长 400 天'), { type: 'warning', duration: 4000 }); return; }
        var changedAt = (Math.abs(at - it.atMs) > 1000);
        it.text = t;
        it.atMs = Math.round(at);
        it.state = 'pending'; it.reason = ''; it.lastTryMs = 0;
        delete _sdInflight[it.sid];       // 改期 = 旧那次开火作废（排队中的意图按 tok 复核退场）
        delete _sdStarting[it.sid];
        _sdExpanded[it.sid] = false;
        if (changedAt) { _sdDisarmAlarm(it); _sdArmAlarm(it); }
        _sdSave(); _sdBroadcast(); _sdRender();
    });
    var cancel = _sdBtn(_qq('ai.sched.cancel', '取消发送'), function () { _sdCancel(it.sid, false); });
    acts.appendChild(save); acts.appendChild(cancel);
    box.appendChild(ta); box.appendChild(time); box.appendChild(acts);
    return box;
}

// 误期条目的人工裁决：现在发（重置 atMs 并立即入队）
async function _sdSendNow(sid) {
    var it = _sdFind(sid);
    if (!it) { _sdRender(); return; }
    // 每个死路都必须有可见反馈：静默 return 就是「点了没反应」
    if (_sdStartingFresh(sid)) {
        _sdQoast(_qq('ai.sched.firing', '正在发出…'), { type: 'info', duration: 3000 });
        return;
    }
    if (_sdInflight[sid]) {
        if ((Date.now() - _sdInflight[sid]) <= SD_INFLIGHT_TTL_MS) {
            _sdQoast(_qq('ai.sched.firing', '正在发出…'), { type: 'info', duration: 3000 });
            return;
        }
        delete _sdInflight[sid];      // 陈旧在飞 → 收回，允许重发
    }
    delete _sdStarting[sid];
    it.state = 'pending';
    it.atMs = Date.now();
    it.reason = '';
    await _sdSave();
    _sdQoast(_qq('ai.sched.sendNowQueued', '已开始发出'), { type: 'info', duration: 3000 });
    _sdRender();
}

// ═══ 右键浮层（入口）═══
function _sdCloseMenu() {
    if (_sdMenuEl) { try { _sdMenuEl.remove(); } catch (_) { } _sdMenuEl = null; }
}
function _sdOpenMenu() {
    _sdCloseMenu();
    var text = (typeof $input !== 'undefined' && $input) ? $input.value : '';
    var imgs = (typeof pendingImages !== 'undefined' && pendingImages) ? pendingImages : [];
    var hasPayload = !!String(text || '').trim() || imgs.length > 0;

    var m = _sdEl('div', 'sd-menu');
    m.id = 'sd-menu';

    var hdr = _sdEl('div', 'sd-menu-hdr');
    try { if (window.qqqIcons && window.qqqIcons.el) hdr.appendChild(window.qqqIcons.el('clock', 'width:12px;height:12px')); } catch (_) { }
    hdr.appendChild(_sdEl('span', null, _qq('ai.sched.title', '定时发送')));
    m.appendChild(hdr);

    if (!hasPayload) {
        m.appendChild(_sdEl('div', 'sd-menu-prev', _qq('ai.sched.empty', '编辑框为空：先写下要定时发送的内容')));
    } else {
        var pv = _sdEl('div', 'sd-menu-prev', _sdPreview(text, imgs));
        m.appendChild(pv);
    }

    var now = Date.now();
    var grid = _sdEl('div', 'sd-grid');
    var presets = _sdPresets(now);
    for (var i = 0; i < presets.length; i++) {
        (function (p) {
            var b = document.createElement('button');
            b.textContent = p.label;
            b.title = _sdFmtAbsFull(p.at);
            if (!hasPayload || p.at < now + SD_MIN_LEAD_MS || p.at > now + SD_MAX_LEAD_MS) b.disabled = true;
            b.onmousedown = function (e) { e.preventDefault(); };
            b.onclick = function (e) {
                e.preventDefault(); e.stopPropagation();
                _sdCloseMenu();
                _sdCommit(p.at, p.label).catch(function () { });
            };
            grid.appendChild(b);
        })(presets[i]);
    }
    m.appendChild(grid);

    // 自定义时间
    var row = _sdEl('div', 'sd-menu-custom');
    var inp = document.createElement('input');
    inp.type = 'datetime-local';
    inp.step = '60';
    var dflt = now + 3600000;
    inp.value = _sdInputValue(dflt);
    inp.min = _sdInputValue(now + SD_MIN_LEAD_MS);
    if (!hasPayload) inp.disabled = true;
    inp.onmousedown = function (e) { e.stopPropagation(); };
    inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); ok.click(); } };
    var ok = document.createElement('button');
    ok.textContent = _qq('ai.sched.confirm', '确定');
    if (!hasPayload) ok.disabled = true;
    ok.onmousedown = function (e) { e.preventDefault(); };
    ok.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        var at = _sdParseInput(inp.value);
        if (!at) { _sdQoast(_qq('ai.sched.badTime', '时间格式不对'), { type: 'warning', duration: 4000 }); return; }
        _sdCloseMenu();
        _sdCommit(at, '').catch(function () { });
    };
    row.appendChild(inp); row.appendChild(ok);
    m.appendChild(row);

    m.appendChild(_sdEl('div', 'sd-menu-tip', _qq('ai.sched.hint', '到点自动发出；发出前可在这里改时间或撤回')));
    document.body.appendChild(m);
    _sdMenuEl = m;

    // 先量后位：贴在 Send 按钮上方（越界自动翻到下方）
    var r = (typeof $sendBtn !== 'undefined' && $sendBtn) ? $sendBtn.getBoundingClientRect() : { left: 20, right: 96, top: 200, bottom: 226, width: 56 };
    var mw = m.offsetWidth || 220, mh = m.offsetHeight || 180;
    var l = r.right - mw;
    var t = r.top - mh - 6;
    if (l < 4) l = 4;
    if (l + mw > window.innerWidth - 4) l = window.innerWidth - mw - 4;
    if (t < 4) t = r.bottom + 6;
    if (t + mh > window.innerHeight - 4) t = Math.max(4, window.innerHeight - mh - 4);
    m.style.left = Math.round(l) + 'px';
    m.style.top = Math.round(t) + 'px';
}
// 预设时间点（打开菜单那一刻算死，避免「点了才变」）
function _sdPresets(now) {
    var out = [];
    out.push({ at: now + 10 * 60000, label: _qq('ai.sched.p10m', '+10 分钟') });
    out.push({ at: now + 30 * 60000, label: _qq('ai.sched.p30m', '+30 分钟') });
    out.push({ at: now + 3600000, label: _qq('ai.sched.p1h', '+1 小时') });
    out.push({ at: now + 3 * 3600000, label: _qq('ai.sched.p3h', '+3 小时') });
    var d = new Date(now);
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    if (d.getTime() < now + SD_MIN_LEAD_MS) d.setHours(d.getHours() + 1);
    out.push({ at: d.getTime(), label: _qq('ai.sched.pNextHour', '下一个整点 {0}', { 0: _sdPad(d.getHours()) + ':00' }) });
    var tm = new Date(now);
    tm.setDate(tm.getDate() + 1);
    tm.setHours(9, 0, 0, 0);
    out.push({ at: tm.getTime(), label: _qq('ai.sched.pTomorrow9', '明天 09:00') });
    return out;
}

// ═══ 全局手势绑定 ═══
(function () {
    // 点外 / Esc / 失焦 → 收浮层
    document.addEventListener('mousedown', function (e) {
        if (!_sdMenuEl) return;
        if (_sdMenuEl.contains(e.target)) return;
        _sdCloseMenu();
    }, true);
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && _sdMenuEl) { e.stopPropagation(); _sdCloseMenu(); }
    }, true);
    window.addEventListener('blur', function () { _sdCloseMenu(); });
    // 语言切换 → 定时条文案即时刷新（内容是 JS 生成的，不吃 data-i18n 自动翻译）
    window.addEventListener('message', function (e) {
        if (e.data && e.data.type === 'qqq-lang-change') { try { _sdRender(); } catch (_) { } }
    });
})();

// 跨面板同步：任一面板改了定时表 → 其余面板重读（草稿面板也要收到，故不受 _isDraft 拦截）
window._sdOnSyncChanged = function () {
    _sdLoad(true).catch(function () { });
};

// 暴露给其它模块（pipeline 回执 / 右键入口 / 自检）
window._schedOnStarted = _schedOnStarted;
window._schedOnBlocked = _schedOnBlocked;
window._sdGateCode = _sdGateCode;
window._sdBeforeStart = _sdBeforeStart;
window._sdOpenMenu = _sdOpenMenu;
window._sdCloseMenu = _sdCloseMenu;
window._sdTick = _sdTick;
window._sdDebug = function () {
    return {
        loaded: _sdLoaded, root: _sdRoot, items: JSON.parse(JSON.stringify(_sdItems)),
        inflight: Object.keys(_sdInflight), starting: Object.keys(_sdStarting),
        alarming: _sdFiringAt, alarmTag: SD_ALARM_TAG
    };
};
