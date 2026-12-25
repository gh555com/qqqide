// ============================================================================
// q2-roam-ui.js — UI bindings, custom scrollbar, keyboard, create file/folder
// Split from q2-roam.js (2026-08-04). Load order: q2-roam.js -> q2-roam-ui.js -> q2-roam-boot.js
// ============================================================================
'use strict';

ctxMenu.querySelectorAll('.context-menu-item').forEach(function(el) {
	el.addEventListener('click', function() {
		var action = el.dataset.action;
		hideAllContextMenus();
		if (!ctxTarget) return;
		if (selectedItems.length > 1 && action !== 'copyPath' && action !== 'delete' && action !== 'open' && action !== 'queue') {
			// Multi-select: copyPath / delete / open / queue 为多选感知；其余动作作用于被点击项
		}
		var item = ctxEntry ? { path: ctxTarget, name: ctxEntry.name, type: ctxEntry.isDir ? 'folder' : 'file' } : { path: ctxTarget, name: baseName(ctxTarget), type: 'file' };
		if (item.name === '..' && (action === 'rename' || action === 'delete' || action === 'ai')) return;
		switch (action) {
			case 'ai': _feedCurrentToAi(); break;
			case 'code': performCodeAction(item, { batch: true }); break;
			case 'open': if (selectedItems.length > 1) performOpenAllSelected(); else performOpenAction(item); break;
			case 'delete': performDeleteAction(item); break;
			case 'rename': performEditAction(item); break;
			case 'copyPath': performCopyPathAction(); break;
			case 'queue': _playlistAddFromMenu(); break;
			case 'search': _openSearchAt(ctxTarget); break;
			case 'publish': _deployPublish(ctxTarget, !!(ctxEntry && ctxEntry.isDir)); break;
			case 'bedlink': _deployBed(); break;

		}
	});
});

// ---- SCM buttons（每目录覆盖 fineScm；再点激活项 = 取消覆盖 → 回退设置中心全局默认——老 q3 语义）----
//   ★ 2026-09-29：全局默认源 = qqq-prefs（szDisplayMode/sortBy）；每次只写自己那一维度的覆盖，
//     另一维度维持既有覆盖态（禁把「生效值」误存成覆盖——旧实现切排序会顺带物化 sz 覆盖）。
function updateSCMButtons() {
	document.querySelectorAll('#szModeGroup .scm-btn').forEach(function(b) { b.classList.toggle('active', b.dataset.mode === szMode); });
	document.querySelectorAll('#sortByGroup .scm-btn').forEach(function(b) { b.classList.toggle('active', b.dataset.sort === sortBy); });
	document.getElementById('filesOnTopBtn').classList.toggle('active', filesOnTop);
}
document.querySelectorAll('#szModeGroup .scm-btn').forEach(function(btn) {
	btn.addEventListener('click', function() {
		if (!currentPath) return;
		var m = btn.dataset.mode;
		var f = fineScmGet(currentPath);
		var nextSz = (szMode === m) ? null : m;   // null = 取消覆盖 → 回退全局
		fineScmSet(currentPath, nextSz, f.sortBy, f.filesOnTop);
		applyFineScm(currentPath);
		reloadCurrentDir();
	});
});
document.querySelectorAll('#sortByGroup .scm-btn').forEach(function(btn) {
	btn.addEventListener('click', function() {
		if (!currentPath) return;
		var s = btn.dataset.sort;
		var f = fineScmGet(currentPath);
		var nextSo = (sortBy === s) ? null : s;   // null = 取消覆盖 → 回退全局
		fineScmSet(currentPath, f.szMode, nextSo, f.filesOnTop);
		applyFineScm(currentPath);
		reloadCurrentDir();
	});
});
document.getElementById('filesOnTopBtn').addEventListener('click', function() {
	if (!currentPath) return;
	var f = fineScmGet(currentPath);
	fineScmSet(currentPath, f.szMode, f.sortBy, !filesOnTop);
	applyFineScm(currentPath);
	reloadCurrentDir();
});

// ---- Filter ----
// 匹配机器唯一源 = q2-roam.js 的 qqqFilterTerms / qqqFilterHit / qqqApplyFileListFilter
//   （空格分词 = AND：旧实现把整串「m p4」当一个词去做 includes → 恒搜不出 .mp4）
// 记忆二层：Enter → _cmdHistory.fileFilter（下拉）；框内文本 → roam.fileFilterText（跨会话）。
//   ★ 恢复筛选后列表只显匹配项——必须留可见痕迹（金底活动态 + 恢复时一次上屏提示），
//     否则用户只看到「文件变少了」，误判成文件丢失。Esc 一键清空。
var filterInput = document.getElementById('fileFilterInput');
var _filterSaveTimer = 0;
var _filterSaved = '';   // 上次落盘值：聚焦/失焦不应触发磁盘写（值没变就不写）

function _filterPersistNow() {
	if (_filterSaveTimer) { clearTimeout(_filterSaveTimer); _filterSaveTimer = 0; }
	var v = filterInput.value.trim();
	if (v === _filterSaved) return;
	_filterSaved = v;
	_roamSet('roam.fileFilterText', v);
}

// 唯一重绘入口：分类置状态灯 + 列表过滤 + 防抖落盘
function _filterPaint(remember) {
	filterInput.classList.toggle('is-filtering', !!filterInput.value.trim());
	qqqApplyFileListFilter();
	if (remember === false) return;
	if (_filterSaveTimer) clearTimeout(_filterSaveTimer);
	_filterSaveTimer = setTimeout(function() { _filterSaveTimer = 0; _filterPersistNow(); }, 400);
}

filterInput.addEventListener('input', function() {
	if (filterInput.value === '') showHistory('fileFilter'); else hideAllDropdowns();
	_filterPaint();
});
filterInput.addEventListener('focus', function() {
	if (filterInput.value === '') showHistory('fileFilter');
});
filterInput.addEventListener('blur', function() {
	hideAllDropdowns();   // 点下拉项不会先失焦（mousedown 已阻止默认）→ 无需延时躲避
	_filterPersistNow();
});
filterInput.addEventListener('keydown', function(e) {
	if (e.key === 'Enter') {
		_cmdHistoryPush('fileFilter', filterInput.value);
		_filterPersistNow();
		filterInput.blur();
	} else if (e.key === 'Escape') {
		filterInput.value = '';
		hideAllDropdowns();
		_filterPaint(false);
		_filterPersistNow();
		filterInput.blur();
	}
});
_bindHistoryPick('fileFilter', function(v) {
	filterInput.value = v;
	_filterPaint(false);
	_filterPersistNow();
	filterInput.focus();
});

// 跨会话恢复入口（boot 调）：只回填文本 + 活动态；列表过滤由 loadFileList 内置重放
function qqqRoamRestoreFilter(text) {
	var v = String(text || '').trim();
	if (!v) return false;
	filterInput.value = v;
	filterInput.classList.add('is-filtering');
	_filterSaved = v;   // 磁盘上的值就是它 → 首次失焦不重写
	return true;
}

// ---- Sidebar drives ----
// ★ POSIX 适配（2026-09-23 mac 初版 / 2026-10-05 Linux 并入）：根盘（'/'）标签 / Desktop
//   路径解析（Linux 桌面名本地化——以 kp_bridge 的 XDG 解析为准）/ 回收站命名。
//   非 Windows 统一走 POSIX 分支（Windows 行为保持原样）。
// ★ 平台真值唯一源 = q2-roam.js 的 _ROAM_WIN（加载序：q2-roam.js → 本文件）；禁在这里再判一次
var _RUI_WIN = _ROAM_WIN;
var _RUI_POSIX = !_RUI_WIN;
var _driveList = [];
var _deskPath = ''; // kp_bridge 解析出的真实桌面路径（Linux XDG 本地化名下唯一可靠来源）
var _drivePollingTimer = null;

async function loadDrives() {
	var driveList = document.getElementById('driveList');
	driveList.innerHTML = '';
	try {
		_driveList = await rpc('fs.drives');
	} catch(e) {
		_driveList = [];
	}
	if (_driveList.length === 0) _driveList = [_RUI_POSIX ? '/' : 'C:\\'];

	// Create drive buttons
	for (var i = 0; i < _driveList.length; i++) {
		(function(d) {
			var letter = d.charAt(0);
			var btn = document.createElement('button');
			btn.className = 'nav-item';
			btn.id = 'drive-' + letter + '-btn';
			btn.textContent = _RUI_POSIX ? (d + ' ') : (letter + ':\\ ');
			btn.addEventListener('click', function() { navigateTo(d); });
			driveList.appendChild(btn);
		})(_driveList[i]);
	}

	// Desktop entry
	var deskBtn = document.createElement('button');
	deskBtn.className = 'nav-item';
	deskBtn.id = 'drive-DESKTOP-btn';
	deskBtn.textContent = 'Desktop';
	function _navHomeDesktop(_epoch) {
		rpc('boot.getInfo').then(function(info) {
			if (_epoch !== _navEpoch) return;   // ★ 解析期间用户已导航 → 认新不认旧
			var home = (info && info.homedir) || (_RUI_POSIX ? '/home/Default' : 'C:\\Users\\Default');
			navigateTo(_RUI_POSIX ? (home + '/Desktop') : (home + '\\Desktop'));
		}).catch(function() {});
	}
	deskBtn.addEventListener('click', function() {
		// ★ POSIX：优先用 kp_bridge 解析出的真实桌面路径（XDG user-dirs，Linux 本地化名如 ~/桌面）；
		//   缓存未就绪 → 现场解析一次；仍无 → 回退 homedir + '/Desktop'（mac 惯例）
		var _epoch = _navEpoch;   // ★ 本次手势意图；解析期间用户若已导航 → 整体放弃
		if (_RUI_POSIX) {
			if (_deskPath) { navigateTo(_deskPath); return; }
			rpc('fs.diskFree', _driveList.length ? _driveList : ['/']).then(function(info) {
				if (_epoch !== _navEpoch) return;
				var p = info && info['DESKTOP'] && info['DESKTOP'].path;
				if (p) { _deskPath = String(p); navigateTo(_deskPath); return; }
				_navHomeDesktop(_epoch);
			}).catch(function() { if (_epoch !== _navEpoch) return; _navHomeDesktop(_epoch); });
			return;
		}
		_navHomeDesktop(_epoch);
	});
	driveList.appendChild(deskBtn);

	// Recycle Bin entry (点击 → 打开系统回收站，与 q3 openRecycleBin 一致)
	var recycleBtn = document.createElement('button');
	recycleBtn.className = 'nav-item';
	recycleBtn.id = 'drive-RECYCLE-btn';
	recycleBtn.textContent = _RUI_POSIX ? 'Trash' : 'Recycle Bin';
	recycleBtn.addEventListener('click', function() {
		bridge.shell.openRecycleBin().catch(function(){});
	});
	driveList.appendChild(recycleBtn);

	// Fetch disk free info
	// (a) 立即触发一次（rpc forwarder 修了后立刻生效；200ms 让 iframe 先挂载完）
	setTimeout(updateDriveDisplay, 200);
	// (b) 30s 轮询
	if (_drivePollingTimer) clearInterval(_drivePollingTimer);
	_drivePollingTimer = setInterval(updateDriveDisplay, 30000);
}

async function updateDriveDisplay() {
	// ★ 仅可见时轮询（对齐 q3 isDiskFreePollingAllowed）
	if (document.visibilityState !== 'visible') return;
	try {
		var info = await rpc('fs.diskFree', _driveList);
		for (var i = 0; i < _driveList.length; i++) {
			var letter = _driveList[i].charAt(0);
			var btn = document.getElementById('drive-' + letter + '-btn');
			if (!btn) continue;
			var data = info[letter];
			if (!data) { btn.textContent = _RUI_POSIX ? (_driveList[i] + ' ') : (letter + ':\  '); continue; }
			var freeBytes = data.free || 0;
			var totalBytes = data.total || 0;
			var freeGB = freeBytes / (1024*1024*1024);
			// ★ 红色预警: <1% 或 <2GB（对齐 q3 DISK_FREE_WARNING）
			var isLow = (totalBytes > 0 && freeBytes / totalBytes < 0.01) || (freeBytes < 2147483648);
			// ★ q3 原版: 正常整数, 红色才显示两位小数, 无 'GB' 后缀, 两个空格
			var gbText = isLow ? freeGB.toFixed(2) : Math.floor(freeGB).toString();
			btn.textContent = _RUI_POSIX ? (_driveList[i] + '  ' + gbText) : (letter + ':\  ' + gbText);
			btn.style.color = isLow ? 'rgb(248,48,0)' : '';
		}
		// Desktop used (GB, 对齐 q3)
		var deskBtn = document.getElementById('drive-DESKTOP-btn');
		if (info['DESKTOP'] && info['DESKTOP'].path) { _deskPath = String(info['DESKTOP'].path); }
		if (deskBtn && info['DESKTOP']) {
			var usedGB = (info['DESKTOP'].used || 0) / (1024*1024*1024);
			var dgbText = usedGB < 0.01 ? '0' : (usedGB >= 1 ? Math.floor(usedGB).toString() : usedGB.toFixed(2));
			deskBtn.textContent = 'Desktop ' + dgbText;
		}
		// Recycle Bin (GB, 对齐 q3)
		var recycleBtn = document.getElementById('drive-RECYCLE-btn');
		if (recycleBtn && info['RECYCLE'] && info['RECYCLE'].used > 0) {
			var rGB = (info['RECYCLE'].used || 0) / (1024*1024*1024);
			var rgbText = rGB < 0.01 ? '0' : (rGB >= 1 ? Math.floor(rGB).toString() : rGB.toFixed(2));
			recycleBtn.textContent = (_RUI_POSIX ? 'Trash ' : 'Recycle Bin ') + rgbText;
		}
	} catch(e) { console.warn('[q2-roam] updateDriveDisplay:', e); }
}

// ---- Sidebar resizer ----
(function() {
	var resizer = document.getElementById('sidebarResizer');
	var sidebar = document.getElementById('sidebar');
	var content = document.getElementById('kyContent');
	var dragging = false, startX = 0, startW = 0, lastX = 0, rafId = 0;
	resizer.addEventListener('mousedown', function(e) {
		e.preventDefault();
		dragging = true; startX = e.clientX; startW = sidebarW; lastX = e.clientX;
		window.__roamSashDrag = true;                           // ★ 拖拽期冻结 qq 区填空重算（ResizeObserver 副作用）
		document.documentElement.classList.add('rm-sash-drag'); // ★ 拖拽期禁用过渡（零动画直落 → 跟手 + 消每步 200ms 过渡动画的逐帧重排重绘）
		resizer.classList.add('active');
		document.addEventListener('mousemove', onMove);
		document.addEventListener('mouseup', onUp);
	});
	function applyMove() {
		rafId = 0;
		var delta = lastX - startX;
		sidebarW = Math.max(51, Math.min(340, startW + delta));   // 旧 60/400 ×0.85 视觉等效（zoom 根治）
		sidebar.style.width = sidebarW + 'px';
		resizer.style.left = sidebarW + 'px';
		content.style.left = (sidebarW + 7) + 'px';
	}
	function onMove(e) {
		if (!dragging) return;
		lastX = e.clientX;
		if (!rafId) rafId = requestAnimationFrame(applyMove);   // ★ rAF 节流：每帧至多一次样式写（高频鼠标下省掉 80%+ 冗余写）
	}
	function onUp() {
		if (!dragging) return;
		dragging = false;
		if (rafId) { cancelAnimationFrame(rafId); applyMove(); }
		window.__roamSashDrag = false;
		document.documentElement.classList.remove('rm-sash-drag');
		resizer.classList.remove('active');
		document.removeEventListener('mousemove', onMove);
		document.removeEventListener('mouseup', onUp);
		_sidebarSave();
		try { _qqApplyVisible('dirs'); _qqApplyVisible('files'); } catch (e) {}   // 拖拽冻结的填空重算 → 收尾统一补算
		try { checkAndApplyResponsive(); } catch (e) {}                            // 右侧响应式级联（按新宽度）
	}
})();

// ---- Custom scrollbar (full) ----
(function setupCustomScrollbar() {
	var container = document.getElementById('fileList');
	var bar = document.getElementById('customScrollbar');
	var thumb = document.getElementById('customScrollbarThumb');
	if (!container || !bar || !thumb) return;

	function getThumbHeight() {
		var ch = container.clientHeight, sh = container.scrollHeight;
		return Math.max(17, (ch / sh) * bar.clientHeight);   // ★ 最小块 17（=旧 0.85 世界 20×0.85 等效，2026-10-03 zoom 根治 v2）
	}

	function update() {
		var ch = container.clientHeight, sh = container.scrollHeight, st = container.scrollTop;
		var barH = bar.clientHeight;
		if (sh > ch) {
			bar.style.display = '';
			var th = getThumbHeight();
			thumb.style.height = th + 'px';
			thumb.style.top = (st / (sh - ch)) * (barH - th) + 'px';
		} else {
			bar.style.display = 'none';
		}
	}

	container.addEventListener('scroll', update);

	// Drag thumb
	var dragging = false, startY, startST;
	thumb.onmousedown = function(e) {
		dragging = true; startY = e.clientY; startST = container.scrollTop;
		thumb.classList.add('drag-active');   // ★ F107: 拖拽期间保持粗态，光标移出滑轨 x 范围也不收缩（CSS .drag-active 与 :hover 同级）
		e.preventDefault(); e.stopPropagation();
		document.onmousemove = function(e) {
			if (!dragging) return;
			var dy = e.clientY - startY;
			var barH = bar.clientHeight;
			var th = thumb.offsetHeight;
			var sh = container.scrollHeight, ch = container.clientHeight;
			container.scrollTop = startST + (dy / (barH - th)) * (sh - ch);
		};
		document.onmouseup = function() {
			dragging = false; document.onmousemove = null;
			thumb.classList.remove('drag-active');   // 松开：若光标仍在滑轨内由 :hover 保持粗态，否则收缩
		};
	};

	// Click track: left=page, Shift+left or right=jump
	bar.style.pointerEvents = 'auto';
	bar.addEventListener('mousedown', function(e) {
		if (e.target === thumb) return;
		e.preventDefault();
		var rect = bar.getBoundingClientRect();
		var clickY = e.clientY - rect.top;
		var th = thumb.offsetHeight;
		if (e.shiftKey || e.button === 2) {
			// Jump to position
			var sh = container.scrollHeight, ch = container.clientHeight;
			var barH = bar.clientHeight;
			var ratio = (clickY - th / 2) / (barH - th);
			container.scrollTop = Math.max(0, Math.min(1, ratio)) * (sh - ch);
		} else if (e.button === 0) {
			// Page up/down
			var thumbTop = parseFloat(thumb.style.top) || 0;
			var ch = container.clientHeight;
			if (clickY < thumbTop) container.scrollTop = Math.max(0, container.scrollTop - ch);
			else container.scrollTop = Math.min(container.scrollHeight - ch, container.scrollTop + ch);
		}
	});

	bar.addEventListener('contextmenu', function(e) { e.preventDefault(); e.stopPropagation(); });

	// Mutations: update on content change
	var obs = new MutationObserver(update);
	obs.observe(container, { childList: true, subtree: true });
	window.addEventListener('resize', update);
	update();

	// JS hover (file items)
	var hovered = null;
	container.addEventListener('mousemove', function(e) {
		var item = e.target.closest('.file-item');
		if (item === hovered) return;
		if (hovered) hovered.classList.remove('js-hover');
		hovered = item;
		if (hovered) hovered.classList.add('js-hover');
	});
	container.addEventListener('mouseleave', function() {
		if (hovered) hovered.classList.remove('js-hover');
		hovered = null;
	});

	// Keys 1/2: scroll to top/bottom (split jump based on midpoint)
	document.addEventListener('keydown', function(e) {
		if (window.__qqqOvOpen) return;   // 悬浮预览层打开：Roam 快捷键整体让路（唯一例外 q/w 由 boot 转发层内翻页）
		var active = document.activeElement;
		if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
		var maxScroll = container.scrollHeight - container.clientHeight;
		var midPoint = maxScroll / 2;
		var currentPos = container.scrollTop;
		var tolerance = 10;
		if (e.key === '1') {
			e.preventDefault();
			if (currentPos <= midPoint + tolerance) container.scrollTop = 0;
			else container.scrollTop = midPoint;
		} else if (e.key === '2') {
			e.preventDefault();
			if (currentPos >= midPoint - tolerance) container.scrollTop = maxScroll;
			else container.scrollTop = midPoint;
		}
	}, true);

	// Idle repaint: clear artifacts after scroll/mousemove
	var idleHandle = null;
	function scheduleIdleRepaint() {
		if (idleHandle) return;
		idleHandle = requestIdleCallback(function() {
			idleHandle = null;
			container.style.willChange = 'transform';
			requestAnimationFrame(function() { container.style.willChange = ''; });
		});
	}
	container.addEventListener('scroll', scheduleIdleRepaint);
	container.addEventListener('mousemove', scheduleIdleRepaint);
})();

// ---- Keyboard shortcuts (Q/W/D/E/Z/Escape/F2) ----
(function() {
	function isInputActive() {
		var a = document.activeElement;
		if (!a) return false;
		var tag = a.tagName.toLowerCase();
		return tag === 'input' || tag === 'textarea' || a.isContentEditable || (a.classList && a.classList.contains('rename-input'));
	}
	document.addEventListener('keydown', function(e) {
		if (window.__qqqOvOpen) return;   // 悬浮预览层打开：Roam 快捷键整体让路
		if (isInputActive()) return;
		var k = (e.key || '').toLowerCase();
		// ★ 选中真相机回读（唯一入口 qqqRoamSyncSelection）：列表后台重建只留下 DOM 高亮时机器态会为空
		//   → 旧实现下一切选中相关快捷键（d / Shift+Delete / Ctrl+C / z / w…）静默无反应。
		//   先按用户看得见的选中态对齐，再分派。
		if (typeof qqqRoamSyncSelection === 'function') qqqRoamSyncSelection();

		// ★ M8.2: Ctrl+C → write CF_HDROP to clipboard (files, not just text paths)
		if ((e.ctrlKey || e.metaKey) && k === 'c') {
			var targets = selectedItems.length > 1
				? selectedItems.filter(function(s) { return s.name !== '..'; })
				: (selectedItem && selectedItem.name !== '..' ? [selectedItem] : []);
			if (targets.length > 0) {
				e.preventDefault();
				var paths = targets.map(function(s) { return s.path; });
				// ① CF_HDROP — primary: paste in Explorer / other apps
				bridge.clipboard.writeFiles(paths).catch(function() {});
				// ② Text paths — fallback: paste as text in editors
				bridge.clipboard.writeText(paths.join('\n')).catch(function() {
					if (navigator.clipboard) navigator.clipboard.writeText(paths.join('\n')).catch(function(){});
				});
				_vigBump('roam', { x: 1 });   // VIG：快捷键总次数（老 Ctrl+C 计 x）
				_playSfx('copy');
				return;
			}
		}

		// Ctrl+A: Select all files
		if ((e.ctrlKey || e.metaKey) && k === 'a') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			selectAllFiles();
			return;
		}

		if (e.ctrlKey || e.metaKey) return;
		// ★ Backspace: 返回上层目录；若从 .lnk 跳转而来则回到来源目录
		if (k === 'backspace') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			if (lnkJumpFromPath) {
				var srcPath = lnkJumpFromPath;
				lnkJumpFromPath = null;
				var _bsEpoch = _navEpoch;   // ★ 校验期间用户若已导航 → 认新不认旧（不拉回、不擅自上下层）
				// 验证来源目录仍存在
				bridge.fs.list(srcPath).then(function() {
					if (_bsEpoch !== _navEpoch) return;
					navigateTo(srcPath);
				}).catch(function() {
					if (_bsEpoch !== _navEpoch) return;
					lnkJumpFromPath = null;
					goUpOneLevel();
				});
			} else {
				goUpOneLevel();
			}
			return;
		}
		if (k === 'escape') { cancelSelection(); return; }
		// ★ Space key: s request — get sizes for selected items (or all items if none selected)
		if (k === ' ') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			_doSRequest();
			return;
		}
		// ★ 空白区快捷（有选中=选中项 / 无选中或仅 '..' = 当前文件夹）:
		//   a → 喂给焦点 AI 面板 · z → 复制路径 · w → 系统打开（多选=全部打开，文件走「起播+入列」管线）· x → kmd · m → CMD · p → PowerShell
		if (k === 'a') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			if (selectedItem) _feedCurrentToAi(); else _feedFolderToAi();
			return;
		}
		if (k === 'x') {
			e.preventDefault();
			// ★ 2026-09-27 x 键呈递机器（用户定案；与主窗口 shell.js bootXKeyMachine 同款语义——改阈值两处必须同改）:
			//   短按（600ms 内抬起）→ kmd；长按（600ms 未抬起）→ qmd；两者都带 Roam 路径 / 单文件文件名预填。
			//   按住期间：自动重复（e.repeat）一律忽略；长按既出后抬起不再补开 kmd（"帮用户抬起 x 键"）。
			//   原 2026-08-25 极简规则 100% 保留：单文件选中 → 文件名预填（不带路径，任何类型都填）；
			//   多选 / 文件夹 / 无选中 → 只开终端 + cd，不预填
			//   <= 1 而非 === 1：覆盖 selectedItem 有值但 selectedItems 数组未同步的边缘路径
			//   （length=0 时 selectedItem 必为 null/非 file → fn 仍 undefined，多选 length>1 仍拒绝）
			if (e.repeat) return;   // 按住自动重复：忽略（计时只认第一次按下）
			var fn = (selectedItems.length <= 1 && selectedItem && selectedItem.type === 'file' && selectedItem.name && selectedItem.name !== '..') ? selectedItem.name : undefined;
			_xArm(currentPath, fn);
			return;
		}
		// ★ m = 终端（全平台）：Windows 管理员 CMD；mac/Linux 系统终端（普通权限）
		//   键与右键菜单同走 _roamOpenTerminal（失败必上屏），禁在这里直调 bridge
		if (k === 'm') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			_roamOpenTerminal('m');
			return;
		}
		// ★ p = PowerShell（仅 Windows；mac/Linux 是空键，不吞事件也不装样子）
		if (k === 'p') {
			if (_RUI_POSIX) return;
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			_roamOpenTerminal('p');
			return;
		}
		// ★ 无有效选中（含仅 '..'）时 z/w 作用于当前文件夹本身：z → 复制当前文件夹路径 / w → 系统资源管理器打开
		if (k === 'z' || k === 'w') {
			e.preventDefault();
			_vigBump('roam', k === 'w' ? { w: 1, x: 1 } : { x: 1 });   // w=W键打开次数(老 wx) / z=快捷键
			if (selectedItem && selectedItem.name !== '..') {
				if (k === 'z') performCopyPathAction();
				else performOpenAllSelected();
				return;
			}
			if (!currentPath) return;
			if (k === 'z') _copyPathText(currentPath);
			else _openPathVisible(currentPath);
			_playSfx('enter');
			return;
		}
		if (!selectedItem) return;
		var si = selectedItem;
		if (k === 'q') {
			e.preventDefault();
			_vigBump('roam', { q: 1, x: 1 });   // 老 qx：Q键编辑次数 + 快捷键总次数
			performCodeAction(si, { batch: true });
		} else if (k === 'd') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			performDeleteAction(si);
		} else if (k === 'e' || k === 'f2') {
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			if (selectedItems.length > 1) return;
			performEditAction(si);
		} else if (e.key === 'Delete' && e.shiftKey) {
			// Shift+Delete: permanent delete (no recycle bin)
			e.preventDefault();
			_vigBump('roam', { x: 1 });
			var targets = selectedItems.filter(function(s) { return s.name !== '..'; });
			if (targets.length === 0) return;
			targets.forEach(function(t) {
				var el = findItemByPath(t.path);
				if (el) { el.style.opacity = '0.5'; el.style.pointerEvents = 'none'; }
			});
			// ★ 永久删除 = 同一台删除机器（意图台账 + 失败必上屏 + 超时三态对账），零旁路
			cancelSelection();
			_roamDelete(targets, { permanent: true });
		}
	});

	// ── ★ x 键呈递机器（2026-09-27 用户定案）─────────────────────────────────
	//   短按（600ms 内抬起）→ kmd（原语义 100% 保留，带 Roam 路径/文件名）
	//   长按（600ms 未抬起）→ qmd（同样带 Roam 路径/文件名）+ "帮用户抬起 x 键"：
	//   本次按键被消费——重复键忽略、抬起不补开 kmd；qmd 侧另有守卫吞掉残留 x 重复输入
	//   （qmd-ui liftKey 守卫，由 qmd.js 随 qmd:init 下发）。
	//   ★ 与主窗口 shell.js bootXKeyMachine 成对：改阈值/语义必须两处同改。
	//   keyup 挂本 iframe document（Roam 持有焦点时键盘事件只在本 document 流动）。
	var X_HOLD_MS = 600;
	var _xSt = { armed: false, longFired: false, path: null, fileName: null, timer: null };
	function _xArm(p, fn) {
		if (_xSt.armed) return;   // 重复按下（自动重复已在入口滤掉）：不重置计时、不覆盖首次上下文
		_xSt.armed = true; _xSt.longFired = false; _xSt.path = p || null; _xSt.fileName = fn || null;
		_xSt.timer = setTimeout(function () {
			_xSt.timer = null;
			if (!_xSt.armed) return;
			_xSt.longFired = true;   // 抬起不再补开 kmd
			_vigBump('roam', { x: 1 });
			_openQmdAt(_xSt.path, _xSt.fileName);   // 长按 → qmd
		}, X_HOLD_MS);
	}
	function _xRelease() {
		if (!_xSt.armed) return;
		var wasLong = _xSt.longFired;
		if (_xSt.timer) { clearTimeout(_xSt.timer); _xSt.timer = null; }
		_xSt.armed = false; _xSt.longFired = false;
		var p = _xSt.path, fn = _xSt.fileName;
		_xSt.path = null; _xSt.fileName = null;
		if (!wasLong) {          // 短按（600ms 内抬起）→ kmd
			_vigBump('roam', { x: 1 });
			_openKmdAt(p, fn);
		}
	}
	function _xCancel() {
		if (_xSt.timer) { clearTimeout(_xSt.timer); _xSt.timer = null; }
		_xSt.armed = false; _xSt.longFired = false; _xSt.path = null; _xSt.fileName = null;
	}
	document.addEventListener('keyup', function (e) {
		if ((e.key || '').toLowerCase() === 'x') _xRelease();
	}, true);
	window.addEventListener('blur', _xCancel);   // 焦点丢失（alt-tab 等）：静默取消，不误开任何终端
})();

// ---- Space key s request: recursive size calculation (from q3) ----
var _sRequestVersion = 0;

async function _calcDirSizeRecursive(dir) {
	var total = 0;
	try {
		var entries = await bridge.fs.list(dir);
		for (var i = 0; i < entries.length; i++) {
			var e = entries[i];
			var fp = pathJoin(dir, e.name);
			if (e.isDir) { total += await _calcDirSizeRecursive(fp); }
			else { total += (e.size || 0); }
		}
	} catch(ex) { /* skip */ }
	return total;
}

async function _calcAndUpdateSize(item, version) {
	var size = 0;
	try {
		if (item.type === 'folder') { size = await _calcDirSizeRecursive(item.path); }
		else { var st = await bridge.fs.stat(item.path); size = (st && st.size) || 0; }
	} catch(ex) { size = 0; }
	if (version !== _sRequestVersion) return;
	var info = formatFileSizeEx(size);
	sessionSizeCache[item.path] = info; // 仅会话内缓存 (q3 对齐, 不落盘)
	var el = findItemByPath(item.path);
	if (el) {
		var szArea = el.querySelector('.sz-area');
		if (szArea) {
			if (info.gbPart) szArea.innerHTML = '<span style="color:' + SZ_GB_COLOR + '">' + info.gbPart + '</span>' + info.restPart + ' ';
			else szArea.textContent = info.text + ' ';
		}
	}
}

function _doSRequest() {
	var thisVersion = ++_sRequestVersion;
	var itemsToRequest = [];
	if (selectedItems.length > 0) {
		itemsToRequest = selectedItems.filter(function(s) { return s.name !== '..'; });
	} else {
		var allFileItems = document.querySelectorAll('#fileList .file-item');
		allFileItems.forEach(function(el) {
			if (el.dataset.name === '..') return;
			itemsToRequest.push({ path: el.dataset.path, type: el.dataset.type, name: el.dataset.name });
		});
	}
	if (itemsToRequest.length === 0) return;
	// Show loading indicator
	itemsToRequest.forEach(function(item) {
		var el = findItemByPath(item.path);
		if (el) {
			var szArea = el.querySelector('.sz-area');
			if (szArea) szArea.textContent = '\u2022';
		}
	});
	// Fire all concurrently; each result renders independently when ready
	itemsToRequest.forEach(function(item) { _calcAndUpdateSize(item, thisVersion); });
}

// ---- New file / New folder ----
var filenameInput = document.getElementById('filenameInput');

// Init char-undo for Ctrl+Z per-character undo
if (window.qqqCharUndo && window.qqqCharUndo.attach) {
	window.qqqCharUndo.attach(filenameInput);
}

// Helper: 新文件模板 = 222 行空行（记事本语义：新建即有大片空行可写，不必反复回车）
function _newFileTemplate() {
	var lines = [];
	for (var i = 0; i < 222; i++) lines.push('');
	return lines.join('\n');
}

// Helper: check if name exists in current directory
function _nameExists(name) {
	var all = document.querySelectorAll('#fileList .file-item');
	for (var i = 0; i < all.length; i++) {
		if ((all[i].dataset.name || '').toLowerCase() === name.toLowerCase()) return true;
	}
	return false;
}

// ★ 异步确认对话框 — 替代同步 confirm()（Electron 同步模态会导致窗口假死）
// 走主进程 dialog.showMessageBox（异步、非阻塞），返回 Promise<boolean>
function _confirmAsync(message, buttons) {
	return new Promise(function(resolve) {
		var btns = buttons || ['Overwrite', 'Cancel'];
		rpc('dialog.message', {
			type: 'warning',
			title: 'qd (qqqide)',
			message: message,
			buttons: btns,
			defaultId: 0,
			cancelId: 1,
			noLink: true
		}).then(function(r) {
			resolve(!!(r && r.response === 0));
		}).catch(function() {
			resolve(false);
		});
	});
}

// ★ 非阻塞通知 — 父窗口 qoast（铁律 §4.2 iframe 统一入口），失败降级 paste-tip
function _roamQoast(message, type) {
	try {
		if (parent && parent.qqqideQoast && parent.qqqideQoast.show) {
			parent.qqqideQoast.show(message, { duration: 4000, type: type || 'error' });
			return;
		}
	} catch(e) {}
	var tip = document.getElementById('addressPasteTip');
	if (tip) {
		tip.textContent = message;
		tip.classList.add('show');
		setTimeout(function() { tip.classList.remove('show'); }, 3000);
	}
}

async function doCreateFile() {
	var name = filenameInput.value.trim();
	if (!name) { filenameInput.focus(); return; }
	// Duplicate detection (异步确认，不阻塞渲染线程)
	if (_nameExists(name)) {
		var ok = await _confirmAsync(_kk('goods.roam.err.overwriteAsk', '「{0}」已存在，覆盖？', name), [_kk('goods.roam.err.overwrite', '覆 盖'), _kk('goods.roam.err.cancel', '取 消')]);
		if (!ok) return;
	}
	var fullPath = pathJoin(currentPath, name);
	var content = _newFileTemplate();   // 222 行空行的记事本（相框是 ViewZone 不占文本行，与空行互不干扰）
	bridge.fs.write(fullPath, content).then(function() {
		_vigBump('roam', { n: 1, f: 1, fc: 1 });   // 老 recordRoamUsage({filesCreated:1})：漫游+新建+文件操作各+1
		filenameInput.value = '';
		// Reset char-undo history
		if (window.qqqCharUndo && window.qqqCharUndo.reset) window.qqqCharUndo.reset(filenameInput);
		recordDirHistory(currentPath);
		loadFileList(currentPath);
		// Open in editor + focus (q3: after create, focus jumps to editor, NOT stay in input)
		filenameInput.blur();
		parent.postMessage({ type: 'qqq-file-open', path: fullPath }, '*');
	}).catch(function(err) {
		var f = qqqRoamFail.normalize(err, { method: 'fs.write', target: fullPath });
		qqqRoamFail.show(f, { text: _kk('goods.roam.err.createFile', '新建文件失败：{0}（{1}）', name, qqqRoamFail.humanOf(f.code)) });
	});
}

function doCreateFolder() {
	var name = filenameInput.value.trim();
	if (!name) { filenameInput.focus(); return; }
	if (_nameExists(name)) {
		// 与 q3 一致：重名文件夹不弹覆盖框（mkdir 无法覆盖），仅提示
		_roamQoast(_kk('goods.roam.err.folderExists', '文件夹「{0}」已存在', name));
		return;
	}
	var fullPath = pathJoin(currentPath, name);
	bridge.fs.mkdir(fullPath).then(function() {
		_vigBump('roam', { f: 1, fc: 1 });   // 老 recordRoamFileOp(1,1)：新建文件夹 f+1 fc+1
		filenameInput.value = '';
		if (window.qqqCharUndo && window.qqqCharUndo.reset) window.qqqCharUndo.reset(filenameInput);
		recordDirHistory(currentPath);
		loadFileList(currentPath);
	}).catch(function(err) {
		var f = qqqRoamFail.normalize(err, { method: 'fs.mkdir', target: fullPath });
		qqqRoamFail.show(f, { text: _kk('goods.roam.err.createFolder', '新建文件夹失败：{0}（{1}）', name, qqqRoamFail.humanOf(f.code)) });
	});
}

// Enter in filename input = create new file
filenameInput.addEventListener('keydown', function(e) {
	if (e.key === 'Enter') {
		e.preventDefault();
		doCreateFile();
	}
});
var _btnNewFile = document.getElementById('btnNewFile');
var _btnNewFolder = document.getElementById('btnNewFolder');
var _openFolderBtn = document.getElementById('openFolderBtn');
if (_btnNewFile) _btnNewFile.addEventListener('click', doCreateFile);
else console.error('[q2-roam] btnNewFile missing — HTML 结构损坏');
if (_btnNewFolder) _btnNewFolder.addEventListener('click', doCreateFolder);
else console.error('[q2-roam] btnNewFolder missing — HTML 结构损坏');
if (_openFolderBtn) _openFolderBtn.addEventListener('click', function() {
	_openPathVisible(currentPath);
	_playSfx('enter');
});
else console.error('[q2-roam] openFolderBtn missing — HTML 结构损坏');



// ---- Responsive layout（2026-10-14 用户定案）：单行全显 → 双行退避（筛选框随地址框）→ 级联隐藏 ----
// ① 单行（宽）：六件全显——地址框 flex 收缩（min 68px），不提前隐藏任何按钮。
// ② 收缩触「按钮将被裁剪」点（= 全件所需宽）→ 拆双行：第 1 行 = 地址框 + 筛选框（筛选框恒随地址框）；
//    第 2 行 = 纯按钮（原序）。
// ③ 继续收缩：筛选框装不下（地址框将跌破 min）才隐藏——第 1 行只留地址框；
//    第 2 行按退避序隐藏（filesOnTop → sortBy → szMode → open），地址框永不隐藏。
// ④ 换行态行尾收口线：每行最右可见件补右边线（filter/ft 静态；sortBy/open 动态 .rm-tail）。
// 阈值一律由实测元件宽推导（禁魔数）；BAR_SAFE 抵 offsetWidth 取整误差，保全宽段「绝不裁切」。
var BAR_SAFE = 3;
var _barNeed = null;   // {single,row1,row2,filterW,filesOnTopW,sortW,szW} —— 全可见时采一次（元件宽静态，永不失效）
function _measureBarNeed() {
	if (_barNeed) return _barNeed;
	var szEl = document.getElementById('szModeGroup');
	var addrEl = document.getElementById('addressBarInner');
	var filterEl = document.querySelector('.filter-input-wrapper');
	var openEl = document.getElementById('openFolderBtn');
	var sortEl = document.getElementById('sortByGroup');
	var ftEl = document.getElementById('filesOnTopBtn');
	if (!szEl || !addrEl || !filterEl || !openEl || !sortEl || !ftEl) return null;
	// ★ 抗挤压采集：测量瞬间临时关掉五件的 flex 收缩（同一任务内还原，无可见闪变）——
	//   否则面板首帧偏窄（< 单行所需宽）时，flex 会把末件挤到 min-content（如文件在上钮 28→15.5），
	//   一旦入缓存 → 换行点/退避阈值全链偏移（单行裁剪、按钮提前隐藏）。
	var shrinkFive = [szEl, filterEl, openEl, sortEl, ftEl];
	for (var i = 0; i < shrinkFive.length; i++) shrinkFive[i].style.flexShrink = '0';
	void document.body.offsetWidth;   // 按「零收缩」重排后取样
	var szW = szEl.offsetWidth, filterW = filterEl.offsetWidth, openW = openEl.offsetWidth,
		sortW = sortEl.offsetWidth, ftW = ftEl.offsetWidth;
	for (var j = 0; j < shrinkFive.length; j++) shrinkFive[j].style.flexShrink = '';
	if (!szW || !filterW || !openW || !sortW || !ftW) return null;   // 未布局（懒建/隐藏页）→ 本轮放弃，下次再试
	var addrMin = parseFloat(getComputedStyle(addrEl).minWidth) || 68;
	var btnW = szW + filterW + openW + sortW + ftW;
	_barNeed = {
		single: btnW + addrMin - 1 + BAR_SAFE,   // -1 = 单行下地址框 margin-left:-1px 与 S 组重叠
		row1: addrMin + filterW + BAR_SAFE,      // 双行第 1 行：地址框 min + 筛选框
		row2: (btnW - filterW) + BAR_SAFE,       // 双行第 2 行：纯按钮（筛选框已上移第 1 行）
		filterW: filterW, filesOnTopW: ftW, sortW: sortW, szW: szW
	};
	return _barNeed;
}
var MIN_FOOTER_W = 240;  // hide new-file button → narrow
var MIN_FOOTER_EXTREME = 170; // below: hide new-folder button → extreme

function checkAndApplyResponsive() {
	var container = document.querySelector('.container');
	var kyContent = document.getElementById('kyContent');
	if (!container) return;
	var pageW = container.clientWidth;

	// Footer buttons
	var footer = document.querySelector('.footer');
	var saveBtn = footer ? footer.querySelector('.save-button') : null;
	var cancelBtn = footer ? footer.querySelector('.cancel-button') : null;

	if (saveBtn) saveBtn.style.display = (pageW < MIN_FOOTER_W) ? 'none' : '';
	if (cancelBtn) cancelBtn.style.display = (pageW < MIN_FOOTER_EXTREME) ? 'none' : '';
	if (footer) {
		footer.classList.toggle('responsive-narrow', pageW < MIN_FOOTER_W);
		footer.classList.toggle('responsive-extreme', pageW < MIN_FOOTER_EXTREME);
	}

	// Address bar row — based on right panel width (kyContent)
	if (kyContent) {
		var rw = kyContent.clientWidth;
		var wrapper = document.querySelector('.address-bar-wrapper');
		var sortByGroup = document.getElementById('sortByGroup');
		var szModeGroup = document.getElementById('szModeGroup');
		var filterWrapper = document.querySelector('.filter-input-wrapper');
		var filesOnTopBtn = document.getElementById('filesOnTopBtn');
		var openBtn = document.getElementById('openFolderBtn');
		var need = _measureBarNeed();
		if (need) {
			// ① 双行触发：rw 跌破单行全件所需宽（再缩 1px 按钮就会被裁）→ 拆双行
		var twoRow = rw < need.single;
		// ② 双行第 1 行 [地址框][筛选框]：筛选框恒随地址框——装不下（地址框将跌破 min）才隐藏
		var hideFilter = twoRow && rw < need.row1;
		// ③ 双行第 2 行退避序（原序去筛选框）：filesOnTop → sortBy → szMode → open
		var t = need.row2;
		var hideFilesOnTop = rw < t;
		t -= need.filesOnTopW; var hideSort = rw < t;
		t -= need.sortW;       var hideSz = rw < t;
		t -= need.szW;         var hideOpen = rw < t;
		if (wrapper) {
			wrapper.classList.toggle('rm-two-row', twoRow);
			wrapper.classList.toggle('rm-filter-off', twoRow && hideFilter);   // 筛选框隐藏 → 地址框 basis 收回 100%（防第 2 行按钮误搭第 1 行）
		}
		if (filterWrapper) filterWrapper.style.display = hideFilter ? 'none' : '';
		if (filesOnTopBtn) filesOnTopBtn.style.display = hideFilesOnTop ? 'none' : '';
		if (sortByGroup) sortByGroup.style.display = hideSort ? 'none' : '';
		if (szModeGroup) szModeGroup.style.display = hideSz ? 'none' : '';
		if (openBtn) openBtn.style.display = hideOpen ? 'none' : '';
		// ④ 换行态行尾收口线：.rm-tail 挂第 2 行最右可见件（filter/ft 为静态样式，无需类）
		if (sortByGroup) sortByGroup.classList.toggle('rm-tail', twoRow && hideFilesOnTop && !hideSort);
		if (openBtn) openBtn.classList.toggle('rm-tail', twoRow && !hideOpen && hideSort);
		}
	}

	// Recent section: hide when height too small
	setTimeout(calculateAndAdjustScroll, 50);
}

var _baseRecentHeight = 0;
function calculateAndAdjustScroll() {
	var recentSection = document.querySelector('.recent-section');
	var kyContent = document.getElementById('kyContent');
	var addressBar = document.querySelector('.address-bar');
	if (!recentSection || !addressBar || !kyContent) return;

	var footerHeight = 60;
	var editorHeight = window.innerHeight - footerHeight;

	if (!_baseRecentHeight && recentSection.style.display !== 'none') {
		_baseRecentHeight = recentSection.offsetHeight || recentSection.scrollHeight || 0;
	}
	var addressHeight = addressBar.offsetHeight || 0;
	var needHeight = (_baseRecentHeight || recentSection.offsetHeight || 0) + addressHeight + 100;

	recentSection.style.display = (editorHeight < needHeight) ? 'none' : '';
}

// ResizeObserver — fire on container resize
(function() {
	var container = document.querySelector('.container');
	if (!container) return;
	if (typeof ResizeObserver !== 'undefined') {
		new ResizeObserver(function() { checkAndApplyResponsive(); }).observe(container);
	} else {
		window.addEventListener('resize', checkAndApplyResponsive);
	}
})();