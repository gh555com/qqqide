// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell.js — QQQ Shell v2 主引导（模块化拆分后保留核心编排逻辑）
// 拆出: shell-lang.js / shell-menu.js / shell-wings.js / shell-overlay.js
//       shell-statusbar.js / shell-rpc.js
// 加载顺序: 所有 shell-*.js 在 shell.js 之前，shell.js 最后
// ============================================================================

var _shBridge = window.qqqideBridge;
// ★ 2026-09-04：宽度常量唯一源 = window.__LAYOUT_CONST（qqqide-theme.js §1b 注入），此处兜底
var _shConst = window.__LAYOUT_CONST || {};
var _shMin = _shConst.PANEL_MIN || 123;
var _shSashW = _shConst.SASH_W || 6;
var _shAzoneMax = _shConst.A_ZONE_MAX || 480; // A 区产品上限（2026-09-04 定案 480）
// _shAiW = 389 定义在 shell-wings.js（先加载）

// ★ 全局链接兜底（2026-08-21 底层 bug）：主窗口任何 target=_blank 链接 → 外部浏览器，绝不产生裸窗口。
//   capture 阶段拦截（先于一切 bubble 处理），preventDefault 掐断默认导航，bridge.openExternal 外部打开。
//   覆盖：悬浮预览层（overlay 在主窗口 document）/ 菜单 / 设置等全部主窗口内容；
//   iframe（AI 面板/视口）由主进程 setWindowOpenHandler deny 兑底（hardenWebContents 提前注册）。
document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var a = t.closest('a[target="_blank"]');
    if (a && a.href) {
        e.preventDefault();
        e.stopPropagation();
        try {
            var b = window.qqqideBridge;
            // ★ 2026-09-03 修复：真实桥路径是 b.shell.openExternal（preload.ts L192），
            //   顶层 b.openExternal 从未暴露 → 旧代码掐断导航后静默死亡 → 主窗口一切
            //   target=_blank 链接点击零反应（first-run 弹窗「借由 Roam…」超链接实锤）。
            if (b && b.shell && b.shell.openExternal) b.shell.openExternal(a.href);
        } catch (_) { }
    }
}, true);

// ---- Layout state (persisted via StateStore, not localStorage) ----
var _shLayoutState = {
  aZoneW: 123,
  outputH: 200,
  outputVisible: false,
};

// ---- Layout persistence → only.sq3 (项目资产) ----
function _shFolderFromUrl() {
  var m = window.location.search.match(/[?&]folder=([^&]+)/);
  if (m) {
    try { return decodeURIComponent(m[1]).replace(/\\/g, '/').replace(/\/$/, ''); }
    catch (_) { }
  }
  return null;
}

function _shOnlyDb() {
  var root = window._workspaceRoot || _shFolderFromUrl();
  if (!root || !window.qgs || typeof window.qgs.project !== 'function') return null;
  return window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' });
}

async function loadState() {
  // ★ 真理源: only.sq3（项目资产）
  var db = _shOnlyDb();
  if (db) {
    try {
      var v = await db.get('layout');
      if (v && typeof v === 'object') {
        if (typeof v.aZoneW === 'number') _shLayoutState.aZoneW = v.aZoneW;
        if (typeof v.outputH === 'number') _shLayoutState.outputH = v.outputH;
        if (typeof v.outputVisible === 'boolean') _shLayoutState.outputVisible = v.outputVisible;
      }
    } catch (_) { }
  }
  // ★ 2026-09-04：启动恢复二次钳制——旧布局若存了超宽 A（老版本无上限时代）也不得越界
  _shLayoutState.aZoneW = _shClampAzoneW(Math.max(_shMin, _shLayoutState.aZoneW || 123));
  _shLayoutState.outputH = Math.max(_shMin, _shLayoutState.outputH || 200);
}

function persistState() {
  var db = _shOnlyDb();
  if (!db) return;
  try {
    db.set('layout', {
      aZoneW: _shLayoutState.aZoneW,
      outputH: _shLayoutState.outputH,
      outputVisible: _shLayoutState.outputVisible,
    }).catch(function () { });
  } catch (_) { }
}

// ★ F100 兜底直连：F2/Tab 非编辑态 → 激活 roam tab + 聚焦 iframe
// 不依赖 key-bindings.json / key-hook 配置链，独立注册 capture 监听（双保险）。
function bootRoamKeyFallback() {
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'F2' && e.key !== 'Tab' && e.key !== 'x') return;
    var el = document.activeElement;
    var tag = el && el.tagName ? el.tagName.toUpperCase() : '';
    var editing = el && (el.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT');
    var p = el;
    while (p) {
      if (p.classList && (p.classList.contains('monaco-editor') || p.classList.contains('inputarea'))) { editing = true; break; }
      p = p.parentElement;
    }
    if (editing) return; // 编辑态不抢键
    // ★ 2026-08-18 / 2026-09-27: x 键兜底直连——非编辑态交给 x 键呈递机器
    //   （短按 <600ms 抬起 → kmd；长按 ≥600ms → qmd；key-hook 配置链再坏也不静默）
    if (e.key === 'x') {
      if (e.repeat) { e.preventDefault(); e.stopPropagation(); return; } // 按住自动重复：忽略（计时只认第一次按下）
      console.log('[shell] kmd-key fallback: x');
      if (window.__qqqXPress && window.__qqqXPress.down) { window.__qqqXPress.down(null); }
      else if (window.__qqqKmdOpen) { try { window.__qqqKmdOpen(null); } catch (_ke) { } }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    console.log('[shell] roam-key fallback:', e.key);
    var grp = window.qqqTabs && window.qqqTabs.getGaeaGroup ? window.qqqTabs.getGaeaGroup() : null;
    if (grp) {
      var rt = grp.tabs.find(function (t) { return t.gaeaId === 'roam'; });
      if (rt && window.qqqTabs.activateTab) window.qqqTabs.activateTab(grp, rt.id);
    }
    var it = document.querySelector('iframe[src*="q2-roam"]');
    if (it && it.contentWindow) { try { it.contentWindow.focus(); } catch (_e) { } }
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

// ★ 2026-09-27 x 键呈递机器（用户定案）: 600ms 阈值 ——
//   短按（600ms 内抬起）→ kmd；长按（600ms 未抬起）→ qmd —— 并"帮用户抬起 x 键"：
//   本次按键被消费（重复键忽略、抬起绝不补开 kmd）；若焦点已切给新终端，残留 x 自动
//   重复由 qmd-ui 守卫吞（liftKey='x'，见 goods/qmd/qmd-ui.html）。
//   三源汇入（全部 dedup，重复只补路径不重置计时）:
//     ①主窗口 key-hook 路径: key-bindings x → shell-menu 'window.activateKmd' → down(path)
//     ②主窗口兜底键链: 本文件 bootRoamKeyFallback → down(null)
//     ③各 goods iframe 转发: keydown→qqq-key(down) / keyup→qqq-key{up:true}→key-hook
//       派发 qqq-key-up DOM 事件 → up()
//   ★ Roam iframe 内同款机器在 goods/file-explorer/q2-roam-ui.js（自带选区路径/文件名）——改阈值两处必须同改。
//
function bootXKeyMachine() {
  var HOLD_MS = 600;
  var st = { armed: false, longFired: false, path: null, timer: null };
  function down(path) {
    // ★ 悬浮预览层打开期间：x 呈递机器整体停摆（kmd/qmd 不得在层下静默开启——2026-10-05）
    if (window.__qqqOvVisible && window.__qqqOvVisible()) return;
    // ★ AI 视口下拉在场期间同口径停摆（下拉 = hover 层；此时字母/数字键的语义只是「收下拉」——2027-01-01）
    if (window.qqqideViewport && window.qqqideViewport.isDropdownOpen && window.qqqideViewport.isDropdownOpen()) return;
    if (st.armed) { if (path && !st.path) st.path = path; return; } // 重复按下：只补路径，不重置计时
    st.armed = true; st.longFired = false; st.path = path || null;
    st.timer = setTimeout(function () {
      st.timer = null;
      if (!st.armed) return;
      st.longFired = true; // 抬起不再补开 kmd
      var p = st.path; st.path = null;
      if (window.__qqqQmdOpen) { try { window.__qqqQmdOpen(p); } catch (_e) { } } // 长按 → qmd
    }, HOLD_MS);
  }
  function up() {
    if (!st.armed) return;
    var wasLong = st.longFired;
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    st.armed = false; st.longFired = false;
    var p = st.path; st.path = null;
    if (!wasLong && window.__qqqKmdOpen) { try { window.__qqqKmdOpen(p); } catch (_e) { } } // 短按 → kmd
  }
  function cancel() {
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    st.armed = false; st.longFired = false; st.path = null;
  }
  window.__qqqXPress = { down: down, up: up, cancel: cancel };
  document.addEventListener('keyup', function (e) {
    if (e.key === 'x' || e.key === 'X') up(); // 主窗口抬起
  }, true);
  document.addEventListener('qqq-key-up', function () { up(); }); // iframe 抬起（key-hook 转发）
  window.addEventListener('blur', cancel); // 焦点丢失（alt-tab 等）：静默取消，不误开任何终端
}

// ---- CSS variable helpers ----
// ★ A 区宽度钳制唯一入口（2026-09-04 闭环）：
//   A ∈ [123, min(480, availAX − X底线123)] —— 结构性上限 = X 区保底永不被 A 吃光。
//   一切 A 宽度变更路径（启动恢复/窗口缩放/拖拽 setW）都必须过此门。
function _shAvailAX() {
  try {
    var wingW = (typeof _shellBulbState !== 'undefined' && _shellBulbState)
      ? ((_shellBulbState.left ? _shAiW : 0) + (_shellBulbState.right ? _shAiW : 0)) : 0;
    var aiEl = document.getElementById('qqq-ai-zone');
    var aiW = aiEl && aiEl.offsetWidth ? aiEl.offsetWidth : _shAiW;
    return window.innerWidth - wingW - aiW - _shSashW;
  } catch (_) { return 0; }
}

function _shClampAzoneW(w) {
  var avail = _shAvailAX();
  var hi = _shAzoneMax;
  if (avail > 0) hi = Math.min(hi, avail - _shMin);
  var lo = _shMin;
  if (hi < lo) hi = lo; // 物理极限（窗口过窄）：保 A 底线，X 溢出由容器裁切
  if (w < lo) return lo;
  if (w > hi) return hi;
  return w;
}

function applyLayout() {
  var aEl = document.getElementById('qqq-a-zone');
  if (aEl && !aEl.classList.contains('qqq-collapsed')) {
    aEl.style.flexBasis = _shLayoutState.aZoneW + 'px';
    aEl.style.width = _shLayoutState.aZoneW + 'px';
  }
  // ★ 同步 CSS 变量，保持唯一真理源
  document.documentElement.style.setProperty('--a-zone-w', (_shLayoutState.aZoneW || 123) + 'px');
  var oEl = document.getElementById('qqq-x-output');
  if (oEl) {
    oEl.style.flexBasis = _shLayoutState.outputH + 'px';
    oEl.style.height = _shLayoutState.outputH + 'px';
  }
}

// ---- Window resize: proportional scaling, frozen min panels stay frozen ----
var _shPrevAvailAX = 0; // available middle space for A+X (main - AI - sash), not raw winW
var _shPrevWinH = 0;

function onWindowResize() {
  var winW = window.innerWidth;
  var winH = window.innerHeight;

  var aEl = document.getElementById('qqq-a-zone');
  if (aEl && !aEl.classList.contains('qqq-collapsed')) {
    // ★ 计算 A+X 实际可用空间：必须扣掉翼板宽度（翼板在 #qqq-main 外但在 window 内）
    //    以及 AI 区实际渲染宽度（受 zoom 影响，不能用 _shAiW 常量）
    var wingW = (typeof _shellBulbState !== 'undefined' ? (_shellBulbState.left ? _shAiW : 0) + (_shellBulbState.right ? _shAiW : 0) : 0);
    var mainW = winW - wingW;
    var aiEl = document.getElementById('qqq-ai-zone');
    var aiW = aiEl ? aiEl.offsetWidth : _shAiW;
    var availAX = mainW - aiW - _shSashW;

    if (_shPrevAvailAX === 0) {
      _shPrevAvailAX = availAX;
      _shPrevWinH = winH;
      return;
    }

    if (availAX > 0 && _shPrevAvailAX > 0) {
      var oldA = _shLayoutState.aZoneW;
      var ratio = oldA / _shPrevAvailAX;
      // ★ 等比缩放后统一过钳制门（2026-09-04）：上限 480 ∩ 结构性上限（X 保底）
      _shLayoutState.aZoneW = _shClampAzoneW(oldA <= _shMin ? _shMin : Math.max(_shMin, Math.round(ratio * availAX)));
    }
    _shPrevAvailAX = availAX;
  }

  // output height proportional
  var xEl = document.getElementById('qqq-x-zone');
  if (xEl && _shLayoutState.outputVisible) {
    var oldXH = _shPrevWinH - 60 - 24; // approx menu + status
    var newXH = winH - 60 - 24;
    if (oldXH > 0 && newXH > 0) {
      var oldO = _shLayoutState.outputH;
      if (oldO <= _shMin) {
        _shLayoutState.outputH = _shMin;
      } else {
        var ratio2 = oldO / oldXH;
        _shLayoutState.outputH = Math.max(_shMin, Math.round(ratio2 * newXH));
      }
    }
  }

  _shPrevWinH = winH;
  applyLayout();
}

// ---- Window controls ----
var _closeConfirmOverlay = null;
var _closeConfirmActive = false;
var _closeConfirmUnblockAt = 0; // 1s 防抖：此时间之前不能取消/关闭遮罩

// ★ 执行关闭确认：关闭当前窗口，不影响其他窗口
function _executeCloseConfirm() {
  var bridge = _shBridge;
  // ★ 先关弹窗再关窗口，顺序不重要（destroy 是最终操作）
  hideCloseConfirm(true);
  // ★ 优先 closeConfirmed → win.destroy()（只关当前窗口）
  //   绝不 fallback 到 quitAll（那会关所有窗口）
  if (bridge.window && bridge.window.closeConfirmed) {
    try { bridge.window.closeConfirmed(); } catch (_) {
      // IPC 同步抛异常才 fallback（极少见）
      if (bridge.window.close) bridge.window.close();
    }
  } else if (bridge.window && bridge.window.close) {
    bridge.window.close();
  }
}

function showCloseConfirm(payload) {
  if (_closeConfirmActive) return;
  // ★ 文案分两种（主进程裁）：还有别的主窗 = 「关闭此窗口？」；最后一个窗 = 「退出 qd (qqqide)？」
  //   缺 payload（老壳层）= 按退出文案（保守）
  var _isLast = !payload || payload.last !== false;
  var _titleKey = _isLast ? 'shell.exit.confirm' : 'shell.close.confirm';
  var _titleFb = _isLast ? '确认退出？' : '关闭此窗口？';
  var _okKey = _isLast ? 'shell.exit.ok' : 'shell.close.ok';
  var _okFb = _isLast ? '确认退出' : '关闭此窗口';
  _closeConfirmActive = true;
  _closeConfirmUnblockAt = Date.now() + 1000; // 1s 内只能点确认，不能取消
  var bridge = _shBridge;

  var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  var bg = isDark ? '#1e1e1e' : '#fdf6e3';
  var text = isDark ? '#dcd8d0' : '#656360';
  var border = isDark ? '#333333' : '#d3c6aa';
  var red = isDark ? '#ff4444' : '#dc322f';
  var muted = isDark ? '#555555' : '#bbb';

  _closeConfirmOverlay = document.createElement('div');
  _closeConfirmOverlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.45);z-index:999999;display:flex;align-items:center;justify-content:center;';
  _closeConfirmOverlay.addEventListener('click', function (e) {
    if (e.target === _closeConfirmOverlay) hideCloseConfirm();
  });

  var panel = document.createElement('div');
  panel.style.cssText = 'width:300px;max-width:90vw;border-radius:6px;box-shadow:0 8px 32px rgba(0,0,0,0.35);padding:24px;text-align:center;background:' + bg + ';color:' + text + ';';
  panel.innerHTML =
    '<div style="font-size:16px;margin-bottom:20px;color:' + text + ';">' + window._i(_titleKey, _titleFb) + '</div>' +
    '<div style="display:flex;gap:8px;">' +
    '<button id="qqq-exit-cancel" style="flex:1 1 0%;min-width:0;padding:10px 10px;border:1px solid ' + muted + ';border-radius:4px;background:transparent;color:' + muted + ';font-size:13px;cursor:default;white-space:normal;word-break:break-word;line-height:1.35;">' + window._i('common.cancel', '取消') + '</button>' +
    '<button id="qqq-exit-confirm" data-no-cd style="flex:1 1 0%;min-width:0;padding:10px 10px;border:none;border-radius:4px;background:' + red + ';color:#fff;font-size:13px;font-weight:bold;white-space:normal;word-break:break-word;line-height:1.35;">' + window._i(_okKey, _okFb) + '</button>' +
    '</div>';

  _closeConfirmOverlay.appendChild(panel);
  document.body.appendChild(_closeConfirmOverlay);

  var $confirm = document.getElementById('qqq-exit-confirm');
  var $cancel = document.getElementById('qqq-exit-cancel');
  if ($confirm) {
    // ★ 立即聚焦，用户可直接按回车退出（data-no-cd 绕过冷却护盾）
    $confirm.focus();
    $confirm.addEventListener('click', function () {
      _executeCloseConfirm();
    });
  }
  if ($cancel) {
    // ★ 必须包一层：直接挂 hideCloseConfirm 会把 MouseEvent 当 force（真值）传入
    $cancel.addEventListener('click', function () { hideCloseConfirm(); });
  }

  // 1s 后解封取消按钮样式
  setTimeout(function () {
    if ($cancel && _closeConfirmActive) {
      $cancel.style.color = text;
      $cancel.style.borderColor = border;
      $cancel.style.cursor = '';
    }
  }, 1000);

  // ★ 键盘：Enter=确认退出 / Escape=取消
  document.addEventListener('keydown', _onCloseConfirmKey);
}

function hideCloseConfirm(force) {
  // ★ force 只认真正的 true：click 事件对象也是真值——曾把「取消」钮的 MouseEvent
  //   当 force → 不 disarm → 主进程键盘武装残留 → 之后任意回车（如改名回车）直接关窗
  var _force = force === true;
  // ★ 1s 防抖：刚弹出时不能取消（取消/Esc/遮罩点击），只能点确认
  //   _force → 确认退出，绕过防抖，直接关闭
  if (!_force && Date.now() < _closeConfirmUnblockAt) return;
  _closeConfirmActive = false;
  if (_closeConfirmOverlay) {
    _closeConfirmOverlay.remove();
    _closeConfirmOverlay = null;
  }
  document.removeEventListener('keydown', _onCloseConfirmKey);
  // ★ 弹框没了就解除主进程键盘武装（Enter 不再等于关闭）——一切路径（取消 / Esc / 遮罩 / force）同此：
  //   force 路径若漏掉，武装残留 → 返回窗口后第一次回车 = 凭空关窗（q572 实锤）
  var _bw = _shBridge;
  if (_bw && _bw.window && _bw.window.closeConfirmDismissed) {
    try { _bw.window.closeConfirmDismissed(); } catch (_) { }
  }
}

function _onCloseConfirmKey(e) {
  if (e.key === 'Escape') { hideCloseConfirm(); }
  else if (e.key === 'Enter') { _executeCloseConfirm(); }
}

function _trayUnavailableToast() {
  try {
    if (window.qqqideQoast && window.qqqideQoast.show) {
      window.qqqideQoast.show(window._i('shell.tray.unavailable', '系统托盘不可用，窗口已留在屏幕上'), { type: 'error', duration: 8000 });
    }
  } catch (_) { }
}

/** 把当前窗口收进托盘（● 钮唯一入口）。主进程回 ok=false 时窗口已经亮回——如实上屏。 */
function _sendToTray($btn) {
  var bridge = _shBridge;
  if (!bridge || !bridge.window || !bridge.window.toTray) { _trayUnavailableToast(); return; }
  if ($btn) { $btn.disabled = true; }
  var done = function () { if ($btn) { $btn.disabled = false; } };
  try {
    var p = bridge.window.toTray();
    if (p && typeof p.then === 'function') {
      p.then(function (r) {
        done();
        if (r && r.ok) return;
        // ★ 正在退出：窗口马上消失，弹提示只会闪一下（不弹，但也不假称成功）
        if (r && r.reason === 'quitting') return;
        _trayUnavailableToast();
      }, function () { done(); _trayUnavailableToast(); });
    } else { done(); }
  } catch (_) { done(); _trayUnavailableToast(); }
}

function bootWindowControls() {
  var bridge = _shBridge;
  var $min = document.getElementById('qqq-wc-min');
  var $max = document.getElementById('qqq-wc-max');
  var $close = document.getElementById('qqq-wc-close');
  var $tray = document.getElementById('qqq-wc-tray');
  if ($min) $min.addEventListener('click', function () { bridge.window.minimize(); });
  if ($max) $max.addEventListener('click', async function () {
    var isMax = await bridge.window.isMaximized();
    if (isMax) bridge.window.unmaximize(); else bridge.window.maximize();
  });
  if ($close) $close.addEventListener('click', function () { bridge.window.close(); });
  // ★ 收进托盘（●）：只在提供托盘的平台渲染（mac 不提供——红点本就不退出，再叠托盘 = 两套退出语义）
  if ($tray) {
    var _trayOk = !!(bridge && bridge.window && bridge.window.traySupported);
    $tray.style.display = _trayOk ? 'flex' : 'none';
    if (_trayOk) { $tray.addEventListener('click', function () { _sendToTray($tray); }); }
  }
  // ★ 托盘建不起来（主进程已把窗口亮回）：全窗如实上屏，禁静默
  if (bridge.window && bridge.window.onTrayFailed) {
    bridge.window.onTrayFailed(function () { _trayUnavailableToast(); });
  }

  // ★ 监听主进程的关闭确认请求（Alt+F4 / 点击 X → main 发 IPC）；payload.last 决定文案
  if (bridge.window && bridge.window.onCloseConfirm) {
    bridge.window.onCloseConfirm(showCloseConfirm);
  }
  // ★ 主进程 Esc（webContents 级捕获，焦点在 iframe 内也生效）→ 隐藏确认框
  //   force=true（主进程 Enter 确认路径发出）→ 越过 1s 防抖立即隐藏；
  //   Esc 路径 force=false → 1s 防抖照常生效（弹窗至少存在 1 秒）
  if (bridge.window && bridge.window.onCloseConfirmDismiss) {
    bridge.window.onCloseConfirmDismiss(function (force) { hideCloseConfirm(!!force); });
  }
}

// ---- Theme toggle (委托唯一真理配色机器) ----
function bootThemeToggle() {
  var $btn = document.getElementById('qqq-theme-toggle');
  if (!$btn) return;
  var T = window.qqqideTheme;
  function syncBtn(dark) {
    // 图形恒定（core/qqq-icons.js theme-half：左实右空的圆），只改提示文案
    $btn.title = dark ? window._i('shell.theme.switchToLight', '切换到亮色') : window._i('shell.theme.switchToDark', '切换到暗色');
    $btn.setAttribute('data-i18n-title', dark ? 'shell.theme.switchToLight' : 'shell.theme.switchToDark');   // ★ 语言切换自动保鲜（动态态 = 属性随态换键）
  }
  syncBtn(T.isDark());
  T.onChange(function (dark) {
    syncBtn(dark);
  });
  $btn.addEventListener('click', function () { T.apply(!T.isDark()); });
}

// ---- AI Viewport (titlebar row 1) ----
function bootAiViewport() {
  var host = document.getElementById('qqq-ai-viewport');
  if (!host || !window.qqqideViewport) return;
  window.qqqideViewport.build(host);
}

// ---- Editor font size (was zoom; window UI locked at 1.00) ----
// Press-and-hold: mousedown fires immediately (§43: first tick ±1), then 300ms pause,
//   then repeat at 200ms with ×10 jump (e.g. 17→18→28→38) to reduce Monaco pressure.
//   Single click = one immediate fire only (mouseup before 300ms → no repeat).
//   Persistence: fast path (adjust) does NOT save. Only on mouseup we call set() once.
var _efsRepeatTimer = 0;
var _efsRepeatDelta = 0;
var _efsDelay = 0;
var _efsStopped = false;
var _efsLastSize = 0;
var _efsRepeatGen = 0; // ★ per-click generation — stale async results discarded

function applyFontSizeLabel(size) {
  var $label = document.getElementById('qqq-zoom-label');
  if ($label) $label.textContent = String(Math.round(size));
}

function _efsStartRepeat(delta) {
  var bridge = _shBridge;
  if (!bridge || !bridge.zoom) return;
  _efsStopped = false;
  _efsRepeatDelta = delta;
  _efsLastSize = 0;
  _efsRepeatGen++; // ★ new gen — all in-flight async calls from previous clicks become stale
  var gen = _efsRepeatGen;
  if (_efsRepeatTimer) { clearTimeout(_efsRepeatTimer); _efsRepeatTimer = 0; }
  _efsRepeatTick(gen);
  _efsRepeatTimer = setTimeout(function () {
    _efsRepeatTimer = 0;
    if (_efsStopped) return;
    _efsRepeatTickChained(gen);
  }, 300);
}

async function _efsRepeatTickChained(gen) {
  if (_efsStopped || _efsRepeatGen !== gen) return;
  var bridge = _shBridge;
  if (!bridge || !bridge.zoom) return;
  try {
    // ★ Hold jump: delta ×10 to reduce Monaco pressure, e.g. 17→18→28→38 instead of 17→18→19→20
    var s = await bridge.zoom.adjust(_efsRepeatDelta * 10);
    if (_efsRepeatGen !== gen) return; // stale gen — discard
    _efsLastSize = s;
    applyFontSizeLabel(s);
  } catch (_) { }
  if (_efsStopped || _efsRepeatGen !== gen) return;
  _efsRepeatTimer = setTimeout(function () {
    _efsRepeatTimer = 0;
    if (_efsStopped) return;
    _efsRepeatTickChained(gen);
  }, 200);
}

async function _efsRepeatTick(gen) {
  if (_efsRepeatGen !== gen) return; // stale — another click started before async resolved
  var bridge = _shBridge;
  if (!bridge || !bridge.zoom) return;
  try {
    var s = await bridge.zoom.adjust(_efsRepeatDelta);
    if (_efsRepeatGen !== gen) return; // stale after await — discard
    _efsLastSize = s;
    applyFontSizeLabel(s);
  } catch (_) { }
}

function _efsStopRepeat() {
  _efsStopped = true;
  if (_efsRepeatTimer) { clearTimeout(_efsRepeatTimer); _efsRepeatTimer = 0; }
  _efsDelay = 0;
  // ★ Persist ONCE on mouseup (adjust ticks never save — fast path above)
  if (_efsLastSize) {
    var bridge = _shBridge;
    if (bridge && bridge.zoom) {
      try { bridge.zoom.set(_efsLastSize); } catch (_) { }
    }
  }
}

function bootZoomButtons() {
  var bridge = _shBridge;
  var $in = document.getElementById('qqq-zoom-in');
  var $out = document.getElementById('qqq-zoom-out');
  if (!bridge.zoom) return;

  if ($in) {
    $in.addEventListener('mousedown', function () { _efsStartRepeat(1); });
    $in.addEventListener('mouseup', _efsStopRepeat);
    $in.addEventListener('mouseleave', _efsStopRepeat);
  }
  if ($out) {
    $out.addEventListener('mousedown', function () { _efsStartRepeat(-1); });
    $out.addEventListener('mouseup', _efsStopRepeat);
    $out.addEventListener('mouseleave', _efsStopRepeat);
  }

  // Listen for changes from keyboard shortcuts (Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0)
  if (bridge.zoom.onChanged) {
    bridge.zoom.onChanged(function (s) {
      applyFontSizeLabel(s);
    });
  }
  // Initial label
  bridge.zoom.get().then(applyFontSizeLabel);
}

// ---- A Zone (gaea host) ----
function bootAZone() {
  var host = document.getElementById('qqq-a-zone');
  if (!host) return;
  if (window.qqqGaea) {
    window.qqqGaea.build(host);
  } else {
    host.innerHTML = '<div style="padding:12px; color:var(--base1); font-size:12px;">' + window._i('shell.gaeaHostLoading', 'gaea host 加载中....') + '</div>';
  }
}

// ---- Tab Manager (X zone upper) ----
function bootTabManager() {
  var xUpper = document.getElementById('qqq-x-upper');
  if (!xUpper || !window.qqqTabs) return;
  window.qqqTabs.init(xUpper);
  // roam tab: self-managed by tab-manager (hard-created in init; self-heal on close/resize).
}

// ---- AI Zone ----
function bootAiZone() {
  // ★ 中面板始终加载（左右翼在 bootBulbs 中预初始化）
  var centerHost = document.getElementById('qqq-ai-zone');
  if (centerHost && window.qqqidePanel) {
    window.qqqidePanel.build(centerHost, 1);
  }
}

// ---- Output panel ----
function bootOutputPanel() {
  var outEl = document.getElementById('qqq-x-output');
  var sashEl = document.getElementById('qqq-sash-output');
  var closeBtn = document.getElementById('qqq-output-close');

  if (!_shLayoutState.outputVisible && outEl) {
    outEl.classList.add('qqq-hidden');
    if (sashEl) sashEl.classList.add('qqq-hidden');
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', function () {
      hideOutput();
    });
  }
}

function showOutput() {
  var outEl = document.getElementById('qqq-x-output');
  var sashEl = document.getElementById('qqq-sash-output');
  if (outEl) {
    outEl.classList.remove('qqq-hidden');
    outEl.style.flexBasis = _shLayoutState.outputH + 'px';
    outEl.style.height = _shLayoutState.outputH + 'px';
  }
  if (sashEl) sashEl.classList.remove('qqq-hidden');
  _shLayoutState.outputVisible = true;
  persistState();
}

function hideOutput() {
  var outEl = document.getElementById('qqq-x-output');
  var sashEl = document.getElementById('qqq-sash-output');
  if (outEl) outEl.classList.add('qqq-hidden');
  if (sashEl) sashEl.classList.add('qqq-hidden');
  _shLayoutState.outputVisible = false;
  persistState();
}

// ---- Sashes ----
function bootSashes() {
  // A-zone | X-zone sash
  var aSash = document.querySelector('[data-sash="a-right"]');
  var aEl = document.getElementById('qqq-a-zone');
  var xEl = document.getElementById('qqq-x-zone');
  if (aSash && aEl && xEl) {
    window.qqqideSash.bindV(aSash,
      [{
        getW: function () { return aEl.offsetWidth; },
        setW: function (w) { var cw = _shClampAzoneW(w); _shLayoutState.aZoneW = cw; aEl.style.flexBasis = cw + 'px'; aEl.style.width = cw + 'px'; document.documentElement.style.setProperty('--a-zone-w', cw + 'px'); },
        min: _shMin,
        max: _shAzoneMax,
      }],
      [{
        getW: function () { return xEl.offsetWidth; },
        setW: function (w) { /* X zone is flex:1, auto-adjusts */ },
        min: _shMin,
      }]
    );
  }

  // Output sash (horizontal)
  var oSash = document.getElementById('qqq-sash-output');
  var xUpper = document.getElementById('qqq-x-upper');
  var oEl = document.getElementById('qqq-x-output');
  if (oSash && xUpper && oEl) {
    window.qqqideSash.bindH(oSash,
      [{
        getH: function () { return xUpper.offsetHeight; },
        setH: function (h) { /* upper auto-adjusts */ },
        min: _shMin,
      }],
      [{
        getH: function () { return oEl.offsetHeight; },
        setH: function (h) { _shLayoutState.outputH = h; oEl.style.flexBasis = h + 'px'; oEl.style.height = h + 'px'; },
        min: _shMin,
      }]
    );
  }
}

// ---- Resize grip（q.py ResizeGrip 移植 v2：pointer capture + rAF 节流 + 主进程 setBounds）----
// v1 用 window.resizeTo + document 级 mouse 监听：无 capture 时鼠标拖出窗口边缘后
// document 收不到 mousemove/mouseup → 松手永远退不出拖拽态；且 mousemove 125-1000Hz
// 每事件同步 resizeTo → 渲染线程阻塞雪崩（缩小尤甚，每次触发三面板 reflow）。
function bootResizeGrip() {
  var grip = document.getElementById('qqq-resize-grip');
  if (!grip) return;
  var dragging = false;
  var rafId = 0;
  var pending = null;
  var startX = 0, startY = 0, startW = 0, startH = 0;

  function sendSize(w, h) {
    try {
      if (_shBridge && _shBridge.window && _shBridge.window.resizeGrip) {
        // fire-and-forget：主进程 clamp（翼 min 宽度动态生效）+ setBounds，不阻塞渲染 JS
        _shBridge.window.resizeGrip(w, h);
        return;
      }
    } catch (_) { }
    try { window.resizeTo(w, h); } catch (_) { } // 无桥兜底
  }

  function flushPending() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (!pending) return;
    var p = pending;
    pending = null;
    sendSize(p.w, p.h);
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    pending = null;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    window.removeEventListener('blur', endDrag);
  }

  grip.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    startX = e.screenX;
    startY = e.screenY;
    startW = window.outerWidth;
    startH = window.outerHeight;
    // ★ pointer capture：指针移出窗口后 move/up 仍派发到 grip —— 松手必收 pointerup，根治 v1 永锁
    try { grip.setPointerCapture(e.pointerId); } catch (_) { }
    // blur 兜底：拖拽中窗口失焦（Alt+Tab / 点其他应用）强制退出拖拽态
    window.addEventListener('blur', endDrag);
  });

  grip.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    // 屏幕坐标差值（绝对稳定）+ 起始 outer 基准 → 同时改宽高、左上角固定（q.py 语义）
    pending = {
      w: Math.max(startW + (e.screenX - startX), 100),
      h: Math.max(startH + (e.screenY - startY), 100)
    };
    // ★ rAF 节流：只记最新坐标，每帧最多执行一次 resize（60fps），杜绝事件雪崩
    if (!rafId) rafId = requestAnimationFrame(flushPending);
  });

  function onPointerEnd() {
    flushPending(); // 松手前应用最后一帧
    endDrag();
  }
  grip.addEventListener('pointerup', onPointerEnd);
  grip.addEventListener('pointercancel', onPointerEnd);
}

// ---- Boot info ----
function fillBootInfo(boot) {
  // [silent] boot info
}

// ---- Main ----
// ★ 就绪门控接线（2026-09-24）: 中面板 AI iframe 全恢复完成 → postMessage('qqq-ai-ready')
//   → 此处转发壳层揭幕（bridge.app.uiReady，preload 新增）。core 未就绪时挂起、main()
//   尾部补发；壳层 25s 超时兜底（旧壳层无此 IPC = send 静默丢弃，无害）。
var _uiReadySent = false;
function _sendUiReady() {
  if (_uiReadySent) return;
  _uiReadySent = true;
  // ★ 渲染层内部广播（2026-09-24）: 后台重活机器（ai-viewport git 轮询等）以
  //   __qqqUiShown / 'qqq-ui-ready' 为武装信号——重活一律等揭幕后才开跑
  try { window.__qqqUiShown = true; window.dispatchEvent(new CustomEvent('qqq-ui-ready')); } catch (_) { }
  try { if (_shBridge && _shBridge.app && _shBridge.app.uiReady) _shBridge.app.uiReady(); } catch (_) { }
}
window.addEventListener('message', function (e) {
  var d = e.data;
  if (!d || d.type !== 'qqq-ai-ready' || d.panel !== 1) return;
  try {
    var af = document.getElementById('qqq-ai-zone');
    af = af && af.querySelector('iframe');
    if (af && e.source && e.source !== af.contentWindow) return;
  } catch (_) { }
  if (window.__qqqCoreReady) _sendUiReady();
  else window.__qqqAiReadyPending = true;
});
async function main() {
  var bridge = _shBridge;
  await loadState();
  applyLayout();

  _shPrevWinH = window.innerHeight;
  window.addEventListener('resize', onWindowResize);

  bootWindowControls();
  bootThemeToggle();
  bootZoomButtons();
  bootAiViewport();
  bootLangSwitcher();

  // Unified RPC forwarder MUST be registered before any iframe loads
  bootRpcForwarder();

  // Tab manager MUST init before A Zone (gaea-host may create tabs)
  bootTabManager();

  // A Zone (gaea-host processes pending goods, may add tabs)
  bootAZone();

  // AI Zone
  bootAiZone();

  // 灯泡开关（左右 AI 面板 + 窗口弹性伸缩）
  bootBulbs();

  // AI Overlay (must be after AI zone to catch iframe messages)
  bootAiOverlay();
  // Output panel
  bootOutputPanel();

  // Sashes
  bootSashes();

  // ★ A 区宽度程序化 API（Solar House pin 300 等 goods 使用; 一切变更过 _shClampAzoneW 闭环 + 立即持久化）
  window.qqqAZone = {
    getW: function () { var el = document.getElementById('qqq-a-zone'); return el ? el.offsetWidth : 0; },
    setW: function (w) {
      var cw = _shClampAzoneW(w);
      _shLayoutState.aZoneW = cw;
      var el = document.getElementById('qqq-a-zone');
      if (el) { el.style.flexBasis = cw + 'px'; el.style.width = cw + 'px'; }
      document.documentElement.style.setProperty('--a-zone-w', cw + 'px');
      persistState();
    },
  };

  // Menu
  await bootMenu();

  // Boot info
  var boot;
  try { boot = await bridge.boot.getInfo(); }
  catch (e) { boot = { version: '?', platform: 'browser', arch: 'na' }; }
  // Expose boot info for iframes (q2-roam, etc.)
  window.qqqBootInfo = boot;
 	bootStatusbar(boot);
	bootActivityStrip(boot);
  fillBootInfo(boot);

  // Resize grip
  bootResizeGrip();

  // Hook file explorer -> tabs
  hookFileExplorerToTabs();

  // KeyHook (loads bindings + globalShortcut + window/iframe dispatchers)
  await bootKeyHook();

  // ★ F100 兜底直连：F2/Tab 非编辑态 → 激活 roam tab + 聚焦 iframe
  //    与 key-hook 配置链双保险：key-hook 成功则 stopPropagation 已拦（不重复），
  //    key-hook 任何一环失败（fetch/init/when）则由本监听兜底，保证功能永不静默失效
  bootRoamKeyFallback();

  // ★ 2026-09-27: x 键呈递机器（短按→kmd / 长按→qmd，600ms）——见函数头注释
  bootXKeyMachine();

  // Expose layout API for sash persistence
  window.qqqLayout = {
    persist: persistState,
    showOutput: showOutput,
    hideOutput: hideOutput,
    getState: function () { return _shLayoutState; },
  };

  // ★ core 就绪（2026-09-24）: 全部 boot 完成；中面板若已先就绪 → 补发 UI-ready 信号
  window.__qqqCoreReady = true;
  if (window.__qqqAiReadyPending) _sendUiReady();

  // [silent] qqqide ready
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', main);
} else {
  main();
}
