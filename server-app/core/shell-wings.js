// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell-wings.js — 红色灯泡：左右翼开关 + 窗口伸缩（从 shell.js 拆分）
// 依赖: window.qqqideBridge, window.qqqidePanel, window.qqqideViewport
// 常量: _shAiW = 389 (AI 面板宽度，shell.js 也引用)
// ============================================================================

var _shAiW = 389;  // AI panel width, shared with shell.js (onWindowResize)

var _shellBulbState = { left: false, right: false };
var _shellWingLocked = false; // 不应期锁：toggle 进行中拒绝一切重复点击

function bootBulbs() {
  var bridge = window.qqqideBridge;
  var d1 = document.getElementById('qqq-bulb-1');
  var d2 = document.getElementById('qqq-bulb-2');
  if (!d1 || !d2) return;

  // ★ 灯泡持久化 → OS 级窗口记忆（2026-08-09 升层）:
  //   双写 global.sq3 wings_bulbs（主进程 wing:state IPC 同步）+ ws.sq3 windowWings（本文件直写）
  //   旧 only.sq3 wings.bulbs 仅作一次性迁移源（读到 → 写 OS → 删旧 key）
  //   原因: 翼开关是窗口偏好（与窗口尺寸同性质），存项目级换主文件夹即丢 → 关闭前翼开重启后翼关，
  //   窗口 bounds 仍含翼宽 → 中间区被拉伸（"窗口尺寸被改"）。
  function _wingsFolderFromUrl() {
    var m = window.location.search.match(/[?&]folder=([^&]+)/);
    if (m) {
      try { return decodeURIComponent(m[1]).replace(/\\/g, '/').replace(/\/$/, ''); }
      catch (_) { }
    }
    return null;
  }

  function _onlyDb() {
    var root = window._workspaceRoot || _wingsFolderFromUrl();
    if (!root || !window.qgs || typeof window.qgs.project !== 'function') return null;
    return window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' });
  }
  function _persistBulbs() {
    // OS 唯一真理（ws.sq3）; 旧 only.sq3 key 收敛删除
    try {
      if (bridge && bridge.wsState && bridge.wsState.set) {
        bridge.wsState.set('windowWings', { left: _shellBulbState.left, right: _shellBulbState.right }).catch(function () { });
      }
    } catch (_) { }
    var db = _onlyDb();
    if (db) db.del('wings.bulbs').catch(function () { });
  }
  function _applyRestoredState(left, right) {
    if (typeof left === 'boolean') _shellBulbState.left = left;
    if (typeof right === 'boolean') _shellBulbState.right = right;
    if (_shellBulbState.left) d1.classList.add('on'); else d1.classList.remove('on');
    if (_shellBulbState.right) d2.classList.add('on'); else d2.classList.remove('on');
    // ★ 懒加载（2026-09-24）: 恢复为开的翼按需建 iframe
    if (_shellBulbState.left) _ensureWingFrame('left');
    if (_shellBulbState.right) _ensureWingFrame('right');
    _applyWings();
    try { if (bridge && bridge.window && bridge.window.setWingState) bridge.window.setWingState(_shellBulbState.left, _shellBulbState.right); } catch (_) { }
  }
  // ① 主进程推送（ready-to-show + did-finish-load 双点，含 Ctrl+R 重载后重推）
  try {
    if (bridge && bridge.window && bridge.window.onWingRestore) {
      bridge.window.onWingRestore(function (w) { if (w) _applyRestoredState(w.left, w.right); });
    }
  } catch (_) { }
  // ② OS 级拉取兜底（独立于项目工作空间，无需等 _workspaceRoot）
  try {
    if (bridge && bridge.wsState && bridge.wsState.get) {
      bridge.wsState.get('windowWings').then(function (v) {
        if (v && typeof v === 'object') _applyRestoredState(v.left, v.right);
      }).catch(function () { });
    }
  } catch (_) { }
  // ③ 旧 only.sq3 一次性迁移（读到 → 写 OS → 删旧 key）
  function _restoreLegacyBulbs() {
    var db = _onlyDb();
    if (!db) return;
    db.get('wings.bulbs').then(function (v) {
      if (v && typeof v === 'object' && (typeof v.left === 'boolean' || typeof v.right === 'boolean')) {
        _applyRestoredState(v.left, v.right);
        try {
          if (bridge && bridge.wsState && bridge.wsState.set) {
            bridge.wsState.set('windowWings', { left: _shellBulbState.left, right: _shellBulbState.right })
              .then(function () { db.del('wings.bulbs').catch(function () { }); })
              .catch(function () { });
          }
        } catch (_) { }
      }
    }).catch(function () { });
  }
  // 启动时工作空间未就绪→监听它出现后恢复
  var _bulbsWatchTimer = null;
  var _bulbsRestored = false;
  (function _watchBulbsRoot() {
    if (_bulbsRestored) return;
    if (typeof window._workspaceRoot === 'string' && window._workspaceRoot) {
      _bulbsRestored = true;
      if (_bulbsWatchTimer) { clearInterval(_bulbsWatchTimer); _bulbsWatchTimer = null; }
      _restoreLegacyBulbs();
      return;
    }
    if (!_bulbsWatchTimer) _bulbsWatchTimer = setInterval(function () {
      if (typeof window._workspaceRoot === 'string' && window._workspaceRoot) {
        clearInterval(_bulbsWatchTimer);
        _bulbsWatchTimer = null;
        _bulbsRestored = true;
        _restoreLegacyBulbs();
      }
    }, 300);
  })();

  var _main = document.getElementById('qqq-main');
  var _wl = document.getElementById('qqq-wing-left');
  var _wr = document.getElementById('qqq-wing-right');

  // ★ 翼板 iframe 懒加载（2026-09-24）: 启动不再预建（两份 AI 面板 iframe 初始化与中
  //   面板恢复抢同一渲染主线程 → 拖慢就绪）；首次开翼 / 恢复为开时按需建（幂等），
  //   首开发生在遮罩下（「重绘中」），体验持平。
  function _ensureWingFrame(side) {
    if (side === 'left' && _wl && !_wl.querySelector('iframe') && window.qqqidePanel) {
      window.qqqidePanel.build(_wl, 0);
    }
    if (side === 'right' && _wr && !_wr.querySelector('iframe') && window.qqqidePanel) {
      window.qqqidePanel.build(_wr, 2);
    }
  }

  function _applyWings() {
    var leftOn = _shellBulbState.left;
    var rightOn = _shellBulbState.right;

    if (_main) {
      _main.style.left = leftOn ? _shAiW + 'px' : '0';
      _main.style.right = rightOn ? _shAiW + 'px' : '0';
    } else {
      console.warn('[wings] _main NOT FOUND!');
    }

    if (_wl) {
      _wl.style.width = leftOn ? _shAiW + 'px' : '0';
    } else {
      console.warn('[wings] LEFT WING ELEMENT MISSING!');
    }

    if (_wr) {
      _wr.style.width = rightOn ? _shAiW + 'px' : '0';
    } else {
      console.warn('[wings] RIGHT WING ELEMENT MISSING!');
    }

    // ★ 翼状态单向广播（唯一出口，2026-12-13）：_applyWings 是翼状态落地的唯一汇聚点
    //   （toggle / 启动恢复 / 主进程推送 全从这里过）——悬浮预览层据此把「指向已关翼板」的箭头压暗。
    try {
      document.dispatchEvent(new CustomEvent('qqq-wing-state', { detail: { left: leftOn, right: rightOn } }));
    } catch (_) { }
  }

  // ★ 魔术遮罩（方案 B）：toggle 期间覆盖全窗口，阻塞一切交互 + 视觉遮盖
  var _wingMask = null;
  function _showMask() {
    if (_wingMask) return;
    _wingMask = document.createElement('div');
    _wingMask.className = 'qqq-wing-mask';
    var txt = document.createElement('div');
    txt.className = 'qqq-wing-mask-text';
    // 优先走 i18n，无则用硬编码回退
    txt.textContent = (window._i && window._i('wings.redrawing', '重绘中')) || '重绘中';
    _wingMask.appendChild(txt);
    // 捕获取消一切事件（click/keydown/滚轮等）
    _wingMask.addEventListener('keydown', function (e) { e.preventDefault(); e.stopPropagation(); }, true);
    _wingMask.addEventListener('wheel', function (e) { e.preventDefault(); }, { passive: false, capture: true });
    _wingMask.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);
    document.body.appendChild(_wingMask);
  }
  function _hideMask() {
    if (!_wingMask) return;
    _wingMask.remove();
    _wingMask = null;
  }

  // ★ 原子帧 toggle：不应期锁 → 魔术遮罩 → await 窗口缩放 → rAF 批处理 CSS → 收遮罩 → 解锁
  async function _toggle(index) {
    if (_shellWingLocked) return; // 不应期内拒绝一切操作
    _shellWingLocked = true;
    // 安全网：1.5s 后强制解锁 + 收遮罩（极端情况兜底）
    var safetyTimer = setTimeout(function () { _shellWingLocked = false; _hideMask(); }, 1500);

    // ① 立刻弹出魔术遮罩，等一帧确保已上屏，再动任何 UI
    _showMask();
    await new Promise(function (resolve) { requestAnimationFrame(resolve); });

    if (index === 0) _shellBulbState.left = !_shellBulbState.left;
    else _shellBulbState.right = !_shellBulbState.right;

    // ★ 懒加载（2026-09-24）: 开翼时按需建 iframe（遮罩下进行，首开零突兀）
    if (index === 0 && _shellBulbState.left) _ensureWingFrame('left');
    if (index === 1 && _shellBulbState.right) _ensureWingFrame('right');

    // 关闭 AI 视口下拉（防止 fixed 定位漂移到 0,0）
    if (window.qqqideViewport && window.qqqideViewport.closeDropdown) {
      window.qqqideViewport.closeDropdown();
    }

    // 灯泡红点（遮罩已覆盖，用户未可见）
    var dot = index === 0 ? d1 : d2;
    dot.classList.toggle('on', index === 0 ? _shellBulbState.left : _shellBulbState.right);

    // ② 窗口先就位（主进程同步 setBounds）
    var deltaLeft = 0, deltaRight = 0;
    if (index === 0) deltaLeft = _shellBulbState.left ? _shAiW : -_shAiW;
    else deltaRight = _shellBulbState.right ? _shAiW : -_shAiW;
    try {
      if (bridge && bridge.window && bridge.window.adjustBounds) {
        await bridge.window.adjustBounds(deltaLeft, deltaRight);
      }
    } catch (e) { console.warn('[wings] adjustBounds error:', e); }

    // ★ 通知主进程更新最小窗口尺寸（防止拖拽缩小到中间面板阈值以下）
    try {
      if (bridge && bridge.window && bridge.window.setWingState) {
        bridge.window.setWingState(_shellBulbState.left, _shellBulbState.right);
      }
    } catch (e) { console.warn('[wings] setWingState error:', e); }

    // ③ 窗口已就位，下一帧统一批处理 CSS，再等一帧收遮罩
    requestAnimationFrame(function () {
      _applyWings();
      _persistBulbs();
      requestAnimationFrame(function () {
        clearTimeout(safetyTimer);
        _hideMask();
        _shellWingLocked = false;
      });
    });
  }

  // ═══ ★ 翼状态查询 / 掀翼唯一入口（2026-12-13）═══
  //   消费方 = 悬浮预览层顶部「喂面板」三点（左/右箭头）+ 楼层收藏跳转。
  //   开翼要走 _toggle（遮罩 + 窗口伸缩 + 不应期锁），外面任何地方都只准经这里点一次灯泡；
  //   禁在别处再写一份「点灯泡 + 定时补击」——两份补击会双开/互踩不应期锁。
  window.__qqqWingState = function (panelId) {
    if (panelId === 0) return !!_shellBulbState.left;
    if (panelId === 2) return !!_shellBulbState.right;
    return true;   // 中面板恒「开」（永不收拢）
  };
  window.__qqqWingEnsure = function (panelId) {
    if (panelId !== 0 && panelId !== 2) return;
    var dot = panelId === 0 ? d1 : d2;
    var tries = 0;
    (function _tryOpen() {
      if (window.__qqqWingState(panelId)) return;   // 已开 = 目标达成
      if (!dot) return;
      try { dot.click(); } catch (_) { }
      // 不应期锁（_shellWingLocked，一次 toggle 约 1~2 帧）可能吞掉首击 → 复核补击（自终止）
      if (++tries < 4) setTimeout(_tryOpen, 600);
    })();
  };

  d1.addEventListener('click', function () { _toggle(0); });
  d2.addEventListener('click', function () { _toggle(1); });

  // 初始恢复：仅设 CSS（不调窗口尺寸，防重启累加）
  if (_shellBulbState.left) d1.classList.add('on');
  if (_shellBulbState.right) d2.classList.add('on');
  _applyWings();
  // ★ 翼板 iframe 懒加载（2026-09-24）: 预初始化整体废除（见 _ensureWingFrame），
  //   启动期零 iframe 成本 → 中面板恢复不被抢主线程

  // ★ 启动时翼状态由主进程 restoreWindowBounds 统一推送（含最小尺寸），此处不 init ——
  //   避免默认 {false,false} 先于真实恢复写入 OS 记忆（覆盖已保存的翼开状态）
}
