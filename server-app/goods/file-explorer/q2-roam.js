// ============================================================================
// q2-roam.js — core logic: state, fs ops, selection, context menus
// Split from q2-roam.js (2026-08-04). Load order: q2-roam.js -> q2-roam-ui.js -> q2-roam-boot.js
// ============================================================================
// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// q2-roam.js — roam file explorer logic
// Extracted from q2-roam.html to keep HTML under size limits.
// ============================================================================

// ---- i18n 小工具（q2-roam.js 最先加载，全局共享给 ui/boot）----
// _kk(key, fallback[, v0[, v1...]]) —— {0}/{1}... 用 split/join 替换（防 $ 特殊字符）
var _kk = function (key, fb) { var s = window._i ? window._i(key, fb) : fb; for (var i = 2; i < arguments.length; i++) { s = String(s).split('{' + (i - 2) + '}').join(arguments[i]); } return s; };
// roam tooltip 文案：hover 显示时实时翻译（boot 读 data-i18n-tooltip → _kk）；
// data-tooltip 恒为 HTML 原文（中文回退），禁把译文快照写回属性（快照会把上一语言残留到下一次切换）

// ---- 平台真值唯一源（渲染层）----
// q2-roam-ui.js 的 _RUI_WIN / _RUI_POSIX 由此派生（禁第二套判定）；本文件先于 ui.js 加载，故在此定义。
var _ROAM_WIN = /Win/i.test(String((navigator && navigator.platform) || ''));

// ---- 行选中配色机（刻意例外：不接主题系统，goods 唯一私有配色）----
// 色池恒老版 3 淡色（亮暗主题通用）；禁红禁暗——红底红字不可读、暗系显泥土感。
// 每窗口掷一次锁存 sessionStorage：窗口内刷新/主题切换/面板重载不重掷，开新窗口才新掷。
(function() {
	var POOL = [
		{ name: 'Coral', bg: '#e8d0c0', text: '#000000' },
		{ name: 'Warm Apricot', bg: '#e8d0b0', text: '#000000' },
		{ name: 'Bean Paste', bg: '#e7e4c2', text: '#000000' }
	];
	var KEY = 'qqq.roam.selScheme.v1';
	var saved = null;
	try { saved = sessionStorage.getItem(KEY); } catch (e) {}
	var selected = null;
	for (var i = 0; i < POOL.length; i++) {
		if (POOL[i].name === saved) { selected = POOL[i]; break; }
	}
	if (!selected) {
		selected = POOL[Math.floor(Math.random() * POOL.length)];
		try { sessionStorage.setItem(KEY, selected.name); } catch (e) {}
	}
	document.documentElement.style.setProperty('--roam-sel-bg', selected.bg);
	document.documentElement.style.setProperty('--roam-sel-text', selected.text);
})();

// ---- main roam logic ----
'use strict';

// ---- RPC 协议层（唯一入口）：超时分档 + 读类重试一次 + 写类超时 = 未知 ----
//   三档：视觉 3s（先亮「仍在处理」） / 读硬顶 15s×2 / 写硬顶 30s
//   写类超时永不自动重试（写非幂等，重试可能二次落地）——改为返回 state:'unknown' + opId，
//   由调用方用磁盘三态探针（还在 / 已消失 / 探不清）对账后才下结论。
//   写类超时后挂起项再保留 5 分钟：迟到回执到 = 磁盘已落定（唯一真相），由失败机器记账并通知界面刷新。
var RPC_SLOW_MS = 3000;
var RPC_READ_HARD_MS = 15000;
var RPC_WRITE_HARD_MS = 30000;
var RPC_READ_RETRY = 1;
var RPC_WRITE_GRACE_MS = 300000;
// 长写（复制/转存）：业务本身可合法跑很久——硬顶与进程硬超时同量级，且不亮「慢」提示
// （进度由 ioast 任务卡自带，再叠一层提示 = 噪声；取消通道 = fs.cancelCopy 独立存在）
var RPC_LONG_WRITE_MS = 2 * 60 * 60 * 1000;
var _RPC_LONG_METHODS = { 'fs.copyFile': 1 };
var _RPC_WRITE_METHODS = {
	'fs.write': 1, 'fs.writeBase64': 1, 'fs.mkdir': 1, 'fs.mkdirExclusive': 1, 'fs.remove': 1, 'fs.trashItem': 1,
	'fs.rename': 1, 'fs.copyFile': 1, 'fs.cancelCopy': 1, 'fs.copyTxEnd': 1,
	'clipboard.writeText': 1, 'clipboard.writeFiles': 1,
	'store.set': 1, 'store.setLocal': 1, 'roam.set': 1, 'roam.watchMark': 1,
	'shell.openPath': 1, 'shell.openTerminal': 1, 'shell.openRecycleBin': 1, 'shell.openExternal': 1
};
function _rpcClass(method) { return _RPC_WRITE_METHODS[method] ? 'write' : 'read'; }
function _failMachine() { return window.qqqRoamFail || null; }

let _rpcId = 0;
const _rpcPending = {};

function _rpcOnce(method, params, cls, opId) {
	return new Promise((ok, fail) => {
		const id = 'q2-' + (++_rpcId);
		const isLong = !!_RPC_LONG_METHODS[method];
		const hard = cls === 'write' ? (isLong ? RPC_LONG_WRITE_MS : RPC_WRITE_HARD_MS) : RPC_READ_HARD_MS;
		const entry = { cls: cls, method: method, opId: opId || null, settled: false, slowTimer: null, hardTimer: null };
		const clearTimers = function () {
			if (entry.slowTimer) { clearTimeout(entry.slowTimer); entry.slowTimer = null; }
			if (entry.hardTimer) { clearTimeout(entry.hardTimer); entry.hardTimer = null; }
		};
		entry.ok = (v) => { if (entry.settled) return; entry.settled = true; clearTimers(); delete _rpcPending[id]; ok(v); };
		entry.fail = (e) => { if (entry.settled) return; entry.settled = true; clearTimers(); delete _rpcPending[id]; fail(e); };
		_rpcPending[id] = entry;
		if (!isLong) entry.slowTimer = setTimeout(() => { if (entry.settled) return; const F = _failMachine(); if (F) F.slowHint(method); }, Math.min(RPC_SLOW_MS, hard - 1));
		entry.hardTimer = setTimeout(() => {
			if (entry.settled) return;
			entry.settled = true; clearTimers();
			const F = _failMachine();
			if (cls === 'write') {
				setTimeout(() => { delete _rpcPending[id]; }, RPC_WRITE_GRACE_MS);
				fail(F ? F.make('ROAM_E_TIMEOUT_UNKNOWN', { method: method, opId: opId }) : new Error('timeout:unknown'));
			} else {
				delete _rpcPending[id];
				fail(F ? F.make('ROAM_E_TIMEOUT', { method: method, opId: opId }) : new Error('timeout'));
			}
		}, hard);
		parent.postMessage({ type: 'qqq-rpc', qood: 'q2', method: method, id: id, params: params, opId: opId || undefined }, '*');
	});
}

function rpc(method, params, opts) {
	opts = opts || {};
	const cls = opts.cls || _rpcClass(method);
	const opId = opts.opId || null;
	function attempt(left) {
		return _rpcOnce(method, params, cls, opId).catch((err) => {
			if (cls === 'read' && left > 0 && err && err.code === 'ROAM_E_TIMEOUT') return attempt(left - 1);
			throw err;
		});
	}
	return attempt(cls === 'read' ? RPC_READ_RETRY : 0);
}
window.addEventListener('message', function(e) {
	if (!e.data) return;
	if (e.data.type === 'qqq-rpc-reply' && _rpcPending[e.data.id]) {
		const p = _rpcPending[e.data.id];
		if (p.settled) {
			// 写类迟到回执：结果未知态的唯一真相来源 —— 记账 + 通知界面刷新（禁静默丢弃）
			const F = _failMachine();
			if (F) F.lateSettle(p.method, p.opId, e.data.result, e.data.error);
			delete _rpcPending[e.data.id];
			return;
		}
		if (e.data.error) {
			const F = _failMachine();
			p.fail(F ? F.normalize(e.data.error, { method: p.method, opId: p.opId }) : new Error(e.data.error.message));
		} else {
			p.ok(e.data.result);
		}
		return;
	}
    // 主题同步（来自父窗口 qqq-theme.js 唯一真理配色机器）
    if (e.data && e.data.type === 'qqqide-theme-change') {
      if (e.data.dark) document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    }
    // ★ roam 跨窗口同步: 其他窗口改了 OS 级数据 → 重载对应 key
    if (e.data && e.data.type === 'qqqide-roam-changed') {
      _onRoamChanged(e.data.key, e.data.value);
    }
    // ★ 自动感知外部变化（设置中心 autoWatchChanges，默认开）: 主进程检测到外部文件变化 → 刷新当前目录
    if (e.data && e.data.type === 'qqqide-roam-fs-changed') {
      reloadCurrentDir();
    }
});

// ★ OS 级持久化: 优先 parent.qqqideBridge.roam (OS 级 roam.sq3, 跨窗口唯一真理)
//   降级: parent.qgs.simple('roam') (旧 per-green-pack, 迁移用)
//   兜底: bridge.store RPC
var _roamOsBridge = null;
function _roamOs() {
	if (_roamOsBridge) return _roamOsBridge;
	try {
		if (parent && parent.qqqideBridge && parent.qqqideBridge.roam) {
			_roamOsBridge = parent.qqqideBridge.roam;
			return _roamOsBridge;
		}
	} catch(e) {}
	return null;
}
var _roamOldDb = null;
function _roamOld() {
	if (_roamOldDb) return _roamOldDb;
	try {
		if (parent && parent.qgs && parent.qgs.simple) {
			_roamOldDb = parent.qgs.simple('roam');
			return _roamOldDb;
		}
	} catch(e) {}
	return null;
}
var _roamMigrated = false;
async function _roamMigrateIfNeeded() {
	if (_roamMigrated) return;
	_roamMigrated = true;
	var os = _roamOs();
	var old = _roamOld();
	if (!os || !old) return;
	try {
		// 检查 OS 级是否已有数据
		var existing = await os.getAll();
		if (existing && Object.keys(existing).length > 0) return; // 已有数据，不覆盖
		// 从旧 per-green-pack 迁移
		var oldKeys = ['roam.fineScm','roam.qqiq','roam.pinnedDirs','roam.cmdHistory','roam.prefs','roam.lastVisitedDir','roam.sidebarWidth'];
		for (var i = 0; i < oldKeys.length; i++) {
			try {
				var val = await old.get(oldKeys[i]);
				if (val !== null && val !== undefined) {
					await os.set(oldKeys[i], val);
				}
			} catch(e) { /* skip */ }
		}
		console.log('[roam] migrated from per-green-pack → OS-level roam.sq3');
	} catch(e) { console.warn('[roam] migration skipped:', e); }
}
// 全量读取（boot 一次拿全）：旧实现 8 次串行 get = 8 次 IPC 往返，且每次 get 都重查一遍库文件签名
async function _roamAll() {
	var os = _roamOs();
	if (os && os.getAll) {
		try { var all = await os.getAll(); if (all && typeof all === 'object') return all; } catch (e) { console.warn('[roam] OS getAll failed:', e); }
	}
	var old = _roamOld();
	if (old && old.getAll) {
		try { var o = await old.getAll(); if (o && typeof o === 'object') return o; } catch (e) { console.warn('[roam] old getAll failed:', e); }
	}
	try { return (await bridge.roam.getAll()) || null; } catch (e) { return null; }
}
async function _roamGet(key) {
	// OS 级优先
	var os = _roamOs();
	if (os) {
		try { return await os.get(key); } catch(e) { console.warn('[roam] OS get failed:', key, e); }
	}
	// 降级: 旧 per-green-pack
	var old = _roamOld();
	if (old) {
		try { return await old.get(key); } catch(e) { console.warn('[roam] old get failed:', key, e); }
	}
	// 兜底: RPC
	try { return await bridge.store.get(key); } catch(e) { return null; }
}
function _roamSet(key, value) {
	var os = _roamOs();
	if (os) {
		os.set(key, value).catch(function(e) { console.warn('[roam] OS set failed:', key, e); });
		return;
	}
	// 降级: RPC
	bridge.store.set(key, value);
}

// RPC-based bridge proxy
// Single args pass directly; multi-args use { __spread: true, args: [...] }
var bridge = {
	fs: {
		// opts.strict = true → 非 ENOENT 错误如实抛出（默认旧行为：失败当空目录，禁无意识消费）
		list: (p, o) => o ? rpc('fs.list', { __spread: true, args: [p, o] }) : rpc('fs.list', p),
		read: (p) => rpc('fs.read', p),
		readBase64: (p) => rpc('fs.readBase64', p),
		write: (p, c) => rpc('fs.write', { __spread: true, args: [p, c] }),
		// ★ 2026-08-08 F106: writeBase64 必须走独立 IPC（qqqide:fs:writeBase64 主进程 base64 解码二进制写入）。
		//   曾缺失 → _copyFilesToCurrentDir 降级到 fs.write → base64 字符串被当 UTF-8 文本写入 →
		//   roam 粘贴出的所有二进制文件（zip/png/mp3）内容全为 base64 文本 → 一律打不开。
		writeBase64: (p, b64) => rpc('fs.writeBase64', { __spread: true, args: [p, b64] }),
		mkdir: (p) => rpc('fs.mkdir', p),
		remove: (p) => rpc('fs.remove', p),
		trashItem: (p) => rpc('fs.trashItem', p),
		rename: (o, n) => rpc('fs.rename', { __spread: true, args: [o, n] }),
		// opts.strict = true → 仅 ENOENT 返回 null，其余错误抛出（三态探针用）
		stat: (p, o) => o ? rpc('fs.stat', { __spread: true, args: [p, o] }) : rpc('fs.stat', p),
		exists: (p) => rpc('fs.exists', p),
		// ★ streamId 必须透传：粘贴取消（ioast 取消钮）靠它向主进程发信号；旧代理把它吞了 → 取消永不生效
		copyFile: (src, dest, _onProgress, streamId) => rpc('fs.copyFile', { __spread: true, args: streamId ? [src, dest, streamId] : [src, dest] }),
		cancelCopy: (streamId) => rpc('fs.cancelCopy', streamId),
		copyTxEnd: (streamId) => rpc('fs.copyTxEnd', streamId),
	},
	clipboard: {
		writeText: (s) => rpc('clipboard.writeText', s),
		readText: () => rpc('clipboard.readText'),
		probe: () => rpc('clipboard.probe'),
		// expected = DOM 侧看到的条目数（仅供壳层「读少了」诊断，绝不裁剪结果）
		readFiles: (expected) => rpc('clipboard.readFiles', expected),
		lastRead: () => rpc('clipboard.lastRead'),
		writeFiles: (paths) => rpc('clipboard.writeFiles', paths),
		readImage: () => rpc('clipboard.readImage'),
	},
	shell: {
		openPath: (p) => rpc('shell.openPath', p),
		openTerminal: (p, t) => rpc('shell.openTerminal', { __spread: true, args: [p, t] }),
		openRecycleBin: () => rpc('shell.openRecycleBin'),
		openExternal: (url) => rpc('shell.openExternal', url),
	},
	store: {
		get: (k) => rpc('store.get', k),
		set: (k, v) => rpc('store.set', { key: k, value: v }),
		getLocal: (k) => rpc('store.getLocal', k),
		setLocal: (k, v) => rpc('store.setLocal', { key: k, value: v }),
	},
	roam: {
		get: (k) => rpc('roam.get', k),
		set: (k, v) => rpc('roam.set', { __spread: true, args: [k, v] }),
		getAll: () => rpc('roam.getAll'),
	}
};

// ★ VIG 履历埋点（老 q3 recordRoamTick/recordRoamFileOp 语义）：q/w/x/k 键盘点击 + f/fc 文件操作
//   k=点击（文件/文件夹/qq区/历史区）· q=Q键编辑 · w=W键打开 · x=快捷键总数 · f=新建 · fc=文件操作总数
function _vigBump(mod, add) {
	try {
		var pb = parent && parent.qqqideBridge;
		if (pb && pb.vig && pb.vig.bump) { pb.vig.bump(mod, add); }
	} catch (e) { }
	// ★ git badge 活动踢：文件操作（新建/删除/重命名/粘贴 = fc 计数）→ 通知主窗口刷新未提交数
	try {
		if (add && add.fc) {
			var pp = window.parent;
			if (pp && pp.qqqGitPoll && pp.qqqGitPoll.kick) pp.qqqGitPoll.kick('roam');
		}
	} catch (e) { }
}

// 初始主题同步
(function(){
  try {
    if (parent && parent.qqqideTheme) {
      if (parent.qqqideTheme.isDark()) document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      var t = parent.document.documentElement.getAttribute('data-theme');
      if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    }
  } catch(e) { parent.postMessage({ type: 'qqqide-theme-request' }, '*'); }
})();

// ---- Persistent state (loaded async on boot) ----
var currentPath = '';
var selectedItems = [];
var selectedItem = null;
var lastSelectedItem = null;
var lnkJumpFromPath = null; // ★ 从 .lnk 快捷方式跳转时记录来源目录，返回时回到这里而非上层
var sortBy = 'name', _globalSortBy = 'name';
var szMode = 'nothing', _globalSzMode = 'nothing';   // 全局默认 = 设置中心 szDisplayMode（boot 时读取；'nothing'=不显示——老 q3 语义）
var filesOnTop = false;
var sidebarW = 136;   // ★ zoom 0.85→1 等效（2026-10-03 根治）：160×0.85 = 136（旧存量值读取时经 _swNorm 自动迁移）
var _qqiq = [];           // [{path,type}]
var _pinnedDirs = [];      // [path]
var _fineScm = {};         // { normalizedPath: {szMode,sortBy,filesOnTop,ts} }
var _cmdHistory = { address: [], fileFilter: [], qqFilter: [] };
var _lineSpacing = -1.5;   // ★ 行距（旧世界步进 17px 等效）：行高 18.5 + 边距 -1.5 = 步进 17（=旧 0.85 世界 20×0.85 实测）；整数步进→图标相位恒整、纯色线（2026-10-03 zoom 根治 v2）
var FINE_SCM_MAX = 500;
var sessionSizeCache = {};   // ★ 仅会话内: Space 强制尺寸, 切目录/切 SCM 模式即清空 (q3 对齐, 不持久化)
var _lastRenderedDir = null;  // 上次渲染目录 — 用于强制尺寸失效判定
var _lastRenderSzMode = null; // 上次渲染 SCM 模式 — 用于强制尺寸失效判定

// ---- Persistence helpers ----
function _normPath(p) { return (p || '').toLowerCase().replace(/\//g, '\\').replace(/[\\]+$/, ''); }
function _fineScmSave() {
	// Evict oldest beyond 500
	var keys = Object.keys(_fineScm);
	if (keys.length > FINE_SCM_MAX) {
		var sorted = keys.sort(function(a, b) { return (_fineScm[a].ts || 0) - (_fineScm[b].ts || 0); });
		var toRemove = sorted.slice(0, keys.length - FINE_SCM_MAX);
		for (var i = 0; i < toRemove.length; i++) delete _fineScm[toRemove[i]];
	}
	_roamSet('roam.fineScm', _fineScm);
}
// ★ 设置中心接线（2026-09-29 用户定案 · 老 q3 语义：settings.szDisplayMode/sortBy 即 roam 全局默认）：
//   sz 显示 / 排序 / 自动感知 = qqq-prefs 消费方；侧栏 S/C/M/N 按钮 = 每目录覆盖 fineScm（覆盖优先）。
//   qqq-prefs 变更（设置修改 / 云拉取 / 恢复默认 / 激活）→ 实时重算 + 重渲染。
var _autoWatchEnabled = true;   // 设置中心 autoWatchChanges（默认开）；实际值 boot 时从 qqq-prefs 读取
function _prefGet(key) {
	try {
		if (parent && parent.qqqPrefs && parent.qqqPrefs.get) { return parent.qqqPrefs.get(key); }
	} catch (e) { }
	return undefined;
}
function _applyCenterPrefs() {
	var gs = _prefGet('szDisplayMode');
	var gt = _prefGet('sortBy');
	var aw = _prefGet('autoWatchChanges');
	var changed = false;
	if (gs && gs !== _globalSzMode) { _globalSzMode = gs; changed = true; }
	if (gt && gt !== _globalSortBy) { _globalSortBy = gt; changed = true; }
	if (typeof aw === 'boolean' && aw !== _autoWatchEnabled) {
		_autoWatchEnabled = aw;
		_syncWatch();
	}
	if (changed) {
		applyFineScm(currentPath);
		if (currentPath) reloadCurrentDir();
	}
}
// 自动感知 watcher 同步：开 → 绑当前目录；关 → 清 watcher（主进程 _watchDir('') = 释放绑定，零性能开销）
function _syncWatch() {
	try {
		if (_autoWatchEnabled) { if (currentPath) rpc('roam.watchDir', currentPath).catch(function () { }); }
		else { rpc('roam.watchDir', '').catch(function () { }); }
	} catch (e) { }
}
function _applyLineSpacing() {
	try { document.documentElement.style.setProperty('--roam-ls', _lineSpacing + 'px'); } catch(e) {}
}
function _qqiqSave() { _roamSet('roam.qqiq', _qqiq); }
function _pinnedSave() { _roamSet('roam.pinnedDirs', _pinnedDirs); }
function _historySave() { _roamSet('roam.lastVisitedDir', currentPath); }
function _cmdHistorySave() { _roamSet('roam.cmdHistory', _cmdHistory); }
// 历史对象归一：老数据只有 address/qqFilter 两个键（fileFilter 是新键）→ 三键恒为数组，写入/读取不必各判一次
function _cmdHistoryNorm(h) {
	var out = (h && typeof h === 'object') ? h : {};
	for (var k in _HISTORY_BOXES) { if (!Array.isArray(out[k])) out[k] = []; }
	return out;
}
// ★ zoom 0.85→1 迁移（2026-10-03 根治）：旧存量 sidebarWidth 为 0.85 坐标系逻辑值 → ×0.85 换算；
//   新格式 { v, ver:2 } 直接取用。两读取点（boot 启动 / 跨窗口同步）+ 保存共用。
function _swNorm(v) {
	if (v && typeof v === 'object' && typeof v.v === 'number') return v.v;
	if (typeof v === 'number') return Math.round(v * 0.85 * 2) / 2;
	return null;
}
function _sidebarSave() { _roamSet('roam.sidebarWidth', { v: sidebarW, ver: 2 }); }
// ★ 跨窗口同步: 其他窗口改了 OS 级数据 → 重载对应 key
function _onRoamChanged(key, value) {
	if (value === undefined || value === null) return;
	switch (key) {
		case 'roam.fineScm': if (typeof value === 'object') _fineScm = value; break;
		case 'roam.qqiq': if (Array.isArray(value)) { _qqiq = value; renderQqiqSection(); } break;
		case 'roam.pinnedDirs': if (Array.isArray(value)) { _pinnedDirs = value; renderPinnedDirs(); } break;   // 跨窗写入（主窗口落座 → 基地入置顶区）必须即时上屏
		case 'roam.cmdHistory': if (value && typeof value === 'object') _cmdHistory = _cmdHistoryNorm(value); break;
		case 'roam.prefs':
			// 全局 sz/排序 已迁设置中心（qqq-prefs）——roam.prefs 仅剩 lineSpacing
			if (value && typeof value === 'object') {
				if (typeof value.lineSpacing === 'number') _lineSpacing = Math.round(value.lineSpacing * 0.85 * 2) / 2;   // ★ 旧 0.85 坐标系存量迁移（0.5 网格；默认 -2 → -1.5）
			}
			_applyLineSpacing();
			break;
		case 'roam.lastVisitedDir': if (typeof value === 'string') {} break;
		case 'roam.sidebarWidth':
			var _swv = _swNorm(value);
			if (typeof _swv === 'number' && _swv > 42 && _swv < 425) { sidebarW = _swv; applySidebarWidth(); }
			break;
	}
}
function applySidebarWidth() {
	var sb = document.getElementById('sidebar');
	var rz = document.getElementById('sidebarResizer');
	var ct = document.getElementById('kyContent');
	if (!sb || !rz || !ct) return;
	sb.style.width = sidebarW + 'px';
	rz.style.left = sidebarW + 'px';
	ct.style.left = (sidebarW + 7) + 'px';
}

function fineScmGet(p) {
	var k = _normPath(p);
	return _fineScm[k] || { szMode: null, sortBy: null, filesOnTop: false };
}
function fineScmSet(p, sz, so, fot) {
	var k = _normPath(p);
	if (sz === null && so === null && !fot) { delete _fineScm[k]; }
	else { _fineScm[k] = { szMode: sz, sortBy: so, filesOnTop: !!fot, ts: Date.now() }; }
	_fineScmSave();
}

// Apply fine-grained SCM for current folder
function applyFineScm(p) {
	var f = fineScmGet(p);
	// Effective: fine（每目录覆盖） > global（设置中心全局默认） > 出厂默认
	//   'nothing' = 真正不显示（老 q3 语义——全局默认即可为「不显示」；侧栏 S/C/M 按钮可按目录覆盖）
	szMode = f.szMode || _globalSzMode;
	sortBy = f.sortBy || _globalSortBy;
	filesOnTop = !!f.filesOnTop;
	updateSCMButtons();
}

// ---- Binary detection (from q3, enhanced: no false-positive on .ts/.js/.py) ----
var _KNOWN_BINARY_EXTS = {
	'.png':1, '.jpg':1, '.jpeg':1, '.gif':1, '.bmp':1, '.webp':1, '.ico':1, '.svg':1, '.tif':1, '.tiff':1,
	'.mp3':1, '.mp4':1, '.avi':1, '.mov':1, '.mkv':1, '.wmv':1, '.flv':1, '.webm':1, '.ogg':1, '.wav':1, '.flac':1, '.aac':1, '.m4a':1, '.wma':1, '.opus':1,
	'.exe':1, '.dll':1, '.so':1, '.dylib':1, '.bin':1, '.sys':1, '.ocx':1, '.drv':1,
	'.zip':1, '.tar':1, '.gz':1, '.bz2':1, '.7z':1, '.rar':1, '.xz':1, '.lz4':1, '.zst':1,
	'.pdf':1, '.doc':1, '.docx':1, '.xls':1, '.xlsx':1, '.ppt':1, '.pptx':1,
	'.psd':1, '.ai':1, '.ttf':1, '.otf':1, '.woff':1, '.woff2':1, '.eot':1,
	'.db':1, '.sqlite':1, '.sq3':1, '.mdb':1,
};
// Known text extensions (whitelist, never binary)
var _KNOWN_TEXT_EXTS = {
	'.txt':1, '.md':1, '.js':1, '.mjs':1, '.cjs':1, '.ts':1, '.tsx':1, '.jsx':1, '.json':1, '.jsonc':1,
	'.html':1, '.htm':1, '.css':1, '.scss':1, '.less':1, '.xml':1, '.svg':1, '.yml':1, '.yaml':1,
	'.py':1, '.pyw':1, '.rs':1, '.go':1, '.c':1, '.h':1, '.cpp':1, '.hpp':1, '.cc':1, '.java':1,
	'.rb':1, '.php':1, '.pl':1, '.pm':1, '.sh':1, '.bash':1, '.zsh':1, '.bat':1, '.cmd':1, '.ps1':1,
	'.sql':1, '.r':1, '.lua':1, '.swift':1, '.kt':1, '.kts':1, '.dart':1, '.scala':1, '.clj':1,
	'.toml':1, '.ini':1, '.cfg':1, '.conf':1, '.log':1, '.csv':1, '.tsv':1,
	'.vue':1, '.svelte':1, '.astro':1, '.gitignore':1, '.dockerfile':1, '.env':1,
};
function isBinaryByName(name) {
	if (!name) return false;
	var n = name.toLowerCase();
	var dot = n.lastIndexOf('.');
	if (dot === -1) return false;
	var ext = n.substring(dot);
	if (_KNOWN_TEXT_EXTS[ext]) return false;
	if (_KNOWN_BINARY_EXTS[ext]) return true;
	return null;
}
// ★ 媒体分类（图片/视频/音频）唯一真理源 = core/media-kinds.js——本文件零副本（禁再添本地扩展名表）
//   IMAGE = 悬浮预览层可显示全集（原生组 + psd/tif/tiff 抽帧转码）· VIDEO/AUDIO = 独立播放器窗可播全集
//   Q 键优先级不变：图片（含 svg）优先走悬浮预览、不进编辑器；表外格式恒非媒体（.ts 恒排除 = TypeScript）
var _MK = window.qqqMediaKinds;
if (!_MK) { try { console.error('[roam] core/media-kinds.js 未加载 —— 媒体分类不可用'); } catch (e0) { } }
var _OVERLAY_IMG_EXTS = _MK ? _MK.IMAGE : {};
var _OVERLAY_VIDEO_EXTS = _MK ? _MK.VIDEO : {};
var _OVERLAY_AUDIO_EXTS = _MK ? _MK.AUDIO : {};
function _overlayExtOf(name) { return _MK ? _MK.extOf(name) : ''; }
function isOverlayImageByName(name) { return _MK ? (_MK.kindOf(name) === 'image') : false; }
// Content-based check: read first 512 bytes, look for null bytes
async function isBinaryByContent(filePath) {
	try { var d = await bridge.fs.read(filePath); if (!d) return false;
		var n = Math.min(d.length, 512); for (var i = 0; i < n; i++) if (d.charCodeAt(i) === 0) return true;
		return false;
	} catch(e) { return false; }
}
// Combined: ext whitelist > ext blacklist > null-byte content check
async function isProbablyBinary(entry) {
	if (!entry || entry.isDir) return false;
	var byName = isBinaryByName(entry.name);
	if (byName !== null) return byName;
	return await isBinaryByContent(entry.path);
}

// ---- Sound effects (from q3) ----
function _playSfx(name) {
	try { parent.postMessage({ type: 'qqq-sfx', name: name }, '*'); } catch(e) {}
}

// ---- Utility ----
// ★ 路径分隔符判定唯一机（跨平台）：POSIX 上反斜杠是**合法的文件名字符**，
//   旧实现「只要含 \ 就当 Windows」（indexOf('\\') >= 0）在 mac/Linux 上会让父路径里带 \ 的名字
//   把子项拼错目录。判定顺序固定：起始 / → POSIX；盘符或 UNC → Windows；只含一种 → 按那种；
//   都没有（裸名）→ 当前平台。禁再写第二套判定（全文件所有拼路径处都过这里）。
function sepOf(p) {
	var s = String(p == null ? '' : p);
	if (s.charAt(0) === '/') return '/';
	if (/^[A-Za-z]:[\\/]/.test(s) || s.indexOf('\\\\') === 0) return '\\';
	var hasB = s.indexOf('\\') >= 0, hasF = s.indexOf('/') >= 0;
	if (hasB) return '\\';
	if (hasF) return '/';
	try {
		if (typeof navigator !== 'undefined' && /^Win/i.test(String(navigator.platform || ''))) return '\\';
	} catch (e) { /* silent-ok: 取不到平台标识就按 POSIX 处理（路径类无副作用） */ }
	return '/';
}
function pathJoin(a, b) {
	if (!a) return b;
	if (/[\\/]$/.test(a)) return a + b;
	return a + sepOf(a) + b;
}
function baseName(p) {
	var parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
	return parts[parts.length - 1] || p;
}
var SZ_GB_THRESHOLD = 1000000000;
var SZ_GB_COLOR = 'rgb(248,48,0)';
// 2026-08-05 性能: 格式化缓存(纯函数,同键入必同输出). Cap 800 entries 防泄漏
var _fmtCacheSz = {}, _fmtCacheDate = {}, _fmtCacheCount = 0;
function addThousandSep(num) {
	var s = String(Math.floor(num)), parts = [];
	for (var i = s.length; i > 0; i -= 3) parts.unshift(s.slice(Math.max(0, i - 3), i));
	return parts.join(',');
}
function formatFileSizeEx(bytes) {
	if (_fmtCacheSz[bytes]) return _fmtCacheSz[bytes];
	var formatted = addThousandSep(bytes);
	var result;
	if (bytes >= SZ_GB_THRESHOLD) {
		var parts = formatted.split(',');
		if (parts.length >= 4) {
			var gbParts = parts.slice(0, parts.length - 3);
			var restParts = parts.slice(parts.length - 3);
			result = { text: formatted, gbPart: gbParts.join(','), restPart: ',' + restParts.join(',') };
		} else { result = { text: formatted, gbPart: '', restPart: '' }; }
	} else { result = { text: formatted, gbPart: '', restPart: '' }; }
	_fmtCacheSz[bytes] = result;
	if (++_fmtCacheCount > 800) { _fmtCacheSz = {}; _fmtCacheDate = {}; _fmtCacheCount = 0; }
	return result;
}
function formatDateTime(date) {
	if (!date) return '';
	if (_fmtCacheDate[date]) return _fmtCacheDate[date];
	var d = new Date(date);
	if (isNaN(d.getTime())) return '';
	var y = d.getFullYear(), mo = String(d.getMonth() + 1).padStart(2, '0'), da = String(d.getDate()).padStart(2, '0');
	var h = String(d.getHours()).padStart(2, '0'), mi = String(d.getMinutes()).padStart(2, '0');
	var result = y + '.' + mo + '.' + da + ' ' + h + ':' + mi;
	_fmtCacheDate[date] = result;
	if (++_fmtCacheCount > 800) { _fmtCacheSz = {}; _fmtCacheDate = {}; _fmtCacheCount = 0; }
	return result;
}
function getSzContent(entry) {
	if (szMode === 'nothing') return '';
	if (szMode === 'size') {
		if (entry.isDir) return '';
		var bytes = entry.size || 0;
		var info = formatFileSizeEx(bytes);
		if (info.gbPart) return '<span style="color:' + SZ_GB_COLOR + '">' + info.gbPart + '</span>' + info.restPart + ' ';
		return info.text + ' ';
	}
	if (szMode === 'ctime') return formatDateTime(entry.ctimeMs) + ' ';
	if (szMode === 'mtime') return formatDateTime(entry.mtimeMs) + ' ';
	return '';
}

// ---- 历史下拉：地址 / 文件筛选 / find 三框唯一机器 ----
//   ★ 一个节点表 + 写入 + 渲染 + 拾取。旧实现是三套复制（去重截断 ×3、closest('.history-dropdown-item') ×3、
//     显示包装 ×2）——文件筛选框那次只写不读（节点压根不在 HTML 里，Enter 记下的词永远回显不出来）。
//   ★ 本块必须在第一个框的监听器之前求值：函数声明会提升，但这张表是 var 赋值。
var HISTORY_MAX = 20;
var _HISTORY_BOXES = {
	address:    { input: 'addressInput',    dd: 'addressHistoryDropdown' },
	fileFilter: { input: 'fileFilterInput', dd: 'fileFilterHistoryDropdown' },
	qqFilter:   { input: 'qqFilterInput',   dd: 'qqFilterHistoryDropdown' }
};
function _histEl(key, part) { var box = _HISTORY_BOXES[key]; return box ? document.getElementById(box[part]) : null; }

function hideAllDropdowns() {
	var dds = document.querySelectorAll('.history-dropdown');
	for (var i = 0; i < dds.length; i++) dds[i].style.display = 'none';
}

// 渲染：前置 = 输入框真持有焦点（否则弹层抢焦点）；无历史 → 只收面板，不弹空壳
function _showHistoryDropdown(inputEl, ddEl, list) {
	hideAllDropdowns();
	if (!inputEl || !ddEl || document.activeElement !== inputEl || !list || !list.length) return;
	var frag = document.createDocumentFragment();
	for (var i = 0; i < list.length; i++) {
		var div = document.createElement('div');
		div.className = 'history-dropdown-item';
		div.textContent = list[i];
		div.setAttribute('data-value', list[i]);
		frag.appendChild(div);
	}
	ddEl.innerHTML = '';
	ddEl.appendChild(frag);
	ddEl.style.display = 'block';
}

function showHistory(key) {
	_showHistoryDropdown(_histEl(key, 'input'), _histEl(key, 'dd'), _cmdHistory[key] || []);
}

// 写入（去重 → 最近在前 → 上限）：Enter 唯一入口；持久化随 _cmdHistorySave 落 roam.cmdHistory
function _cmdHistoryPush(key, val) {
	var v = String(val == null ? '' : val).trim();
	if (!v || !_HISTORY_BOXES[key]) return;
	var arr = Array.isArray(_cmdHistory[key]) ? _cmdHistory[key] : [];
	arr = arr.filter(function(x) { return x !== v; });
	arr.unshift(v);
	if (arr.length > HISTORY_MAX) arr.length = HISTORY_MAX;
	_cmdHistory[key] = arr;
	_cmdHistorySave();
}

// 拾取接线（唯一）：mousedown 阻止默认 = 「面板先关、click 永远落空」的唯一防线
function _bindHistoryPick(key, onPick) {
	var dd = _histEl(key, 'dd');
	if (!dd) return;
	dd.addEventListener('mousedown', function(e) { e.preventDefault(); });
	dd.addEventListener('click', function(e) {
		var it = e.target && e.target.closest ? e.target.closest('.history-dropdown-item') : null;
		if (!it) return;
		hideAllDropdowns();
		onPick(it.getAttribute('data-value') || it.textContent);
	});
}

// ---- Address bar ----
var addressInput = document.getElementById('addressInput');
var addressDisplay = document.getElementById('addressDisplay');

function updateAddressDisplay(p) {
	if (!addressDisplay) return;
	var parts = p.split(/[\\/]/).filter(Boolean);
	addressDisplay.innerHTML = parts.map(function(s) { return '<span>' + escHtml(s) + '</span>'; }).join('<span class="path-sep">›</span>');
}
// 文本转义：旧实现每次调用都 createElement('div') + 读回 innerHTML（建节点 + 触发解析）
function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>]/g, function(c) { return c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'; }); }

addressInput.addEventListener('keydown', function(e) {
	if (e.key === 'Enter') {
		e.preventDefault();
		var p = addressInput.value.trim();
		if (p) { _cmdHistoryPush('address', p); navigateTo(p); }
		addressInput.blur();
	} else if (e.key === 'ArrowDown') {
		e.preventDefault();
		showHistory('address');   // 走过/输入过的路径按需展开（不自动弹：避免每次点地址栏都盖住列表）
	} else if (e.key === 'Escape') {
		hideAllDropdowns();
		addressInput.value = currentPath;   // 放弃本次编辑，回到真实当前目录
		addressInput.blur();
	}
});
// 框清空 = 想看走过的路径（与 find / 筛选框同语义：空框弹历史）
addressInput.addEventListener('input', function() {
	if (addressInput.value === '') showHistory('address'); else hideAllDropdowns();
});
addressInput.addEventListener('blur', function() {
	hideAllDropdowns();
	if (addressInput.value !== currentPath) addressInput.value = currentPath;   // 半截输入不留存
});
_bindHistoryPick('address', function(v) { addressInput.value = v; navigateTo(v); addressInput.blur(); });

// ---- Copy path button ----
document.getElementById('addressCopyBtn').addEventListener('click', function() {
	if (currentPath) bridge.clipboard.writeText(currentPath).catch(() => {
		if (navigator.clipboard) navigator.clipboard.writeText(currentPath).catch(() => {});
	});
});

// ---- Navigate ----
// ★ 导航意图纪年（防旧异步回填 / 迟到拉回）：用户每次导航意图 ++（navigateTo 入口 + .lnk 解析起手）。
//   异步续段（列表加载 / .lnk 解析 / Backspace 来源校验 / Desktop 解析）落地前比对——纪年已变 =
//   期间已有更新的用户导航 → 旧续段一律放弃（绝不用旧结果覆盖新目录，也绝不把用户拉回旧目标）。
var _navEpoch = 0;
function navigateTo(p, opts) {
	opts = opts || {};
	_navEpoch++;
	// ★ 正常导航时清除 lnkJumpFromPath（lnk 跳转在调用后重新设置）
	if (!opts.keepLnkJump) lnkJumpFromPath = null;
	currentPath = p;
	// ★ 自动感知（设置中心 autoWatchChanges，默认开）：开 → 主进程 fs.watch 当前目录（外部变化自动刷新）；
	//   关 → 释放 watcher（零性能开销）。fire-and-forget — RPC 失败静默降级，不阻塞导航。
	_syncWatch();
	applyFineScm(p);
	addressInput.value = p;
	updateAddressDisplay(p);
	var abi = document.getElementById('addressBarInner'); if (abi) abi.setAttribute('data-tooltip', p || '');
	loadFileList(p);
	// ★ 纯浏览不记录 qq 区——与 q3 一致：只有做实际操作（新建/删除/重命名/Q编辑/W系统打开）才进 qq 区
	_historySave();
}

// 返回上一层目录
function goUpOneLevel() {
	if (!currentPath) return;
	var parts = currentPath.replace(/[\\/]+$/, '').split(/[\\/]/);
	if (parts.length > 1) {
		parts.pop();
		var sep = sepOf(currentPath);
		var parent = parts.join(sep);
		// Windows 盘符根目录补反斜杠（如 C: → C:\）
		if (sep === '\\' && parent.length === 2 && parent[1] === ':') parent += '\\';
		navigateTo(parent);
	}
}

// ---- Windows .lnk 快捷方式解析（纯 JS，从 q3 移植）----
// 规范: MS-SHLLINK (Shell Link Binary File Format)
// 键入: base64 编码的 .lnk 文件内容
// 输出: { candidates: [...], ansiPath: '...' } — candidates 按优先级排序（Unicode 来源优先）
// ★ 关键教训（q3 已验证）: 解析阶段不做存在性判断（浏览器无 fs.existsSync），
//   交由 resolveLnkTarget 用 bridge.fs.stat 异步校验——与 q3 的 fs.existsSync 完全等价。
function parseLnkTargetFromBase64(base64) {
	try {
		var raw = atob(base64);
		var buf = new Uint8Array(raw.length);
		for (var i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);

		function uint32LE(off) { return buf[off] | (buf[off+1]<<8) | (buf[off+2]<<16) | (buf[off+3]<<24); }
		function uint16LE(off) { return buf[off] | (buf[off+1]<<8); }

		// 最小有效 .lnk 大小: 76 字节头
		if (buf.length < 76) return null;
		// 验证魔数: 4C 00 00 00
		if (uint32LE(0) !== 0x4C) return null;

		var linkFlags = uint32LE(0x14);
		var hasLinkTargetIDList = (linkFlags & 0x01) !== 0;
		var hasLinkInfo = (linkFlags & 0x02) !== 0;

		var offset = 76;
		// 跳过 LinkTargetIDList
		if (hasLinkTargetIDList) {
			if (offset + 2 > buf.length) return null;
			var idListSize = uint16LE(offset);
			offset += 2 + idListSize;
		}

		var candidates = [];
		var ansiPath = null;

		// 从 LinkInfo 提取路径
		if (hasLinkInfo) {
			if (offset + 28 <= buf.length) {
				var linkInfoStart = offset;
				var linkInfoSize = uint32LE(offset);
				var linkInfoHeaderSize = uint32LE(offset + 4);
				var linkInfoFlags = uint32LE(offset + 8);
				var hasVolumeIDAndLocalBasePath = (linkInfoFlags & 0x01) !== 0;

				if (hasVolumeIDAndLocalBasePath && linkInfoSize >= 28) {
					var localBasePathOffset = uint32LE(offset + 16);

					// ① Unicode 路径（header size >= 0x24）—— 最优先
					if (linkInfoHeaderSize >= 0x24 && offset + 32 <= buf.length) {
						var unicodeOffset = uint32LE(offset + 28);
						if (unicodeOffset > 0 && unicodeOffset < linkInfoSize) {
							var uStart = linkInfoStart + unicodeOffset;
							var uEnd = uStart;
							while (uEnd + 1 < buf.length && !(buf[uEnd] === 0 && buf[uEnd + 1] === 0)) uEnd += 2;
							if (uEnd > uStart) {
								var utf16 = '';
								for (var j = uStart; j < uEnd; j += 2) utf16 += String.fromCharCode(buf[j] | (buf[j+1]<<8));
								if (utf16 && utf16.length > 2) candidates.push(utf16);
							}
						}
					}

					// ② ANSI 路径（先收集，不立即返回——中文系统 GBK→Latin-1=乱码）
					if (localBasePathOffset > 0 && localBasePathOffset < linkInfoSize) {
						var aStart = linkInfoStart + localBasePathOffset;
						var aEnd = aStart;
						while (aEnd < buf.length && buf[aEnd] !== 0) aEnd++;
						if (aEnd > aStart) {
							ansiPath = '';
							for (var k = aStart; k < aEnd; k++) ansiPath += String.fromCharCode(buf[k]);
							// 纯 ASCII 路径直接进 candidates（高优先级）
							if (ansiPath && ansiPath.length > 2 && /^[A-Z]:\\.+/.test(ansiPath) && !/[^\x00-\x7F]/.test(ansiPath)) {
								candidates.push(ansiPath);
							}
						}
					}
				}
			}
		}

		// ③ 兜底: 扫描整个文件找 Unicode 路径模式 "X:\"（[A-Z] 00 3A 00 5C 00）
		for (var s = 0; s < buf.length - 10; s++) {
			var b0 = buf[s];
			if (b0 >= 0x41 && b0 <= 0x5A && buf[s+1] === 0 &&
			    buf[s+2] === 0x3A && buf[s+3] === 0 &&
			    buf[s+4] === 0x5C && buf[s+5] === 0) {
				var e = s;
				while (e + 1 < buf.length && !(buf[e] === 0 && buf[e+1] === 0)) e += 2;
				if (e > s + 4) {
					var path16 = '';
					for (var j = s; j < e; j += 2) path16 += String.fromCharCode(buf[j] | (buf[j+1]<<8));
					if (path16 && path16.length > 3 && /^[A-Z]:\\.+/.test(path16)) candidates.push(path16);
				}
			}
		}

		return { candidates: candidates, ansiPath: ansiPath };
	} catch(_) { return null; }
}

// 异步解析 .lnk 文件，返回目标路径或 null
// ★ 与 q3 parseLnkTarget 完全等价：解析所有候选路径，用 bridge.fs.stat 逐个校验（= q3 的 fs.existsSync）
async function resolveLnkTarget(lnkPath) {
	try {
		var b64 = await bridge.fs.readBase64(lnkPath);
		if (!b64) return null;
		var result = parseLnkTargetFromBase64(b64);
		if (!result) return null;

		// q3 核心逻辑：fs.existsSync 逐候选校验（浏览器用 bridge.fs.stat 异步等价）
		var cands = result.candidates || [];
		for (var i = 0; i < cands.length; i++) {
			try {
				var st = await bridge.fs.stat(cands[i]);
				if (st) return cands[i];
			} catch(_) {}
		}

		// ANSI 路径（含中文会乱码→stat 返回 null→自然跳过）
		if (result.ansiPath && result.ansiPath.length > 2) {
			try {
				var st2 = await bridge.fs.stat(result.ansiPath);
				if (st2) return result.ansiPath;
			} catch(_) {}
		}

		// 最后兜底：返回 ANSI 路径（即使不存在，与 q3 行为一致）
		return result.ansiPath;
	} catch(_) { return null; }
}

// ---- qqiq & pinnedDirs (client-side, persisted via store) ----
// ★ 2026-09-22 qq 区双区（上=文件夹区 / find 框=分界 / 下=文件区）：
//   默认按实测区高精确填空（fit = ⌊区高 ÷ 实测行高⌋，多一行也不给 → 不出现滚动条）；
//   滚轮秘籍 = 区内下滚到底 → 该区续加一批（QQ_WHEEL_STEP），封顶 QQ_WHEEL_MAX/区；
//   数据库保存 QQ_IQ_MAX 条，超出显示上限的老条目靠 find 框筛出（检索池 = 全库文件）。
var QQ_IQ_MAX = 400;       // 数据库保存上限（find 检索池 = 这 400 条）
var QQ_WHEEL_STEP = 10;    // 滚轮秘籍：每次扩载条数
var QQ_WHEEL_MAX = 100;    // 滚轮秘籍：每区显示上限
var QQ_PIN_MAX = 6;

var _qqFilterText = '';                    // find 框文本（只作用于文件区）
var _qqShown = { dirs: 0, files: 0 };      // 显示条数（0=按 fit 自动；滚轮扩载后为绝对值，只增不减）
var _qqExpandTs = { dirs: 0, files: 0 };   // 扩载冷却时间戳（防触控板惯性连环扩载）
var _qqPanesReady = false;

function _qqiqKey(p) { return _normPath(p); }

function recordDirHistory(dirPath) {
	if (!dirPath) return;
	var key = _qqiqKey(dirPath);
	// Skip if already pinned
	if (_pinnedDirs.some(function(d) { return _qqiqKey(d) === key; })) return;
	// Dedup & push to top
	_qqiq = _qqiq.filter(function(item) { return _qqiqKey(item.path) !== key; });
	_qqiq.unshift({ path: dirPath, type: 'dir' });
	if (_qqiq.length > QQ_IQ_MAX) _qqiq.length = QQ_IQ_MAX;
	_qqiqSave();
	renderQqiqSection();
}

function recordFileHistory(filePath) {
	if (!filePath) return;
	var dirPath = filePath.replace(/[\\/][^\\/]+$/, '');
	var dirKey = _qqiqKey(dirPath), fileKey = _qqiqKey(filePath);
	var pinnedKeys = _pinnedDirs.map(_qqiqKey);
	// Remove old
	_qqiq = _qqiq.filter(function(item) { var k = _qqiqKey(item.path); return k !== dirKey && k !== fileKey; });
	// Insert dir first (if not pinned), then file
	if (pinnedKeys.indexOf(dirKey) === -1) _qqiq.unshift({ path: dirPath, type: 'dir' });
	_qqiq.unshift({ path: filePath, type: 'file' });
	if (_qqiq.length > QQ_IQ_MAX) _qqiq.length = QQ_IQ_MAX;
	_qqiqSave();
	renderQqiqSection();
}

function pinDirectory(dirPath) {
	if (!dirPath) return;
	var key = _qqiqKey(dirPath);
	// Remove from qqiq
	_qqiq = _qqiq.filter(function(item) { return _qqiqKey(item.path) !== key; });
	// Dedup pinned, push to bottom
	_pinnedDirs = _pinnedDirs.filter(function(d) { return _qqiqKey(d) !== key; });
	_pinnedDirs.push(dirPath);
	// Overflow: oldest moves back to qqiq
	while (_pinnedDirs.length > QQ_PIN_MAX) {
		var removed = _pinnedDirs.shift();
		_qqiq.unshift({ path: removed, type: 'dir' });
	}
	_qqiqSave(); _pinnedSave();
	renderQqiqSection(); renderPinnedDirs();
}

function unpinDirectory(dirPath) {
	if (!dirPath) return;
	var key = _qqiqKey(dirPath);
	_pinnedDirs = _pinnedDirs.filter(function(d) { return _qqiqKey(d) !== key; });
	_qqiq = _qqiq.filter(function(item) { return _qqiqKey(item.path) !== key; });
	_qqiq.unshift({ path: dirPath, type: 'dir' });
	_pinnedSave(); _qqiqSave();
	renderQqiqSection(); renderPinnedDirs();
}

function movePinnedDir(dirPath, direction) {
	var key = _qqiqKey(dirPath);
	var idx = -1;
	for (var i = 0; i < _pinnedDirs.length; i++) { if (_qqiqKey(_pinnedDirs[i]) === key) { idx = i; break; } }
	if (idx === -1) return;
	var target = direction === 'up' ? idx - 1 : idx + 1;
	if (target < 0 || target >= _pinnedDirs.length) return;
	var tmp = _pinnedDirs[idx]; _pinnedDirs[idx] = _pinnedDirs[target]; _pinnedDirs[target] = tmp;
	_pinnedSave(); renderPinnedDirs();
}

function _qqPaneEl(kind) { return document.getElementById(kind === 'dirs' ? 'qqDirsPane' : 'qqFilesPane'); }
function _qqBarEl(kind) { return document.getElementById(kind === 'dirs' ? 'qqDirsScrollbar' : 'qqFilesScrollbar'); }
function _qqThumbEl(kind) { return document.getElementById(kind === 'dirs' ? 'qqDirsThumb' : 'qqFilesThumb'); }

// 分区数据源（保序：最近使用在前；dirs=非 file，files=file）
function _qqSource(kind) {
	return _qqiq.filter(function(item) { return (item.type === 'file') === (kind === 'files'); });
}

// 实测几何：pane 与条目同用 getBoundingClientRect（zoom 下同一坐标系，比值恒准，不混用 clientHeight）
function _qqGeo(pane) {
	var items = pane.querySelectorAll('.qq-item');
	var rowH = 0;
	for (var i = 0; i < items.length; i++) {
		if (items[i].style.display === 'none') continue;
		var h = items[i].getBoundingClientRect().height;
		if (h > 0) { rowH = h; break; }
	}
	if (rowH <= 0 && items.length) {
		// 全部被隐藏（过滤清空后重填、首次建 DOM）→ 临时显形量一次（量完原样还原）
		var probe = items[0], prev = probe.style.display;
		probe.style.display = '';
		rowH = probe.getBoundingClientRect().height;
		probe.style.display = prev;
	}
	return { h: pane.getBoundingClientRect().height, rowH: rowH };
}

// 默认填空条数 = ⌊区高 ÷ 实测行高⌋
function _qqFit(kind) {
	var pane = _qqPaneEl(kind);
	if (!pane) return 0;
	var g = _qqGeo(pane);
	if (g.h < 8 || g.rowH <= 0) return 0;
	return Math.max(1, Math.floor(g.h / g.rowH));
}

// 显示条数上限 = max(fit, 滚轮扩载绝对值)，封顶 QQ_WHEEL_MAX
function _qqLimit(kind, fit) {
	return Math.min(Math.max(fit, _qqShown[kind] || 0), QQ_WHEEL_MAX);
}

// 应用可见性：过滤命中 + 显示条数 → display（不重建 DOM，保留滚动位置）
function _qqApplyVisible(kind) {
	if (window.__roamSashDrag) return;   // ★ 拖拽性能（2026-10-03）：拖动分割线时冻结填空重算（只改宽度、与可见条数无关）；收尾由 resizer onUp 统一补算
	var pane = _qqPaneEl(kind);
	if (!pane) return;
	var g = _qqGeo(pane);
	if (g.h < 8) return;   // 未布局/窗口隐藏（tab 切走）→ 交给 ResizeObserver 重算
	var items = pane.querySelectorAll('.qq-item');
	if (!items.length) { _qqUpdateThumb(kind); return; }
	if (g.rowH <= 0) return;
	var limit = _qqLimit(kind, Math.max(1, Math.floor(g.h / g.rowH)));
	var shown = 0;
	for (var i = 0; i < items.length; i++) {
		var el = items[i];
		var vis = (el.getAttribute('data-qq-match') !== '0') && (shown < limit);
		if (vis) shown++;
		var want = vis ? '' : 'none';
		if (el.style.display !== want) el.style.display = want;
	}
	_qqUpdateThumb(kind);
}

// 无轨极细滚动块（仅溢出时浮现 → 滚轮扩载后自然出现）；几何与 kope-a 一致
function _qqUpdateThumb(kind) {
	var pane = _qqPaneEl(kind), bar = _qqBarEl(kind), thumb = _qqThumbEl(kind);
	if (!pane || !bar || !thumb) return;
	var ch = pane.clientHeight, sh = pane.scrollHeight, st = pane.scrollTop;
	if (ch > 0 && sh > ch + 1) {
		bar.style.display = 'block';
		var barH = bar.clientHeight || ch;
		var th = Math.min(barH, Math.max(24, (ch / sh) * barH));
		thumb.style.height = th + 'px';
		thumb.style.top = ((sh - ch) > 0 ? (st / (sh - ch)) * (barH - th) : 0) + 'px';
	} else {
		bar.style.display = 'none';
	}
}

function renderQqPane(kind) {
	var pane = _qqPaneEl(kind);
	if (!pane) return;
	var src = _qqSource(kind);
	var cap = (kind === 'dirs') ? QQ_WHEEL_MAX : QQ_IQ_MAX;   // 文件夹区最大可见 = 扩载上限，多余条目无展示路径
	var frag = document.createDocumentFragment();
	var n = Math.min(src.length, cap);
	for (var i = 0; i < n; i++) {
		var el = buildQqiqItem(src[i]);
		el.setAttribute('data-qq-match', '1');
		frag.appendChild(el);
	}
	pane.innerHTML = '';
	pane.appendChild(frag);
	if (kind === 'files') _qqMarkFileMatches();   // 重建后重放 find 过滤
	pane.scrollTop = 0;
	_qqApplyVisible(kind);
}

function renderQqiqSection() {
	renderQqPane('dirs');
	renderQqPane('files');
}

// ★ 删一条 qq 区历史记忆（行首 × 的唯一入口）：只动 _qqiq + 落盘，不碰磁盘文件、不动置顶区。
//   只重绘该条所属分区并还原滚动位置（另一区零抖动）；没这条（已被其它窗口删）→ 不写盘不重绘。
function removeQqItem(item) {
	if (!item || !item.path) return;
	var isFile = (item.type === 'file');
	var key = _qqiqKey(item.path);
	var before = _qqiq.length;
	_qqiq = _qqiq.filter(function(it) { return !((it.type === 'file') === isFile && _qqiqKey(it.path) === key); });
	if (_qqiq.length === before) return;
	_qqiqSave();
	var kind = isFile ? 'files' : 'dirs';
	var pane = _qqPaneEl(kind);
	var st = pane ? pane.scrollTop : 0;
	renderQqPane(kind);
	if (pane && st > 0) { pane.scrollTop = st; _qqUpdateThumb(kind); }
}

// ---- 筛选框模糊匹配唯一机（空格分词 = AND，不区分大小写）----
//   唯一实现：文件列表筛选框（地址栏右侧）+ qq 文件区 find 框共用；禁第二套匹配逻辑。
//   语义 = 产品约定「多个筛选词按与逻辑组合」：名字里同时含每个词即命中——「m p4」命中 xxx.mp4。
//   \s 已覆盖 NBSP / 全角空格（U+3000）—— 只要视觉上是空白就分词，不产出「m p4」这种整串词。
function qqqFilterTerms(text) {
	var s = String(text || '').trim().toLowerCase();
	return s ? s.split(/\s+/).filter(Boolean) : [];
}
function qqqFilterHit(hay, terms) {
	if (!terms || !terms.length) return true;
	var h = String(hay || '').toLowerCase();
	for (var i = 0; i < terms.length; i++) { if (h.indexOf(terms[i]) === -1) return false; }
	return true;
}

// 文件列表筛选：输入事件与目录重载后重放同走这一处（筛选文本跨目录恒有效——禁「框里有字、列表却全显」）
function qqqApplyFileListFilter() {
	var inp = document.getElementById('fileFilterInput');
	var terms = qqqFilterTerms(inp ? inp.value : '');
	var items = document.querySelectorAll('#fileList .file-item');
	for (var i = 0; i < items.length; i++) {
		var want = qqqFilterHit(items[i].dataset.name || '', terms) ? '' : 'none';
		if (items[i].style.display !== want) items[i].style.display = want;
	}
}

// find 过滤只作用于文件区（上区零反应）；检索池 = 全库文件（含超出滚轮上限的老条目）
function _qqMarkFileMatches() {
	var pane = _qqPaneEl('files');
	if (!pane) return;
	var items = pane.querySelectorAll('.qq-item');
	if (!items.length) return;
	var terms = qqqFilterTerms(_qqFilterText);
	for (var i = 0; i < items.length; i++) {
		var it = items[i];
		var hay = (it.getAttribute('data-fullpath') || '') + ' ' + (it.textContent || '');
		it.setAttribute('data-qq-match', qqqFilterHit(hay, terms) ? '1' : '0');
	}
}

// ★ 滚轮秘籍：区内下滚到底 → 该区续加一批；扩载后内容溢出 → 极细滚动块浮现
function _qqOnWheel(e, kind) {
	var pane = _qqPaneEl(kind);
	if (!pane || e.deltaY <= 0 || e.ctrlKey) return;
	var over = pane.scrollHeight - pane.clientHeight;
	if (over > 1 && pane.scrollTop < over - 1) return;   // 还能滚 → 原生滚动
	var items = pane.querySelectorAll('.qq-item');
	var matched = 0;
	for (var i = 0; i < items.length; i++) { if (items[i].getAttribute('data-qq-match') !== '0') matched++; }
	if (!matched) return;
	var fit = _qqFit(kind);
	if (fit <= 0) return;
	var cur = _qqLimit(kind, fit);
	if (cur >= Math.min(matched, QQ_WHEEL_MAX)) return;   // 本区已到顶 → 无可加载
	var now = Date.now();
	if (now - (_qqExpandTs[kind] || 0) < 260) { e.preventDefault(); return; }   // 冷却：吞掉惯性余量
	_qqShown[kind] = Math.min(cur + QQ_WHEEL_STEP, QQ_WHEEL_MAX);
	_qqExpandTs[kind] = now;
	e.preventDefault();
	_qqApplyVisible(kind);
}

// 滚动块拖拽（kope-a 同款；rect 与 deltaY 同坐标系 → zoom 无关）
function _qqBindThumbDrag(pane, thumb) {
	var dragging = false, startY = 0, startST = 0;
	thumb.addEventListener('mousedown', function(e) {
		if (pane.scrollHeight <= pane.clientHeight + 1) return;
		dragging = true; startY = e.clientY; startST = pane.scrollTop;
		thumb.classList.add('drag-active');
		e.preventDefault(); e.stopPropagation();
		function onMove(ev) {
			if (!dragging) return;
			var trackH = pane.getBoundingClientRect().height;
			var thH = thumb.getBoundingClientRect().height;
			var sh = pane.scrollHeight, ch = pane.clientHeight;
			if (trackH - thH <= 0 || sh <= ch) return;
			pane.scrollTop = startST + ((ev.clientY - startY) / (trackH - thH)) * (sh - ch);
		}
		function onUp() {
			dragging = false; thumb.classList.remove('drag-active');
			document.removeEventListener('mousemove', onMove);
			document.removeEventListener('mouseup', onUp);
		}
		document.addEventListener('mousemove', onMove);
		document.addEventListener('mouseup', onUp);
	});
}

// 一次性初始化两区（scroll → 滚动块跟随；wheel → 秘籍扩载；ResizeObserver → 区高变化重算填空）
function initQqPanes() {
	if (_qqPanesReady) return;
	_qqPanesReady = true;
	['dirs', 'files'].forEach(function(kind) {
		var pane = _qqPaneEl(kind), thumb = _qqThumbEl(kind);
		if (!pane) return;
		pane.addEventListener('scroll', function() { _qqUpdateThumb(kind); }, { passive: true });
		pane.addEventListener('wheel', function(e) { _qqOnWheel(e, kind); }, { passive: false });
		if (thumb) _qqBindThumbDrag(pane, thumb);
		try {
			if (window.ResizeObserver) new ResizeObserver(function() { _qqApplyVisible(kind); }).observe(pane);
		} catch (_) {}
	});
	_qqApplyVisible('dirs');
	_qqApplyVisible('files');
}

function _escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }

function buildQqiqItem(item) {
	var el = document.createElement('div');
	el.className = 'qq-item ' + (item.type === 'file' ? 'qq-file' : 'qq-dir');
	el.setAttribute('data-fullpath', item.path);
	// ★ 行首悬浮删除钮（2026-12-26 用户定案）：绝对定位 = 零布局占位（行内文字排版与加钮前逐像素一致）；
	//   紧贴左边界、行悬停才显形（rest 态 pointer-events:none → 不挡点击文字）；点它只删这条历史记忆。
	var del = document.createElement('span');
	del.className = 'qq-del';
	del.setAttribute('role', 'button');
	del.setAttribute('data-i18n-title', 'common.delete');
	del.title = _kk('common.delete', '删除');
	if (window.qqqIcons && typeof window.qqqIcons.el === 'function') del.appendChild(window.qqqIcons.el('close'));
	else del.textContent = '\u00d7';   // 图标系统缺失时的降级字形（永不用 emoji）
	del.addEventListener('mousedown', function(e) { e.preventDefault(); e.stopPropagation(); });
	del.addEventListener('click', function(e) { e.preventDefault(); e.stopPropagation(); removeQqItem(item); });
	el.appendChild(del);
	if (item.type === 'file') {
		var fileName = item.path.replace(/^.*[\\/]/, '');
		// ★ 文件 tooltip: 黑色背景白色文字，最后一级分隔符红色加粗（POSIX 上是 /，不是 \）
		var lastSep = Math.max(item.path.lastIndexOf('\\'), item.path.lastIndexOf('/'));
		var tooltipHtml;
		if (lastSep !== -1) {
			tooltipHtml = _escAttr(item.path.substring(0, lastSep))
				+ ' <span style="font-weight:bold;color:#dc322f;">' + (item.path.charAt(lastSep) === '\\' ? '\\' : '/') + '</span> '
				+ _escAttr(item.path.substring(lastSep + 1));
		} else {
			tooltipHtml = _escAttr(item.path);
		}
		el.setAttribute('data-tooltip', tooltipHtml);
		el.setAttribute('data-use-html', 'true');

		var text = document.createElement('span');
		text.className = 'qq-text'; text.textContent = fileName;
		el.appendChild(text);
		el.addEventListener('click', function() {
			_vigBump('roam', { k: 1 });
			// ★ 融入 Q 键打开逻辑（唯一路由 = performCodeAction）——图片 → 悬浮预览层（psd/tif 转码兜底）；
			//   视频/音频 → 新播放器窗（2026-10-02 单宿主）；文本 → 编辑器；其余二进制 → 错误音效。
			//   旧实现恒发 qqq-file-open → mp3 等被编辑器二进制门槛拦截（「二进制文件，无法在编辑器中打开」）。
			performCodeAction({ name: fileName, type: 'file', path: item.path });
		});
	} else {
		var text2 = document.createElement('span');
		text2.className = 'qq-text'; text2.textContent = item.path;
		el.appendChild(text2);
		var pin = document.createElement('span');
		pin.className = 'pin-icon';
		pin.innerHTML = '<svg viewBox="0 0 20 20" width="14" height="14"><path d="M5 17 L15 5 M15 5 L5 9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
		pin.addEventListener('click', function(e) { e.stopPropagation(); pinDirectory(item.path); });
		el.appendChild(pin);
		text2.addEventListener('click', function() { _vigBump('roam', { k: 1 }); navigateTo(item.path); });
	}
	return el;
}

// ★ find 框：只作用于文件区；检索池 = 全库文件；命中同样按 fit 填充 + 滚轮扩载
//   原地改 data-qq-match + display（不重建 DOM → 不破坏键入框焦点）
function applyqqiqFilter(keyword) {
	_qqFilterText = keyword || '';
	var pane = _qqPaneEl('files');
	if (!pane) return;
	_qqMarkFileMatches();
	_qqShown.files = 0;      // 新检索 → 回到默认填空
	pane.scrollTop = 0;
	_qqApplyVisible('files');
}


// ★ qq find 框事件：直接挂在输入框上。旧实现在 .sidebar 上挂 6 个委托、每次判 id ——
//   侧栏任何一次按键/点击/焦点变化都要先过这几层监听器，纯白跑。
function initQqFilter() {
	var input = document.getElementById('qqFilterInput');
	if (!input) return;
	input.addEventListener('input', function() {
		applyqqiqFilter(input.value);
		if (input.value === '') showHistory('qqFilter'); else hideAllDropdowns();
	});
	input.addEventListener('focus', function() { if (input.value === '') showHistory('qqFilter'); });
	input.addEventListener('blur', function() { hideAllDropdowns(); });   // 点下拉不失焦（mousedown 已阻止默认）
	input.addEventListener('keydown', function(e) {
		if (e.key === 'Enter') {
			_cmdHistoryPush('qqFilter', input.value);
			hideAllDropdowns();
			input.blur();
		} else if (e.key === 'Escape') {
			input.value = '';
			applyqqiqFilter('');
			hideAllDropdowns();
			input.blur();
		}
	});
	_bindHistoryPick('qqFilter', function(v) { input.value = v; applyqqiqFilter(v); input.focus(); });
}

function renderPinnedDirs() {
	var recentList = document.getElementById('recentList');
	recentList.innerHTML = '';
	for (var i = 0; i < _pinnedDirs.length; i++) {
		(function(dir, idx) {
			var el = document.createElement('div');
			el.className = 'recent-item';
			var del = document.createElement('span');
			del.className = 'delete-button'; del.textContent = '\u00d7';
			del.addEventListener('click', function(e) { e.stopPropagation(); unpinDirectory(dir); });
			el.appendChild(del);
			var sp = document.createElement('span'); sp.textContent = dir;
			el.appendChild(sp);
			var moveGrp = document.createElement('span');
			moveGrp.className = 'pin-move-group';
			var upBtn = document.createElement('span');
			upBtn.className = 'pin-move-btn'; upBtn.textContent = '\u25B2';
			upBtn.addEventListener('click', function(e) { e.stopPropagation(); movePinnedDir(dir, 'up'); });
			var dnBtn = document.createElement('span');
			dnBtn.className = 'pin-move-btn'; dnBtn.textContent = '\u25BC';
			dnBtn.addEventListener('click', function(e) { e.stopPropagation(); movePinnedDir(dir, 'down'); });
			moveGrp.appendChild(upBtn); moveGrp.appendChild(dnBtn);
			el.appendChild(moveGrp);
			el.addEventListener('click', function() { _vigBump('roam', { k: 1 }); navigateTo(dir); });
			recentList.appendChild(el);
		})(_pinnedDirs[i], i);
	}
}

// ★ 自然排序：数字部分按数值比较，大小写不敏感（匹配 Windows readdir 原生顺序）
function naturalCompare(a, b) {
	var re = /(\d+)|(\D+)/g;
	var aParts = String(a).match(re) || [];
	var bParts = String(b).match(re) || [];
	var maxLen = Math.max(aParts.length, bParts.length);
	for (var i = 0; i < maxLen; i++) {
		var ap = aParts[i] || '';
		var bp = bParts[i] || '';
		var aNum = parseInt(ap, 10);
		var bNum = parseInt(bp, 10);
		if (!isNaN(aNum) && !isNaN(bNum)) {
			if (aNum !== bNum) return aNum - bNum;
		} else {
			var apLower = ap.toLowerCase();
			var bpLower = bp.toLowerCase();
			if (apLower !== bpLower) return apLower < bpLower ? -1 : 1;
			if (ap !== bp) return ap < bp ? -1 : 1;
		}
	}
	return 0;
}

// ★ 排序机（唯一实现——文件列表渲染 / Q 图片翻页快照 共用；改这一处两处同步生效）
//   分组由 filesOnTop 定（默认目录在前）；组内按 so：size/ctime/mtime 降序，name 自然序
function _sortEntries(entries, so, fot) {
	entries.sort(function(a, b) {
		if (fot) {
			if (!a.isDir && b.isDir) return -1;
			if (a.isDir && !b.isDir) return 1;
		} else {
			if (a.isDir && !b.isDir) return -1;
			if (!a.isDir && b.isDir) return 1;
		}
		switch (so) {
		case 'size': return (b.size||0) - (a.size||0);
		case 'ctime': return (b.ctimeMs||0) - (a.ctimeMs||0);
		case 'mtime': return (b.mtimeMs||0) - (a.mtimeMs||0);
		default: return naturalCompare(String(a.name), String(b.name));
		}
	});
	return entries;
}

// ---- Load file list ----
var _lastRenderSig = '';
// ★ 在途加载令牌（防旧目录回填）：每次调用取号；await 返回后若已非最新号 → 丢弃一切写入。
//   场景：大目录列表慢，用户已点开下一个路径 → 旧响应后到时绝不能刷回旧目录内容
//   （否则出现 地址框=新路径、主资源区=旧文件 的错位）。
var _loadListSeq = 0;
// ★ 2026-08-09 防幻影闪烁: diff 签名 key — 只含可见字段(name+type+sz 动态列), 后台写文件不触发重建
function _szSigKey(e) {
	if (szMode === 'size') return String(e.size || 0);
	if (szMode === 'mtime') return String(e.mtimeMs || 0);
	if (szMode === 'ctime') return String(e.ctimeMs || 0);
	return '';
}
async function loadFileList(p) {
	// ★ 取号（在途令牌）：本调用被更新的调用顶替后 → 渲染/报错写入一律放弃
	var _seq = ++_loadListSeq;
	// ★ 重置主进程 watcher 节流窗 — 自身操作/刚刷新后 6s 内 watcher 事件【推迟不丢弃】(q3 markWatcherRefreshTime 同语义; 旧丢弃式会吞外部变更), 防双刷
	rpc('roam.watchMark').catch(function(){});
	// ★ q3 对齐: Space 强制尺寸仅会话内有效 — 切换目录或 SCM 模式 → 立即丢失强制
	if (p !== _lastRenderedDir || szMode !== _lastRenderSzMode) {
		sessionSizeCache = {};
		_sRequestVersion++; // 取消在途 sRequest, 防旧结果回填新渲染
	}
	var fileList = document.getElementById('fileList');
	if (!fileList) return;
	try {
		var frag = document.createDocumentFragment();
		// ★ Parent directory ".." entry
		var isRoot = false;
		if (p.includes('\\')) { isRoot = /^[A-Za-z]:\\$/.test(p); }
		else { isRoot = (p === '/' || p === ''); }
		if (!isRoot) {
			var parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
			parts.pop();
			var parentDir = parts.join(p.includes('\\') ? '\\' : '/');
			if (p.includes('\\') && parentDir.length === 2 && parentDir.endsWith(':')) parentDir += '\\';
			if (!parentDir && !p.includes('\\')) parentDir = '/';
			var parentEntry = { name: '..', isDir: true, size: 0, ctimeMs: 0, mtimeMs: 0 };
		frag.appendChild(buildFileItem(parentEntry, parentDir));
		}

		// ★ strict：目录不可读（权限/占用/断链）必须报错——旧行为返回 [] 会让用户看到「空目录」假象
		var entries = await bridge.fs.list(p, { strict: true });
		if (_seq !== _loadListSeq) return; // ★ 迟到响应丢弃：更新的加载已接管（防旧目录刷回新目录之上）
		_sortEntries(entries, sortBy, filesOnTop);
		// ★ 2026-08-09 防幻影闪烁: 先构建 + diff 签名 → 无变化零重建零闪烁;
		//   有变化才原子换入 (replaceChildren 单帧换入, 无 innerHTML='' 空白帧)
		var sigParts = [];
		if (!isRoot) sigParts.push('..|d|');
		for (var i = 0; i < entries.length; i++) {
			var ent = entries[i];
			frag.appendChild(buildFileItem(ent, pathJoin(p, ent.name)));
			sigParts.push(ent.name + '|' + (ent.isDir ? 'd' : 'f') + '|' + _szSigKey(ent));
		}
		var sig = sigParts.join('\n');
		if (p === _lastRenderedDir && szMode === _lastRenderSzMode && sig === _lastRenderSig) return; // ★ 无变化 → 跳过重建
		_lastRenderedDir = p;
		_lastRenderSzMode = szMode;
		_lastRenderSig = sig;
		selectedItems = [];
		selectedItem = null;
		lastSelectedItem = null;
		fileList.replaceChildren(frag); // ★ 原子换入，单次 layout，无空白帧
		qqqApplyFileListFilter();       // 重载后按筛选框现状重放（不重建 DOM，只改 display）
	} catch(err) {
		if (_seq !== _loadListSeq) return; // ★ 迟到错误同样丢弃（防旧目录红字盖新目录内容）
		var F = window.qqqRoamFail;
		var _f = F ? F.normalize(err, { method: 'fs.list', target: p }) : null;
		var _human = _f ? F.humanOf(_f.code) : String(err);
		// ★ 分类人话在上 + 路径/错误码/原文在下（小灰字、可选中）——永不把英文异常直接当结论甩给用户
		fileList.innerHTML = '<div class="roam-list-fail" style="padding:17px;color:var(--red);">'
			+ escHtml(_human)
			+ '<div style="margin-top:6px;color:var(--tx3);font-size:12px;word-break:break-all;user-select:text;">'
			+ escHtml(String(p || '')) + (_f ? ' · ' + escHtml(_f.code) : '')
			+ (_f && _f.raw ? '<br>' + escHtml(String(_f.raw).slice(0, 200)) : '')
			+ '</div></div>';
		if (_f) F.record(_f);
	}
}

// 2026-08-05 性能: 预建 template, cloneNode 替代 createElement 链 (N×5 DOM API→N×1)
// ★ 文件/文件夹图标 = 手绘 SVG（core/qqq-icons.js，mask 方案颜色随文字色）——跨系统 100% 一致
//   （旧 emoji 平台分治已废除：Win7 文字体无 2010+ 字形 → 乱码方框）。
var _folderTpl = document.createElement('template');
_folderTpl.innerHTML = '<div class="sz-area"></div><div class="file-select-area"><span class="file-icon qqi qqi-folder-r"></span></div><div class="folder-name-area"></div>';
var _fileTpl = document.createElement('template');
_fileTpl.innerHTML = '<div class="sz-area"></div><div class="file-name-area"><span class="file-icon qqi qqi-file-r"></span><span></span></div>';

function buildFileItem(entry, fullPath) {
	var item = document.createElement('div');
	item.className = 'file-item';
	item.dataset.path = fullPath;
	item.dataset.type = entry.isDir ? 'folder' : 'file';
	item.dataset.name = entry.name;
	// ★ 恒红目录（规则清单唯一源 core/qqq-reddirs.js，与 AI 视口两处同源）：
	//   _qqq / _qqqvault / _qqq/quests —— 加粗变红且永不改色
	if (entry.isDir && window.qqqRedDir(entry.name, fullPath)) item.classList.add('roam-home-dir');

	var clone = document.importNode(entry.isDir ? _folderTpl.content : _fileTpl.content, true);

	// sz area — HTML mode for red GB
	var sz = clone.querySelector('.sz-area');
	var szHtml = getSzContent(entry);
	if (szHtml) sz.innerHTML = szHtml;
	if (sessionSizeCache[fullPath] && szMode !== 'nothing') {
		var c = sessionSizeCache[fullPath];
		if (c.gbPart) sz.innerHTML = '<span style="color:' + SZ_GB_COLOR + '">' + c.gbPart + '</span>' + c.restPart + ' ';
		else sz.textContent = c.text;
	}

	if (entry.isDir) {
		clone.querySelector('.folder-name-area').textContent = entry.name;
	} else {
		clone.querySelector('.file-name-area > span:last-child').textContent = ' ' + entry.name;
	}

	item.appendChild(clone);

	// ★ 2026-08-04 性能修复：不再每项绑定 click/contextmenu（大目录 N×2 监听），
	//   改为容器级事件委托（见 buildFileItem 之后 _fileListEl 委托绑定）

	return item;
}

// ★ 容器级事件委托（2026-08-04 性能修复）：替代每项 2 个 listener
var _fileListEl = document.getElementById('fileList');
if (_fileListEl) {
	_fileListEl.addEventListener('click', function(e) {
		var itemEl = e.target.closest('.file-item');
		if (!itemEl) {
			// ★ 点击空白取消选中（q3 对齐）：若正在重命名先取消，再清空选中态
			var _prevSel = document.querySelectorAll('#fileList .file-item.selected');
			for (var _i = 0; _i < _prevSel.length; _i++) {
				if (_prevSel[_i].querySelector('.rename-input')) cancelRename(_prevSel[_i]);
			}
					cancelSelection();
				return;
			}
			_vigBump('roam', { k: 1 });   // 老语义：点击即计（'..' 也计）
			if (itemEl.dataset.name === '..') { navigateTo(itemEl.dataset.path); return; }
		var isSzClick = e.target.classList.contains('sz-area');
		if (itemEl.dataset.type === 'folder' && !isSzClick) {
			navigateTo(itemEl.dataset.path);
			return;
		}
		selectFileItem(itemEl, e.shiftKey);
	});
	_fileListEl.addEventListener('contextmenu', function(e) {
		var itemEl = e.target.closest('.file-item');
		if (!itemEl) return; // 空白区由下方 empty-context-menu IIFE 处理
		e.preventDefault();
		if (!itemEl.classList.contains('selected')) selectFileItem(itemEl, false);
		showContextMenu(e.clientX, e.clientY, itemEl.dataset.path, { name: itemEl.dataset.name, isDir: itemEl.dataset.type === 'folder' });
	});
}

// ---- Selection system ----
// ★ 选中真相机：用户看得见的 `.selected` = 唯一真相，selectedItem / selectedItems 只是它的缓存。
//   旧实现把两者当两份真值——列表后台重建（watcher 刷新）时机器态被清零，而 reloadCurrentDir 只把
//   `.selected` 类补了回来（注释写着「保留选中」）→ 行看着是选中的、机器以为没选中 → 按 d / Shift+Delete
//   直接撞上 `if (!selectedItem) return;` 静默无效（用户报障「删不动文件」，而文件根本没被占用）。
//   三件套：① 全选/区间选只认用户真正看得见的行 ② 重建后复原选中必须连机器态一起复原
//   ③ 任何动作前按 DOM 回读一次（qqqRoamSyncSelection）——只复原外观的漏网写法再也造不出假选中。
function _roamSelOfEl(el) {
	if (!el || !el.dataset || el.dataset.name === '..') return null;
	return { type: el.dataset.type, path: el.dataset.path, name: el.dataset.name };
}
// 可见行 = 未被筛选框隐藏的行（隐藏行用户看不见，绝不能因 Ctrl+A / 区间选被卷进删除）
function _roamVisibleItems() {
	var all = document.querySelectorAll('#fileList .file-item');
	var out = [];
	for (var i = 0; i < all.length; i++) {
		if (all[i].style.display === 'none') continue;
		out.push(all[i]);
	}
	return out;
}
function cancelSelection() {
	var prev = document.querySelectorAll('#fileList .file-item.selected');
	prev.forEach(function(el) { el.classList.remove('selected'); });
	selectedItems = [];
	selectedItem = null;
	lastSelectedItem = null;
}
function selectAllFiles() {
	cancelSelection();
	var all = _roamVisibleItems();
	selectedItems = [];
	for (var i = 0; i < all.length; i++) {
		var el = all[i];
		if (el.dataset.name === '..') continue;
		el.classList.add('selected');
		selectedItems.push({ type: el.dataset.type, path: el.dataset.path, name: el.dataset.name });
	}
	if (selectedItems.length > 0) {
		selectedItem = selectedItems[0];
		lastSelectedItem = findItemByPath(selectedItem.path);
	}
}
function selectFileItem(fileItem, shiftKey) {
	if (!fileItem) return;
	var type = fileItem.dataset.type, path = fileItem.dataset.path, name = fileItem.dataset.name;
	if (!shiftKey || !lastSelectedItem) {
		cancelSelection();
		fileItem.classList.add('selected');
		selectedItem = { type: type, path: path, name: name };
		selectedItems = [selectedItem];
		lastSelectedItem = fileItem;
	} else {
		// Shift range select — save lastSelectedItem before clearing selection
		// ★ 区间只在可见行上算：筛选框隐藏了中间若干行时，按含隐藏行的全表切片 = 选中用户看不见的文件
		var _last = lastSelectedItem;
		cancelSelection();
		var all = _roamVisibleItems();
		var si = all.indexOf(_last), ei = all.indexOf(fileItem);
		if (si === -1 || ei === -1) { selectFileItem(fileItem, false); return; }
		var start = Math.min(si, ei), end = Math.max(si, ei);
		selectedItems = [];
		for (var i = start; i <= end; i++) {
			var el = all[i];
			el.classList.add('selected');
			var sel = { type: el.dataset.type, path: el.dataset.path, name: el.dataset.name };
			selectedItems.push(sel);
		}
		selectedItem = { type: type, path: path, name: name };
		lastSelectedItem = fileItem;
	}
}
function findItemByPath(p) {
	var all = document.querySelectorAll('#fileList .file-item');
	for (var i = 0; i < all.length; i++) { if (all[i].dataset.path === p) return all[i]; }
	return null;
}
// 机器态 ← DOM（收编唯一入口；只在机器态为空时执行，常路零开销）
function _roamSelFromDom() {
	var els = document.querySelectorAll('#fileList .file-item.selected');
	selectedItems = [];
	selectedItem = null;
	lastSelectedItem = null;
	for (var i = 0; i < els.length; i++) {
		var s = _roamSelOfEl(els[i]);
		if (!s) continue;
		selectedItems.push(s);
		selectedItem = s;
		lastSelectedItem = els[i];
	}
	return selectedItem;
}
// 动作前回读（唯一入口）：机器态与界面不允许分家；返回当前选中项（无选中 = null）
function qqqRoamSyncSelection() {
	if (selectedItem && selectedItems.length) return selectedItem;
	return _roamSelFromDom();
}
// 列表重建后的选中复原（唯一入口）：外观 + 机器态同批复原——禁只补 .selected 类（那就成了假选中）
function _roamApplySelection(paths, lastPath) {
	var keep = [], pick = null, lastEl = null;
	for (var i = 0; i < (paths || []).length; i++) {
		var el = findItemByPath(paths[i]);
		if (!el) continue;
		el.classList.add('selected');
		var s = _roamSelOfEl(el);
		if (!s) continue;
		keep.push(s);
		if (paths[i] === lastPath) { pick = s; lastEl = el; }
	}
	selectedItems = keep;
	selectedItem = pick || (keep.length ? keep[keep.length - 1] : null);
	lastSelectedItem = lastEl || (selectedItem ? findItemByPath(selectedItem.path) : null);
	if (!keep.length) cancelSelection();
}

// ---- Inline rename -------
var _renameMouseHandler = null;
var _renameCtxHandler = null;
var _renameWheelHandler = null;
var _renameMidClickHandler = null;

function startRename(itemPath, itemName, itemType) {
	var itemEl = findItemByPath(itemPath);
	if (!itemEl) return;
	// Cancel any existing rename
	var prevSel = document.querySelector('#fileList .file-item.selected');
	if (prevSel && prevSel !== itemEl) {
		if (prevSel.querySelector('.rename-input')) cancelRename(prevSel);
		prevSel.classList.remove('selected');
	}
	itemEl.classList.add('selected');
	selectedItem = { type: itemType, path: itemPath, name: itemName };
	selectedItems = [selectedItem];
	lastSelectedItem = itemEl;

	var nameArea = itemEl.querySelector(itemType === 'file' ? '.file-name-area' : '.folder-name-area');
	if (!nameArea || nameArea.querySelector('.rename-input')) return;

	var originalHTML = nameArea.innerHTML;
	var input = document.createElement('input');
	input.type = 'text';
	input.className = 'rename-input';
	input.value = itemName;
	nameArea.innerHTML = '';
	nameArea.appendChild(input);
	input.focus();
	// Prevent click from bubbling to file item (which would navigate into folder)
	input.addEventListener('click', function(e) { e.stopPropagation(); });

	// Init char-undo for Ctrl+Z
	if (window.qqqCharUndo && window.qqqCharUndo.attach) {
		window.qqqCharUndo.attach(input);
		window.qqqCharUndo.reset(input);
	}

	// Select name without extension
	var dotIdx = itemName.lastIndexOf('.');
	if (dotIdx > 0) input.setSelectionRange(0, dotIdx);
	else input.select();

	var handleKeyDown = function(e) {
		if (e.key === 'Enter') {
			e.preventDefault(); e.stopPropagation();
			commitRename(itemEl, itemPath, itemType, input.value.trim());
		} else if (e.key === 'Escape') {
			e.preventDefault(); e.stopPropagation();
			cancelRename(itemEl, originalHTML);
		}
	};

	// Click outside = commit
	_renameMouseHandler = function(e) {
		if (e.button !== 0) return;
		if (input.contains(e.target) || e.target === input) return;
		e.preventDefault(); e.stopPropagation();
		commitRename(itemEl, itemPath, itemType, input.value.trim());
	};

	// Block right-click during edit
	_renameCtxHandler = function(e) { e.preventDefault(); e.stopPropagation(); };

	// Block wheel during edit
	_renameWheelHandler = function(e) { e.preventDefault(); e.stopPropagation(); };

	// Block middle-click during edit
	_renameMidClickHandler = function(e) {
		if (e.button === 1) { e.preventDefault(); e.stopPropagation(); }
	};

	document.addEventListener('mousedown', _renameMouseHandler, true);
	document.addEventListener('contextmenu', _renameCtxHandler, true);
	document.addEventListener('wheel', _renameWheelHandler, { capture: true, passive: false });
	document.addEventListener('auxclick', _renameMidClickHandler, true);

	input.addEventListener('keydown', handleKeyDown);
	itemEl.dataset.originalContent = originalHTML;
}

function cleanupRenameHandlers() {
	if (_renameMouseHandler) { document.removeEventListener('mousedown', _renameMouseHandler, true); _renameMouseHandler = null; }
	if (_renameCtxHandler) { document.removeEventListener('contextmenu', _renameCtxHandler, true); _renameCtxHandler = null; }
	if (_renameWheelHandler) { document.removeEventListener('wheel', _renameWheelHandler, { capture: true, passive: false }); _renameWheelHandler = null; }
	if (_renameMidClickHandler) { document.removeEventListener('auxclick', _renameMidClickHandler, true); _renameMidClickHandler = null; }
}

async function commitRename(itemEl, oldPath, itemType, newName) {
	var input = itemEl.querySelector('.rename-input');
	if (!input) return;
	cleanupRenameHandlers();
	var oldName = itemEl.dataset.name || baseName(oldPath);
	if (!newName || newName === oldName) { cancelRename(itemEl, itemEl.dataset.originalContent); return; }
	var dir = oldPath.substring(0, oldPath.length - oldName.length);
	var newPath = pathJoin(dir, newName);
	// ★ 覆盖保护（不可逆）：rename 在 Windows 上会静默替换同名目标——先探存。
	//   仅大小写变化 = 同一文件改名（必须放行），其余同名目标一律拒绡。
	var caseOnly = newName.toLowerCase() === oldName.toLowerCase();
	if (!caseOnly) {
		var exists = await _roamProbePath(newPath);
		if (exists === true) {
			cancelRename(itemEl, itemEl.dataset.originalContent);
			var fe = qqqRoamFail.make('ROAM_E_EXISTS', { method: 'fs.rename', target: newPath });
			qqqRoamFail.show(fe, { text: _kk('goods.roam.err.renameExists', '目标名已存在：{0}（未覆盖）', newName) });
			return;
		}
	}
	var opId = qqqRoamFail.ledger.begin('rename', oldPath);
	try {
		await bridge.fs.rename(oldPath, newPath);
		qqqRoamFail.ledger.settle(opId, 'done');
		_vigBump('roam', { fc: 1 });   // 老 recordRoamFileOp(1,0)：重命名
		recordDirHistory(currentPath);
		if (currentPath) loadFileList(currentPath);
	} catch (err) {
		var f = qqqRoamFail.normalize(err, { method: 'fs.rename', target: oldPath, opId: opId });
		if (f.state === 'unknown') {
			// 三态对账：新路径在 = 已生效；旧路径在 = 未生效；都探不清 = 未知
			var both = await Promise.all([_roamProbePath(newPath), _roamProbePath(oldPath)]);
			var newAlive = both[0], oldAlive = both[1];
			if (newAlive === true && oldAlive === false) {
				qqqRoamFail.ledger.settle(opId, 'done');
				if (currentPath) loadFileList(currentPath);
				return;
			}
			if (oldAlive === true && newAlive === false) f = qqqRoamFail.make('ROAM_E_NOT_APPLIED', { method: 'fs.rename', target: oldPath, opId: opId, raw: f.raw });
			else f = qqqRoamFail.make('ROAM_E_UNKNOWN_STATE', { method: 'fs.rename', target: oldPath, opId: opId, raw: f.raw });
		}
		qqqRoamFail.ledger.settle(opId, f.state === 'unknown' ? 'unknown' : 'failed');
		cancelRename(itemEl, itemEl.dataset.originalContent);
		qqqRoamFail.show(f, { text: _kk('goods.roam.err.renameOne', '重命名未完成：{0}（{1}）', oldName, qqqRoamFail.humanOf(f.code)) });
		if (currentPath) loadFileList(currentPath);
	}
}

function cancelRename(itemEl, originalHTML) {
	var input = itemEl.querySelector('.rename-input');
	if (!input) return;
	cleanupRenameHandlers();
	var itemType = itemEl.dataset.type;
	var nameArea = itemEl.querySelector(itemType === 'file' ? '.file-name-area' : '.folder-name-area');
	if (nameArea) {
		nameArea.innerHTML = originalHTML || ('<span>' + escHtml(itemEl.dataset.name) + '</span>');
	}
}

// ---- Reload preserving selection ----
function reloadCurrentDir() {
	if (!currentPath) return;
	var selPaths = selectedItems.map(function(s) { return s.path; });
	var lastPath = lastSelectedItem ? lastSelectedItem.dataset.path : null;
	var seq0 = _loadListSeq;
	// ★ 等列表真换入再复原（旧实现固定 setTimeout 50ms：大目录/慢盘时列表还没换 → 复原落空）
	//   复原内容 = 外观 + 机器态（详 _roamApplySelection）
	Promise.resolve(loadFileList(currentPath)).then(function () {
		if (_loadListSeq !== seq0 + 1) return;   // 期间已有更新的加载接管 → 本次复原作废（禁覆盖新目录）
		_roamApplySelection(selPaths, lastPath);
	});
}

// ---- Context menu ----
function hideAllContextMenus() {
	var m = document.getElementById('itemContextMenu'); if (m) m.style.display = 'none';
	var e = document.getElementById('emptyContextMenu'); if (e) e.style.display = 'none';
}

// ★ Chrome 108 zoom→fixed 坐标空间归一。唯一真理入口，所有 fixed 定位必经此函数。
// 原理: html{zoom:0.85} 下 clientX/Y 与 position:fixed 走不同坐标空间，此处除以 zoom 因子补偿。
// 改 zoom 值只需改 CSS 一处，本函数自动跟随（getComputedStyle 实时读）。
function _zoomFix(x, y) {
	var z = getComputedStyle(document.documentElement).zoom;
	if (z === '1' || z === '') return { left: x, top: y };
	z = parseFloat(z);
	return { left: x / z, top: y / z };
}

// ★ fixed 菜单视口钳制（2026-09-27）：fixed 定位菜单/浮层唯一摆放入口——「先量后位」。
// 教训: 贴近视口底部右键 → 菜单原样向下 → 整块跑出屏幕（用户看不见，误以为没弹）。
// 规则: ① 先显形（visibility:hidden 可量；display:none 下 offsetWidth 恒 0）再量宽高
//       ② 纵向越界 → 翻到光标上方；上下都放不下 → 贴底钳制 ③ 横向越界 → 贴右缘，恒 ≥margin
//       ④ 菜单高于视口 → 压顶 + 行区滚动（绝不半截出屏）
// 单位: 与 _zoomFix 同域（CSS px）——视口恒 window.inner* ÷ zoom（详 q2-roam-boot.js zoom 换算）
function _placeFixedMenu(el, x, y) {
	if (!el) return;
	var z = getComputedStyle(document.documentElement).zoom;
	z = (z && z !== '' && z !== '1') ? (parseFloat(z) || 1) : 1;
	var vw = window.innerWidth / z, vh = window.innerHeight / z, margin = 8;
	var p = _zoomFix(x, y);
	el.style.display = 'flex';
	el.style.visibility = 'hidden';
	el.style.maxHeight = ''; el.style.overflowY = '';
	var mw = el.offsetWidth, mh = el.offsetHeight;
	if (mh > vh - margin * 2) { el.style.maxHeight = (vh - margin * 2) + 'px'; el.style.overflowY = 'auto'; mh = vh - margin * 2; }
	var top = p.top;
	if (top + mh > vh - margin) top = (p.top - mh >= margin) ? (p.top - mh) : (vh - mh - margin);
	if (top < margin) top = margin;
	var left = p.left;
	if (left + mw > vw - margin) left = vw - mw - margin;
	if (left < margin) left = margin;
	el.style.left = left + 'px'; el.style.top = top + 'px';
	el.style.visibility = 'visible';
}

// ===== Actions (from q3, 100% ported) =====

// ★ Q 键（文件夹）：开新 qqqide 窗口，以 folder 为主文件夹进入其工作空间
// 主进程 qqqide:window:new 自带锁检查（同项目已在其他窗口 → focus 旧窗并提示）
function _openQqqideWindowForFolder(folderPath) {
	try {
		var pb = parent && parent.qqqideBridge;
		if (!pb || !pb.window || !pb.window.new) {
			// 兜底：无主窗口 bridge（不应发生）→ 系统资源管理器打开
			_openPathVisible(folderPath, baseName(folderPath));
			return;
		}
		// 写入最近文件夹（与菜单 "开新窗口" 下拉共享同一 key）
		try {
			// ★ 2026-09-21 统一 bump 入口：优先调主窗口 ai-viewport 中央入口（内存态同步 +
			//   path 归一化 + local/OS 合并双写一次完成）——旧实现直读直写 state 桥，主窗口
			//   加号下拉看到的是内存快照，本动作的记录不进下拉；下方直写保留为兜底
			var _bumped = false;
			try {
				var _pv = parent && parent.qqqideViewport;
				if (_pv && typeof _pv.bumpRecent === 'function') {
					_pv.bumpRecent(folderPath);
					_bumped = true;
				}
			} catch (_) {}
			// ★ 2026-08-30 垃圾路径拒绝（与 ai-viewport/menu 同款）
			var _np = String(folderPath || '').replace(/\\/g, '/').replace(/\/$/, '');
			var _rp = _np.toLowerCase();
			if (!_bumped && _rp.indexOf('/_qqq') === -1 && _rp.indexOf('/_qqqvault') === -1) {
				pb.state.get('qqqide', 'recent_folders').then(function(data) {
					var list = (data && Array.isArray(data)) ? data.slice(0, 100) : [];
					var name = folderPath;
					try {
						var parts = _np.split('/').filter(Boolean);
						name = parts[parts.length - 1] || _np;
					} catch (_) {}
					list = list.filter(function(f) { return String(f.path || '').replace(/\\/g, '/').replace(/\/$/, '') !== _np; });
					list.unshift({ path: _np, name: name, atime: Date.now() });
					if (list.length > 100) list.length = 100;
					pb.state.set('qqqide', 'recent_folders', list).catch(function(){});
					// ★ OS 双写 (2026-08-16): 与 ai-viewport 同款, 跨启动目录共享记忆
					// ★ 2026-08-30 并集合并: 读 OS 现有列表合并后写回, 防整表覆盖抹掉其他实例历史
					try {
						if (pb.wsState && typeof pb.wsState.set === 'function') {
							pb.wsState.get('recentFolders').then(function(osList) {
								var map = {};
								function put(f) {
									if (!f || !f.path) return;
									var p = String(f.path).replace(/\\/g, '/').replace(/\/$/, '');
									var pl = p.toLowerCase();
									if (pl.indexOf('/_qqq') !== -1 || pl.indexOf('/_qqqvault') !== -1) return;
									var at = f.atime || 0;
									var ex = map[p];
									if (!ex) map[p] = { path: p, name: f.name || '', atime: at };
									else if (at >= ex.atime) { ex.atime = at; if (f.name) ex.name = f.name; }
								}
								list.forEach(put);
								((osList && Array.isArray(osList)) ? osList : []).forEach(put);
								var merged = Object.keys(map).map(function(k) { return map[k]; });
								merged.sort(function(a, b) { return (b.atime || 0) - (a.atime || 0); });
								if (merged.length > 100) merged.length = 100;
								pb.wsState.set('recentFolders', merged).catch(function(){});
							}).catch(function(){});
						}
					} catch (_) {}
				}).catch(function(){});
			}
		} catch (_) {}
		pb.window.new(folderPath).then(function(r) {
			if (r && !r.ok && r.locked) {
				try {
					if (parent && parent.qqqideQoast) {
						parent.qqqideQoast.show(_kk('shell.viewport.openElsewhere', '⚠️ 该项目已在另一个窗口作为主文件夹打开'), { duration: 6000, type: 'warn' });
					}
				} catch (_) {}
			}
		}).catch(function(e) { console.error('[roam] window.new failed:', e); });
	} catch (e) {
		console.error('[roam] open window error:', e);
		_openPathVisible(folderPath, baseName(folderPath));
	}
}

// ★ Q 键多选媒体（2026-09-26 q319；2026-10-02 混合解禁 + 单宿主）：选中 ≥2 个媒体文件（音/视频可混合）→ 新播放器窗（从不复用）
//   起播 = 列表序第一个（用户定案）；队列保序；忽略项（非媒体文件）>0 时 qoast 报数；返回 true = 已消费
//   ★ 混合播放：类型随轨切换由引擎负责（跨类型切轨 = 宿主重建，core/media-engine.js）——此处不再按类型过滤
function _qBatchMediaPlaylist() {
	if (typeof selectedItems === 'undefined' || !selectedItems || selectedItems.length < 2) return false;
	var sel = selectedItems.filter(function(s) { return s && s.type === 'file' && s.name && s.name !== '..'; });
	if (sel.length < 2) return false;
	var kind = null, list = [], ignored = 0;
	sel.forEach(function(s) {
		var ext = _overlayExtOf(s.name);
		var k = _OVERLAY_VIDEO_EXTS[ext] ? 'video' : (_OVERLAY_AUDIO_EXTS[ext] ? 'audio' : null);
		if (!k) { ignored++; return; }
		if (!kind) kind = k;
		var p = String(s.path).replace(/\\/g, '/');
		list.push({ src: window.qqqFileUrl(p), localPath: p, name: s.name, path: s.path });
	});
	if (!kind || list.length < 2) return false;
	// ★ 2026-10-02 单宿主大整改：恒开新播放器窗（从不复用；起播 = 列表序第一个）——shell-rpc 泛化转发 bridge.player.open
	try { rpc('player.open', { list: list, index: 0 }).catch(function(){ }); } catch (_) {}
	recordFileHistory(list[0].path);
	_playSfx('enter');
	if (ignored > 0) {
		try {
			if (parent && parent.qqqideQoast) {
				parent.qqqideQoast.show(_kk('goods.roam.qBatchIgnore', 'Q 播放列表：已加入 {0} 个 · 忽略 {1} 个（非媒体）', list.length, ignored), { duration: 4000, type: 'info' });
			}
		} catch (_) {}
	}
	return true;
}


// ★ Q 键（图片）→ 悬浮预览层 + 翻页上下文（唯一实现）：翻页序列 = 来源文件夹的排序快照——
//   排序 = 该文件夹的细分排序偏好（每目录 fineScm 覆盖 > 设置中心全局默认，名称/大小/时间 同文件列表口径），
//   仅图片格式（同 _OVERLAY_IMG_EXTS）、不含子目录；列目录失败/单张 → 无翻页钮的普通预览。
//   适用全部入口（文件区 Q 键 / 右键打开 / qq 区单击——三者同过 performCodeAction）。
function _openOverlayImageWithNav(item) {
	var _op = String(item.path).replace(/\\/g, '/');
	var _slash = _op.lastIndexOf('/');
	var _dir = _op;
	if (_slash > 0) {
		// 盘根（E:/x.png → E:/）不能截到 'E:'
		_dir = (_slash === 2 && /^[A-Za-z]:$/.test(_op.slice(0, 2))) ? _op.slice(0, 3) : _op.slice(0, _slash);
	}
	function _post(nav) {
		var msg = { type: 'qqqide-overlay', action: 'open-image', src: window.qqqFileUrl(_op), localPath: _op };
		if (nav) msg.nav = nav;
		parent.postMessage(msg, '*');
	}
	try {
		bridge.fs.list(_dir).then(function(entries) {
			var f = fineScmGet(_dir);
			_sortEntries(entries, f.sortBy || _globalSortBy, !!f.filesOnTop);
			var list = [], idx = -1, key = _normPath(_op);
			for (var i = 0; i < entries.length; i++) {
				var en = entries[i];
				if (!en || en.isDir || !isOverlayImageByName(en.name)) continue;
				var p = pathJoin(_dir, en.name).replace(/\\/g, '/');
				if (idx < 0 && _normPath(p) === key) idx = list.length;
				list.push({ src: window.qqqFileUrl(p), localPath: p });
			}
			_post((idx >= 0 && list.length > 1) ? { list: list, index: idx } : null);
		}).catch(function() { _post(null); });
	} catch (e) { _post(null); }
}

function performCodeAction(item, opts) {
	if (!item) return;
	if (item.name === '..') return;
	// ★ Q 键/右键菜单多选媒体（2026-09-26 q319）：选中 ≥2 个同类媒体 → 悬浮层播放列表（起播 = 列表序第一个）
	if (opts && opts.batch && item.type !== 'folder' && _qBatchMediaPlaylist()) return;
	if (item.type === 'folder') {
		// Q 键唯一职责（文件夹）：开新 qqqide 窗口，以该文件夹为主文件夹
		// ?restore=1&folder= → ai-viewport restore 模式自动恢复该工作空间（含辅文件夹阵营）
		_openQqqideWindowForFolder(item.path);
		_playSfx('enter');
		return;
	}
	// ★ Q 键（图片文件）：用 qd 内置悬浮预览层打开——一切可直显图片格式（含 SVG）
	//   主窗口 shell-overlay open-image（file:/// 直载 + localPath，与 AI 面板图片同一台预览机器）
	//   + 翻页上下文：来源文件夹排序快照（详 _openOverlayImageWithNav）
	if (isOverlayImageByName(item.name)) {
		_openOverlayImageWithNav(item);
		recordFileHistory(item.path);
		_playSfx('enter');
		return;
	}
	// ★ Q 键（视频/音频文件）：独立播放器窗（2026-10-02 单宿主大整改）——恒开新窗、从不复用；
	//   原生组 + 转码兜底组（avi/wmv/flv/rmvb/wma/ape...）转码在壳层后台执行、窗内显示进度
	var _oe = _overlayExtOf(item.name);
	if (_OVERLAY_VIDEO_EXTS[_oe] || _OVERLAY_AUDIO_EXTS[_oe]) {
		var _mp = String(item.path).replace(/\\/g, '/');
		try { rpc('player.open', { list: [{ src: window.qqqFileUrl(_mp), localPath: _mp, name: item.name }], index: 0 }).catch(function(){ }); } catch (_) {}
		recordFileHistory(item.path);
		_playSfx('enter');
		return;
	}
	// Q 键（文本文件）：在编辑器中打开
	// 已知二进制文件（pdf·office·压缩包·tiff·heic·wmv/avi 等不可解码）→ 仅播放错误音效，不打开（不混入 W 键的职责）
	if (isBinaryByName(item.name) === true) {
		_playSfx('error');
		return;
	}
	parent.postMessage({ type: 'qqq-file-open', path: item.path }, '*');
	recordFileHistory(item.path);
	_playSfx('enter');
}
function performOpenAction(item) {
	if (!item) return;
	if (item.name === '..') return;
	if (item.type === 'folder') {
		// W 键唯一职责（文件夹）：在系统资源管理器打开
		_openPathVisible(item.path, item.name);
		_playSfx('enter');
		return;
	}
	if (item.path && /\.lnk$/i.test(item.path)) {
		// .lnk 快捷方式：照抄 q3 逻辑——解析目标，是文件夹（且存在）则导航，否则交给系统
		var srcDir = currentPath;
		var lnkPath = item.path;
		var _lnkEpoch = ++_navEpoch;   // ★ 解析起手即记导航意图（连点两个 .lnk / 期间改点别的目录 → 旧解析整体放弃）
		resolveLnkTarget(lnkPath).then(function(target) {
			if (_lnkEpoch !== _navEpoch) return;   // ★ 迟到解析：期间已有更新的用户导航 → 不再拉回
			if (target) {
				// q3 关键判断：目标必须存在且是文件夹才在 roam 内导航
				bridge.fs.stat(target).then(function(st) {
					if (_lnkEpoch !== _navEpoch) return;   // ★ stat 等待期间同上
					if (st && st.isDir) { navigateTo(target); lnkJumpFromPath = srcDir; }
					else { _openPathVisible(lnkPath, item.name); }
				}).catch(function() {
					if (_lnkEpoch !== _navEpoch) return;
					_openPathVisible(lnkPath, item.name);
				});
			} else {
				_openPathVisible(lnkPath, item.name);
			}
		});
	} else {
	// W 键唯一职责：用操作系统默认程序打开文件
	// 不 fallback 到编辑器（与 Q 键职责彻底分离）
	_openPathVisible(item.path, item.name);
}
// ★ q3 百分百移植：W 键只记录当前工作目录（parent dir），不记录文件本身
// Q=编辑（recordFileHistory 记录文件+父目录），W=系统打开（recordDirHistory 仅记录父目录）
recordDirHistory(currentPath);
_playSfx('enter');
}
// W 键（多选）：全部打开——与资源管理器多选回车同款效果（2026-09-18）：
//   ① 首个文件走系统默认打开（立即起播）② 其余文件走播放器官方「加入列表」动词（Enqueue）入列——
//   多选 mp3 = 全部进播放列表、从第一首开始播（Explorer 多选回车实测同效果）；无 Enqueue 通道的类型
//   （如 txt）自动回落为逐文件默认打开（= Explorer 逐文件调用，N 个记事本）
function performOpenAllSelected() {
	var targets = selectedItems.filter(function(s) { return s && s.name !== '..'; });
	// [] 兜底：覆盖 selectedItem 有值但 selectedItems 数组未同步的边缘路径
	if (targets.length === 0 && selectedItem && selectedItem.name !== '..') targets = [selectedItem];
	if (targets.length === 0) return;
	if (targets.length === 1) { performOpenAction(targets[0]); return; }
	recordDirHistory(currentPath);
	_playSfx('enter');
	var files = [], folders = [];
	targets.forEach(function(t) { (t.type === 'folder' ? folders : files).push(t); });
	// 文件夹：逐个系统打开（= 资源管理器多选文件夹 N 个窗口）
	folders.forEach(function(t) { _openPathVisible(t.path, t.name, { quiet: true }); });
	if (files.length === 0) return;
	// ① 首文件：系统默认打开（立即起播）
	_openPathVisible(files[0].path, files[0].name);
	var rest = files.slice(1);
	if (rest.length === 0) return;
	// ② 其余文件：Enqueue 入列管线（qz 桥不可用 → 逐个默认打开兜底）
	var qz = null;
	try { if (parent && parent.qqqideBridge && parent.qqqideBridge.qz && parent.qqqideBridge.qz.spawn) qz = parent.qqqideBridge.qz; } catch (e) {}
	if (!qz) {
		rest.forEach(function(t) { _openPathVisible(t.path, t.name, { quiet: true }); });
		return;
	}
	var quoted = rest.map(function(t) { return "'" + String(t.path).replace(/'/g, "''") + "'"; }).join(',');
	var script = "$ErrorActionPreference='SilentlyContinue'; Start-Sleep -Milliseconds 1500; $noEnq=@{}; " +
		"foreach($f in @(" + quoted + ")){ " +
		"$ext=[System.IO.Path]::GetExtension($f).ToLower(); $ok=$false; " +
		"if(-not $noEnq[$ext]){ " +
		"foreach($t in 1..5){ " +
		"try{ $psi=New-Object System.Diagnostics.ProcessStartInfo; $psi.FileName=$f; $psi.Verb='Enqueue'; $psi.UseShellExecute=$true; $null=[System.Diagnostics.Process]::Start($psi); $ok=$true; break } " +
		"catch{ if($_.Exception.Message -match 'rejected|busy|RPC'){ Start-Sleep -Milliseconds 400 } else { $noEnq[$ext]=$true; break } } } " +
		"if($ok){ Start-Sleep -Milliseconds 350 } } " +
		"if(-not $ok){ try{ $psi=New-Object System.Diagnostics.ProcessStartInfo; $psi.FileName=$f; $psi.UseShellExecute=$true; $null=[System.Diagnostics.Process]::Start($psi) }catch{}; Start-Sleep -Milliseconds 150 } }";
	qz.spawn({ cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], cwd: '', timeout: 120000, shell: false 	}).catch(function() {
		rest.forEach(function(t) { _openPathVisible(t.path, t.name, { quiet: true }); });
	});
}
// ★ 壳层能力探测（缓存，2026-09-19）：父窗口 preload 桥是否已支持 fs.trashItem
//   新壳层 → 系统回收站/废纸篓（可还原）；旧壳层（尚未重启的旧版本）→ 回退历史行为 fs.remove（永久删除）
//   注：bridge.fs.trashItem（本地 RPC 代理）恒存在，不能作为能力判据——必须探父窗口真实桥。
var _roamShellTrashable = null;
function _roamShellHasTrash() {
	if (_roamShellTrashable !== null) return _roamShellTrashable;
	try {
		var pb = (parent && parent.qqqideBridge) || null;
		_roamShellTrashable = !!(pb && pb.fs && typeof pb.fs.trashItem === 'function');
	} catch (e) { _roamShellTrashable = false; }
	return _roamShellTrashable;
}
// ★ 系统打开唯一出口（W 键 / 右键打开 / 打开所在文件夹）：失败必须可见
//   旧实现一律 .catch(function(){}) → 无关联/被占用/目标已消失 = 用户只看到「点了没反应」
var _quietOpenFails = [];
var _quietOpenTimer = null;
function _flushQuietOpenFails() {
	_quietOpenTimer = null;
	var n = _quietOpenFails.length;
	if (!n) return;
	var first = _quietOpenFails[0];
	_quietOpenFails = [];
	qqqRoamFail.showRaw(_kk('goods.roam.err.openManyFail', '{0} 个文件打开失败（首个：{1} — {2}）', n, first.label || baseName(first.path), qqqRoamFail.humanOf(first.code)), [first.f]);
}
function _openPathVisible(p, label, opts) {
	if (!p) return Promise.resolve(false);
	opts = opts || {};
	return bridge.shell.openPath(p).then(function () { return true; }, function (err) {
		var f = qqqRoamFail.normalize(err, { method: 'shell.openPath', target: p });
		if (opts.quiet) {
			// 批量场景：合并成一条汇总（逐个弹 = 刷屏），但仍必上报
			_quietOpenFails.push({ path: p, label: label, code: f.code, f: f });
			if (!_quietOpenTimer) _quietOpenTimer = setTimeout(_flushQuietOpenFails, 400);
			return false;
		}
		qqqRoamFail.show(f, { text: _kk('goods.roam.err.openFail', '打开失败：{0}（{1}）', label || baseName(p), qqqRoamFail.humanOf(f.code)) });
		return false;
	});
}

// ★ 三态探针（对账唯一入口）：true=还在 / false=已消失 / null=探不清
//   strict 模式：仅 ENOENT 返回 null，其余错误抛出 → 权限/占用再也不会被误判成「已删除」
async function _roamProbePath(p) {
	try {
		var st = await bridge.fs.stat(p, { strict: true });
		return st ? true : false;
	} catch (e) {
		return null;
	}
}

// ★ 删除机器（唯一入口：d 键 / 右键删除 / Shift+Delete 全走这里）
//   不变量：① 不可逆操作先写意图台账 ② 失败必上屏 ③ 超时不当失败——探针与迟到回执裁决
//   ④ 失败项外观必须复原（旧实现 fade 后不复原 = 幽灵半透明条目 + 用户以为删了）
async function _roamDelete(targets, opts) {
	opts = opts || {};
	if (!window.qqqRoamFail) {
		// 失败机器缺席（脚本未加载/被裁剪）：宁可拒绝动手，也不做无记账的不可逆操作
		try { if (parent && parent.qqqideQoast) parent.qqqideQoast.show(_kk('goods.roam.err.machineMissing', '文件操作组件未加载，操作已取消'), { duration: 6000, type: 'error' }); } catch (e) { /* silent-ok: 父窗不可用则仅控制台 */ }
		console.error('[roam] qqqRoamFail missing — delete refused');
		return { ok: 0, fails: [] };
	}
	try {
		return await _roamDeleteRun(targets, opts);
	} catch (e) {
		// 兜底：删除机器自身出错也必须上屏（禁 unhandled rejection 静默消失）
		qqqRoamFail.show(qqqRoamFail.normalize(e, { method: (opts.permanent ? 'fs.remove' : 'fs.trashItem'), target: '' }));
		return { ok: 0, fails: [] };
	}
}

async function _roamDeleteRun(targets, opts) {
	var permanent = !!opts.permanent;
	var useTrash = !permanent && _roamShellHasTrash();
	var methodName = useTrash ? 'fs.trashItem' : 'fs.remove';
	var ledgerKind = useTrash ? 'trash' : 'purge';
	var results = await Promise.all(targets.map(function (t) {
		return _roamDeleteOne(t, useTrash, methodName, ledgerKind);
	}));
	var okN = 0, fails = [];
	for (var i = 0; i < results.length; i++) {
		if (results[i] && results[i].ok) okN++; else if (results[i]) fails.push(results[i]);
	}
	if (okN > 0) _vigBump('roam', { fc: okN });
	fails.forEach(function (f) {
		var el = findItemByPath(f.path);
		if (el) { el.style.opacity = ''; el.style.pointerEvents = ''; }
	});
	recordDirHistory(currentPath);
	if (currentPath) loadFileList(currentPath);
	_playSfx(fails.length ? 'error' : (useTrash ? 'delete' : 'purge'));
	if (fails.length) _roamFailReportDelete(fails);
	return { ok: okN, fails: fails };
}

async function _roamDeleteOne(t, useTrash, methodName, ledgerKind) {
	var opId = qqqRoamFail.ledger.begin(ledgerKind, t.path);
	try {
		if (useTrash) await bridge.fs.trashItem(t.path);
		else await bridge.fs.remove(t.path);
		qqqRoamFail.ledger.settle(opId, 'done');
		return { ok: true, opId: opId, path: t.path, name: t.name };
	} catch (err) {
		var f = qqqRoamFail.normalize(err, { method: methodName, target: t.path, opId: opId });
		if (f.state === 'unknown') {
			// 超时 ≠ 失败：磁盘三态对账（还在 / 已消失 / 探不清）
			var alive = await _roamProbePath(t.path);
			if (alive === false) { qqqRoamFail.ledger.settle(opId, 'done'); return { ok: true, opId: opId, path: t.path, name: t.name, late: true }; }
			if (alive === true) { qqqRoamFail.ledger.settle(opId, 'not-applied'); return { ok: false, opId: opId, path: t.path, name: t.name, code: 'ROAM_E_NOT_APPLIED', raw: f.raw }; }
			qqqRoamFail.ledger.settle(opId, 'unknown');
			return { ok: false, opId: opId, path: t.path, name: t.name, code: 'ROAM_E_UNKNOWN_STATE', raw: f.raw };
		}
		qqqRoamFail.ledger.settle(opId, 'failed');
		return { ok: false, opId: opId, path: t.path, name: t.name, code: f.code, raw: f.raw };
	}
}

function _roamFailReportDelete(fails) {
	var first = fails[0] || {};
	var nm = first.name || baseName(first.path || '');
	var F = qqqRoamFail;
	if (fails.length === 1) {
		F.showRaw(_kk('goods.roam.err.deleteOne', '删除未完成：{0}（{1}）', nm, F.humanOf(first.code)), fails);
	} else {
		F.showRaw(_kk('goods.roam.err.deleteMany', '{0} 项删除未完成（首个：{1} — {2}）', fails.length, nm, F.humanOf(first.code)), fails);
	}
}

// 写类迟到回执（操作最终落定）→ 界面跟着磁盘刷新（禁把已落定留在旧画面）
window.addEventListener('qqq-roam-op-late', function () { if (currentPath) reloadCurrentDir(); });

function performDeleteAction(item) {
	if (!item) return;
	if (item.name === '..') return;
	// Multi-select delete
	var targets = selectedItems.length > 1
		? selectedItems.filter(function(s) { return s && s.name !== '..'; })
		: [item];
	if (targets.length === 0) return;
	// 先盖半透明（进行中）——失败项由删除机器复原
	targets.forEach(function(t) {
		var el = findItemByPath(t.path);
		if (el) { el.style.opacity = '0.5'; el.style.pointerEvents = 'none'; }
	});
	// ★ 删除在途期立即清选中（DOM + 机器态同批）：否则新加的「DOM 真相机」会把刚发出的删除目标
	//   又回读成选中项（连按两下 d = 对同一文件发起第二次删除）
	cancelSelection();
	// ★ 删除到系统回收站（q3 原语义：无确认弹窗、有提示音，可还原）
	//   fs.trashItem（系统回收站/废纸篓）；旧壳层未重启 → 回退历史行为 fs.remove（能力探测见 _roamShellHasTrash）
	_roamDelete(targets, { permanent: false });
}
function performEditAction(item) {
	if (!item) return;
	if (item.name === '..') return;
	startRename(item.path, item.name, item.type);
	_playSfx('enter');
}
function _copyPathText(text) {
	bridge.clipboard.writeText(text).catch(function() {
		if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function(){});
	});
}

// ── 页面发布 / bed 取链（文件类动作恒由主窗口承接：Roam 只是发出意图，不自己造面板）──
function _deployPublish(path, isDir) {
	if (!path) return;
	try { window.parent.postMessage({ type: 'qqq-deploy-publish', path: path, isDir: !!isDir }, '*'); } catch (_) { }
}
function _deployBed() {
	try { window.parent.postMessage({ type: 'qqq-deploy-bed' }, '*'); } catch (_) { }
}

function performCopyPathAction() {
	var paths = [];
	// ★ 优先使用 selectedItems（键盘 z 键时 ctxTarget 可能为 stale）
	if (selectedItems.length > 1) {
		paths = selectedItems.filter(function(s) { return s.name !== '..'; }).map(function(s) { return s.path; });
	} else if (selectedItem && selectedItem.name !== '..') {
		paths = [selectedItem.path];
	} else if (ctxTarget) {
		// 从右键菜单触发且无选中项时兜底
		paths = [ctxTarget];
	}
	if (paths.length > 0) _copyPathText(paths.join('\n'));
	_playSfx('enter');
}

var ctxMenu = document.getElementById('itemContextMenu');
var ctxTarget = null;
var ctxEntry = null;

function showContextMenu(x, y, path, entry) {
	ctxTarget = path;
	ctxEntry = entry;
	// ★ AI 项标签 = 当前焦点面板（父窗口 __qqq_aiTarget: 0左/1中/2右）
	//    方向只由箭头图标表达（左箭头 + AI / AI + 右箭头 / 中间裸 AI）——让用户清楚喂给哪一个面板
	_updateAiMenuItem();
	// ★ search 行只对文件夹出现（点击打开搜索卡 + 该文件夹为搜索范围）；定位前先定行集——量高度必须含最终可见行
	var _searchRow = ctxMenu.querySelector('[data-action="search"]');
	if (_searchRow) _searchRow.style.display = (entry && entry.isDir) ? '' : 'none';
	// ★ 加入播放列表行（2026-10-02）：文件夹恒显（禁探测——递归扫描会卡菜单弹出；死行兜底=点击后提示）；
	//   文件侧仅目标集含媒体时显（扩展名判断零成本）；同样在定位前定妥
	var _mplRow = ctxMenu.querySelector('[data-action="queue"]');
	if (_mplRow) _mplRow.style.display = _mplShowable() ? '' : 'none';
	// ★ 页面发布 / bed 取链（线下首行）：单选文件夹或 .html/.htm/.md → 发布；单选其它文件 → bed；
	//   多选（含混合）→ 两行都不出现（意图不清就不出手）。同样在定位前定妥。
	var _pubRow = ctxMenu.querySelector('[data-action="publish"]');
	var _bedRow = ctxMenu.querySelector('[data-action="bedlink"]');
	var _showPub = false, _showBed = false;
	if (selectedItems.length <= 1 && entry && entry.name !== '..') {
		if (entry.isDir) { _showPub = true; }
		else {
			var _nm = String(entry.name || '').toLowerCase();
			var _dot = _nm.lastIndexOf('.');
			var _ext = _dot < 0 ? '' : _nm.slice(_dot);
			if (_ext === '.html' || _ext === '.htm' || _ext === '.md' || _ext === '.markdown') _showPub = true;
			else _showBed = true;
		}
	}
	if (_pubRow) _pubRow.style.display = _showPub ? '' : 'none';
	if (_bedRow) _bedRow.style.display = _showBed ? '' : 'none';

	// ★ 分组线显隐：线下（无快捷键组）若一行可见都没有，线也隐藏（禁留孤线）；
	//   必须在 _placeFixedMenu 之前裁定 —— 量高度要用最终行集。
	var _sepNoKey = ctxMenu.querySelector('[data-sep="nokey"]');
	if (_sepNoKey) {
		var _underShown = false;
		var _n = _sepNoKey.nextElementSibling;
		while (_n) {
			if (_n.style.display !== 'none') { _underShown = true; break; }
			_n = _n.nextElementSibling;
		}
		_sepNoKey.style.display = _underShown ? '' : 'none';
	}

	// ★ 菜单定位唯一入口（先量后位 + 视口钳制/上翻 + 贴边）——详 _placeFixedMenu
	_placeFixedMenu(ctxMenu, x, y);
}

function _getAiTargetPanel() {
	try {
		if (window.parent && typeof window.parent.__qqq_aiTarget === 'number') {
			return window.parent.__qqq_aiTarget;
		}
	} catch (_) { }
	return 1; // 默认中面板
}

function _updateAiMenuItem() {
	var item = ctxMenu.querySelector('[data-action="ai"]');
	if (!item) return;
	var t = _getAiTargetPanel();
	var sp = item.querySelector('span');
	if (!sp) return;
	// ★ 方向只由箭头图标表达，文案恒为「AI」——与空白区「喂给 AI」共用 qqq-icons 的同一对箭头。
	//   旧写法是把方向嵌进文字（左箭头 + AI / AI + 右箭头）= 同一语义两套形态，已废（禁回潮）。
	sp.textContent = '';
	if (t === 0) {
		var lead = document.createElement('span');
		lead.className = 'qqi qqi-arrow-left';
		lead.style.marginRight = '.28em';
		sp.appendChild(lead);
	}
	sp.appendChild(document.createTextNode('AI'));
	if (t === 2) {
		var tail = document.createElement('span');
		tail.className = 'qqi qqi-arrow-right';
		tail.style.marginLeft = '.28em';
		sp.appendChild(tail);
	}
}

function _feedCurrentToAi() {
	// ★ 多选：全部喂给 AI（按选中顺序，排除 '..'）；单选/右键兜底保持原逻辑
	var list = null;
	if (selectedItems.length > 1) {
		list = selectedItems.filter(function (s) { return s.name !== '..'; });
	} else if (selectedItem && selectedItem.name !== '..') {
		list = [{ path: selectedItem.path, isDir: selectedItem.type === 'folder' }];
	} else if (ctxTarget) {
		list = [{ path: ctxTarget, isDir: ctxEntry ? !!ctxEntry.isDir : false }];
	}
	if (!list || list.length === 0) return;
	for (var i = 0; i < list.length; i++) {
		var p = list[i].path;
		var isDir = !!list[i].isDir;
		// ★ 唯一真理喂 AI 管线: ai-viewport.js window.__qqq_aiFeedFile (路由到焦点面板)
		//   src='roam' = 来源标记（履历 aifeed.r 计数；路由仍由管线决定）
		try {
			if (window.parent && typeof window.parent.__qqq_aiFeedFile === 'function') {
				window.parent.__qqq_aiFeedFile(p, isDir, null, undefined, 'roam');
			} else if (window.parent) {
				window.parent.postMessage({ type: 'qqq-ai-attach', path: p, isDir: isDir }, '*');
			}
		} catch (_) { }
	}
	_playSfx('enter');
}

// ★ 空区专用：把当前文件夹喂给焦点 AI 面板（无选中项时 a 键/右键第一行）
function _feedFolderToAi() {
	if (!currentPath) return;
	try {
		if (window.parent && typeof window.parent.__qqq_aiFeedFile === 'function') {
			window.parent.__qqq_aiFeedFile(currentPath, true, null, undefined, 'roam');
		} else if (window.parent) {
			window.parent.postMessage({ type: 'qqq-ai-attach', path: currentPath, isDir: true }, '*');
		}
	} catch (_) { }
	_playSfx('enter');
}

// ★ 空区专用：打开 kmd 终端并定位到当前文件夹
function _openKmdAt(p, fileName) {
	try { window.parent.postMessage({ type: 'qqq-roam-open-kmd', path: p, fileName: fileName || undefined }, '*'); } catch (_) { }
	_playSfx('terminal');
}

// ★ 长按 x（600ms）专用：打开 qmd 终端并定位到当前文件夹（2026-09-27；同 kmd 携带 Roam 路径/文件名）
function _openQmdAt(p, fileName) {
	try { window.parent.postMessage({ type: 'qqq-roam-open-qmd', path: p, fileName: fileName || undefined }, '*'); } catch (_) { }
	_playSfx('terminal');
}

// ★ 终端唯一入口（键 m / 空白区右键共用一台机器）：
//   Windows → 管理员 CMD（p = 管理员 PowerShell，仅 Windows）；mac/Linux → 系统终端，普通权限。
//   壳层返回诚实体 { ok, terminal?, error? }；起不来必须上屏（禁「按了没反应」的静默失败）。
function _roamOpenTerminal(kind) {
	if (!currentPath) return;
	var posix = !_ROAM_WIN;
	var termType = posix ? 'system' : (kind === 'p' ? 'powershell' : 'cmd');
	var label = posix ? 'Terminal' : (kind === 'p' ? 'PowerShell' : 'CMD');
	_playSfx('terminal');
	var pr = null;
	try { pr = bridge.shell.openTerminal(currentPath, termType); } catch (_) { pr = null; }
	if (!pr || typeof pr.then !== 'function') { _roamTermFail(label, ''); return; }
	pr.then(function (r) {
		if (r && r.ok === false) {
			_roamTermFail(label, r.error === 'no-terminal'
				? _kk('goods.roam.err.noTerminal', '没找到可用的终端程序')
				: _kk('goods.roam.err.fail', '操作失败'));
		}
	}).catch(function (e) {
		_roamTermFail(label, (e && e.message) || _kk('goods.roam.err.fail', '操作失败'));
	});
}
function _roamTermFail(label, reason) {
	_roamQoast(_kk('goods.roam.err.openFail', '打开失败：{0}（{1}）', label, reason || _kk('goods.roam.err.fail', '操作失败')), 'error');
	_playSfx('error');
}

// ★ 右键「search」专用（文件夹）：打开搜索卡 + 该文件夹为搜索范围
//   唯一入口 = 主窗口 window.qqqideOpenSearch（goods/search/search.js；第二参 true = 新卡多实例）
function _openSearchAt(p) {
	if (!p) return;
	try {
		var w = (window.parent && typeof window.parent.qqqideOpenSearch === 'function') ? window.parent
			: (typeof window.qqqideOpenSearch === 'function' ? window : null);
		if (w) w.qqqideOpenSearch(p, true);
	} catch (_) { }
	_playSfx('enter');
}

// ★ 右键「加入播放列表」目标集（2026-10-02 q319）：多选（右键项在选中集内）→ 全选中集；否则仅被点击项
function _mplTargets() {
	var out = [];
	try {
		if (selectedItems.length > 1 && ctxTarget) {
			var inSel = selectedItems.some(function(s) { return s && s.path === ctxTarget; });
			if (inSel) {
				selectedItems.forEach(function(s) { if (s && s.name !== '..') out.push({ path: s.path, isDir: s.type === 'folder' }); });
				return out;
			}
		}
		if (ctxTarget && ctxEntry && ctxEntry.name !== '..') out.push({ path: ctxTarget, isDir: !!ctxEntry.isDir });
	} catch (_) { }
	return out;
}
// 行可见性：文件夹恒显；文件侧 = 目标集含媒体（扩展名判断零成本；内容探测不做——探测=递归扫描，会卡菜单弹出）
function _mplShowable() {
	var ts = _mplTargets();
	for (var i = 0; i < ts.length; i++) {
		if (ts[i].isDir) return true;
		var ext = _overlayExtOf(String(ts[i].path).split(/[\\/]/).pop() || '');
		if (_OVERLAY_VIDEO_EXTS[ext] || _OVERLAY_AUDIO_EXTS[ext]) return true;
	}
	return false;
}
// ★ 右键「加入播放列表」（2026-10-02 q319）：壳层 qqqide:player:append 全权处理——
//   文件夹递归收集（上限 500）/ 非媒体忽略报数 / 目标 = 最近活跃播放器窗纯追加（重复跳过），无窗新建（暂停态）
function _playlistAddFromMenu() {
	var ts = _mplTargets();
	if (!ts.length) return;
	rpc('player.append', { paths: ts.map(function(t) { return t.path; }) }).then(function(r) {
		if (!r || !r.ok) {
			if (r && r.reason === 'none') { _roamQoast(_kk('goods.roam.mplNone', '没有可加入的媒体文件'), 'error'); _playSfx('error'); }
			else { _roamQoast(_kk('goods.roam.mplFail', '加入播放列表失败'), 'error'); }
			return;
		}
		var added = r.added || 0, dup = r.dup || 0, ignored = r.ignored || 0;
		if (added > 0) {
			var msg = _kk('goods.roam.mplAdded', '已加入 {0} 首 ▶ {1}', added, r.title || '');
			if (ignored > 0) { msg += _kk('goods.roam.mplIgnored', '（忽略 {0} 个非媒体）', ignored); }
			if (r.truncated) { msg += _kk('goods.roam.mplTrunc', '（已达上限）'); }
			_roamQoast(msg, 'info');
			_playSfx('enter');
		} else if (dup > 0) {
			_roamQoast(_kk('goods.roam.mplExist', '已在播放列表中'), 'info');
		} else {
			_roamQoast(_kk('goods.roam.mplNone', '没有可加入的媒体文件'), 'error');
			_playSfx('error');
		}
	}).catch(function() {
		_roamQoast(_kk('goods.roam.mplFail', '加入播放列表失败'), 'error');
	});
}


document.addEventListener('click', function() { ctxMenu.style.display = 'none'; var e = document.getElementById('emptyContextMenu'); if (e) e.style.display = 'none'; });

// ---- Empty context menu (right-click on empty area, from q3) ----
var emptyCtxMenu = document.getElementById('emptyContextMenu');
if (emptyCtxMenu) {
	emptyCtxMenu.querySelectorAll('.context-menu-item').forEach(function(el) {
		el.addEventListener('click', function() {
			var act = el.dataset.action;
			hideAllContextMenus();
			if (act === 'feedFolderToAi') { _feedFolderToAi(); }
			else if (act === 'copyFolderPath') { if (currentPath) { _copyPathText(currentPath); _playSfx('enter'); } }
			else if (act === 'openFolder') { if (currentPath) { _openPathVisible(currentPath); _playSfx('enter'); } }
			else if (act === 'openKmd') { _openKmdAt(currentPath); }
	                   // 终端两行／一键恒走同一台机器（平台语义/失败上屏都在 _roamOpenTerminal 内）
                   else if (act === 'openAdminCmd') { _roamOpenTerminal('m'); }
                   else if (act === 'openAdminPowershell') { _roamOpenTerminal('p'); }
                   else if (act === 'publishDir') { _deployPublish(currentPath, true); }
           });
   });
   // 平台门已改为运行时裁定（唯一入口 _syncEmptyCtxPlatform）：Windows = CMD/PowerShell 两行；
   //   其它平台 = 只留一行「Terminal」（m = 系统终端，普通权限），p 行隐藏（空键不占位）。
}

// ★ 空白区菜单平台语义（运行时裁定，唯一源 _ROAM_WIN）：
//   禁在 load 期拆行——那时 q2-roam-ui.js 的平台变量还没定义，且拆了就再也回不来。
function _syncEmptyCtxPlatform() {
	if (!emptyCtxMenu) return;
	var posix = !_ROAM_WIN;
	var psRow = emptyCtxMenu.querySelector('[data-action="openAdminPowershell"]');
	if (psRow) psRow.style.display = posix ? 'none' : '';
	var cmdLabel = emptyCtxMenu.querySelector('[data-action="openAdminCmd"] span');
	if (cmdLabel) cmdLabel.textContent = posix ? 'Terminal' : 'CMD';
}

// Show empty context menu on right-click on empty area of file list
(function() {
	var fl = document.getElementById('fileList');
	if (!fl) return;
	fl.addEventListener('contextmenu', function(e) {
		var itemEl = e.target.closest('.file-item');
		if (itemEl) return; // Let item handler deal with it
		// Empty area right-click
		e.preventDefault(); e.stopPropagation();
		hideAllContextMenus();
		var em = document.getElementById('emptyContextMenu');
		if (!em) return;
		// ★ 平台语义（CMD/PowerShell/Terminal 行集）—— 必须在摆放前定妥（量高度要用最终行集）
		_syncEmptyCtxPlatform();
		// ★ 方向只表达一次（图标）；文案恒用 feedAi，永不带箭头字符
		//   方向图标 = qqq-icons 的 arrow-left / arrow-right（与文件项菜单同一对，禁在 UI 侧再画一套）；
		//   旧写法有二：① 文案自带箭头再叠图标 = 同一行两个方向标 ② 尖括号当方向标（2026-12-10 已废，改用箭头）
		var aiItem = em.querySelector('[data-action="feedFolderToAi"] span');
		if (aiItem) {
			var tt = _getAiTargetPanel();
			aiItem.textContent = '';
			if (tt === 0) {
				var fiLead = document.createElement('span');
				fiLead.className = 'qqi qqi-lead qqi-arrow-left';
				aiItem.appendChild(fiLead);
			}
			aiItem.appendChild(document.createTextNode(_kk('goods.roam.feedAi', '喂给 AI')));
			if (tt === 2) {
				var fiTail = document.createElement('span');
				fiTail.className = 'qqi qqi-arrow-right';
				fiTail.style.marginLeft = '.36em';
				aiItem.appendChild(fiTail);
			}
		}
		_placeFixedMenu(em, e.clientX, e.clientY);
	});

	// ---- Drag & drop paste (M8.3, 2026-08-24 升级) ----
	// ★ document 级接收：橙色虚线框覆盖整个 roam（接收范围）→ drop 复制到当前目录。
	//   多选/文件夹混合由主进程 copyFile 目录感知递归复制统一处理（ioast 任务坞聚合进度）。
	(function () {
		var ov = document.createElement('div');
		ov.id = 'roam-drop-overlay';
		ov.style.cssText =
			'position:fixed;left:0;top:0;right:0;bottom:0;display:none;pointer-events:none;' +
			'z-index:999999;border:2.5px dashed #e07020;border-radius:3.5px;' +
			'box-shadow:inset 0 0 0 1.5px rgba(224,112,32,0.12), 0 0 0 1.5px rgba(224,112,32,0.18);';
		document.body.appendChild(ov);
		function _ovShow() { ov.style.display = 'block'; }
		function _ovHide() { ov.style.display = 'none'; }
		function _isFileDrag(e) {
			var dt = e.dataTransfer;
			if (!dt || !dt.types) return false;
			return Array.prototype.indexOf.call(dt.types, 'Files') !== -1;
		}
		var depth = 0;
		document.addEventListener('dragenter', function(e) {
			if (!_isFileDrag(e)) return;
			e.preventDefault();
			depth++;
			_ovShow();
		}, true);
		document.addEventListener('dragover', function(e) {
			if (!_isFileDrag(e)) return;
			e.preventDefault();
			_ovShow();
		}, true);
		document.addEventListener('dragleave', function(e) {
			if (!_isFileDrag(e)) return;
			depth--;
			if (depth <= 0) { depth = 0; _ovHide(); }
		}, true);
		// 失焦兜底（ALT+TAB 中途取消拖拽可能无 dragleave）
		window.addEventListener('blur', function() { depth = 0; _ovHide(); });
		document.addEventListener('drop', function(e) {
			depth = 0;
			_ovHide();
			if (!_isFileDrag(e)) return;
			e.preventDefault();
			e.stopPropagation();
			if (!currentPath) return;
			var dt = e.dataTransfer;
			if (!dt || !dt.files || dt.files.length === 0) return;
			var paths = [];
			for (var i = 0; i < dt.files.length; i++) {
				if (dt.files[i].path) paths.push(dt.files[i].path);
			}
			if (paths.length > 0 && window.qqqRoamCopyPaths) {
				window.qqqRoamCopyPaths(paths);
			}
		}, true);
	})();
})();

// ═══ 外部命令：Roam 定位文件（AI 面板图片 hover Roam 按钮触发）═══
// 主窗口 → postMessage qqq-roam-cmd {cmd:'roam.revealFile', path} → 本函数
// 行为: 跳到文件所在目录 + 选中该文件 + 滚动到可视区
function roamRevealFile(fullPath, reqId, seq) {
	try {
		var norm = String(fullPath).replace(/\\/g, '/');
		if (!norm) return;
		var dir = norm.replace(/\/[^\/]*$/, '');
		if (!dir) dir = norm;
		function doSelect() {
			// dataset.path 分隔符跟随当前目录格式，双向归一比较
			var all = document.querySelectorAll('#fileList .file-item');
			for (var i = 0; i < all.length; i++) {
				var dp = (all[i].dataset.path || '').replace(/\\/g, '/');
				if (dp === norm) {
					selectFileItem(all[i], false);
					try { all[i].scrollIntoView({ block: 'center' }); } catch (_) { all[i].scrollIntoView(); }
					return true;
				}
			}
			return false;
		}
		var alreadyHere = !!(currentPath && String(currentPath).replace(/\\/g, '/') === dir);
		if (alreadyHere) {
			// 已在目标目录：选中成功 → 回执停发；文件暂未出现（列表加载中）→ 不回执等重发——
			//   重发仍走本分支只重试选中不导航，零拉回
			if (doSelect()) { _roamCmdAck(reqId); return; }
		} else {
			navigateTo(dir);
			_roamCmdAck(reqId);   // 导航已发起即回执（选中由下方轮询兜底，成功再补一次回执）
		}
		// 目录渲染异步（loadFileList），轮询等待选中，最多 2s；选中成功补回执更早停发
		// ★ 序号守卫（2026-10-03 q395「连点丢定位」根治）：被更新命令顶替（seq 落后）→ 立即停轮，
		//   旧命令绝不在新命令选中之后回抢选中（实锤：两个 reveal 相连时旧轮询会把选中抢回旧文件）。
		var tries = 0;
		var timer = setInterval(function () {
			tries++;
			if (seq && seq < _roamCmdSeq) { clearInterval(timer); return; }
			if (doSelect()) { clearInterval(timer); _roamCmdAck(reqId); }
			else if (tries >= 20) { clearInterval(timer); }
		}, 100);
	} catch (_) { }
}

// ═══ 外部命令：Roam 直达目录（AI 回复本地路径链接跳转 2026-09-06）═══
// 主窗口 stat 已确认存在才发来；万一已被删（TOCTOU）→ loadFileList 红字报错，不崩溃
// ★ 2026-09-08 ack 回路：命令消费（已在目标 或 导航已发起）即回执父窗口停发——
//   旧实现无确认，主窗口把同一条命令重发满 7.5s，期间用户手动导航每次都被拉回 = 硬控
function _roamCmdAck(reqId) {
	try {
		if (window.parent && window.parent.postMessage) {
			window.parent.postMessage({ type: 'qqq-roam-cmd-ack', reqId: reqId || '' }, '*');
		}
	} catch (_) { }
}
function roamNavTo(fullPath, reqId) {
	try {
		var norm = String(fullPath).replace(/\\/g, '/').replace(/\/+$/, '');
		if (!norm) return;
		var cur = currentPath ? String(currentPath).replace(/\\/g, '/').replace(/\/+$/, '') : '';
		// 已在目标：命令已达成 → 回执即止，绝不 reloadCurrentDir（旧实现每 300ms 硬刷一次当前目录）
		if (cur === norm) { _roamCmdAck(reqId); return; }
		navigateTo(norm);
		_roamCmdAck(reqId);   // 导航已发起即回执；后续重发由 ack 停掉，无需到达确认
	} catch (_) { }
}

// qqq-roam-cmd 外部命令分发（boot.js 转发为 CustomEvent）
// ★ 命令序号裁决（2026-10-03 q395「连点丢定位」根治）：只认最新命令——旧消息（乱序到达）直接忽略；
//   旧命令的在飞轮询在 roamRevealFile 内按号自停（见上）。无号消息（旧主窗口）放行，行为不变。
var _roamCmdSeq = 0;
document.addEventListener('qqq-roam-cmd', function(e) {
	var d = e.detail || {};
	var seq = (typeof d.seq === 'number') ? d.seq : 0;
	if (seq && seq < _roamCmdSeq) { return; }
	if (seq) { _roamCmdSeq = seq; }
	if (d.cmd === 'roam.revealFile' && d.path) {
		roamRevealFile(d.path, d.reqId || '', seq);
	} else if (d.cmd === 'roam.navTo' && d.path) {
		roamNavTo(d.path, d.reqId || '');
	}
});