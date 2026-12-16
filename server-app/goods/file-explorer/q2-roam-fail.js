// ============================================================================
// q2-roam-fail.js — 文件操作失败机器（唯一出口）+ 意图台账 + 超时分档
// 加载序：q2-roam-fail.js -> q2-roam.js -> q2-roam-ui.js -> q2-roam-boot.js
// ============================================================================
// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.
//
// 契约（违反即返工）：
//   ① 一切文件操作失败只经本机上屏——禁 catch 静默、禁 catch 返回假值（check:silent-catch 闸门拦）
//   ② 超时 = 未知，不是失败：写类超时恒带 state:'unknown' + opId，由调用方对账后再下结论
//   ③ 不可逆操作（删除 / 覆盖）先写意图台账；重启后与磁盘对账——磁盘是唯一真相
//   ④ 人话与原文分家：用户看到分类人话，原文留在记录（可复制/可追溯），永不把英文异常直接甩上屏
// ============================================================================
(function () {
'use strict';

// ---- 文案（key 恒静态字面量；zh.json 是唯一真理源，其余语言由发布链翻译）----
function _t(key, fb) {
	if (typeof window._kk === 'function') return window._kk(key, fb);
	return fb;
}
function fmt(key, fb, a, b, c) {
	var s = String(_t(key, fb));
	if (a !== undefined) s = s.split('{0}').join(a === null ? '' : String(a));
	if (b !== undefined) s = s.split('{1}').join(b === null ? '' : String(b));
	if (c !== undefined) s = s.split('{2}').join(c === null ? '' : String(c));
	return s;
}

// ---- 错误码表（分类唯一来源）----
var CODES = {
	ROAM_E_TIMEOUT: { k: 'goods.roam.err.timeout', f: '读取超时' },
	ROAM_E_TIMEOUT_UNKNOWN: { k: 'goods.roam.err.timeoutUnknown', f: '操作结果未知（可能仍在后台执行）' },
	ROAM_E_NOT_APPLIED: { k: 'goods.roam.err.notApplied', f: '未生效（目标仍在磁盘上）' },
	ROAM_E_UNKNOWN_STATE: { k: 'goods.roam.err.unknownState', f: '无法确认结果（磁盘状态读取失败）' },
	ROAM_E_NOT_FOUND: { k: 'goods.roam.err.notFound', f: '目标不存在' },
	ROAM_E_ACCESS: { k: 'goods.roam.err.access', f: '没有权限（拒绝访问）' },
	ROAM_E_BUSY: { k: 'goods.roam.err.busy', f: '文件被占用' },
	ROAM_E_NO_SPACE: { k: 'goods.roam.err.noSpace', f: '磁盘空间不足' },
	ROAM_E_READONLY: { k: 'goods.roam.err.readonly', f: '只读位置' },
	ROAM_E_TOO_LONG: { k: 'goods.roam.err.tooLong', f: '路径过长' },
	ROAM_E_EXISTS: { k: 'goods.roam.err.exists', f: '目标已存在' },
	ROAM_E_FAIL: { k: 'goods.roam.err.fail', f: '操作失败' }
};

// ---- 原始异常 → 错误码（顺序敏感：占用先于权限，空间先于只读）----
function classify(raw) {
	var s = String(raw == null ? '' : raw);
	if (/EBUSY|resource busy|being used|is in use|占用/i.test(s)) return 'ROAM_E_BUSY';
	if (/ENOSPC|no space left|disk full|空间不足/i.test(s)) return 'ROAM_E_NO_SPACE';
	if (/EROFS|read-only file system|只读/i.test(s)) return 'ROAM_E_READONLY';
	if (/ENAMETOOLONG|name too long|文件名过长|path too long/i.test(s)) return 'ROAM_E_TOO_LONG';
	if (/EEXIST|already exists|已存在/i.test(s)) return 'ROAM_E_EXISTS';
	if (/EACCES|EPERM|permission denied|access is denied|拒绝访问|denied/i.test(s)) return 'ROAM_E_ACCESS';
	if (/ENOENT|no such file|not found|不存在/i.test(s)) return 'ROAM_E_NOT_FOUND';
	return 'ROAM_E_FAIL';
}

function make(code, ctx) {
	ctx = ctx || {};
	return {
		__roamFail: true, name: 'RoamFail', code: code,
		state: code === 'ROAM_E_TIMEOUT_UNKNOWN' ? 'unknown' : 'fail',
		method: ctx.method || '', target: ctx.target || '',
		opId: ctx.opId || null, raw: ctx.raw || ''
	};
}

// 任意异常 → 归一错误对象（幂等：已归一的直接补上下文返回）
function normalize(err, ctx) {
	ctx = ctx || {};
	if (err && err.__roamFail) {
		if (!err.opId && ctx.opId) err.opId = ctx.opId;
		if (!err.target && ctx.target) err.target = ctx.target;
		if (!err.method && ctx.method) err.method = ctx.method;
		return err;
	}
	var raw = (err && (err.raw || err.message)) || String(err == null ? '' : err);
	var code = (err && err.code && CODES[err.code]) ? err.code : classify(raw);
	var state = (code === 'ROAM_E_TIMEOUT_UNKNOWN') ? 'unknown' : ((err && err.state) || 'fail');
	var out = make(code, { method: (err && err.method) || ctx.method, target: (err && err.target) || ctx.target, opId: (err && err.opId) || ctx.opId, raw: raw });
	out.state = state;
	return out;
}

function humanOf(code) {
	var c = CODES[code] || CODES.ROAM_E_FAIL;
	return _t(c.k, c.f);
}

// ---- 目录复制「部分失败」载荷 ----
// 壳层 _copyIncomplete 把结论编进 message（跨 IPC 只有 message 能活）：
//   [COPY_PARTIAL] copied=N failed=M skipped=K; first="rel/path" | ENOENT: ...
// 解析器唯一入口：调用方禁自己写正则（格式变了只改这一处）。
//   两种尾形都要认：失败项 `first="rel" | ENOENT: msg`；纯跳过项 `first-skip="rel" | symlink`（后者无冒号）
var _COPY_PARTIAL_RE = /\[COPY_PARTIAL\]\s*copied=(\d+)\s+failed=(\d+)\s+skipped=(\d+)(?:;\s*first(?:-skip)?="([^"]*)"(?:\s*\|\s*([^:|\r\n]*)(?::\s*([\s\S]*))?)?)?/;
function copyDetailOf(err) {
	var raw = '';
	if (err && err.__roamFail) raw = String(err.raw || '');
	else if (err && (err.message || err.raw)) raw = String(err.message || err.raw);
	else raw = String(err == null ? '' : err);
	var m = _COPY_PARTIAL_RE.exec(raw);
	if (!m) return null;
	return {
		copied: parseInt(m[1], 10) || 0,
		failed: parseInt(m[2], 10) || 0,
		skipped: parseInt(m[3], 10) || 0,
		first: m[4] || '',
		code: String(m[5] || '').trim(),
		msg: String(m[6] || '').trim().slice(0, 200)
	};
}

// 复制失败的具体原因（前缀 readdir:/stat: 也算）——用户看得到「为什么」，不是只有一个红字
function copyReasonOf(code) {
	var raw = String(code == null ? '' : code).trim();
	var up = raw.toUpperCase();
	if (up === 'ENOENT') return _t('goods.roam.err.copySourceGone', '源文件在复制过程中消失或被改名');
	if (up === 'SYMLINK' || up === 'NOT-REGULAR') return _t('goods.roam.err.copyNotRegular', '符号链接/特殊文件不支持复制');
	// 链接处置失败/降级：条条都是「用户必须知道发生了什么」的那一类（禁静默变半成品）
	if (up === 'LINK-FAILED' || up === 'LINK-READ-FAILED') return _t('goods.roam.err.copyLinkFailed', '无法创建链接（目标盘不支持链接，或没有权限）');
	if (up === 'LINK-LOOP') return _t('goods.roam.err.copyLinkLoop', '链接指回上层目录（已跳过，避免无限递归）');
	if (up === 'LINK-TOO-DEEP') return _t('goods.roam.err.copyLinkDeep', '链接嵌套过深（已跳过）');
	if (up === 'LINK-TARGET-MISSING') return _t('goods.roam.err.copyLinkMissing', '链接指向的目标不存在');
	if (up === 'MKDIR-FAILED') return humanOf('ROAM_E_ACCESS');
	if (up === 'READDIR-FAILED' || up === 'STAT-FAILED') return humanOf('ROAM_E_ACCESS');
	if (!raw) return humanOf('ROAM_E_FAIL');
	var i = raw.indexOf(':');                       // 兼容带前缀的原始码（如 readdir:EPERM）
	if (i >= 0) return copyReasonOf(raw.slice(i + 1));
	return humanOf(classify(raw));
}

// ---- 记录（可追溯/可复制：ring buffer + 控制台原文）----
var RING_MAX = 50;
var _ring = [];
function record(err) {
	var e = (err && err.__roamFail) ? err : normalize(err, null);
	var row = { ts: Date.now(), code: e.code, state: e.state, method: e.method, target: e.target, opId: e.opId, raw: String(e.raw || '').slice(0, 400) };
	_ring.push(row);
	if (_ring.length > RING_MAX) _ring.shift();
	try { console.error('[roam] ' + row.code + (row.method ? ' @' + row.method : '') + (row.target ? ' → ' + row.target : '') + ' :: ' + row.raw); } catch (e0) { /* silent-ok: 控制台不可用 */ }
	return row;
}
function log() { return _ring.slice(); }
function copyLog() {
	var txt = '';
	try { txt = JSON.stringify(_ring.slice(-20), null, 1); } catch (e) { txt = String(_ring.length); }
	try { if (window.parent && window.parent.navigator && window.parent.navigator.clipboard) window.parent.navigator.clipboard.writeText(txt); } catch (e) { /* silent-ok: 剪贴板不可用 */ }
	try { if (navigator && navigator.clipboard) navigator.clipboard.writeText(txt); } catch (e) { /* silent-ok: 剪贴板不可用 */ }
	return txt;
}

// ---- 上屏（唯一出口）----
function _qoast(msg, type, ms) {
	try {
		if (window.parent && window.parent.qqqideQoast && window.parent.qqqideQoast.show) {
			window.parent.qqqideQoast.show(msg, { duration: ms || 6000, type: type || 'error' });
			return;
		}
	} catch (e) { /* silent-ok: 父窗不可用 → 内联兜底 */ }
	var tip = document.getElementById('addressPasteTip');
	if (tip) {
		tip.textContent = msg;
		tip.classList.add('show');
		setTimeout(function () { tip.classList.remove('show'); }, ms || 6000);
	}
}

var _lastShow = { key: '', ts: 0 };
function show(err, opts) {
	opts = opts || {};
	var e = normalize(err, opts);
	var text = opts.text || humanOf(e.code);
	record(e);
	var key = e.code + '|' + (e.target || '');
	var now = Date.now();
	if (key === _lastShow.key && now - _lastShow.ts < 1500) return text;   // 同因同目标 1.5s 去重（防多选连环刷屏）
	_lastShow.key = key; _lastShow.ts = now;
	_qoast(text, opts.type || 'error', opts.ms || 6000);
	return text;
}

// 已成型的一句话（汇总场景：删除多选/台账对账）——仍走同一上屏与记录
function showRaw(text, details) {
	if (details && details.length) {
		var d0 = normalize(details[0], null);
		record(d0);
	}
	var k = 'raw|' + text;
	var now = Date.now();
	if (k === _lastShow.key && now - _lastShow.ts < 1500) return text;
	_lastShow.key = k; _lastShow.ts = now;
	_qoast(text, 'error', 7000);
	return text;
}

// ---- 视觉层（3s）：慢 ≠ 错，先亮「仍在处理」，不许等到硬超时才让用户知道 ----
var SLOW_MS = 8000;
var _lastSlow = 0;
function slowHint(method) {
	var now = Date.now();
	if (now - _lastSlow < SLOW_MS) return;
	_lastSlow = now;
	_qoast(_t('goods.roam.err.slow', '处理较慢，仍在进行…'), 'info', 2400);
}

// ---- 路径显示（消息里只留 basename：绝对路径不进提示，减少噪音）----
function _base(p) {
	var s = String(p == null ? '' : p).replace(/[\\/]+$/, '');
	var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
	return i >= 0 ? s.slice(i + 1) : s;
}

// ============================================================================
// 意图台账（不可逆操作专用：删除 / 覆盖）
//   · 先记 pending → 执行 → 记结局（done / failed / not-applied / unknown）
//   · 启动时扫描 pending 与磁盘对账（存在=未生效；消失=已生效；探不清=未知）
//   · 落 localStorage：进程崩溃/断电后仍在；正确性不依赖它（磁盘恒为真相）
// ============================================================================
var LS_KEY = 'qqq.roam.opLedger.v1';
var LEDGER_MAX = 80;
var LEDGER_TTL_MS = 7 * 24 * 3600 * 1000;
var _opSeq = 0;

function _load() {
	var a = [];
	try {
		var raw = localStorage.getItem(LS_KEY);
		if (raw) a = JSON.parse(raw);
	} catch (e) { /* silent-ok: 存储不可用 → 空台账（对账退化为不做事） */ }
	if (!Array.isArray(a)) a = [];
	var cut = Date.now() - LEDGER_TTL_MS;
	a = a.filter(function (e) { return e && e.ts && e.ts >= cut; });
	return a;
}
function _save(a) {
	try { localStorage.setItem(LS_KEY, JSON.stringify(a.slice(-LEDGER_MAX))); } catch (e) { /* silent-ok: 存储不可用（台账非正确性依赖） */ }
}
function begin(kind, target) {
	var id = 'op-' + Date.now().toString(36) + '-' + (++_opSeq).toString(36);
	var a = _load();
	a.push({ id: id, kind: kind, target: target, ts: Date.now(), state: 'pending' });
	_save(a);
	return id;
}
function _settleIn(a, id, state) {
	for (var i = a.length - 1; i >= 0; i--) {
		if (a[i] && a[i].id === id) { a[i].state = state; a[i].settledAt = Date.now(); return true; }
	}
	return false;
}
function settle(id, state) {
	if (!id) return;
	var a = _load();
	if (_settleIn(a, id, state)) _save(a);
}
function pending() {
	return _load().filter(function (e) { return e && e.state === 'pending'; });
}
function all() { return _load(); }

// probe(path) → true（还在）/ false（已消失）/ null（探不清）
async function reconcile(probe) {
	var out = { done: [], notApplied: [], unknown: [] };
	var a = _load();
	var pend = a.filter(function (e) { return e && e.state === 'pending'; });
	if (!pend.length) return out;
	var now = Date.now();
	for (var i = 0; i < pend.length; i++) {
		var e = pend[i];
		// 只对账「陈旧」台账（＞30s）：新条目可能是另一个窗口正在执行的操作，不得提前下结论
		if (now - (e.ts || 0) < 30000) continue;
		var alive = null;
		try { alive = await probe(e.target); } catch (e0) { alive = null; }
		if (alive === false) { _settleIn(a, e.id, 'done'); out.done.push(e); }
		else if (alive === true) { _settleIn(a, e.id, 'not-applied'); out.notApplied.push(e); }
		else { _settleIn(a, e.id, 'unknown'); out.unknown.push(e); }
	}
	_save(a);
	return out;
}

function reportLedger(res) {
	if (!res) return;
	var np = res.notApplied || [], un = res.unknown || [];
	if (np.length) {
		var names = np.slice(0, 3).map(function (e) { return _base(e.target); }).join('、');
		if (np.length > 3) names += ' …';
		showRaw(fmt('goods.roam.err.ledgerNotApplied', '上次删除未生效：{0}', names), np);
	}
	if (un.length) {
		var names2 = un.slice(0, 3).map(function (e) { return _base(e.target); }).join('、');
		if (un.length > 3) names2 += ' …';
		showRaw(fmt('goods.roam.err.ledgerUnknown', '上次删除结果无法确认：{0}', names2), un);
	}
}

// 迟到回执（写类超时后成功返回）：以磁盘真相收尾——记账 + 通知界面刷新
function lateSettle(method, opId, result, error) {
	if (!opId) return;
	if (error) { settle(opId, 'failed-late'); return; }
	settle(opId, 'done');
	try { window.dispatchEvent(new CustomEvent('qqq-roam-op-late', { detail: { opId: opId, method: method } })); } catch (e) { /* silent-ok: 事件通道不可用 */ }
}

window.qqqRoamFail = {
	CODES: CODES,
	classify: classify,
	make: make,
	normalize: normalize,
	humanOf: humanOf,
	copyDetailOf: copyDetailOf,
	copyReasonOf: copyReasonOf,
	show: show,
	showRaw: showRaw,
	record: record,
	log: log,
	copyLog: copyLog,
	slowHint: slowHint,
	lateSettle: lateSettle,
	reportLedger: reportLedger,
	ledger: { begin: begin, settle: settle, pending: pending, all: all, reconcile: reconcile }
};
})();
