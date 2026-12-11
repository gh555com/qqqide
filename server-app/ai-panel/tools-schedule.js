// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tools-schedule.js — 到期日程（唯一实现）
//
// 为什么存在：过去 AI 用「脚本里 sleep 240」表达「等 4 分钟再试」——那段时间楼层被一个
// 什么也不产出的进程占着（实测 12 分钟 / 33 分钟两例），窗口一关整段丢失，而且 sleep 会
// 骗过失速看门狗（进程活着、CPU 在动，只是没干活）。日程把它变成一行记录：
// 登记 → 进程立刻结束 → 到点提醒人。
//
// 铁律：
//   ① 等时间一律登记日程，禁 sleep 脚本（这是本模块存在的唯一理由）
//   ② 到期只提醒，不自动执行任何命令——渲染层只弹提示，壳层只广播，谁都不 spawn
//   ③ 存储唯一入口 = 壳层 StateStore（bridge.schedule）；渲染层不落盘
// ============================================================================

function _schedApi() {
    try {
        var b = getBridge();
        return (b && b.schedule) ? b.schedule : null;
    } catch (_) { return null; }
}

function _schedPad(n) { return (n < 10 ? '0' : '') + n; }

function _schedLocal(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + _schedPad(d.getMonth() + 1) + '-' + _schedPad(d.getDate())
        + ' ' + _schedPad(d.getHours()) + ':' + _schedPad(d.getMinutes());
}

function _schedLeft(ms) {
    var s = Math.round((ms - Date.now()) / 1000);
    var sign = s < 0 ? '已过 ' : '';
    s = Math.abs(s);
    var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    var body = d ? (d + 'd' + h + 'h') : (h ? (h + 'h' + m + 'm') : (m ? (m + 'm') : (s + 's')));
    return sign + body;
}

// ★ 定时发送的唤醒闹钟不是「日程」：note 以 sentinel 开头（panel-sched.js 写、这里读）。
//   它们只在定时条里现身，绝不在到期日程列表/到期提示里冒充提醒——两件事混在一起会让
//   用户以为「到点会提醒我」，实际是「到点会自动发出」。
var _SCHED_SEND_TAG = '[sched-send]';
function _schedIsSendAlarm(x) {
    return !!(x && String(x.note || '').indexOf(_SCHED_SEND_TAG) === 0);
}

function _schedRoot() {
    try { if (typeof questStore !== 'undefined' && questStore.getProjectRoot) { return questStore.getProjectRoot() || ''; } } catch (_) { }
    try { return (window.parent && window.parent.__qqq_projectRoot) || ''; } catch (_) { }
    return '';
}

// ============================================================
// schedule_at — 登记一条到期日程（立即返回，不等待）
// ============================================================
async function executeScheduleAdd(args) {
    var api = _schedApi();
    if (!api) { return 'Error: bridge.schedule 不可用（壳层还是旧版）——先重启实例；这一轮请不要用 sleep 等待，改用 run_status 追问或直接说明。'; }
    var a = args || {};
    var when = (a.when != null) ? a.when : (a.at != null ? a.at : a.atMs);
    var title = String(a.title || a.text || '').trim();
    if (!title) { return 'Error: title is required（一句话说清到点要做什么）'; }
    var r = await api.add({
        when: when, title: title, note: String(a.note || ''),
        project_root: _schedRoot(),
        quest_id: (function () { try { return (typeof agent !== 'undefined' && agent && agent._questId) || ''; } catch (_) { return ''; } })()
    });
    if (!r || r.ok === false) { return 'Error: ' + ((r && r.error) || 'schedule failed'); }
    var it = r.item || {};
    var lines = [];
    lines.push('[SCHEDULED] ' + _schedLocal(it.atMs) + '（' + _schedLeft(it.atMs) + '）— ' + it.title);
    if (it.note) { lines.push('备注: ' + it.note); }
    lines.push('id: ' + it.id + '（取消用 schedule_cancel）');
    lines.push('到期只提醒人，**不会自动执行任何命令**——你（或用户）下一轮看到提醒后自己动手。');
    lines.push('因此这一轮不要 sleep 等它：现在就把话说完、结束这一轮。');
    return lines.join('\n');
}

// ============================================================
// schedule_list — 看我登记过的日程（到期的排最前）
// ============================================================
async function executeScheduleList(args) {
    var api = _schedApi();
    if (!api) { return 'Error: bridge.schedule 不可用（壳层还是旧版）'; }
    var a = args || {};
    var r = await api.list({ project_root: _schedRoot(), include_done: a.include_done === true });
    if (!r || r.ok === false) { return 'Error: ' + ((r && r.error) || 'list failed'); }
    // 防御式过滤：壳层已按 include_done 过滤，这里再筛一遭（工具不该依赖对端的参数语义）
    // ★ 定时发送的唤醒钟不属日程（详 _schedIsSendAlarm）——否则 AI 会把它当自己的日程误读
    var items = (r.items || []).filter(function (x) {
        return (a.include_done === true || !x.done) && !_schedIsSendAlarm(x);
    });
    if (!items.length) { return '(没有登记中的日程)'; }
    var now = Date.now();
    var lines = [];
    var overdue = items.filter(function (x) { return !x.done && x.atMs <= now; });
    var upcoming = items.filter(function (x) { return !x.done && x.atMs > now; });
    var done = items.filter(function (x) { return x.done; });
    if (overdue.length) {
        lines.push('[已到期 ' + overdue.length + ' 条]');
        overdue.forEach(function (x) {
            lines.push('  · ' + _schedLocal(x.atMs) + '（' + _schedLeft(x.atMs) + '）' + x.title + ' · id=' + x.id);
            if (x.note) { lines.push('    ' + x.note); }
        });
    }
    if (upcoming.length) {
        lines.push('[候办 ' + upcoming.length + ' 条]');
        upcoming.forEach(function (x) {
            lines.push('  · ' + _schedLocal(x.atMs) + '（' + _schedLeft(x.atMs) + '）' + x.title + ' · id=' + x.id);
            if (x.note) { lines.push('    ' + x.note); }
        });
    }
    if (done.length) {
        lines.push('[已完成/已取消 ' + done.length + ' 条]（include_done=true 时全列）');
        done.forEach(function (x) { lines.push('  · ' + _schedLocal(x.atMs) + ' ' + x.title + ' · id=' + x.id); });
    }
    return lines.join('\n');
}

// ============================================================
// schedule_cancel — 取消一条日程
// ============================================================
async function executeScheduleCancel(args) {
    var api = _schedApi();
    if (!api) { return 'Error: bridge.schedule 不可用（壳层还是旧版）'; }
    var id = String((args && (args.id || args.schedule_id)) || '').trim();
    if (!id) { return 'Error: id is required（先用 schedule_list 取 id）'; }
    var r = await api.cancel(id);
    if (!r || r.ok === false) { return 'Error: ' + ((r && r.error) || 'cancel failed'); }
    return '[CANCELLED] ' + ((r.item && r.item.title) || id);
}

// ============================================================
// 到期提醒（人）：只弹提示，不发布任何命令
// ============================================================
(function () {
    function attach() {
        var api = _schedApi();
        if (!api || !api.onDue) { return; }
        try {
            api.onDue(function (items) {
                if (!items || !items.length) { return; }
                // ★ 定时发送的唤醒钟不弹「日程到期」（它们由 panel-sched 自己发出并上屏）
                items = items.filter(function (x) { return !_schedIsSendAlarm(x); });
                if (!items.length) { return; }
                var first = items[0];
                var extra = items.length > 1 ? (' （另有 ' + (items.length - 1) + ' 条到期）') : '';
                var msg = _qq('ai.sched.due', '日程到期：{0}', { 0: (first && first.title) || '' }) + extra;
                try {
                    if (window.parent && window.parent.qqqideQoast) {
                        window.parent.qqqideQoast.show(msg, { type: 'info', duration: 12000 });
                    }
                } catch (_) { }
            });
        } catch (_) { }
    }
    try {
        if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', attach); }
        else { setTimeout(attach, 800); }
    } catch (_) { }
})();
