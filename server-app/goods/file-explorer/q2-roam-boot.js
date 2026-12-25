// ============================================================================
// q2-roam-boot.js — boot() async init: persistence load, keyhook, tooltips, paste
// Split from q2-roam.js (2026-08-04). Load order: q2-roam.js -> q2-roam-ui.js -> q2-roam-boot.js
// ============================================================================
'use strict';

// ---- Boot ----
(async function boot() {
	// ★ 首次启动: 从旧 per-green-pack 迁移到 OS 级 roam.sq3
	await _roamMigrateIfNeeded();


	// ═══ roam paste handler (M8) ═══
	// Intercepts Ctrl+V in roam, copies files to current directory.
	// ★ preventDefault() 必须同步（首个 await 之前），否则浏览器默认粘贴先发生。
	// ★ 读取四路递进（禁静默）：① 壳层 readFiles（CF_HDROP 全量，含文件夹）→
	//   ② DOM File.path（Electron 自带完整路径 → 原生复制引擎，流式不吃内存）→
	//   ③ DOM FileReader（无 path 的极端场景）→ ④ 剪贴板文本里的路径行。
	//   四路全空 → 写 events.log + 明确告知用户。
	//   ★ 为何不能只走 ①：python/PS 两路都吃机器环境（缺解释器/PS 被策略限），
	//   旧实现在 ① 空 + 无 DOM 文件项时直接 return——用户看到的只是「什么都没发生」。
	var _pasteHandlerAttached = false;
	function _attachRoamPaste() {
		if (_pasteHandlerAttached) return;
		var target = document.body;
		if (!target) return;
		_pasteHandlerAttached = true;

		target.addEventListener('paste', function(e) {
			if (!currentPath) return;

			var domFiles = _collectEventFiles(e.clipboardData);

			// ★ 正在编辑框内且剪贴板没有文件项：让文本粘贴正常走，不做拦截
			var el = document.activeElement;
			var tag = el && el.tagName ? el.tagName.toUpperCase() : '';
			var editing = el && (el.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA');
			if (editing && domFiles.length === 0) return;

			// ★ Sync block: prevent default immediately, then spawn async work
			e.preventDefault();
			e.stopPropagation();

			_pasteFromClipboard(domFiles);
		}, true);
	}

	// DOM 侧文件清单——必须在 paste 事件同步段取（FileList 离开事件即失效）
	function _collectEventFiles(evtClip) {
		var out = [];
		if (!evtClip) return out;
		if (evtClip.items) {
			for (var i = 0; i < evtClip.items.length; i++) {
				if (evtClip.items[i].kind === 'file') {
					var f = evtClip.items[i].getAsFile();
					if (f) out.push(f);
				}
			}
		}
		if (out.length === 0 && evtClip.files) {
			for (var j = 0; j < evtClip.files.length; j++) { if (evtClip.files[j]) out.push(evtClip.files[j]); }
		}
		return out;
	}

	// 粘贴链路诊断（唯一出口 = 壳层 crash-net events.log，随 Data 目录可回收）
	function _pasteDiag(state, detail) {
		try { console.warn('[roam] paste ' + state, detail); } catch (e) { }
		try {
			if (window.parent && window.parent.qqqideBridge && window.parent.qqqideBridge.log) {
				window.parent.qqqideBridge.log({ q: 'roam-paste', state: state, detail: detail });
			}
		} catch (e) { }
	}

	async function _pasteFromClipboard(domFiles) {
		// ★ 快判：DOM 无文件项且壳层探针说「没有文件」→ 纯文本粘贴，零 spawn 开销（同旧行为）
		var probe = null;
		try { probe = await bridge.clipboard.probe(); } catch (err0) { probe = null; }
		var looksFile = !!(probe && probe.hasFile);
		// ★ 探针什么都没看见（无文件也无文本/图片/HTML）= 剪贴板是「说不清的格式」——
		//   旧壳层没认出 text/uri-list 就属这一类；仍给 readFiles 一次机会，
		//   宁可多花一次探测，不能让文件粘贴静默消失。
		var probeBlind = !!(probe && !looksFile && !probe.hasText && !probe.hasImage && !probe.hasHtml);
		if (domFiles.length === 0 && !looksFile && !probeBlind) {
			var tp0 = await _pathsFromClipboardText();
			if (tp0.length > 0) {
				_pasteDiag('text-path', { n: tp0.length });
				await _copyPathsToCurrentDir(tp0);
			}
			return;	// 纯文本 → 不拦不报（Roam 无编辑器语义）
		}

		// ① 壳层 CF_HDROP（全量权威，文件夹也能递归）
		var paths = null, readErr = '';
		try { paths = await bridge.clipboard.readFiles(domFiles.length || 0); } catch (err) { paths = null; readErr = String((err && err.message) || err); }
		if (paths && paths.length > 0) { await _copyPathsToCurrentDir(paths); return; }

		// ② DOM File.path → 原生复制引擎（流式、不吃内存）
		var domPaths = [];
		for (var i = 0; i < domFiles.length; i++) { var dp = domFiles[i] && domFiles[i].path; if (dp) domPaths.push(dp); }
		if (domFiles.length > 0 && domPaths.length === domFiles.length) {
			_pasteDiag('dom-path', { n: domPaths.length, readErr: readErr, lastRead: await _pasteLastRead() });
			await _copyPathsToCurrentDir(domPaths);
			return;
		}

		// ③ DOM FileReader（无 path 的极端场景）
		if (domFiles.length > 0) {
			_pasteDiag('dom-reader', { n: domFiles.length, readErr: readErr });
			await _copyFilesToCurrentDir(domFiles);
			return;
		}

		// ④ 剪贴板文本里的路径行（Roam 自己 Ctrl+C 也写一份文本路径）
		var textPaths = await _pathsFromClipboardText();
		if (textPaths.length > 0) {
			_pasteDiag('text-path', { n: textPaths.length, readErr: readErr, lastRead: await _pasteLastRead() });
			await _copyPathsToCurrentDir(textPaths);
			return;
		}

		// ⑤ 有文件却四路全空：留痕 + 让用户看到（禁静默）
		_pasteDiag('empty', {
			dom: domFiles.length,
			readErr: readErr,
			fmts: (probe && probe._rawFormats) || null,
			hasFile: looksFile,
			lastRead: await _pasteLastRead()
		});
		try {
			if (window.parent && window.parent.qqqideQoast) {
				window.parent.qqqideQoast.show(_kk('goods.roam.pasteReadFail', '粘贴失败：读不到剪贴板里的文件（已记录日志）'), { duration: 6000, type: 'error' });
			}
		} catch (e) { }
	}

	// 壳层「最近一次读文件剪贴板」的链路报告（失败时取证；旧壳层无此 IPC → null）
	async function _pasteLastRead() {
		try { if (bridge.clipboard.lastRead) return await bridge.clipboard.lastRead(); } catch (e) { }
		return null;
	}

	// 剪贴板纯文本里「一行一个真实路径」→ 路径清单（最多 200 行，逐条验存）
	async function _pathsFromClipboardText() {
		var txt = '';
		try { txt = String((await bridge.clipboard.readText()) || ''); } catch (e) { return []; }
		if (!txt) return [];
		var lines = txt.split(/\r?\n/).slice(0, 200);
		var out = [];
		for (var i = 0; i < lines.length; i++) {
			var p = lines[i].trim().replace(/^"+|"+$/g, '');
			if (!p) continue;
			// 三形态：盘符 E:/ · POSIX /Users · UNC \\\\srv（少了 POSIX 这一支，mac/linux 上 Roam 自己复制的路径行全部不认）
			if (!/^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(p)) continue;
			try { if (await bridge.fs.exists(p)) out.push(p); } catch (e) { }   // silent-ok: 逐行验存探不清即跳过（四路递进自有兜底）
		}
		return out;
	}

	// ★ 2026-08-24: q3 getUniquePath 语义——目标已存在（含同目录粘贴 src===dest）→ 追加 "_n" 改名（2026-09-26 注释校正：实现即 _n，注释文字曾遗留旧式）。
	//   防覆盖同名文件 + 防同目录粘贴 createReadStream+createWriteStream 同一路径截断源文件。
	async function _uniqueDestPath(dest) {
		try {
			var exists = await bridge.fs.exists(dest);
			if (!exists) return dest;
		} catch (e) { return dest; }
		var sep = sepOf(dest);
		var slash = dest.lastIndexOf(sep);
		var dir = slash >= 0 ? dest.slice(0, slash) : '';
		var name = slash >= 0 ? dest.slice(slash + 1) : dest;
		var dot = name.lastIndexOf('.');
		// .gitignore 等隐藏文件: extname 返回全名 → 特殊处理（q3 同款）
		var base, ext;
		if (dot > 0 && dot < name.length - 1) { base = name.slice(0, dot); ext = name.slice(dot); }
		else if (dot === 0) { base = name; ext = ''; }
		else { base = name; ext = ''; }
		for (var n = 1; n < 1000; n++) {
			var cand = (dir ? dir + sep : '') + base + '_' + n + ext;
			try {
				var ok = await bridge.fs.exists(cand);
				if (!ok) return cand;
			} catch (e) { return cand; }
		}
		return dest;
	}

	// ★ 字节格式化（B/KB/MB/GB，q3 formatBytesCompact 对齐）
	function _fmtBytes(b) {
		if (b >= 1073741824) return (b / 1073741824).toFixed(1) + 'GB';
		if (b >= 1048576) return (b / 1048576).toFixed(1) + 'MB';
		if (b >= 1024) return Math.round(b / 1024) + 'KB';
		return b + 'B';
	}

	async function _copyPathsToCurrentDir(paths) {
		var tip = document.getElementById('addressPasteTip');
		if (tip) { tip.textContent = 'Pasting ' + paths.length + ' files...'; tip.classList.add('show'); }

		// ★ 2026-08-24: ioast 任务坞（独立于 qoast 的任务卡）——
		//   统一 streamId → 主进程聚合 4 路并发进度（copied/total 全任务字节）；
		//   取消按钮 → cancelCopy → 主进程中止所有该 streamId 复制 + 清理半成品。
		var ioast = (window.parent && window.parent.qqqideIoast) || null;
		var streamId = 'roam-paste-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
		var cancelled = false;
		var startTs = Date.now();
		var elapsedTimer = null;
		var successCount = 0;
		var failCount = 0;
		var cancelCount = 0;
		var firstErr = null;   // 失败首个原因：必须随任务坞摘要可见（禁只落控制台）
		var firstDetail = null; // 目录复制「部分失败」载荷（已复制/失败/跳过/首个文件）
		var linkInfo = null;    // 目录复制里链接的处置（保留 N 个 / 按内容复制 M 个 / 首个 rel → target）
		var lastSubtitle = '';
		var lastProgress = null;

		// 失败摘要（唯一拼装处）：卡片必须回答「复制了多少 / 哪个文件 / 为什么」。
		// 旧摘要只写「0 项成功，1 项失败」——用户看不出其实已经复制了 5.9 万个文件，也看不到原因。
		function _pasteBase(p) {
			var s = String(p == null ? '' : p).replace(/[\\/]+$/, '');
			var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
			return i >= 0 ? s.slice(i + 1) : s;
		}
		// 链接处置后缀（唯一拼装处）：粘贴一棵树时，目录联接/符号链接要么被保留成链接、要么按内容复制，
		// 两种都必须让用户看见——否则「复制完了」与「里面有几个目录其实不是真副本」会被混为一谈。
		function _linkLabel(l) {
			if (!l) return '';
			return _pasteBase(l.rel) + ' → ' + _pasteBase(l.target);
		}
		function _pasteLinkSuffix() {
			var li = linkInfo;
			if (!li) return '';
			var s = '';
			if (li.links > 0) s += _kk('goods.roam.copyLinksKept', ' · 保留 {0} 个链接：{1}', li.links, _linkLabel(li.sample && li.sample[0]));
			if (li.followed > 0) s += _kk('goods.roam.copyLinksFollowed', ' · {0} 个链接已按内容复制', li.followed);
			return s;
		}
		function _pasteFailSummary() {
			var cd = firstDetail;
			if (cd) {
				var s = _kk('goods.roam.copyPartial', '未完整复制：已复制 {0} 个，{1} 个失败', cd.copied, cd.failed);
				if (cd.skipped > 0) s += _kk('goods.roam.copySkipped', '，跳过 {0} 项', cd.skipped);
				if (cd.first) s += _kk('goods.roam.copyFirst', ' · 首个：{0}', _pasteBase(cd.first));
				var why = qqqRoamFail.copyReasonOf ? qqqRoamFail.copyReasonOf(cd.code) : '';
				if (why) s += '（' + why + '）';
				s += _pasteLinkSuffix();
				return s;
			}
			return _kk('goods.roam.itemsResult', '{0} 项成功，{1} 项失败', successCount, failCount)
				+ (firstErr ? ' · ' + qqqRoamFail.humanOf(firstErr.code) : '');
		}

		function _ioastPush(extra) {
			if (!ioast) return;
			var opts = {
				title: _kk('goods.roam.pasteTitle', '粘贴 {0} 项', paths.length),
				count: { done: successCount + failCount + cancelCount, total: paths.length },
				elapsed: (Date.now() - startTs) / 1000
			};
			if (lastSubtitle) opts.subtitle = lastSubtitle;
			if (typeof lastProgress === 'number') opts.progress = lastProgress;
			if (extra) { for (var k in extra) opts[k] = extra[k]; }
			ioast.task(streamId, opts);
		}
		function _ioastStart() {
			if (!ioast) return;
			ioast.task(streamId, {
				title: _kk('goods.roam.pasteTitle', '粘贴 {0} 项', paths.length),
				cancelable: true,
				onCancel: function() {
					cancelled = true;
					try { bridge.fs.cancelCopy(streamId); } catch(e) {}   // silent-ok: 取消信号尽力而为，主进程另有 copy-tx 回滚
					_ioastPush({ cancelable: false, subtitle: _kk('goods.roam.cancelling', '正在取消…') });
				}
			});
			elapsedTimer = setInterval(_ioastPush, 500);
		}
		function _ioastFinish() {
			if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
			if (!ioast) return;
			if (cancelCount > 0) {
				ioast.fail(streamId, { summary: _kk('goods.roam.canceledItems', '已取消 · {0} 项完成', successCount) + (failCount > 0 ? _kk('goods.roam.failSuffixItems', '，{0} 失败', failCount) : '') });
			} else if (failCount > 0) {
				ioast.fail(streamId, { summary: _pasteFailSummary() });
			} else {
				ioast.done(streamId, { summary: _kk('goods.roam.itemsCopied', '{0} 项已复制', successCount) + _pasteLinkSuffix() });
			}
		}

		_ioastStart();

		var sep = sepOf(currentPath);
		// ★ 2026-08-13: 并发复制（4 路）—— 多文件+文件夹混合一次粘贴不串行等待
		var CONC = 4, qi = 0;
		async function _pasteWorker() {
			while (true) {
				if (cancelled) return;
				var i = qi++;
				if (i >= paths.length) return;
				var src = paths[i];
				var name = src.replace(/\\/g, '/').split('/').pop();
				// ★ 2026-08-24: 唯一化/去重决策上移主进程 copyFile（单一真理）——
				//   不再预查 _uniqueDestPath：同内容已存在文件可零复制去重命中；
				//   不同内容自动 " (n)" 唯一化；返回值为最终落盘路径（去重/改名后仍正确）。
				var dest = currentPath + sep + name;
				try {
					// ★ 2026-08-24: 必须检查返回值——主进程 ENOENT 曾静默 return false，
					//   不检查即 "1 copied 假成功"（中文路径 GBK 乱码事故根因链）。
					// ★ 2026-08-24: 统一 streamId → 主进程聚合多路进度 + 支持取消。
					var ok = await bridge.fs.copyFile(src, dest, function(p) {
						if (!p) return;
						lastProgress = p.total > 0 ? Math.min(1, p.copied / p.total) : null;
						lastSubtitle = name + ' (' + _fmtBytes(p.copied) + '/' + _fmtBytes(p.total) + ')';
						if (tip) tip.textContent = 'Pasting ' + (successCount + failCount + cancelCount + 1) + '/' + paths.length + ': ' + lastSubtitle;
						_ioastPush();
					}, streamId);
					if (ok === false) throw new Error('copy returned false');
					// 去重命中/唯一化改名 → 最终路径可能与 dest 不同，用返回值刷新显示
					if (typeof ok === 'string' && ok !== dest) {
						var lname = ok.replace(/\\/g, '/').split('/').pop();
						if (lname) name = lname;
					}
					successCount++;
				} catch(err) {
					if (cancelled || (err && err.message && err.message.indexOf('cancelled') >= 0)) cancelCount++;
					else {
						failCount++;
						var _f = qqqRoamFail.normalize(err, { method: 'fs.copyFile', target: src });
						if (!firstErr) firstErr = _f;
						// 目录复制部分失败：壳层把「已复制/失败/跳过/首个文件」编进 message → 解析后上卡
						if (!firstDetail && qqqRoamFail.copyDetailOf) {
							var _cd = qqqRoamFail.copyDetailOf(_f);
							if (_cd) firstDetail = _cd;
						}
						qqqRoamFail.record(_f);
					}
				}
				lastSubtitle = name;
				lastProgress = null;
				if (tip) tip.textContent = 'Pasting ' + (successCount + failCount + cancelCount) + '/' + paths.length + ': ' + name;
				_ioastPush();
			}
		}
		await Promise.all(Array.from({ length: Math.min(CONC, paths.length || 1) }, function() { return _pasteWorker(); }));

		// ★ 链接处置上屏：目录联接/符号链接被保留成链接还是按内容复制，必须让用户看见（禁静默）。
		//   必须在 copyTxEnd 之前取——那是壳层收尾销毁点。
		try {
			if (bridge.fs && bridge.fs.copyLinks) {
				var _li = await bridge.fs.copyLinks(streamId);
				if (_li && (_li.links > 0 || _li.followed > 0)) linkInfo = _li;
			}
		} catch (e) { /* silent-ok: 取不到链接统计不影响复制本身（卡片少一行而已） */ }

		// ★ 2026-08-24: 事务终结——主进程 copy-tx 记录（半成品已由引擎清理；
		//   若进程此刻崩溃，pending 记录由下次启动 _txRecover 兜底精确清理）
		try { if (bridge.fs && bridge.fs.copyTxEnd) bridge.fs.copyTxEnd(streamId); } catch(e) {}   // silent-ok: 事务终结失败 → 主进程 _txRecover 下次启动兑底

		loadFileList(currentPath);
		_ioastFinish();

		if (tip) {
			tip.textContent = successCount + ' copied' + (failCount > 0 ? ', ' + failCount + ' failed' : '') + (cancelCount > 0 ? ', ' + cancelCount + ' cancelled' : '');
			setTimeout(function() { tip.classList.remove('show'); }, 3000);
		}

		if (successCount > 0) { _vigBump('roam', { fc: successCount }); }   // VIG：粘贴文件计入文件操作（老 recordRoamFileOp 语义）
		_playSfx('copy');
	}

	async function _copyFilesToCurrentDir(files) {
		var tip = document.getElementById('addressPasteTip');
		if (tip) { tip.textContent = 'Pasting ' + files.length + ' files...'; tip.classList.add('show'); }

		// ★ 2026-08-24: ioast 任务坞（DOM File 路径：无字节进度 → 文件级计数 + 取消）
		var ioast = (window.parent && window.parent.qqqideIoast) || null;
		var ioastId = 'roam-paste-dom-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
		var cancelled = false;

		if (ioast) {
			ioast.task(ioastId, {
				title: _kk('goods.roam.pasteTitleFiles', '粘贴 {0} 个文件', files.length),
				count: { done: 0, total: files.length },
				cancelable: true,
				onCancel: function() { cancelled = true; }
			});
		}

		var sep = sepOf(currentPath);
		var successCount = 0;
		var failCount = 0;
		var firstErr = null;

		for (var i = 0; i < files.length; i++) {
			if (cancelled) break;
			var f = files[i];
			var dest = await _uniqueDestPath(currentPath + sep + (f.name || ('paste_' + i)));
			try {
				// For DOM File objects, read as ArrayBuffer and write via bridge
				var ab = await new Promise(function(resolve, reject) {
					var reader = new FileReader();
					reader.onload = function() { resolve(reader.result); };
					reader.onerror = reject;
					reader.readAsArrayBuffer(f);
				});
				var bytes = new Uint8Array(ab);
				var bin = '';
				for (var j = 0; j < bytes.length; j += 0x8000) {
					bin += String.fromCharCode.apply(null, bytes.subarray(j, j + 0x8000));
				}
				var b64 = btoa(bin);
				// ★ 2026-08-08 F106: 二进制必须走 writeBase64（主进程 base64 解码）。
				//   禁止降级到 fs.write —— base64 字符串会被当 UTF-8 文本写入 → 文件损坏。
				if (!bridge.fs.writeBase64) {
					console.error('[roam] paste: bridge.fs.writeBase64 missing — binary write would corrupt file, skipping', f.name);
					failCount++;
					continue;
				}
				await bridge.fs.writeBase64(dest, b64);
				successCount++;
				if (tip) tip.textContent = 'Pasting ' + (i + 1) + '/' + files.length + ': ' + f.name;
			} catch(err) {
				failCount++;
				var _f2 = qqqRoamFail.normalize(err, { method: 'fs.writeBase64', target: dest });
				if (!firstErr) firstErr = _f2;
				qqqRoamFail.record(_f2);
			}
			if (ioast) {
				ioast.task(ioastId, { count: { done: successCount + failCount, total: files.length }, subtitle: f.name || '' });
			}
		}

		loadFileList(currentPath);

		if (ioast) {
			if (cancelled) ioast.fail(ioastId, { summary: _kk('goods.roam.canceledFiles', '已取消 · {0} 个完成', successCount) });
			else if (failCount > 0) ioast.fail(ioastId, { summary: _kk('goods.roam.filesResult', '{0} 个成功，{1} 个失败', successCount, failCount) + (firstErr ? ' · ' + qqqRoamFail.humanOf(firstErr.code) : '') });
			else ioast.done(ioastId, { summary: _kk('goods.roam.filesCopied', '{0} 个已复制', successCount) });
		}

		if (tip) {
			tip.textContent = successCount + ' copied' + (failCount > 0 ? ', ' + failCount + ' failed' : '');
			setTimeout(function() { tip.classList.remove('show'); }, 3000);
		}

		if (successCount > 0) { _vigBump('roam', { fc: successCount }); }   // VIG：DOM 文件粘贴计入文件操作
		_playSfx('copy');
	}

	// ★ 读取持久化数据（OS 级 roam.sq3, 跨窗口唯一真理）：一次 _roamAll 取全量
	//   （旧实现 8 次串行 get = 8 次 IPC，且壳层每次 get 都重查一遍库文件签名）；取不到才回落到逐键
	var _all = (await _roamAll()) || {};
	var _kv = function(k) { return (k in _all) ? _all[k] : _roamGet(k); };
	var f = await _kv('roam.fineScm'); if (f && typeof f === 'object') _fineScm = f;
	var q = await _kv('roam.qqiq'); if (Array.isArray(q)) _qqiq = q;
	var p = await _kv('roam.pinnedDirs'); if (Array.isArray(p)) _pinnedDirs = p;
	var h = await _kv('roam.cmdHistory'); if (h && typeof h === 'object') _cmdHistory = _cmdHistoryNorm(h);
	// ★ 筛选词跨会话记忆（roam.fileFilterText）：先回填文本，loadFileList 自己会重放筛选；
	//   恢复后列表只显匹配项 → 必须留可见痕迹（金底活动态 + 一次上屏提示），否则误判成文件丢失。
	var _ffText = await _kv('roam.fileFilterText');
	var _ffRestored = (typeof _ffText === 'string') ? qqqRoamRestoreFilter(_ffText) : false;
	var prefs = await _kv('roam.prefs');
	if (prefs && typeof prefs === 'object') {
		if (typeof prefs.lineSpacing === 'number') _lineSpacing = Math.round(prefs.lineSpacing * 0.85 * 2) / 2;   // ★ 旧 0.85 坐标系存量迁移（0.5 网格；默认 -2 → -1.5，2026-10-03 zoom 根治 v2）
	}
	_applyLineSpacing();
	// ★ 设置中心接线（2026-09-29 · 老 q3 语义）：sz 显示 / 排序 / 自动感知 = qqq-prefs 消费方——
	//   全局默认即刻生效；订阅变更（设置修改 / 云拉取 / 恢复默认 / 激活）→ 实时重算重渲染。
	_applyCenterPrefs();
	try {
		if (parent && parent.qqqPrefs && parent.qqqPrefs.onChange) {
			parent.qqqPrefs.onChange(function (key) {
				if (key === null || key === 'szDisplayMode' || key === 'sortBy' || key === 'autoWatchChanges') { _applyCenterPrefs(); }
			});
		}
	} catch (e) { }
	try {
		var sw = _swNorm(await _kv('roam.sidebarWidth'));
		if (typeof sw === 'number' && sw > 42 && sw < 425) { sidebarW = sw; applySidebarWidth(); }
	} catch(e) {}

	var bootInfo = {};
	try { bootInfo = parent.qqqBootInfo || {}; } catch(e) {}
	if (!bootInfo.cwd) {
		try { bootInfo = await rpc('boot.getInfo'); } catch(e) {}
	}
	// Determine start directory
	var root = bootInfo.cwd || bootInfo.workingDir || '.';
	var lastDir = await _kv('roam.lastVisitedDir');
	if (lastDir && typeof lastDir === 'string') {
		try { await bridge.fs.list(lastDir); root = lastDir; } catch(e) {}   // silent-ok: 上次目录不可达 → 回落 cwd（合法降级）
	}

	await loadDrives();
	renderQqiqSection();
	initQqPanes();
	renderPinnedDirs();
	initQqFilter();
	// ★ 意图台账对账（不可逆操作的重启自愈）：上次删除/重命名若未落地 → 如实告知
	//   （磁盘 = 唯一真相：目标还在 = 未生效；已消失 = 已生效；探不清 = 未知；30s 内的新台账不插手）
	if (window.qqqRoamFail) {
		try {
			var _rec = await qqqRoamFail.ledger.reconcile(function (p) { return _roamProbePath(p); });
			qqqRoamFail.reportLedger(_rec);
		} catch (e) {
			qqqRoamFail.record(qqqRoamFail.normalize(e, { method: 'ledger.reconcile' }));
		}
	}
	navigateTo(root);
	updateSCMButtons();
	if (_ffRestored) _roamQoast(_kk('goods.roam.filterRestored', '正在筛选「{0}」· 按 Esc 清空', String(_ffText).trim()), 'info');

	// ---- Initial responsive check ----
	checkAndApplyResponsive();

	// ---- KeyHook iframe adapter (unified roam shortcut routing) ----
	// ★ 修复：必须在 iframe 内部监听 keydown，而非父窗口 document。
	//   父窗口的 document.activeElement 是 <iframe>，永远不识别 iframe 内的 input。
	//   结果：Ctrl+V 等编辑操作被 swallow 吃掉，roam 一切编辑框无法粘贴。
	//   现在直接在 iframe 的 document 上捕获，editing 判断基于真实的 activeElement。
	(function() {
		var scope = 'iframe:roam';
		document.addEventListener('keydown', function(e) {
			// ★ 悬浮预览层打开期间（主窗口广播 qqqide-overlay-state）：Roam 一切快捷键整体让路——
			//   例外：q/w 反向转发给预览层翻页（与层内键帽同源）；纯 Ctrl+C 反向转发（图片模式 = mem）；其余 Ctrl/Meta 标准剪贴板组合不吞。
			if (window.__qqqOvOpen) {
				var _ovk = (e.key || '').toLowerCase();
				if ((_ovk === 'q' || _ovk === 'w') && !e.ctrlKey && !e.metaKey && !e.altKey) {
					try { parent.postMessage({ type: 'qqqide-overlay-nav', dir: _ovk === 'q' ? -1 : 1 }, '*'); } catch (_) { }
				}
				// 层打开期间（被层遮住）：Ctrl+C 反向转发——图片模式 = mem（层内按 q/w 可翻页的同一态）
				if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (_ovk === 'c' || e.code === 'KeyC')) {
					e.preventDefault();
					try { parent.postMessage({ type: 'qqqide-overlay-copy' }, '*'); } catch (_) { }
				}
				if (!e.ctrlKey && !e.metaKey) { e.preventDefault(); }
				return;
			}
			// 构建加速器字符串（与 key-hook.js canonAccel 一致）
			var parts = [];
			if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
			if (e.shiftKey) parts.push('Shift');
			if (e.altKey) parts.push('Alt');
			var key = e.key;
			if (!key) return;
			if (key.length === 1) { key = key.toUpperCase(); }
			else if (key === ' ') { key = 'Space'; }
			if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') return;
			parts.push(key);
			var accel = parts.join('+');

			// ★ 播放器键盘独占配套（2026-10-01）：X 由 Roam 本地呈递机器独占（自带路径/文件名）——
			//   禁转发父窗口（防双开 kmd + 父机器残臂）；F2/Tab 照常转发
			if (accel === 'X') { return; }

			// 转发给父窗口 key-hook dispatching（处理 Q/W/Space/1/2 等快捷键）
			try { parent.postMessage({ type: 'qqq-key', accel: accel, scope: scope }, '*'); } catch(_) {}

		// ★ 仅当不在编辑框内时吞掉事件，防止快捷键触发默认行为
		//   但是：Ctrl/Meta 组合键绝不吞——它们是标准剪贴板操作（Ctrl+C/V/X/A/Z 等）
		var el = document.activeElement;
		var tag = el && el.tagName ? el.tagName.toUpperCase() : '';
		var editing = el && (el.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA');
		var isModKey = e.ctrlKey || e.metaKey;
		// ★ 仅 preventDefault 防浏览器默认行为（Space 滚屏/Backspace 回退），
		//   绝不 stopPropagation——roam 内部键盘处理器在 bubble 阶段，必须收到事件
		if (!editing && !isModKey) { e.preventDefault(); }
		}, true);
	})();

	// ---- Listen for parent → iframe cmd dispatch ----
	window.addEventListener('message', function(e) {
		// ★ 悬浮预览层状态（主窗口广播）：层打开期间 Roam 键盘整体让路（详上方 KeyHook 段）
		if (e.data && e.data.type === 'qqqide-overlay-state') { window.__qqqOvOpen = !!e.data.open; return; }
		if (!e.data || e.data.type !== 'qqq-roam-cmd') return;
		var cmd = e.data.cmd;
		// Best-effort: dispatch as window event so feature handlers below can react.
		// path 透传（roam.revealFile 定位用）
		document.dispatchEvent(new CustomEvent('qqq-roam-cmd', { detail: { cmd: cmd, path: e.data.path, reqId: e.data.reqId || '', seq: (typeof e.data.seq === 'number' ? e.data.seq : 0) } }));
	});

	// ★ zoom 单位换算（2026-08-09）：html { zoom:0.85 } 下 innerWidth/clientX 报物理 px，而 fixed 定位/maxWidth/offsetWidth 用 CSS px（F113 实测 Electron22: zoom 生效但 clientX=物理注入值、innerWidth 不变）→ 物理/CSS 必须统一，否则右边界保护失效 + maxWidth 退避错 17.6%
	//   2026-10-03「zoom 根治」：html zoom 已还原 1 → 本函数恒等返回原值（逻辑保留作多域统一）
	function _ttZoom() {
		var z = 1;
		try { var cz = getComputedStyle(document.documentElement).zoom; if (cz && cz !== '' && cz !== '1') z = parseFloat(cz) || 1; } catch (e) {}
		return z;
	}

	// ---- 全局自定义 tooltip（从 q3 百分百移植）----
	(function bootGlobalTooltip() {
		var gt = document.getElementById('globalTooltip');
		if (!gt) return;
		var _currentTarget = null;

		// mouseenter → 显示 tooltip（data-tooltip）
				document.addEventListener('mouseenter', function(e) {
			var t = e.target;
			if (!t || !t.closest) return;
			var target = t.closest('[data-tooltip]');
			if (!target) return;   // ★ q3 语义：未命中不隐藏（mouseleave 负责隐藏），防按钮间隙移动闪烁
			_currentTarget = target;
			// ★ 文案实时翻译：有 data-i18n-tooltip 时 hover 现算（语言切换立即生效）；data-tooltip 恒为原文回退
			var _tiKey = target.getAttribute('data-i18n-tooltip');
			var text = _tiKey ? _kk(_tiKey, target.getAttribute('data-tooltip')) : target.getAttribute('data-tooltip');
			if (!text) { gt.style.display = 'none'; return; }

			var pageW = window.innerWidth / _ttZoom();   // ★ CSS px（zoom 下 innerWidth 报物理值）
			gt.style.whiteSpace = 'pre-wrap';
			gt.style.maxWidth = (pageW - 20) + 'px';

			if (target.getAttribute('data-use-html') === 'true') {
				gt.innerHTML = text;
			} else {
				gt.textContent = text;
			}
			gt.style.display = 'block';
		}, true);

		// mousemove → 定位 + 边缘回避
		document.addEventListener('mousemove', function(e) {
			if (gt.style.display !== 'block' || !_currentTarget) return;

			var pageW = window.innerWidth / _ttZoom();   // ★ CSS px 统一（边界保护/maxWidth 与 fixed 定位同单位）
			var vh = window.innerHeight / _ttZoom();
			var padL = 10, padR = 0;
			gt.style.whiteSpace = 'pre-wrap';
			gt.style.maxWidth = (pageW - padL - padR) + 'px';

			// ★ 判断是左侧按钮（scm S/C/M）还是右侧按钮
			var isLeftBtn = _currentTarget.classList.contains('scm-btn') && _currentTarget.closest('#szModeGroup');
			var isOpenBtn = _currentTarget.classList.contains('open-btn');
			var isRightBtn = _currentTarget.classList.contains('save-button') || _currentTarget.classList.contains('cancel-button')
				|| (_currentTarget.classList.contains('scm-btn') && _currentTarget.closest('#sortByGroup'));

// 垂直定位：save/cancel 向上偏移
		var gp = _zoomFix(e.clientX, e.clientY); var gx = gp.left, gy = gp.top;
		if (_currentTarget.classList.contains('save-button') || _currentTarget.classList.contains('cancel-button')) {
			gt.style.top = (gy - 44) + 'px';
		} else {
			gt.style.top = (gy + 22) + 'px';
		}

		var tw = gt.offsetWidth;
		var leftPos;
		if (isLeftBtn || isOpenBtn) {
			leftPos = gx - 11;
		} else if (isRightBtn) {
			leftPos = gx - tw + 11;
		} else {
			// ★ qq item / recent item / 通用元素：居中，然后做边界保护
			leftPos = gx - tw / 2;
		}

			// 边界保护
			if (leftPos + tw > pageW - padR) leftPos = pageW - tw - padR;
			if (leftPos < padL) leftPos = padL;

			gt.style.left = leftPos + 'px';
		}, true);

		// mouseleave → 隐藏
		document.addEventListener('mouseleave', function(e) {
			var t = e.target;
			if (!t || !t.closest) return;
			var target = t.closest('[data-tooltip]');
			if (target) {
				_currentTarget = null;
				gt.style.display = 'none';
			}
		}, true);
	})();

	// ---- path-tooltip（白底黑字，文件夹/盘符/最近项超长截断时使用）----
	var _ptEl = null, _ptVisible = false, _lastPathTooltipTs = 0;
	function _ensurePathTooltip() {
		if (_ptEl) return;
		_ptEl = document.getElementById('pathTooltip');
		if (!_ptEl) { _ptEl = document.createElement('div'); _ptEl.className = 'path-tooltip'; _ptEl.style.display = 'none'; document.body.appendChild(_ptEl); }
	}
	function hidePathTooltip() { if (_ptEl) _ptEl.style.display = 'none'; _ptVisible = false; }
	function _isEllipsis(el) { return el && el.scrollWidth > el.clientWidth + 1; } // 2026-08-05 去慢路径(Range+getComputedStyle强制layout)
	function showPathTooltip(text, cx, cy) {
		if (!text) { hidePathTooltip(); return; }
		var tp = _zoomFix(cx, cy); cx = tp.left; cy = tp.top;
		_ensurePathTooltip();
		_ptEl.textContent = text;
		var margin = 8, vw = window.innerWidth / _ttZoom(), vh = window.innerHeight / _ttZoom();   // ★ CSS px 统一（同 globalTooltip）
		_ptEl.style.whiteSpace = 'nowrap'; _ptEl.style.maxWidth = 'none'; _ptEl.style.display = 'block'; _ptVisible = true;
		var nw = _ptEl.scrollWidth, maxW = vw - 20;
		if (nw > maxW) {
			_ptEl.style.whiteSpace = 'pre-wrap'; _ptEl.style.wordBreak = 'break-all'; _ptEl.style.maxWidth = maxW + 'px';
			var l = Math.max(4, Math.min(cx - maxW / 2, vw - maxW - 4));
			_ptEl.style.left = l + 'px';
		} else {
			var okL = (cx + margin + nw) <= vw - 4, okR = (cx - margin - nw) >= 4;
			_ptEl.style.whiteSpace = 'nowrap'; _ptEl.style.maxWidth = 'none'; _ptEl.style.wordBreak = '';
			_ptEl.style.left = (okL ? cx + margin : okR ? cx - margin - nw : Math.max(4, (vw - nw) / 2)) + 'px';
		}
		_ptEl.style.top = (cy + margin) + 'px';
		var rect = _ptEl.getBoundingClientRect();
		if (rect.bottom > vh - 4) _ptEl.style.top = Math.max(4, vh - rect.height - 4) + 'px';
	}
	function handlePathTooltipHover(e) {
		var _now = Date.now(); if (_now - _lastPathTooltipTs < 50) return; _lastPathTooltipTs = _now; // 50ms throttle
		var t = e.target; if (!t || !t.closest) return;
		// 盘符按钮
		var ni = t.closest('.nav-item');
		if (ni) { _isEllipsis(ni) ? showPathTooltip(ni.textContent.trim(), e.clientX, e.clientY) : hidePathTooltip(); return; }
		// qq 文件夹
		var qi = t.closest('.qq-item');
		if (qi) {
			if (qi.classList.contains('qq-file')) { hidePathTooltip(); return; }
			var qtx = qi.querySelector('.qq-text');
			var tip = qi.getAttribute('data-fullpath') || (qtx ? qtx.textContent : qi.textContent || '').trim();
			_isEllipsis(qtx || qi) ? showPathTooltip(tip, e.clientX, e.clientY) : hidePathTooltip();
			return;
		}
		// 最近项
		var ri = t.closest('.recent-item');
		if (ri) {
			var rsp = ri.querySelector('span:not(.delete-button):not(.pin-move-btn)');
			_isEllipsis(rsp || ri) ? showPathTooltip(rsp ? rsp.textContent.trim() : ri.textContent.trim(), e.clientX, e.clientY) : hidePathTooltip();
			return;
		}
		// ★ 主资源列表区（q3 Area 4 补漏 2026-08-16）：文件/文件夹名被省略号截断 → 显示完整路径
		var fi = t.closest('.file-item');
		if (fi) {
			var nameArea = fi.querySelector('.folder-name-area, .file-name-area');
			if (nameArea && _isEllipsis(nameArea)) {
				showPathTooltip(fi.getAttribute('data-path') || fi.getAttribute('data-name') || '', e.clientX, e.clientY);
			} else if (_ptVisible) { hidePathTooltip(); }
			return;
		}
		hidePathTooltip();
	}
	var _sideEl = document.querySelector('.sidebar');
	if (_sideEl) { _sideEl.addEventListener('mousemove', handlePathTooltipHover); _sideEl.addEventListener('mouseleave', hidePathTooltip); }
	var _kyEl = document.getElementById('kyContent');
	if (_kyEl) { _kyEl.addEventListener('mousemove', handlePathTooltipHover); _kyEl.addEventListener('mouseleave', hidePathTooltip); }


	// Attach paste handler on load
	_attachRoamPaste();

	// ★ 拖放复制入口暴露（2026-08-24）: q2-roam.js document 级 drop 使用。
	//   旧实现 fl 级 drop 直接引用本 IIFE 内函数 → ReferenceError，拖放复制从未生效。
	window.qqqRoamCopyPaths = _copyPathsToCurrentDir;
	window.qqqRoamCopyFiles = _copyFilesToCurrentDir;

})();
