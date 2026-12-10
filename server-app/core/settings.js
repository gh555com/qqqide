// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// settings.js — 设置界面（唯一真理设置机器）
//
// 入口：
//   window.qqqSettings.init()  — 初始化（注入按钮 + 加载状态）
//
// API：
//   window.qqqSettings.get(key, fallback)   — 读取设置（内存缓存，同步）
//   window.qqqSettings.set(key, value)      — 写入设置
//   window.qqqSettings.toggle(key)          — 布尔翻转
//   window.qqqSettings.onChange(key, fn)    — 订阅变更
//   window.qqqSettings.open()               — 打开设置面板
//   window.qqqSettings.close()              — 关闭设置面板
//
// 铁律：
//   · 接入 §3 配色机器，不自定义颜色
//   · 设置持久化走 qgs.simple('qqq.settings')
//   · 不触碰 cursor 样式（§19）
// ============================================================================

(function () {
  'use strict';

  // ── i18n 助手（key 缺失回退中文；i18n 未就绪时直接用回退；{name} 插值双向透传）──
  function _i(k, fb, params) {
    if (typeof window._i === 'function') return window._i(k, fb, params);
    var s = fb || k;
    if (params && typeof s === 'string') {
      Object.keys(params).forEach(function (x) { s = s.split('{' + x + '}').join(String(params[x])); });
    }
    return s;
  }

  // ── 状态 ──
  var _cache = {};           // 内存缓存
  var _qgsHandle = null;
  var _initDone = false;
  var _listeners = {};       // key → [fn]
  var _$overlay = null;
  var _$panel = null;
  var _$btn = null;

  // ── 设置定义（元数据）── 默认值从 window.QQQ_DEFAULTS 读取 ──
  var _D = window.qqqideDefaults || {};
  var SETTINGS_DEF = [
    {
      key: 'editor.undoMode',
      label: '编辑器撤销模式',
      labelKey: 'settings.undoMode.label',
      desc: 'Ctrl+Z 在代码编辑器中撤销的粒度',
      descKey: 'settings.undoMode.desc',
      type: 'radio',
      tab: 'general',
      defaultValue: _D['editor.undoMode'] || 'char',
      options: [
        { value: 'char', label: '逐字回退', labelKey: 'settings.undoMode.char', desc: '每按一次 Ctrl+Z 撤销一个字符', descKey: 'settings.undoMode.charDesc' },
        { value: 'word', label: '单词回退', labelKey: 'settings.undoMode.word', desc: 'Monaco 原生撤销，按编辑操作分组（推荐用于代码）', descKey: 'settings.undoMode.wordDesc' }
      ]
    },
    {
      key: 'ai.defaultTier',
      label: '默认 AI 等级',
      labelKey: 'settings.defaultTier.label',
      desc: '数字越大=思考越深、质量越高、越慢、越贵',
      descKey: 'settings.defaultTier.desc',
      type: 'radio',
      tab: 'general',
      defaultValue: String(_D['ai.defaultTier'] || 3),
      options: [
        { value: '1', label: '1', desc: '轻量', descKey: 'settings.defaultTier.d1' },
        { value: '3', label: '2', desc: '轻量+推理', descKey: 'settings.defaultTier.d2' },
        { value: '5', label: '3', desc: '专业+深度推理', descKey: 'settings.defaultTier.d6' }
      ]
    },
    {
      key: 'sys.interp',
      label: '系统解释器',
      labelKey: 'settings.sysInterp.label',
      type: 'interp',
      tab: 'general',
      defaultValue: ''
    },
    {
      key: 'sys.fileAssoc',
      label: '文件关联（文本/代码）',
      labelKey: 'settings.faEditor.label',
      desc: '出现在系统「打开方式」列表：自动维护',
      descKey: 'settings.faEditor.desc',
      type: 'fileassoc',
      tab: 'advanced',
      defaultValue: ''
    },
    {
      key: 'eflow.manage',
      label: 'E-Flow',
      labelKey: 'settings.eflow.label',
      desc: '一切项目的知识库管理（接管 / 体检 / 卸载）',
      descKey: 'settings.eflow.desc',
      type: 'eflow',
      tab: 'advanced',
      defaultValue: ''
    },
    {
      key: 'storage.report',
      label: '存储与临时文件',
      labelKey: 'settings.storage.label',
      desc: '各域真实占用 · 谁在轮转 · 上次轮转',
      descKey: 'settings.storage.desc',
      type: 'storage',
      tab: 'advanced',
      defaultValue: ''
    },
    {
      key: 'ai.compressLevel',
      label: '自动压缩 上下文背包',
      labelKey: 'settings.compress.label',
      desc: '默认值为全托管',
      descKey: 'settings.compress.desc',
      type: 'slider-stepped',
      tab: 'general',
      defaultValue: _D['ai.compressLevel'] || 'full',
      showLabel: true,
      stopsLabels: ['关闭', '中等', '全托管'],
      stopsLabelKeys: ['settings.compress.off', 'settings.compress.medium', 'settings.compress.full'],
      stops: ['off', 'medium', 'full']
    },
    {
      key: 'ai.floorCap',
      label: '显示楼层',
      labelKey: 'settings.floorCap.label',
      desc: '',
      type: 'slider-stepped',
      tab: 'general',
      defaultValue: _D['ai.floorCap'] !== undefined ? String(_D['ai.floorCap']) : '16',
      showLabel: true,
      stopsLabels: ['16', '32', '64'],
      stops: ['16', '32', '64']
    },
    {
      key: 'ai.runBudgetSec',
      label: '单条命令上限',
      labelKey: 'settings.runBudget.label',
      desc: '一条命令跑多久就把控制权交还给 AI（命令继续在后台跑，不是杀它）。超出后仍可在后台追问/结束，机器硬上限恒为 2 小时。',
      descKey: 'settings.runBudget.desc',
      type: 'slider-stepped',
      tab: 'general',
      defaultValue: _D['ai.runBudgetSec'] !== undefined ? String(_D['ai.runBudgetSec']) : '120',
      showLabel: true,
      stopsLabels: ['1m', '2m', '5m', '10m'],
      stops: ['60', '120', '300', '600']
    },
    {
      key: 'audio.volume',
      label: '音量',
      labelKey: 'settings.volume.label',
      desc: 'IDE 窗口及所有 goods 的音量（独立音量 goods 走旁路，不受此控制）。出厂默认 25%。',
      descKey: 'settings.volume.desc',
      type: 'slider-stepped',
      tab: 'general',
      defaultValue: _D['audio.volume'] || '25',
      stops: ['0', '25', '50', '75', '100']
    },
    {
      key: 'mdview.auto',
      label: '自动打开 Markdown 预览',
      labelKey: 'settings.mdviewAuto.label',
      type: 'bool',
      tab: 'general',
      defaultValue: _D['mdview.auto'] !== undefined ? String(_D['mdview.auto']) : 'true'
    },
    {
      key: 'desktop.shortcut',
      label: '自动生成快捷方式',
      labelKey: 'settings.shortcut.label',
      // ★ 开关真值 = OS 级账本（跨绿色包/跨实例一致）；本机只做镜像 + 触发对账
      desc: '桌面上恒保留恰好一个 qd 快捷方式（桌面在 C 盘/D 盘/OneDrive 都按系统真值走；多余的旧图标收进回收站，可恢复）。关闭会收走我们创建的那个。',
      descKey: 'settings.shortcut.desc',
      type: 'bool',
      tab: 'general',
      defaultValue: _D['desktop.shortcut'] !== undefined ? String(_D['desktop.shortcut']) : 'true'
    },
    {
      // ★ 关闭按钮 = 收进托盘（托盘域唯一入口 shell/tray.ts）：真源在主进程——
      //   本项只做 UI/镜像；主进程拒绝（托盘建不起来）→ 如实回滚为关
      key: 'window.closeToTray',
      label: '关闭按钮 = 收进托盘',
      labelKey: 'settings.closeToTray.label',
      desc: '关闭窗口时不退出程序，收进系统托盘继续运行；退出请用托盘右键菜单或应用内菜单「退出」',
      descKey: 'settings.closeToTray.desc',
      type: 'bool',
      tab: 'general',
      defaultValue: 'false'
    },
    {
      key: 'timeline.trackRunCommand',
      label: '追踪命令文件变更',
      labelKey: 'settings.trackRun.label',
      desc: '开启后，AI 执行的 shell 命令修改的文件会自动记录到版本时间线。关闭可减少 timeline 快照噪音。',
      descKey: 'settings.trackRun.desc',
      type: 'bool',
      tab: 'advanced',
      defaultValue: _D['timeline.trackRunCommand'] || false
    },
    {
      key: 'secret.maskHelp',
      label: '协助密钥脱敏',
      labelKey: 'settings.secret.label',
      desc: '发现项目有未提交更改时，自动识别并抹除其中的密钥（API Key/密码/Token 等）。无法自动确认的会弹窗请你协同处理。',
      descKey: 'settings.secret.desc',
      type: 'bool',
      tab: 'advanced',
      defaultValue: 'false'
    }
  ];

  // ── qgs 句柄（延迟初始化） ──
  function _qgs() {
    if (!_qgsHandle && window.qgs && window.qgs.simple) {
      _qgsHandle = window.qgs.simple('qqq.settings', { cloud: false });
    }
    return _qgsHandle;
  }

  // ── 读取 ──
  function get(key, fallback) {
    if (key in _cache) return _cache[key];
    // 查默认值
    for (var i = 0; i < SETTINGS_DEF.length; i++) {
      if (SETTINGS_DEF[i].key === key) {
        return SETTINGS_DEF[i].defaultValue;
      }
    }
    return fallback;
  }

  // ── 关闭按钮 = 收进托盘（壳层托盘域；真源在主进程，本组件只读写镜像）──
  var _CT_KEY = 'window.closeToTray';
  var _ctSupported = true;   // mac 隐藏该项（主进程 get 回报 supported=false）

  function _ctBridge() {
    var b = window.qqqideBridge;
    return (b && b.window && b.window.setCloseToTray) ? b.window : null;
  }

  function _ctToast(msg, type) {
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) { window.qqqideQoast.show(msg, { type: type || 'info', duration: 9000 }); }
    } catch (e) { /* ignore */ }
  }

  // 写入唯一漏斗：先上屏（乐观）→ 主进程裁决 → 拒绝则回滚 + 如实告警
  function _ctApply(on) {
    var want = (on === true || on === 'true');
    var bw = _ctBridge();
    if (!bw) {
      _setRaw(_CT_KEY, false);
      _renderPanel();
      _ctToast(_i('settings.closeToTray.noShell', '当前环境不支持托盘（需重启本窗口后可用）'), 'error');
      return;
    }
    _cache[_CT_KEY] = want;
    _renderPanel();
    var p = bw.setCloseToTray(want);
    if (!p || typeof p.then !== 'function') return;
    p.then(function (res) {
      var real = !!(res && res.ok && res.on);
      _setRaw(_CT_KEY, real);
      if (want && !real) {
        _ctToast(_i('settings.closeToTray.fail', '托盘不可用，已关闭该选项（关闭按钮仍弹确认框）'), 'error');
      }
      _renderPanel();
    }, function () {
      _setRaw(_CT_KEY, false);
      _renderPanel();
      _ctToast(_i('settings.closeToTray.fail', '托盘不可用，已关闭该选项（关闭按钮仍弹确认框）'), 'error');
    });
  }

  // 启动同步（主进程真源 → 本镜像）+ 跨窗口变更广播
  function _ctSync() {
    var bw = _ctBridge();
    if (!bw) return;
    try {
      if (bw.getCloseToTray) {
        bw.getCloseToTray().then(function (s) {
          if (!s) return;
          _ctSupported = (s.supported !== false);
          var on = !!s.on;
          if (_cache[_CT_KEY] !== on) { _cache[_CT_KEY] = on; _rerenderIfOpen(); }
          if (!_ctSupported) { _rerenderIfOpen(); }
        }, function () { /* ignore */ });
      }
      if (bw.onCloseToTrayChanged) {
        bw.onCloseToTrayChanged(function (p) {
          _cache[_CT_KEY] = !!p.on;
          _rerenderIfOpen();
          if (p.reason) { _ctToast(_i('settings.closeToTray.fail', '托盘不可用，已关闭该选项（关闭按钮仍弹确认框）'), 'error'); }
        });
      }
    } catch (e) { /* ignore */ }
  }

  // ── 写入 ──
  function set(key, value) {
    if (key === _CT_KEY) { _ctApply(value); return; }
    _setRaw(key, value);
  }

  function _setRaw(key, value) {
    var old = _cache[key];
    _cache[key] = value;
    // 异步持久化（★ 2026-09-17: 补 catch —— 旧实现 promise rejection 裸奔进控制台）
    var h = _qgs();
    if (h) {
      try {
        var _p = h.set(key, value);
        if (_p && typeof _p.catch === 'function') { _p.catch(function () { /* 内存值仍在，下次变更重写 */ }); }
      } catch (e) { /* ignore */ }
    }
    // 通知监听器
    if (value !== old) {
      _fireListeners(key, value, old);
    }
  }

  // ── 布尔翻转 ──
  function toggle(key) {
    set(key, !get(key, false));
  }

  // ── 监听变更 ──
  function onChange(key, fn) {
    if (!_listeners[key]) _listeners[key] = [];
    _listeners[key].push(fn);
    // 返回取消订阅函数
    return function () {
      var arr = _listeners[key];
      if (arr) {
        var idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };
  }

  function _fireListeners(key, newVal, oldVal) {
    var arr = _listeners[key];
    if (!arr) return;
    for (var i = 0; i < arr.length; i++) {
      try { arr[i](newVal, oldVal); } catch (e) { /* ignore */ }
    }
  }

  // ── 从持久层加载 ──
  // ★ 2026-09-17: 加载失败不再静默——旧实现无 catch 无重试（rejection 被裸吞 / 句柄未就绪时直接 return）
  //   → 整个会话 get() 恒返默认值，用户看到「齿轮里配置全丢」（即使库本身完好）。
  //   现在：失败退避重试 ≤3 次 + 值到位后重绘打开中的面板。
  var _loadRetryCount = 0;
  var _loadRetryTimer = null;
  var _rerenderTimer = null;

  function _scheduleLoadRetry() {
    if (_loadRetryTimer) return;
    if (_loadRetryCount >= 3) {
      try { console.warn('[qqqSettings] load from state store failed after retries — defaults this session'); } catch (e) { /* ignore */ }
      return;
    }
    var delay = [1000, 3000, 8000][_loadRetryCount] || 8000;
    _loadRetryCount++;
    _loadRetryTimer = setTimeout(function () {
      _loadRetryTimer = null;
      _loadFromQgs();
    }, delay);
  }

  // 值到位后重绘打开中的面板（拖杆/弹窗位置不受影响：面板尚未渲染时不重建）
  function _rerenderIfOpen() {
    if (!_$panel || !_$overlay || _$overlay.style.display === 'none') return;
    if (_rerenderTimer) return;
    _rerenderTimer = setTimeout(function () {
      _rerenderTimer = null;
      try { _renderPanel(); } catch (e) { /* ignore */ }
    }, 80);
  }

  function _loadFromQgs() {
    var h = _qgs();
    if (!h) { _scheduleLoadRetry(); return; }
    for (var i = 0; i < SETTINGS_DEF.length; i++) {
      // ★ 关闭即托盘：真源在主进程（_ctSync 拉取 + 广播）——不让 qgs 旧值反向覆盖真相
      if (SETTINGS_DEF[i].key === 'window.closeToTray') continue;
      (function (k) {
        try {
          h.get(k).then(function (v) {
            if (v !== undefined && v !== null && _cache[k] !== v) {
              _cache[k] = v;
              _rerenderIfOpen();
            }
          }, function () { _scheduleLoadRetry(); });
        } catch (e) { _scheduleLoadRetry(); }
      })(SETTINGS_DEF[i].key);
    }
  }

  // ── 按钮注入 ──
  function _injectButton() {
    if (_$btn) return;
    // ★ 插到菜单行2，灯泡左边
    var $bulb1 = document.getElementById('qqq-bulb-1');
    if (!$bulb1) return;
    var $bulbs = $bulb1.parentNode; // qqq-bulbs span
    _$btn = document.createElement('button');
    _$btn.className = 'qqq-settings-btn';
    _$btn.setAttribute('data-i18n-title', 'settings.title');
    _$btn.title = _i('settings.title', '设置');
    _$btn.textContent = '\u2699'; // ⚙ gear
    _$btn.addEventListener('click', function (e) {
      e.preventDefault();
      if (_$overlay && _$overlay.style.display !== 'none') {
        close();
      } else {
        open();
      }
    });
    // ★ 右键齿轮按钮 → 打开开发者工具
    _$btn.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var bridge = window.qqqideBridge;
      if (bridge && bridge.window && bridge.window.toggleDevTools) {
        bridge.window.toggleDevTools();
      }
    });
    $bulbs.parentNode.insertBefore(_$btn, $bulbs);
  }

  // ── ★ 音效开关子卡片（1 by 1 展开体，2026-09-04）──
  //   场景清单唯一真理 = window.qqqAudio.sfxScenes()（audio-volume.js 导出），此处只做展示
  function _sfxCardHtml(bg, text, textDim, border, accent) {
    var q = window.qqqAudio;
    var scenes = (q && q.sfxScenes) ? q.sfxScenes() : [];
    var h = '<div style="margin-top:10px; padding:10px 12px; border:1px solid ' + border + '; border-radius:4px; background:' + bg + ';">';
    h += '<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:4px;">';
    h += '<span style="font-size:12px; font-weight:bold; color:' + text + ';">' + _i('settings.sfxTitle', '音效开关') + '</span>';
    h += '<span style="display:flex; align-items:center; gap:12px;">';
    h += '<a href="javascript:void(0)" class="qqq-sfx-all" style="font-size:11px; color:' + accent + '; text-decoration:underline;">' + _i('settings.sfxAll', 'All') + '</a>';
    h += '<a href="javascript:void(0)" class="qqq-sfx-none" style="font-size:11px; color:' + accent + '; text-decoration:underline;">' + _i('settings.sfxNone', 'None') + '</a>';
    h += '</span>';
    h += '</div>';
    for (var i = 0; i < scenes.length; i++) {
      var sc = scenes[i];
      var on = (q && q.sfxOn) ? q.sfxOn(sc.key) : true;
      var _scLabel = sc.lk ? _i(sc.lk, sc.label) : sc.label;
      var _scDesc = sc.dk ? _i(sc.dk, sc.desc || '') : (sc.desc || '');
      h += '<label style="display:flex; align-items:center; gap:8px; min-width:0; padding:3px 0; cursor:pointer; user-select:none;" title="' + (_scLabel + (_scDesc ? ' · ' + _scDesc : '')).replace(/"/g, '&quot;') + '">';
      h += '<input type="checkbox" class="qqq-sfx-check" data-sfx-key="' + sc.key + '"' + (on ? ' checked' : '') + ' style="margin:0; accent-color:' + accent + '; flex-shrink:0;">';
      // ★ 标签单线化（2026-09-26 定案）：任何语言恒不换行（溢出省略号；行 title 携全文）
      h += '<span style="font-size:12px; color:' + text + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0;">' + _scLabel + '</span>';
      h += '<span style="font-size:10px; color:' + textDim + '; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + sc.file + ' · ' + _scDesc + '</span>';
      h += '</label>';
    }
    h += '</div>';
    return h;
  }

  // ── ★ 音效开关 All / None 批量（子卡片右上角超链接按钮，2026-09-23）──
  //   点击 = 全部选中 / 全部不选 + 即时生效（qgs 一次写 + 闸门一次推）；只原地刷勾选框，不整面板重渲染（防拉杆跳动）
  function _sfxApplyAll(on) {
    var q = window.qqqAudio;
    if (q && q.sfxSetAll) {
      q.sfxSetAll(on);
    } else if (q && q.sfxSet && q.sfxScenes) {
      var scenes = q.sfxScenes();
      for (var i = 0; i < scenes.length; i++) q.sfxSet(scenes[i].key, on);
    }
    var boxes = _$panel ? _$panel.querySelectorAll('.qqq-sfx-check') : [];
    for (var j = 0; j < boxes.length; j++) boxes[j].checked = on;
  }

  // ── ★ 显示楼层 32/64 = 激活（VIP）功能选值守卫（2026-09-05；64 档 2026-09-06）──
  //   守卫收敛进唯一真理机器 qqqEntitlement.guard（权限门 + 激活页 URL
  //   唯一源）；此处只保留 16 免费档直写 + 拒绝红字展示（onDeny）。值域校验与权限门分离。
  //   ★ 点选即现查：本地缓存可能是旧值（用户刚在浏览器激活完），不现查就会误跳激活页、逼用户重启。
  //     现查成本闸门全部内建于唯一机器（qqqEntitlement.refresh：已激活短路 / 在飞复用 /
  //     10s 手势合并窗 / 成功即落盘）——此处零参数，禁再传 force/freshMs 另开口子。
  function _trySelectFloorCapVal(_val) {
    var ent = window.qqqEntitlement;
    var _deniedHint = function () {
      _floorCapHintOn = true;
      _renderPanel();
      clearTimeout(_floorCapHintTimer);
      _floorCapHintTimer = setTimeout(function () {
        if (!_floorCapHintOn) return;
        _floorCapHintOn = false;
        if (_$panel && _$panel.style.display !== 'none') _renderPanel();
      }, 5000);
    };
    // 16 = 免费档：直写零门卫
    if (!ent || _val <= 16) {
      _floorCapHintOn = false;
      set('ai.floorCap', _val);
      _renderPanel();
      return;
    }
    ent.guard('floor-cap-' + _val, { onDeny: _deniedHint }).then(function (ok) {
      if (ok) {
        _floorCapHintOn = false;
        set('ai.floorCap', _val);
        _renderPanel();
      }
    });
  }

  // ── ★ 系统解释器（.py/.js 关联 → 绿色包内置 Python/Node；唯一后端 shell/ipc-syspy.ts）──
  //   语义（2026-09-26）：一次性写入只管当——HKCU PATH + Classes 关联 + UserChoice hash 强写；
  //   系统已有其他解释器 → 先弹「将覆盖当前系统解释器」二确认；已是我们的 → 选中态（右下角圆勾徽章）
  //   → 再点 = 必出「取消作为系统 xx 解释器」确认 → 解除 = 纯清空一锤子买卖（不还原旧值，白板化）。
  //   ★ 消息通道（2026-09-26 晚）：一切结果消息（成功/失败/错误）恒走 qoast 浮出——面板零行内文字、零跳动。
  function _interpSetState(t, busy, phase) {
    var st = _interpState[t];
    if (!st) return;
    st.busy = !!busy;
    st.phase = phase || 'idle';
    if (_$panel && _$overlay && _$overlay.style.display !== 'none') _renderPanel();
  }

  function _pyQoast(msg, type) {
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) window.qqqideQoast.show(msg, { type: type || 'info', duration: 9000 });
    } catch (e) { /* ignore */ }
  }

  function _interpErrText(t, code) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    var map = {
      'no-python': [pfx + 'errNoPython', '内置 Python 未就绪'],
      'no-node': [pfx + 'errNoNode', '内置 Node 未就绪'],
      'denied': [pfx + 'errDenied', '权限被拒绝（可能被安全软件拦截）'],
      'verify-failed': [pfx + 'errVerify', '写入未生效'],
      'remove-failed': [pfx + 'errRemove', '解除未完成'],
      'uac-cancelled': [pfx + 'errUac', '已取消（未授权）'],
      'busy': [pfx + 'errBusy', '正在处理中，请稍候'],
      'unsupported': [pfx + 'errGeneric', '当前系统不支持'],
      'timeout': [pfx + 'errGeneric', '操作超时'],
      'spawn-failed': [pfx + 'errGeneric', '无法启动系统组件'],
      'check-failed': [pfx + 'errGeneric', '检查失败'],
      'ps-init-failed': [pfx + 'errGeneric', '系统组件初始化失败']
    };
    if (t === 'node' && code === 'no-python') code = 'no-node';
    var hit = map[code] || [pfx + 'errGeneric', '未知错误'];
    return _i(hit[0], hit[1]);
  }

  // ★ 失败消息前缀（2026-09-26 用户定案）：双目标可交叉点击——qoast 必须分清香 Node 还是 Python
  function _interpFailPre(t) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    return _i(pfx + 'fail', (t === 'node') ? '❌ Node 设置失败：' : '❌ Python 设置失败：');
  }
  function _interpRemPre(t) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    return _i(pfx + 'failRemove', (t === 'node') ? '❌ Node 解除失败：' : '❌ Python 解除失败：');
  }

  // ── ★ 失败 qoast（2026-10-02 用户定案）：Node/Python 一切失败恒带「一键复制错误信息」按钮 ──
  //   复制内容 = 机器可读失败现场（target/op/code/via/aq/uc/err/mode/exeOk/msg/time）
  //   + 本地采样文件尾段（syspy-report.json，壳层 shell/syspy-report.ts 采集；读不到则只复制现场字段）
  //   客户一键复制 → 直接粘贴发给管理员即可远程定位
  function _interpClipWrite(text, onDone) {
    function _legacy() {
      try {
        var ta = document.createElement('textarea');
        ta.value = String(text == null ? '' : text);
        ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
        document.body.removeChild(ta);
        onDone(!!ok);
      } catch (e3) { onDone(false); }
    }
    try {
      var b = window.qqqideBridge;
      if (b && b.clipboard && typeof b.clipboard.writeText === 'function') {
        Promise.resolve(b.clipboard.writeText(text)).then(function () { onDone(true); }, function () { _legacy(); });
        return;
      }
    } catch (e) { /* fallthrough */ }
    _legacy();
  }

  function _interpFmtTime() {
    var d = new Date();
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' +
      p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
  }

  function _interpFailReport(t, op, msg, res) {
    var L = ['[qqqide sys-interp fail]'];
    L.push('target: ' + t);
    L.push('op: ' + op);
    if (res && res.code) L.push('code: ' + res.code);
    if (res && res.mode) L.push('mode: ' + res.mode);
    if (res && res.via) L.push('via: ' + res.via);
    if (res && res.aq) L.push('aq: ' + res.aq);
    if (res && typeof res.aqRc === 'number') L.push('aqRc: ' + res.aqRc);
    var uc = res && (res.uc || res.ucProgId);
    if (uc) L.push('uc: ' + uc);
    if (res && typeof res.exeOk === 'boolean') L.push('exeOk: ' + res.exeOk);
    if (res && res.err) L.push('err: ' + res.err);
    L.push('time: ' + _interpFmtTime());
    L.push('msg: ' + msg);
    return L.join('\n');
  }

  function _interpCopyFail(t, op, msg, res) {
    var base = _interpFailReport(t, op, msg, res);
    var done = function (ok) {
      _pyQoast(ok
        ? _i('settings.sysInterp.copied', '已复制到剪贴板，可粘贴发送给管理员')
        : _i('settings.sysInterp.copyFail', '复制失败，请截图反馈'), ok ? 'success' : 'error');
    };
    var p = null;
    try {
      var b = window.qqqideBridge;
      if (b && b.update && typeof b.update.diagFile === 'function') p = b.update.diagFile('syspy');
    } catch (e) { p = null; }
    if (!p) { _interpClipWrite(base, done); return; }
    Promise.resolve(p).then(function (r) {
      var tail = (r && r.ok && typeof r.tail === 'string' && r.tail.trim()) ? r.tail.trim() : '';
      _interpClipWrite(tail ? (base + '\n\n--- syspy-report.json ---\n' + tail) : base, done);
    }, function () { _interpClipWrite(base, done); });
  }

  // 失败 qoast 唯一出口：常驻（duration 0，等用户处置/复制）+ 复制按钮
  // （busy = 转瞬即逝的占位失败，不给按钮；无按钮时形态与旧版一致）
  function _interpFailQoast(t, op, msg, res) {
    var acts = null;
    if (!(res && res.code === 'busy')) {
      acts = [{
        label: _i('settings.sysInterp.copyErr', '一键复制错误信息'),
        onClick: function () { _interpCopyFail(t, op, msg, res); }
      }];
    }
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) {
        window.qqqideQoast.show(msg, { type: 'error', duration: 0, actions: acts });
      }
    } catch (e) { /* ignore */ }
  }

  // ★ 串行操作链：静默探测（打开面板复查徽章真值）与点击流共用——绝不并发撞壳层 _inFlight
  var _interpOpChain = Promise.resolve();

  function _interpProbeOne(t) {
    var st = _interpState[t];
    var bridge = null;
    try { bridge = window.qqqideBridge && window.qqqideBridge.sysPy; } catch (e) { /* ignore */ }
    if (!bridge || !bridge.check || !st || st.busy) return Promise.resolve();
    try {
      return Promise.resolve(bridge.check(t)).then(function (res) {
        if (res && res.ok && !st.busy) {
          var next = res.mode || '';
          if (st.mode !== next) {
            st.mode = next;
            if (_$panel && _$overlay && _$overlay.style.display !== 'none') _renderPanel();
          }
          // ★ 兜底归一（2026-10-02）：用户选完「始终」但引导轮询已过期（未走 finalize）→
          //   命令仍是直连式（窗口不关特性缺失）→ 静默补一次 finalize（幂等；包裹式含 cmd.exe 即跳过）
          if (next === 'ours' && t === 'node'
            && typeof res.aq === 'string' && res.aq.length > 0
            && res.aq.toLowerCase().indexOf('cmd.exe') < 0
            && bridge.finalize) {
            try { Promise.resolve(bridge.finalize('node')).then(function () { }, function () { }); } catch (e2) { /* ignore */ }
          }
        }
      }, function () { /* silent */ });
    } catch (e) { return Promise.resolve(); }
  }

  function _interpSilentProbe() {
    _interpOpChain = _interpOpChain
      .then(function () { return _interpProbeOne('python'); }, function () { return _interpProbeOne('python'); })
      .then(function () { return _interpProbeOne('node'); }, function () { return _interpProbeOne('node'); });
  }

  function _onInterpClick(t) {
    var st = _interpState[t];
    // ★ 跨域互斥（2026-10-10）：文件关联〔设为默认〕进行中禁点——防两域并发写同一默认槽位
    if (!st || st.busy || _faBusy) return;
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    var bridge = null;
    try { bridge = window.qqqideBridge && window.qqqideBridge.sysPy; } catch (e) { /* ignore */ }
    if (!bridge || !bridge.check || !bridge.apply || !bridge.remove) {
      _interpSetState(t, false, 'idle');
      _interpFailQoast(t, 'bridge', _i(pfx + 'errBridge', (t === 'node') ? '需重启本窗口后可用（Node）' : '需重启本窗口后可用（Python）'), null);
      return;
    }
    _interpSetState(t, true, 'checking');
    // ★ 零边界漏洞（2026-09-26）：同步异常也复位 busy + 可见失败——操作链绝不粘死
    var _guarded = function () {
      try { return _interpClickFlow(bridge, t); }
      catch (e) { _interpSetState(t, false, 'idle'); _interpFailQoast(t, 'flow', _interpFailPre(t) + _i(pfx + 'errGeneric', '未知错误'), null); return null; }
    };
    _interpOpChain = _interpOpChain.then(_guarded, _guarded);
  }

  function _interpClickFlow(bridge, t) {
    var st = _interpState[t];
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    return bridge.check(t).then(function (res) {
      if (!res || !res.ok) { _interpSetState(t, false, 'idle'); _interpFailQoast(t, 'check', _interpFailPre(t) + _interpErrText(t, res && res.code), res); return; }
      if (res.mode) st.mode = res.mode;
      if (res.mode === 'unsupported') { _interpSetState(t, false, 'idle'); _interpFailQoast(t, 'check', _interpFailPre(t) + _interpErrText(t, 'unsupported'), res); return; }
      // 已是我们的（选中态）→ 解除流程：必出「取消作为系统 xx 解释器」确认 → 纯清空
      if (res.mode === 'ours') {
        // ★ 链式串行（2026-09-26）：确认框与解除执行全部 return 入链——等待期间任何新操作排队，零并发
        return _interpAsk(t, 'remove').then(function (go) {
          if (!go) { _interpSetState(t, false, 'idle'); return; }
          return _interpRemove(bridge, t);
        });
      }
      if (!res.exeOk) { _interpSetState(t, false, 'idle'); _interpFailQoast(t, 'check', _i(pfx + (t === 'node' ? 'errNoNode' : 'errNoPython'), t === 'node' ? '内置 Node 未就绪' : '内置 Python 未就绪'), res); return; }
      // 系统已有其他解释器（已设过 PATH / 已能双击打开）→ 二次确认「将覆盖」；否则直接干
      if (res.mode === 'other') {
        return _interpAsk(t, 'override').then(function (go) {
          if (!go) { _interpSetState(t, false, 'idle'); return; }
          return _interpApply(bridge, t, res.mode);
        });
      }
      return _interpApply(bridge, t, res.mode);
    }, function () { _interpSetState(t, false, 'idle'); _interpFailQoast(t, 'check', _interpFailPre(t) + _i(pfx + 'errGeneric', '未知错误'), null); });
  }

  function _interpRemove(bridge, t) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    _interpSetState(t, true, 'removing');
    return bridge.remove(t).then(function (res) {
      if (res && res.ok) {
        _interpState[t].mode = '';
        // ★ 用户定案（2026-09-26 晚）：一切结果消息都做成 qoast——面板零行内文字/零跳动
        _interpSetState(t, false, 'idle');
        _pyQoast(_i(pfx + 'okRemove', (t === 'node') ? '✅ 已解除：内置 Node 不再作为系统解释器' : '✅ 已解除：内置 Python 不再作为系统解释器'), 'success');
        _interpSilentProbe();   // 真值复查（徽章/状态随真值收敛）
      } else {
        _interpSetState(t, false, 'idle');
        _interpFailQoast(t, 'remove', _interpRemPre(t) + _interpErrText(t, res && res.code), res);
      }
    }, function () {
      _interpSetState(t, false, 'idle');
      _interpFailQoast(t, 'remove', _interpRemPre(t) + _i(pfx + 'errGeneric', '未知错误'), null);
    });
  }

  function _interpApply(bridge, t, mode) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    var isNode = (t === 'node');
    _interpSetState(t, true, 'applying');
    return bridge.apply(t).then(function (res) {
      if (res && res.ok) {
        _interpState[t].mode = 'ours';
        var okMsg = (mode === 'ours')
          ? _i(pfx + 'okRefresh', isNode ? '✅ 已刷新：内置 Node 已接管 .js' : '✅ 已刷新：内置 Python 已接管 .py')
          : _i(pfx + 'ok', isNode ? '✅ 已设置：双击 .js 由内置 Node 运行' : '✅ 已设置：双击 .py 由内置 Python 运行');
        // ★ 用户定案（2026-09-26 晚）：一切结果消息都做成 qoast——面板零行内文字/零跳动
        _interpSetState(t, false, 'idle');
        _pyQoast(okMsg, 'success');
        _interpSilentProbe();   // 真值复查（徽章随真值收敛）
      } else {
        // ★ 引导流（2026-10-02）：系统「用户选择保护」拦截（Win11 .js 实测）→ 自动注册 + 拉起系统选择窗口 + 轮询自动检测
        if (res && res.blocked && bridge.picker) { return _interpGuide(bridge, t); }
        _interpSetState(t, false, 'idle');
        _interpFailQoast(t, 'apply', _interpFailPre(t) + _interpErrText(t, res && res.code), res);
      }
    }, function () {
      _interpSetState(t, false, 'idle');
      _interpFailQoast(t, 'apply', _interpFailPre(t) + _i(pfx + 'errGeneric', '未知错误'), null);
    });
  }

  // ── ★ 引导流（2026-10-02 用户定案）——系统级「用户选择保护」拦截时的唯一出路 ──
  //   Win11 25H2 起部分扩展名（.js 实测）受 Windows 用户选择保护：程序写入一律被系统无视
  //   （UAC 亦无意义），只有用户亲手在系统窗口里选一次才永久生效——无法绕过，禁尝试伪造。
  //   本流把一切自动化到极限：注册系统级应用（选择窗口里可见「Node (qd)」/「Python (qd)」）
  //   → 自动拉起系统选择窗口 → 常驻指引（选它 → 点「始终」）→ 轮询自动检测 → 完工 finalize 命令归一。
  var _interpGuideTimer = { python: null, node: null };
  var _interpGuideQoast = { python: null, node: null };
  var _interpGuideInfo = { python: null, node: null };   // picker 返回：{ sample（桌面样例路径）, exe（解释器路径） }

  function _interpGuideDismiss(t) {
    var q = _interpGuideQoast[t];
    if (q && typeof q.dismiss === 'function') { try { q.dismiss(); } catch (e) { /* ignore */ } }
    _interpGuideQoast[t] = null;
  }

  function _interpGuideQoastShow(t, isWait) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    var isNode = (t === 'node');
    var txt;
    if (isWait) {
      txt = _i(pfx + 'guideWait', isNode
        ? '还没检测到完成：双击桌面「qqqide-setup.js」→ 选「Node (qd)」→ 点「始终」。列表里没有它？点「在电脑上选择应用」→ 点「复制路径」→ 粘贴 → 回车'
        : '还没检测到完成：双击桌面「qqqide-setup.py」→ 选「Python (qd)」→ 点「始终」。列表里没有它？点「在电脑上选择应用」→ 点「复制路径」→ 粘贴 → 回车');
    } else {
      txt = _i(pfx + 'guide', isNode
        ? '🛡️ 系统保护机制：双击桌面上的「qqqide-setup.js」→ 在窗口里选「Node (qd)」→ 点「始终」（只此一次，永久生效）'
        : '🛡️ 系统保护机制：双击桌面上的「qqqide-setup.py」→ 在窗口里选「Python (qd)」→ 点「始终」（只此一次，永久生效）');
    }
    _interpGuideDismiss(t);
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) {
        _interpGuideQoast[t] = window.qqqideQoast.show(txt, {
          type: 'info',
          duration: 0,
          actions: [{
            label: _i('settings.sysInterp.guideCopy', '复制路径'),
            onClick: function () { _interpGuideCopyPath(t); }
          }, {
            label: _i('settings.sysInterp.guideRecheck', '重新检查'),
            onClick: function () { _interpGuideRecheck(t); }
          }]
        });
      }
    } catch (e) { /* ignore */ }
  }

  function _interpGuideStop(t) {
    if (_interpGuideTimer[t]) { clearInterval(_interpGuideTimer[t]); _interpGuideTimer[t] = null; }
  }

  function _interpGuideFail(t, res) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    _interpGuideStop(t);
    _interpSetState(t, false, 'idle');
    var manual = _i(pfx + 'errGuide', (t === 'node')
      ? '无法自动打开系统选择窗口——请双击桌面上的「qqqide-setup.js」，选「Node (qd)」并点「始终」'
      : '无法自动打开系统选择窗口——请双击桌面上的「qqqide-setup.py」，选「Python (qd)」并点「始终」');
    _interpFailQoast(t, 'picker', _interpFailPre(t) + manual, res || null);
  }

  function _interpPickOpen(bridge, t) {
    if (!bridge || !bridge.picker) { _interpGuideFail(t, null); return Promise.resolve(); }
    var p = null;
    try { p = bridge.picker(t); } catch (e) { p = null; }
    return Promise.resolve(p).then(function (res) {
      if (res && res.ok) {
        _interpGuideInfo[t] = { sample: String(res.sample || ''), exe: String(res.exePath || '') };
        _interpGuideQoastShow(t, false);
      }
      else { _interpGuideFail(t, res); }
    }, function () { _interpGuideFail(t, null); });
  }

  function _interpGuidePoll(t, bridge) {
    var pfx = (t === 'node') ? 'settings.nodeInterp.' : 'settings.pyInterp.';
    var isNode = (t === 'node');
    _interpGuideStop(t);
    var deadline = Date.now() + 150000;
    _interpGuideTimer[t] = setInterval(function () {
      if (Date.now() > deadline) {
        _interpGuideStop(t);
        _interpSetState(t, false, 'idle');
        _interpGuideQoastShow(t, true);
        return;
      }
      Promise.resolve().then(function () { return bridge.check(t); }).then(function (res) {
        if (res && res.ok && res.mode === 'ours') {
          _interpGuideStop(t);
          _interpState[t].mode = 'ours';
          _interpGuideDismiss(t);
          try {
            if (bridge.finalize) Promise.resolve(bridge.finalize(t)).then(function () { }, function () { });
          } catch (e2) { /* ignore */ }
          _interpSetState(t, false, 'idle');
          _pyQoast(_i(pfx + 'ok', isNode ? '✅ 已设置：双击 .js 由内置 Node 运行' : '✅ 已设置：双击 .py 由内置 Python 运行'), 'success');
          _interpSilentProbe();
        }
      }, function () { /* ignore */ });
    }, 2200);
  }

  function _interpGuide(bridge, t) {
    _interpSetState(t, true, 'guiding');
    _interpGuidePoll(t, bridge);
    return _interpPickOpen(bridge, t);
  }

  // 行动按钮「重新检查」= 重新起一段轮询等待（不重拉系统窗口——程序化拉起在受保护系统上不会显示，
  // 真实入口 = 桌面样例文件双击；重拉只会制造隐藏窗口噪声）
  function _interpGuideRecheck(t) {
    var b = null;
    try { b = window.qqqideBridge && window.qqqideBridge.sysPy; } catch (e) { b = null; }
    if (!b || !b.check) { return; }
    _interpSetState(t, true, 'guiding');
    _interpGuidePoll(t, b);
  }

  // 行动按钮「复制路径」= 复制内置解释器 exe 路径（用户在系统窗口走「在电脑上选择应用」时粘贴用）
  function _interpGuideCopyPath(t) {
    var info = _interpGuideInfo[t];
    var exe = (info && info.exe) ? String(info.exe) : '';
    if (!exe) {
      _pyQoast(_i('settings.sysInterp.copyFail', '复制失败，请截图反馈'), 'error');
      return;
    }
    _interpClipWrite(exe, function (ok) {
      _pyQoast(ok
        ? _i('settings.sysInterp.pathCopied', '已复制解释器路径——粘贴到「在电脑上选择应用」的文件名框即可')
        : _i('settings.sysInterp.copyFail', '复制失败，请截图反馈'), ok ? 'success' : 'error');
    });
  }

  // 内置确认弹框（first-run 同款：CSS 变量自适应 / 主操作左 / Esc=取消 / 语言切换实时刷新 / 防重入）
  //   titleText = 标题行（「你选择了「…」」——关于啥滴目标，Node/Python 恒可分辨）；bodyText = 正文行（可选，如「将覆盖当前系统解释器」）
  function _interpConfirm(titleText, bodyText) {
    return new Promise(function (resolve) {
      if (_pyConfirmOv) { resolve(false); return; }
      var ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.45);z-index:1000001;display:flex;align-items:center;justify-content:center;';
      var panel = document.createElement('div');
      panel.style.cssText = 'width:420px;max-width:92vw;box-sizing:border-box;background:var(--background-color);color:var(--text-primary);border:1px solid var(--border-strong);border-radius:10px;box-shadow:0 12px 48px rgba(0,0,0,0.5);padding:26px 28px 20px;font-size:14px;line-height:1.7;';
      var h = document.createElement('div');
      h.style.cssText = 'font-size:15px;font-weight:600;margin:0;text-align:center;white-space:pre-line;';
      var b = document.createElement('div');
      b.style.cssText = 'font-size:13px;margin:8px 0 0;text-align:left;white-space:pre-line;color:var(--text-secondary);';
      var btnOk = document.createElement('button');
      btnOk.type = 'button';
      btnOk.style.cssText = 'padding:7px 20px;border:1px solid var(--border-strong);border-radius:6px;background:transparent;color:var(--text-secondary);font-size:13px;';
      var btnCancel = document.createElement('button');
      btnCancel.type = 'button';
      btnCancel.style.cssText = btnOk.style.cssText;
      function _fill() {
        h.textContent = titleText || _i('settings.sysInterp.confirmTitle', '将覆盖当前系统解释器');
        var _bd = bodyText || '';
        b.textContent = _bd;
        b.style.display = _bd ? '' : 'none';
        btnOk.textContent = _i('settings.sysInterp.confirmOk', '确认');
        btnCancel.textContent = _i('settings.sysInterp.confirmCancel', '取消');
      }
      _fill();
      function _close(result) {
        document.removeEventListener('keydown', _onKey, true);
        window.removeEventListener('qqq-lang-change', _fill);
        if (_pyConfirmOv && _pyConfirmOv.parentNode) { try { _pyConfirmOv.parentNode.removeChild(_pyConfirmOv); } catch (e) { /* ignore */ } }
        _pyConfirmOv = null;
        resolve(result);
      }
      var _onKey = function (e) { if (e && e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); _close(false); } };
      btnOk.addEventListener('click', function (e) { e.stopPropagation(); _close(true); });
      btnCancel.addEventListener('click', function (e) { e.stopPropagation(); _close(false); });
      document.addEventListener('keydown', _onKey, true);
      window.addEventListener('qqq-lang-change', _fill);
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;margin-top:44px;';   // 用户定案：消息与按钮间两换行（≈2 行高）
      row.appendChild(btnOk);      // 布局与 first-run 一致：主操作在左
      row.appendChild(btnCancel);
      panel.appendChild(h);
      panel.appendChild(b);
      panel.appendChild(row);
      ov.appendChild(panel);
      document.body.appendChild(ov);
      _pyConfirmOv = ov;
    });
  }

  // ★ 确认框出口（按钮与 AI 工具链 sys_python / sys_node 共用同一弹框）：
  //   kind='override' → 标题「你选择了「做系统 xx 解释器」」+ 正文「将覆盖当前系统解释器」；
  //   kind='remove'   → 标题「你选择了「取消作为系统 xx 解释器」」（标题行恒标清目标）
  function _interpAsk(t, kind) {
    var pfx = 'settings.' + (t === 'node' ? 'nodeInterp.' : 'pyInterp.');
    var isNode = (t === 'node');
    if (kind === 'remove') {
      return _interpConfirm(_i(pfx + 'confirmRemovePick', isNode ? '你选择了「取消作为系统 Node 解释器」' : '你选择了「取消作为系统 Python 解释器」'));
    }
    return _interpConfirm(
      _i(pfx + 'confirmPick', isNode ? '你选择了「做系统 Node 解释器」' : '你选择了「做系统 Python 解释器」'),
      _i('settings.sysInterp.confirmTitle', '将覆盖当前系统解释器')
    );
  }
  try { window.qqqSysInterpConfirm = _interpConfirm; } catch (_) { /* ignore */ }
  try { window.qqqSysPyConfirm = _interpConfirm; } catch (_) { /* ignore */ }
  try { window.qqqSysInterpAsk = _interpAsk; } catch (_) { /* ignore */ }

  // ── ★ 文件关联（文本/代码 · 编辑器域，2026-10-07）──
  //   语义与系统解释器行同哲学：单向可反复——不打勾/无状态角标/无解除；按钮恒 = 「设为默认」，
  //   可一遍又一遍重夺。结果消息恒走 qoast（面板零行内文字）；partial 带〔打开系统设置〕兜底。
  //   ★ 解释器族跳过（2026-10-10 用户定案）：点击时逐族实时查真值（sysPy.check，与解释器行同源）——
  //   .py/.pyw 已由系统 Python 接管 / .js/.mjs/.cjs 已由系统 Node 接管 → 该整族剔除不夺
  //   （确认框与结果如实报跳过数）；真值无法确认 → 如实取消（禁静默误夺）；反向点解释器恒可夺回。
  var _FA_INTERP_FAMILIES = [
    { target: 'python', exts: ['.py', '.pyw'] },
    { target: 'node', exts: ['.js', '.mjs', '.cjs'] }
  ];
  var _FA_TOTAL = 72;   // 目录未就绪时的回退基数（真值恒以壳层目录为准）
  // 组名中文回退（短标签；真值仍以 zh.json 为准，其余语言部署链自动翻译）
  var _FA_GROUP_LABEL = { text: '文本 / 标记', config: '配置 / 数据', web: 'Web', lang: '编程语言', misc: '查询 / 构建 / 其他' };

  // ── ★ 文件关联明细（`1 by 1`，同音量卡片）──
  //   一勾选 = 是否参与本族（不参与 = 不注册候选面、不夺默认、已是 qd 默认的立即归还给系统）。
  //   目录/偏好唯一持有者 = 壳层（bridge.editorCatalog / setEditorOff）；本模块只做展示与提交。
  //   点击只改本地 + 防抖提交（壳层落盘后归还掉队者并重注册），完成后再回读真值角标——
  //   禁每点一次跑一次全链（72 项逐个点 = 72 次注册风暴），也禁把偏好存在渲染层（会被启动自愈覆盖）。
  function _faBridge() {
    try { return (window.qqqideBridge && window.qqqideBridge.fileAssoc) || null; } catch (e) { return null; }
  }
  function _faOffSet() {
    var m = {};
    var off = (_faCatalog && _faCatalog.off) || [];
    for (var i = 0; i < off.length; i++) { m[String(off[i]).toLowerCase()] = true; }
    return m;
  }
  function _faActiveCount() {
    if (!_faCatalog || !_faCatalog.exts || !_faCatalog.exts.length) return _FA_TOTAL;
    var off = _faOffSet();
    var n = 0;
    for (var i = 0; i < _faCatalog.exts.length; i++) { if (!off[_faCatalog.exts[i].toLowerCase()]) n++; }
    return n;
  }
  function _faGroupOf(id) {
    var gs = (_faCatalog && _faCatalog.groups) || [];
    for (var i = 0; i < gs.length; i++) { if (gs[i].id === id) return gs[i]; }
    return null;
  }
  function _faLoadCatalog(cb) {
    var b = _faBridge();
    if (!b || !b.editorCatalog) { if (cb) cb(); return; }
    Promise.resolve(b.editorCatalog()).then(function (c) {
      if (c && c.exts && c.exts.length) { _faCatalog = c; }
      if (cb) cb();
    }, function () { if (cb) cb(); });
  }
  function _faRefreshStates() {
    if (!_fa1x1Open || _faStateBusy) return;
    var b = _faBridge();
    if (!b || !b.editorState) return;
    _faStateBusy = true;
    Promise.resolve(b.editorState()).then(function (r) {
      _faStateBusy = false;
      _faStates = (r && r.ok && r.states) ? r.states : null;
      _faRenderCard();
    }, function () { _faStateBusy = false; });
  }
  function _faCommitOff(map) {
    if (!_faCatalog || _faBusy) return;   // 夺默认进行中：写同一批槽位 → 禁并发
    var all = _faCatalog.exts || [];
    var off = [];
    for (var i = 0; i < all.length; i++) { var l = all[i].toLowerCase(); if (map[l]) off.push(l); }
    _faCatalog.off = off;
    _faSeq++;             // 新一批：在飞那批回来时看到序号变了就不会写本地真相
    _faSyncing = true;
    _faRenderCard();
    clearTimeout(_faSyncTimer);
    _faSyncTimer = setTimeout(function () { _faSyncFlush(); }, 700);
  }
  function _faSyncFlush() {
    _faSyncTimer = null;
    var b = _faBridge();
    if (!b || !b.setEditorOff) { _faSyncing = false; _faRenderCard(); return; }
    var off = (_faCatalog && _faCatalog.off) ? _faCatalog.off.slice() : [];
    var seq = _faSeq;     // 本批序号（见下：回来时变了就不写本地真相）
    Promise.resolve(b.setEditorOff(off)).then(function (r) {
      if (seq !== _faSeq) { return; }   // 用户在等在期间又改了勾选 → 交给后一批落定（禁旧值覆盖新勾选）
      _faSyncing = false;
      if (!r || !r.ok) {
        // r.off 存在 = 壳层偏好已落盘，只是系统侧写入未完成（下次启动自愈重试）—— 报「已保存」才诚实
        if (r && r.off) {
          if (_faCatalog) _faCatalog.off = r.off;
          _pyQoast(_i('settings.faEditor.syncPartial', '偏好已保存；系统写入未完成（{e}），下次启动会自动重试', { e: (r.code || '?') }), 'warning');
          _faRenderCard();
          return;
        }
        _pyQoast(_i('settings.faEditor.syncFail', '保存失败：{e}', { e: (r && (r.code || r.reason)) || '?' }), 'error');
        _faLoadCatalog(function () { _faRenderCard(); _faRefreshStates(); });   // 回读壳层真值（禁本地假态残存）
        return;
      }
      if (r.off && _faCatalog) _faCatalog.off = r.off;
      var n = (r.released && r.released.length) || 0;
      if (n > 0) _pyQoast(_i('settings.faEditor.released', '已归还 {n} 类给系统', { n: n }), 'success');
      _faRenderCard();
      _faRefreshStates();
    }, function () {
      if (seq !== _faSeq) { return; }
      _faSyncing = false;
      _pyQoast(_i('settings.faEditor.syncFail', '保存失败：{e}', { e: 'bridge' }), 'error');
      _faRenderCard();
    });
  }
  function _faToggleExt(ext) {
    if (!_faCatalog) return;
    var l = String(ext).toLowerCase();
    var off = _faOffSet();
    if (off[l]) { delete off[l]; } else { off[l] = true; }
    _faCommitOff(off);
  }
  function _faToggleGroup(gid, on) {
    var g = _faGroupOf(gid);
    if (!g) return;
    var off = _faOffSet();
    for (var i = 0; i < g.exts.length; i++) {
      var l = g.exts[i].toLowerCase();
      if (on) { delete off[l]; } else { off[l] = true; }
    }
    _faCommitOff(off);
  }
  function _faSetAll(on) {
    if (!_faCatalog) return;
    // 全不选 = 整族归还（可见的系统级变动）→ 内置弹框二次确认；全选零风险直做
    if (on) { _faCommitOff({}); return; }
    var n = _faCatalog.exts.length;
    _interpConfirm(
      _i('settings.faEditor.confirmNoneTitle', '你选择了「全部不参与」'),
      _i('settings.faEditor.confirmNoneBody', '这 {n} 类会从「打开方式」列表里移除；当前由 qd 打开的类型会立即归还给系统（双击回到系统默认程序）。随时可在 1 by 1 里勾回来，再点〔设为默认〕夺回。', { n: n })
    ).then(function (go) {
      if (!go) return;
      var off = {};
      for (var i = 0; i < _faCatalog.exts.length; i++) { off[_faCatalog.exts[i].toLowerCase()] = true; }
      _faCommitOff(off);
    });
  }
  // 勾标记（图标唯一真源 qqq-icons；缺图时留等宽空格——不抢对齐）
  function _faTick(color) {
    var ic = window.qqqIcons;
    if (ic && ic.has && ic.has('check')) {
      return '<span class="' + ic.cls('check') + '" style="width:13px; height:13px; color:' + color + '; flex-shrink:0;"></span>';
    }
    return '<span style="width:13px; height:13px; flex-shrink:0;"></span>';
  }
  // 卡片内容（原地重绘单元：只换 #qqq-fa-card 的 innerHTML，不整面板重渲染——防拉杆/滚动跳）
  function _faCardInner() {
    var t = _faTheme || { isDark: false, bg: '#fdf6e3', text: '#656360', textDim: '#a8a6a2', textOff: '#8c8578', border: '#d3c6aa', accent: '#d99325', tint: 'rgba(217,147,37,0.14)', green: '#859900' };
    var text = t.text, textDim = t.textDim, border = t.border, accent = t.accent, green = t.green;
    var isDark = !!t.isDark, textOff = t.textOff || textDim, tint = t.tint || 'rgba(217,147,37,0.14)';
    var OFF_LINE = isDark ? '#767068' : '#b3aca0';   // 未选中描边（灰虚）
    var off = _faOffSet();
    var all = (_faCatalog && _faCatalog.exts) || [];
    var groups = (_faCatalog && _faCatalog.groups) || [];
    var on = 0;
    for (var i = 0; i < all.length; i++) { if (!off[all[i].toLowerCase()]) on++; }
    var taken = 0;
    if (_faStates) { for (var tk in _faStates) { if (_faStates[tk] === 'taken') taken++; } }
    var h = '';
    h += '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:3px;">';
    h += '<span style="font-size:13px; font-weight:bold; color:' + text + ';">' + _i('settings.faEditor.cardTitle', '文件关联明细') + '</span>';
    h += '<span style="display:flex; align-items:center; gap:10px; min-width:0;">';
    h += '<span style="font-size:11px; color:' + textDim + '; white-space:nowrap;">' + _i('settings.faEditor.count', '已选 {n}/{m}', { n: on, m: all.length })
      + (taken ? _i('settings.faEditor.countTaken', ' · 已接管 {k}', { k: taken }) : '') + '</span>';
    if (_faSyncing) h += '<span style="font-size:11px; color:' + accent + '; white-space:nowrap;">' + _i('settings.faEditor.syncing', '同步中…') + '</span>';
    h += '<a href="javascript:void(0)" class="qqq-fa-all" style="font-size:12px; color:' + accent + '; text-decoration:underline;">' + _i('settings.faEditor.all', '全选') + '</a>';
    h += '<a href="javascript:void(0)" class="qqq-fa-none" style="font-size:12px; color:' + accent + '; text-decoration:underline;">' + _i('settings.faEditor.none', '全不选') + '</a>';
    h += '</span></div>';
    h += '<div style="font-size:11px; color:' + textDim + '; line-height:1.45; margin-bottom:8px; white-space:normal;">' + _i('settings.faEditor.cardHint', '勾选 = 参与〔设为默认〕；取消勾选 = 不参与（已是 qd 默认的立即归还给系统）') + '</div>';
    if (!_faCatalog) {
      var _nb = _faBridge();
      h += '<div style="font-size:11px; color:' + textDim + ';">'
        + ((_nb && _nb.editorCatalog) ? _i('settings.faEditor.loading', '加载中…') : _i('settings.faEditor.needRestart', '需重启本窗口后可用'))
        + '</div>';
      return h;
    }
    for (var gi = 0; gi < groups.length; gi++) {
      var g = groups[gi];
      var gOn = 0;
      for (var j = 0; j < g.exts.length; j++) { if (!off[g.exts[j].toLowerCase()]) gOn++; }
      h += '<div style="margin-bottom:7px;">';
      h += '<label style="display:flex; align-items:center; gap:6px; cursor:pointer; user-select:none; margin-bottom:4px;">';
      h += '<input type="checkbox" class="qqq-fa-grp" data-fa-grp="' + g.id + '"' + (gOn === g.exts.length ? ' checked' : '') + ' style="margin:0; width:15px; height:15px; accent-color:' + accent + '; flex-shrink:0;">';
      h += '<span style="font-size:13px; font-weight:bold; color:' + text + ';">' + _i('settings.faEditor.group.' + g.id, _FA_GROUP_LABEL[g.id] || g.id) + '</span>';
      h += '<span style="font-size:11px; color:' + textDim + ';">' + gOn + '/' + g.exts.length + '</span>';
      h += '</label>';
      h += '<div style="display:flex; flex-wrap:wrap; gap:5px;">';
      for (var ci = 0; ci < g.exts.length; ci++) {
        var e = g.exts[ci], el = e.toLowerCase();
        var isOn = !off[el];
        var st = _faStates ? _faStates[el] : '';
        var tip = e + ' · ' + (isOn ? _i('settings.faEditor.legendOn', '参与') : _i('settings.faEditor.legendOff', '不参与'))
          + (st === 'taken' ? (' · ' + _i('settings.faEditor.stateTaken', '当前是 qd 打开'))
            : (st === 'cand' ? (' · ' + _i('settings.faEditor.stateCand', '在「打开方式」列表')) : ''));
        // ★ 选择态四通道（一眼可辨）：勾标记 + 橙实描边 + 橙底 + 深色粗体字；未选中 = 灰虚线 + 无底 + 灰字（勾位留空对齐）
        //   系统真值 = 末端小方块（实心绿 = 当前真是 qd 打开 / 空心绿 = 仅在候选面）——方块与勾不同形，禁混读
        var tick = isOn ? _faTick(accent) : '<span style="width:13px; height:13px; flex-shrink:0;"></span>';
        var mark = st === 'taken'
          ? '<span style="width:8px; height:8px; background:' + green + '; flex-shrink:0;"></span>'
          : (st === 'cand' ? '<span style="width:8px; height:8px; border:2px solid ' + green + '; box-sizing:border-box; flex-shrink:0;"></span>' : '');
        h += '<a href="javascript:void(0)" class="qqq-fa-chip" data-fa-ext="' + e + '" title="' + tip.replace(/"/g, '&quot;') + '" style="display:inline-flex; align-items:center; gap:5px; font-size:12px; font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji; line-height:1.7; padding:2px 8px 2px 6px; border-radius:4px; text-decoration:none; white-space:nowrap; cursor:pointer; border:1px '
          + (isOn ? 'solid ' + accent : 'dashed ' + OFF_LINE) + '; background:' + (isOn ? tint : 'transparent') + '; color:' + (isOn ? text : textOff) + '; font-weight:' + (isOn ? '600' : '400') + ';">'
          + tick + e + mark
          + '</a>';
      }
      h += '</div></div>';
    }
    // ★ 图例（灯泡 = 选择态；方块 = 系统真值）——防止把真值方块读成开关
    h += '<div style="display:flex; align-items:center; flex-wrap:wrap; gap:12px; font-size:11px; color:' + textDim + '; line-height:1.6; margin-top:8px; padding-top:7px; border-top:1px dashed ' + border + ';">';
    h += '<span style="display:inline-flex; align-items:center; gap:4px;">' + _faTick(accent) + _i('settings.faEditor.legendOn', '参与') + '</span>';
    h += '<span style="display:inline-flex; align-items:center; gap:4px;"><span style="width:11px; height:11px; border:1px dashed ' + OFF_LINE + '; box-sizing:border-box;"></span>' + _i('settings.faEditor.legendOff', '不参与') + '</span>';
    h += '<span style="display:inline-flex; align-items:center; gap:5px;"><span style="width:8px; height:8px; background:' + green + ';"></span>' + _i('settings.faEditor.legendTaken', '当前真的是 qd 打开') + '</span>';
    h += '<span style="display:inline-flex; align-items:center; gap:5px;"><span style="width:8px; height:8px; border:2px solid ' + green + '; box-sizing:border-box;"></span>' + _i('settings.faEditor.legendCand', '仅在「打开方式」列表') + '</span>';
    h += '</div>';
    h += '<div style="font-size:10px; color:' + textDim + '; line-height:1.45; margin-top:4px; white-space:normal;">' + _i('settings.faEditor.interpNote', '.py/.pyw 与 .js/.mjs/.cjs 若已由系统解释器接管，点〔设为默认〕时自动跳过（不夺）') + '</div>';
    return h;
  }
  function _faRenderCard() {
    var card = document.getElementById('qqq-fa-card');
    if (!card) return;
    card.innerHTML = _faCardInner();
    _faBindCard(card);
  }
  function _faBindCard(card) {
    if (!card) return;
    var grps = card.querySelectorAll('.qqq-fa-grp');
    for (var i = 0; i < grps.length; i++) {
      (function (box) {
        var g = _faGroupOf(box.getAttribute('data-fa-grp'));
        if (g) {
          var off = _faOffSet(), n = 0;
          for (var j = 0; j < g.exts.length; j++) { if (!off[g.exts[j].toLowerCase()]) n++; }
          box.indeterminate = (n > 0 && n < g.exts.length);   // 部分勾选 = 半选态
        }
        box.addEventListener('change', function () { _faToggleGroup(box.getAttribute('data-fa-grp'), box.checked); });
      })(grps[i]);
    }
    var chips = card.querySelectorAll('.qqq-fa-chip');
    for (var k = 0; k < chips.length; k++) {
      (function (el) {
        el.addEventListener('click', function (e) { if (e) e.preventDefault(); _faToggleExt(el.getAttribute('data-fa-ext')); });
      })(chips[k]);
    }
    var a = card.querySelector('.qqq-fa-all');
    if (a) a.addEventListener('click', function (e) { if (e) e.preventDefault(); _faSetAll(true); });
    var n2 = card.querySelector('.qqq-fa-none');
    if (n2) n2.addEventListener('click', function (e) { if (e) e.preventDefault(); _faSetAll(false); });
  }

  function _faTryCheck(sysB, target, tries) {
    var p = null;
    try { p = sysB.check(target); } catch (e) { return Promise.resolve(null); }
    return Promise.resolve(p).then(function (res) {
      if (res && res.ok !== true && res.code === 'busy' && tries > 0) {
        return new Promise(function (r) { setTimeout(r, 700); }).then(function () { return _faTryCheck(sysB, target, tries - 1); });
      }
      return res;
    }, function () { return null; });
  }

  function _onFaClick() {
    // ★ 跨域互斥（2026-10-10）：任一解释器目标操作/引导中禁点——防并发写同槽位（含引导期中途完成）
    if (_faBusy || _interpState.python.busy || _interpState.node.busy) return;
    var bridge = null;
    try { bridge = window.qqqideBridge && window.qqqideBridge.fileAssoc; } catch (e) { /* ignore */ }
    if (!bridge || !bridge.applyEditor) {
      _pyQoast(_i('settings.faEditor.needRestart', '需重启本窗口后可用'), 'error');
      return;
    }
    var sysB = null;
    try { sysB = window.qqqideBridge && window.qqqideBridge.sysPy; } catch (e) { /* ignore */ }
    var canCheck = !!(sysB && typeof sysB.check === 'function');
    _faBusy = true;
    _renderPanel();
    var _probe = canCheck
      ? _faTryCheck(sysB, 'python', 3).then(function (rp) {
          return _faTryCheck(sysB, 'node', 3).then(function (rn) { return [rp, rn]; });
        })
      : Promise.resolve(null);
    _probe.then(function (rs) {
      var skip = [];
      if (canCheck) {
        var unknown = false;
        for (var i = 0; i < rs.length; i++) { if (!rs[i] || rs[i].ok !== true) unknown = true; }
        if (unknown) {
          _faBusy = false;
          _renderPanel();
          _pyQoast(_i('settings.faEditor.checkFail', '无法确认系统解释器状态，请稍后重试'), 'error');
          return;
        }
        for (var j = 0; j < _FA_INTERP_FAMILIES.length; j++) {
          if (rs[j].mode === 'ours') { skip = skip.concat(_FA_INTERP_FAMILIES[j].exts); }
        }
      }
      // ★ 参与族计数以壳层目录为准（1 by 1 不参与的已在壳层剔除；此处只管解释器跳过数）
      var activeN = _faActiveCount();
      if (activeN <= 0) {
        _faBusy = false;
        _renderPanel();
        _pyQoast(_i('settings.faEditor.noneSelected', '没有勾选任何类型——可在 1 by 1 里勾回来'), 'error');
        return;
      }
      var take = Math.max(0, activeN - skip.length);
      if (take <= 0) {
        _faBusy = false;
        _renderPanel();
        _pyQoast(_i('settings.faEditor.allSkipped', '勾选的类型都已由系统解释器接管，无需设置'), 'info');
        return;
      }
      var body = skip.length
        ? _i('settings.faEditor.confirmBodySkip', '将接管 {n} 类文本/代码的默认打开方式：双击直接用 qd 打开。（{k} 类已由系统解释器接管，保持双击运行）', { n: take, k: skip.length })
        : _i('settings.faEditor.confirmBody', '将接管 {n} 类文本/代码的默认打开方式：双击直接用 qd 打开。', { n: take });
      _interpConfirm(_i('settings.faEditor.confirmTitle', '你选择了「将 qd 设为默认打开方式」'), body).then(function (go) {
        if (!go) { _faBusy = false; _renderPanel(); return; }
        Promise.resolve(bridge.applyEditor(skip)).then(function (r) {
          _faBusy = false;
          _renderPanel();
          if (!r || !r.ok) {
            if (r && r.code === 'unsupported') { _pyQoast(_i('settings.faEditor.unsupported', '当前系统暂不支持此功能'), 'error'); }
            else { _pyQoast(_i('settings.faEditor.fail', '操作失败：{e}', { e: (r && (r.code || r.reason)) || '?' }), 'error'); }
            return;
          }
          var taken = r.taken || 0, total = r.total || 0;
          var skippedN = (r.skipped && r.skipped.length) || 0;
          if (total > 0 && taken >= total) {
            _pyQoast(skippedN
              ? _i('settings.faEditor.okAllSkip', '已接管 {n} 类文本/代码格式 ✓；{k} 类保持双击运行（系统解释器）', { n: total, k: skippedN })
              : _i('settings.faEditor.okAll', '已接管 {n} 类文本/代码格式 ✓', { n: total }), 'success');
          } else {
            try {
              window.qqqideQoast.show(skippedN
                ? _i('settings.faEditor.okPartialSkip', '已接管 {n}/{m} 类；{k} 类保持双击运行（系统解释器）；其余被系统保护拦截', { n: taken, m: total, k: skippedN })
                : _i('settings.faEditor.okPartial', '已接管 {n}/{m} 类；其余被系统保护拦截', { n: taken, m: total }), {
                type: 'warning', duration: 6000,
                actions: [{
                  label: _i('settings.faEditor.openSettings', '打开系统设置'),
                  onClick: function () { try { bridge.settings(); } catch (e2) { /* ignore */ } }
                }]
              });
            } catch (e2) { /* ignore */ }
          }
          _interpSilentProbe();   // 真值复查（双保险：解释器行徽章随真值收敛）
          _faRefreshStates();   // 明细角标随真值刷新（谁刚被接管一目了然）
        }, function () {
          _faBusy = false;
          _renderPanel();
          _pyQoast(_i('settings.faEditor.fail', '操作失败：{e}', { e: 'bridge' }), 'error');
        });
      });
    });
  }

  // ── 创建设置面板 DOM ──
  function _ensurePanel() {
    if (_$overlay) return;

    // 遮罩
    _$overlay = document.createElement('div');
    _$overlay.className = 'qqq-settings-overlay';
    _$overlay.style.cssText = 'display:none; position:fixed; top:0; left:0; right:0; bottom:0; background:rgba(0,0,0,0.45); z-index:9998;';
    _$overlay.addEventListener('click', function (e) {
      if (e.target === _$overlay) close();
    });

    // 面板
    _$panel = document.createElement('div');
    _$panel.className = 'qqq-settings-panel';
    _$panel.style.cssText = 'position:fixed; top:50%; left:50%; transform:translate(-50%,-50%); width:480px; max-width:90vw; max-height:80vh; overflow-y:auto; z-index:9999; padding:0; border-radius:6px; box-shadow:0 8px 32px rgba(0,0,0,0.35);';

    // 面板内容由 _renderPanel 生成
    _$overlay.appendChild(_$panel);
    document.body.appendChild(_$overlay);
  }

  var _activeTab = 'general'; // 'general' | 'advanced'
  var _sfxOpen = false;       // ★ 音效开关子卡片展开态（音量卡片的 1 by 1）
  var _floorCapHintOn = false;    // ★ 显示楼层 32/64（激活功能）未激活红字提示态（2026-09-05；64 档 2026-09-06）
  var _floorCapHintTimer = null;
  var _faBusy = false;        // ★ 文件关联〔设为默认〕进行中（编辑器域）
  // ★ 文件关联 `1 by 1` 明细（〔设为默认〕的展开体）：目录唯一真理源 = 壳层；角标真相 = 壳层真值快照
  var _fa1x1Open = false;
  var _faCatalog = null;      // { groups:[{id,exts}], exts:[], off:[], platform:'' }
  var _faStates = null;       // { ext: 'taken'|'cand'|'free' }（null = 未取/平台不支持）
  var _faStateBusy = false;
  var _faSyncTimer = null;
  var _faSyncing = false;
  var _faSeq = 0;             // ★ 提交序号：在飞 flush 回来时比对——旧结果禁覆盖更新的勾选
  var _faTheme = null;        // 卡片原地重绘用的面板配色（_renderPanel 每轮写入）
  // ★ 系统解释器状态（python/node 双目标；跨重渲染保留，唯一后端 shell/ipc-syspy.ts）
  var _interpState = {
    python: { busy: false, phase: 'idle', mode: '' },
    node: { busy: false, phase: 'idle', mode: '' }
  };
  var _pyConfirmOv = null;

  // ── ★ E-Flow 管理（文档地基：接管 / 体检 / 整理 / 取消）─────────────────
  //   逻辑一个字都不在这里：唯一内核 = eflow/eflow-core.js（EflowCore.run），与 AI 工具、命令行体检同一份。
  //   本面板只做三件事：读状态、发指令、把返回文本原样显示（禁在这里写预算常量、禁自己算字数）。
  var _eflowOpen = false;
  var _eflowBusy = false;
  var _eflowOut = '';        // 上一条指令的原始输出（含失败原因）
  var _eflowOutBad = false;
  var _eflowState = null;    // { on, doc, docPath, mode, root, err }
  var _eflowConfirm = null;  // { act:'on'|'off', at } —— 二次点击确认（4s 内有效）

  function _eflowBridge() { try { return window.qqqideBridge || null; } catch (_) { return null; } }
  // 官方文档：进系统外部浏览器（bridge.shell.openExternal，window.open 兜底）——与帮助菜单同一套口径
  function _eflowOpenDoc() {
    var lang = 'zh';
    try { if (window.i18n && window.i18n.getLang) lang = window.i18n.getLang() || 'zh'; } catch (_) { }
    var url = 'https://www.gh555.com/gaea/d/qqqide?lang=' + encodeURIComponent(lang) + '#docs/e-flow';
    try {
      var br = _eflowBridge();
      if (br && br.shell && typeof br.shell.openExternal === 'function') { br.shell.openExternal(url); return; }
    } catch (_) { }
    try { window.open(url, '_blank'); } catch (_) { }
  }
  function _eflowEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function _eflowRoot() {
    try { if (typeof window._workspaceRoot === 'string' && window._workspaceRoot) return window._workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, ''); } catch (_) { }
    try { if (window.__qqq_project_root) return String(window.__qqq_project_root).replace(/\\/g, '/').replace(/\/+$/, ''); } catch (_) { }
    return '';
  }
  async function _eflowDataRoot(bridge) {
    try {
      if (bridge && bridge.boot && bridge.boot.getInfo) {
        var bi = await bridge.boot.getInfo();
        if (bi && bi.userData) return String(bi.userData).replace(/\\/g, '/').replace(/\/+$/, '');
      }
    } catch (_) { }
    try {
      var r = await bridge.app.root();
      if (r) return String(r).replace(/\\/g, '/').replace(/\/+$/, '') + '/Data';
    } catch (_) { }
    return '';
  }
  // IO 适配器只有一个实现：EflowCore.bridgeIO（本面板不再自带一份）

  async function _eflowLoadState() {
    var st = { on: false, doc: false, docPath: '', mode: 'none', root: _eflowRoot(), err: '' };
    var bridge = _eflowBridge();
    if (!bridge || !bridge.fs || !bridge.fs.read) {
      st.err = _i('settings.eflow.noBridge', '当前客户端没有文件访问能力，管理不可用');
      _eflowState = st; return st;
    }
    try {
      var dr = await _eflowDataRoot(bridge);
      if (!dr) { st.err = _i('settings.eflow.noDataRoot', '拿不到用户级目录'); _eflowState = st; return st; }
      var gp = dr + '/alphal/eflow.json';
      var dp = dr + '/global.txt';
      st.docPath = dp;
      var raw = '';
      try { raw = await bridge.fs.read(gp); } catch (_) { raw = ''; }
      var j = null;
      try { j = raw ? JSON.parse(raw) : null; } catch (_) { j = null; }
      st.on = !!(j && j.global === true);
      var docTxt = '';
      try { docTxt = await bridge.fs.read(dp); } catch (_) { docTxt = ''; }
      var core = (typeof EflowCore !== 'undefined') ? EflowCore : null;
      st.doc = !!(core && docTxt && docTxt.indexOf(core.GDOC_B) >= 0);
      if (st.root) {
        // ★ 归类只认内核 projectKind：面板自己写一份正则就会漂（曾经这里少了空格容忍 →
        //   把 `rule "…"` 判成白纸 → 调 upgrade → 又被内核拒写 → 白弹一次失败提示）。
        var c0 = (typeof EflowCore !== 'undefined') ? EflowCore : null;
        if (c0 && c0.projectKind && c0.bridgeIO) {
          try {
            var k0 = await c0.projectKind(c0.bridgeIO(bridge), st.root);
            st.kind = k0;
            st.mode = (k0 === 'custom') ? 'custom' : ((k0 === 'ef2' || k0 === 'l0') ? 'standard' : 'none');
          } catch (_) { st.mode = 'none'; }
        }
      }
    } catch (e) {
      st.err = (e && e.message) || String(e);
    }
    _eflowState = st;
    return st;
  }

  async function _eflowRun(op, extra) {
    if (_eflowBusy) return;
    var bridge = _eflowBridge();
    var core = (typeof EflowCore !== 'undefined') ? EflowCore : null;
    if (!core) {
      _eflowOut = _i('settings.eflow.noCore', '内核没加载（eflow/eflow-core.js 缺失），这一步做不了');
      _eflowOutBad = true; _eflowRenderCard(); return;
    }
    if (!bridge || !bridge.fs) {
      _eflowOut = _i('settings.eflow.noBridge', '当前客户端没有文件访问能力，管理不可用');
      _eflowOutBad = true; _eflowRenderCard(); return;
    }
    var root = _eflowRoot();
    if (!root) {
      _eflowOut = _i('settings.eflow.noRoot', '没有打开的项目');
      _eflowOutBad = true; _eflowRenderCard(); return;
    }
    _eflowBusy = true; _eflowOutBad = false; _eflowRenderCard();
    try {
      var dr2 = await _eflowDataRoot(bridge);
      var o = { apply: true, keepRules: true, dataRoot: dr2, via: 'ui' };   // via=ui：人在面板里二次确认过
      if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
      var io2 = core.bridgeIO(bridge);
      if (!io2) { _eflowOut = _i('settings.eflow.noBridge', '当前客户端没有文件访问能力，管理不可用'); _eflowOutBad = true; _eflowBusy = false; _eflowRenderCard(); return; }
      var r = await core.run(op, io2, root, o);
      _eflowOut = (r && r.text) || _i('settings.eflow.noOutput', '（没有输出）');
      _eflowOutBad = !(r && r.ok);
    } catch (e) {
      _eflowOut = '✗ ' + ((e && e.message) || e);
      _eflowOutBad = true;
    }
    _eflowBusy = false;
    await _eflowLoadState();
    _eflowRenderCard();
  }

  function _eflowCardInner() {
    var t = _faTheme || {};
    var accent = t.accent || '#d99325';
    var border = t.border || '#d3c6aa';
    var text = t.text || '#656360';
    var textDim = t.textDim || '#a8a6a2';
    var bg = t.bg || '#fdf6e3';
    var red = t.red || '#dc322f';
    var busy = !!_eflowBusy;
    var st = _eflowState;
    var h = '';

    var line = '';
    var lineRed = false;
    if (!st) line = _i('settings.eflow.loading', '读取中…');
    else if (st.err) { line = st.err; lineRed = true; }
    else {
      var onTxt = st.on ? _i('settings.eflow.on', '全局接管：开') : _i('settings.eflow.off', '全局接管：关');
      var docTxt2 = st.doc ? _i('settings.eflow.docYes', 'global.txt 有接管规则') : _i('settings.eflow.docNo', 'global.txt 无接管规则');
      var modeTxt = st.mode === 'standard'
        ? _i('settings.eflow.mStandard', '本项目：已接入')
        : (st.mode === 'custom' ? _i('settings.eflow.mCustom', '本项目：你自己的规则（不动）') : _i('settings.eflow.mNone', '本项目：白纸'));
      line = onTxt + ' · ' + docTxt2 + ' · ' + modeTxt;
      if (!st.root) line += ' · ' + _i('settings.eflow.noRoot', '没有打开的项目');
    }
    h += '<div style="font-size:11px; color:' + (lineRed ? red : textDim) + '; line-height:1.5; margin-bottom:8px; word-break:break-word;">' + _eflowEsc(line) + '</div>';

    function btn(id, label, color, disabled) {
      return '<button id="' + id + '" ' + (disabled ? 'disabled ' : '') +
        'style="flex:1 1 0; min-width:0; min-height:32px; padding:6px 8px; border:1px solid ' + (disabled ? border : color) +
        '; border-radius:3px; background:transparent; color:' + (disabled ? textDim : color) +
        '; font-size:12px; font-weight:bold; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:' + (disabled ? 'default' : 'pointer') + ';">' + label + '</button>';
    }
    // 项目已有自己的知识库 → 第一枚钮变「迁移」：它会重写 project.txt（有备份），必须人手二次点击。
    // （AI 侧已硬编码 force=false：模型永远无法自己推动这种重写）
    var isCustom = !!(st && st.mode === 'custom');
    var migFl = !!(isCustom && _eflowConfirm && _eflowConfirm.act === 'migrate' && (Date.now() - _eflowConfirm.at) < 4000);
    h += '<div style="display:flex; gap:8px; margin-bottom:8px;">';
    if (isCustom && migFl) h += btn('qqq-eflow-adopt', _i('settings.eflow.migrateConfirm', '再点一次：确认迁移（重写 project.txt，有备份）'), red, busy);
    else if (isCustom) h += btn('qqq-eflow-adopt', _i('settings.eflow.migrate', '迁移到 E-Flow（保留我的规则）'), accent, busy);
    else h += btn('qqq-eflow-adopt', _i('settings.eflow.adopt', '接入 / 升级本项目'), accent, busy);
    h += btn('qqq-eflow-check', _i('settings.eflow.check', '体检'), accent, busy);
    h += btn('qqq-eflow-rotate', _i('settings.eflow.rotate', '整理归档'), accent, busy);
    h += '</div>';

    var wantAct = (st && st.on) ? 'off' : 'on';
    var cfl = !!(_eflowConfirm && _eflowConfirm.act === wantAct && (Date.now() - _eflowConfirm.at) < 4000);
    var globalLabel = (wantAct === 'on')
      ? (cfl ? _i('settings.eflow.confirmOn', '再点一次：确认开启接管') : _i('settings.eflow.turnOn', '开启全局接管（一切项目）'))
      : (cfl ? _i('settings.eflow.confirmOff', '再点一次：确认取消接管') : _i('settings.eflow.turnOff', '取消接管'));
    h += '<div style="display:flex; gap:8px;">';
    h += btn('qqq-eflow-global', globalLabel, (wantAct === 'on' ? accent : red), busy || !st || !!st.err);
    h += '</div>';

    if (_eflowOut) {
      h += '<pre style="margin:8px 0 0; padding:8px 10px; max-height:220px; overflow:auto; border:1px solid ' + (_eflowOutBad ? red : border) +
        '; border-radius:4px; background:' + bg + '; color:' + text +
        '; font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji; font-size:12px; line-height:1.55; white-space:pre-wrap; word-break:break-all;">' +
        _eflowEsc(_eflowOut) + '</pre>';
    }
    return h;
  }

  function _eflowRenderCard() {
    var card = document.getElementById('qqq-eflow-card');
    if (card) { card.innerHTML = _eflowCardInner(); _eflowBindCard(card); return; }
    // 卡片没展开 / 提示行要更新 → 整面板重绘（设置面板很轻，且只在 E-Flow 区变动）
    _renderPanel();
  }

  function _eflowBindCard(card) {
    if (!card) return;
    var a = card.querySelector('#qqq-eflow-adopt');
    if (a) a.addEventListener('click', function () {
      var st0 = _eflowState || {};
      if (st0.mode !== 'custom') { _eflowRun('upgrade'); return; }
      var now = Date.now();
      if (!(_eflowConfirm && _eflowConfirm.act === 'migrate' && (now - _eflowConfirm.at) < 4000)) {
        _eflowConfirm = { act: 'migrate', at: now };
        _eflowRenderCard();
        setTimeout(function () {
          if (_eflowConfirm && _eflowConfirm.at === now) { _eflowConfirm = null; _eflowRenderCard(); }
        }, 4200);
        return;
      }
      _eflowConfirm = null;
      _eflowRun('upgrade', { force: true });
    });
    var c = card.querySelector('#qqq-eflow-check');
    if (c) c.addEventListener('click', function () { _eflowRun('check'); });
    var rt = card.querySelector('#qqq-eflow-rotate');
    if (rt) rt.addEventListener('click', function () { _eflowRun('rotate', { apply: true }); });
    var g = card.querySelector('#qqq-eflow-global');
    if (g) g.addEventListener('click', function () {
      var st = _eflowState || {};
      var act = st.on ? 'off' : 'on';
      var now = Date.now();
      if (!(_eflowConfirm && _eflowConfirm.act === act && (now - _eflowConfirm.at) < 4000)) {
        _eflowConfirm = { act: act, at: now };
        _eflowRenderCard();
        setTimeout(function () {
          if (_eflowConfirm && _eflowConfirm.at === now) { _eflowConfirm = null; _eflowRenderCard(); }
        }, 4200);
        return;
      }
      _eflowConfirm = null;
      _eflowRun('global', { action: act, via: 'ui' });
    });
  }

  function _eflowBind() {
    var docBtn = document.getElementById('qqq-eflow-doc');
    if (docBtn) docBtn.addEventListener('click', function () { _eflowOpenDoc(); });
    var openBtn = document.getElementById('qqq-eflow-open');
    if (openBtn) openBtn.addEventListener('click', function () {
      _eflowOpen = !_eflowOpen;
      _renderPanel();
      if (_eflowOpen) {
        _eflowLoadState().then(function () { _eflowRenderCard(); });
      }
    });
    var card = document.getElementById('qqq-eflow-card');
    if (card) _eflowBindCard(card);
    if (!_eflowState) {
      _eflowLoadState().then(function () {
        var hint = document.getElementById('qqq-eflow-hint');
        if (!hint || !_eflowState) return;
        var st = _eflowState;
        hint.style.color = '';
        hint.textContent = st.err ? st.err
          : (st.on ? _i('settings.eflow.hintOn', '全局接管：已开启') : _i('settings.eflow.hintOff', '全局接管：未开启'));
        if (st.err) hint.style.color = (_faTheme && _faTheme.red) || '#dc322f';
        if (_eflowOpen) _eflowRenderCard();
      });
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // 存储体检（只读；唯一数据源 = 壳层 qqqide:storage:report）
  //   病根：临时/缓存文件散在 7 个域，轮转规则各不相同且全不在 UI 上——用户只能靠连问。
  //   口径：面板只「读 + 转发既有清理入口」（media.cleanCache / tmpMachine.sweep），
  //   绝不自己删文件；展开时才拉一次，关着零开销。
  // ══════════════════════════════════════════════════════════════════════
  var _storageOpen = false;
  var _storageState = null;   // { at, domains, err, noRoot, loading }
  var _storageBusy = '';      // 正在清理的 domain id
  var STORAGE_NAME_KEY = {
    play: 'settings.storage.dPlay',
    bucket: 'settings.storage.dBucket',
    kv: 'settings.storage.dKv',
    tmp: 'settings.storage.dTmp',
    proctmp: 'settings.storage.dProcTmp',
    chromecache: 'settings.storage.dChrome',
    vault: 'settings.storage.dVault'
  };
  var STORAGE_ROT_KEY = {
    pool: 'settings.storage.rPool',
    lru: 'settings.storage.rLru',
    cap: 'settings.storage.rCap',
    tmp: 'settings.storage.rTmp',
    chromium: 'settings.storage.rChrome',
    none: 'settings.storage.rNone'
  };

  function _storageBridge() { try { return window.qqqideBridge || null; } catch (_) { return null; } }
  function _storageEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function _stSize(n) {
    var v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1048576) return (v / 1024).toFixed(1) + ' KB';
    if (v < 1073741824) return (v / 1048576).toFixed(1) + ' MB';
    return (v / 1073741824).toFixed(2) + ' GB';
  }
  function _stWhen(ts) {
    var n = Number(ts) || 0;
    if (!n) return '';
    try {
      var d = new Date(n);
      var p = function (x) { return (x < 10 ? '0' : '') + x; };
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (_) { return ''; }
  }

  async function _storageLoad() {
    var br = _storageBridge();
    if (!br || !br.storage || typeof br.storage.report !== 'function') {
      _storageState = { err: _i('settings.storage.noBridge', '当前客户端不支持存储体检'), domains: [] };
      return _storageState;
    }
    var root = _eflowRoot();
    try {
      var r = await br.storage.report({ root: root });
      _storageState = {
        at: (r && r.at) || Date.now(),
        domains: (r && r.domains) || [],
        err: (r && r.ok === false) ? String(r.error || '') : '',
        noRoot: !root
      };
    } catch (e) {
      _storageState = { err: (e && e.message) || String(e), domains: [] };
    }
    return _storageState;
  }

  function _storageTotal() {
    var st = _storageState;
    if (!st || !st.domains) return 0;
    var t = 0;
    for (var i = 0; i < st.domains.length; i++) { t += Number(st.domains[i].bytes) || 0; }
    return t;
  }

  function _storageCardInner() {
    var t = _faTheme || {};
    var accent = t.accent || '#d99325';
    var border = t.border || '#d3c6aa';
    var text = t.text || '#656360';
    var textDim = t.textDim || '#a8a6a2';
    var red = t.red || '#dc322f';
    var busy = !!_storageBusy;
    var st = _storageState;
    var h = '';
    if (!st || st.loading) {
      return '<div style="font-size:11px; color:' + textDim + ';">' + _i('settings.storage.loading', '读取中…') + '</div>';
    }
    if (st.err) {
      return '<div style="font-size:11px; color:' + red + '; line-height:1.5; word-break:break-word;">' + _storageEsc(st.err) + '</div>';
    }
    if (st.noRoot) {
      h += '<div style="font-size:11px; color:' + textDim + '; line-height:1.4; margin-bottom:6px;">' + _i('settings.storage.noRoot', '没有打开的项目：AI 临时区与文档资产无法统计') + '</div>';
    }
    h += '<div style="font-size:11px; color:' + text + '; margin-bottom:8px;">' + _i('settings.storage.total', '合计 {size}', { size: _stSize(_storageTotal()) }) + '</div>';
    var list = st.domains || [];
    for (var i = 0; i < list.length; i++) {
      var d = list[i] || {};
      var nm = _i(STORAGE_NAME_KEY[d.id] || '', d.id || '');
      var rot = _i(STORAGE_ROT_KEY[d.rotator] || 'settings.storage.rNone', '');
      var when = d.lastAt ? _i('settings.storage.last', '上次轮转 {t}', { t: _stWhen(d.lastAt) }) : '';
      var cnt = (d.exists === false) ? _i('settings.storage.missing', '不存在')
        : _i('shell.wq.cacheMetaNoHit', '{n} 项', { n: String(d.files || 0) });
      var sub = rot + (when ? ' · ' + when : '');
      if (d.truncated) sub += ' · ' + _i('settings.storage.trunc', '扫描触顶，读数偏小');
      h += '<div style="display:flex; align-items:center; gap:8px; padding:6px 0; border-top:' + (i ? '1px solid ' + border : 'none') + ';">';
      h += '<div style="flex:1 1 0; min-width:0;">';
      h += '<div style="display:flex; align-items:baseline; gap:8px;"><span style="font-size:12px; color:' + text + '; white-space:nowrap;">' + _storageEsc(nm) + '</span>';
      h += '<span style="font-size:12px; color:' + accent + '; font-family:Consolas,monospace; white-space:nowrap;">' + _stSize(d.bytes) + '</span>';
      h += '<span style="font-size:10px; color:' + textDim + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="' + _storageEsc(d.dir || '') + '">' + _storageEsc(cnt) + '</span></div>';
      h += '<div style="font-size:10px; color:' + textDim + '; line-height:1.4; word-break:break-word;">' + _storageEsc(sub) + '</div>';
      h += '</div>';
      if (d.dir && d.exists !== false) {
        h += '<button data-storage-open="' + _storageEsc(d.id) + '" data-storage-dir="' + _storageEsc(d.dir) + '" style="flex-shrink:0; padding:3px 8px; border:1px solid ' + border + '; border-radius:3px; background:transparent; color:' + text + '; font-size:11px; cursor:pointer; white-space:nowrap;">' + _i('settings.storage.open', '打开') + '</button>';
      }
      if (d.cleanable) {
        h += '<button data-storage-clean="' + _storageEsc(d.id) + '" ' + (busy ? 'disabled ' : '') + 'style="flex-shrink:0; padding:3px 8px; border:1px solid ' + (busy ? border : accent) + '; border-radius:3px; background:transparent; color:' + (busy ? textDim : accent) + '; font-size:11px; cursor:pointer; white-space:nowrap;">' + (_storageBusy === d.id ? _i('settings.storage.sweeping', '清理中…') : _i('settings.storage.sweep', '清理')) + '</button>';
      }
      h += '</div>';
    }
    h += '<div style="font-size:10px; color:' + textDim + '; line-height:1.4; margin-top:8px;">' + _i('settings.storage.vaultNote', '文档资产（_qqqvault）是原始文件，永不自动删；其余都是可再生缓存，删了下次用到即重建。') + '</div>';
    return h;
  }

  function _storageRenderCard() {
    var card = document.getElementById('qqq-storage-card');
    if (card) { card.innerHTML = _storageCardInner(); _storageBindCard(card); return; }
    // 卡片不在页面上（首次展开）——直接整面板重绘
    _renderPanel();
  }

  function _storageBindCard(card) {
    if (!card) return;
    var opens = card.querySelectorAll('[data-storage-open]');
    for (var i = 0; i < opens.length; i++) {
      opens[i].addEventListener('click', function () {
        var dir = this.getAttribute('data-storage-dir') || '';
        var br = _storageBridge();
        if (!dir) return;
        try { if (br && br.shell && br.shell.openPath) { br.shell.openPath(dir); return; } } catch (_) { }
        try { window.open('file:///' + dir.replace(/\\/g, '/'), '_blank'); } catch (_) { }
      });
    }
    var cleans = card.querySelectorAll('[data-storage-clean]');
    for (var j = 0; j < cleans.length; j++) {
      cleans[j].addEventListener('click', function () {
        if (_storageBusy) return;
        var id = this.getAttribute('data-storage-clean') || '';
        _storageClean(id);
      });
    }
  }

  async function _storageClean(id) {
    var br = _storageBridge();
    if (!br) return;
    _storageBusy = id;
    _storageRenderCard();
    try {
      var r = null;
      if (id === 'tmp') {
        if (br.tmpMachine && br.tmpMachine.sweep) { r = await br.tmpMachine.sweep(); }
      } else if (br.media && br.media.cleanCache) {
        r = await br.media.cleanCache({ bucket: id === 'bucket', play: id === 'play' });
      }
      await _storageLoad();
      _storageBusy = '';
      var msg = '';
      if (r && r.ok === false) {
        // tmp-machine 的「单飞命不中」不是失败——如实说在轮转，不谎报失败
        msg = r.busy
          ? _i('shell.tmp.busy', '轮转进行中，请稍候')
          : _i('shell.wq.cacheCleanFail', '清理失败：{e}', { e: String(r.error || 'unknown') });
      } else if (r && (r.freedBytes || r.freedMb || r.deleted || r.quarantined)) {
        var freed = r.freedBytes != null ? _stSize(r.freedBytes) : _stSize((Number(r.freedMb) || 0) * 1048576);
        msg = _i('shell.wq.cacheCleanDone', '已清理：释放 {size}', { size: freed });
      } else {
        msg = _i('shell.wq.cacheCleanNone', '缓存已空');
      }
      try { if (window.qqqideQoast && window.qqqideQoast.show) { window.qqqideQoast.show(msg, { duration: 2400 }); } } catch (_) { }
    } catch (e) {
      _storageBusy = '';
      try { if (window.qqqideQoast && window.qqqideQoast.show) { window.qqqideQoast.show(_i('shell.wq.cacheCleanFail', '清理失败：{e}', { e: String((e && e.message) || e) }), { duration: 2600 }); } } catch (_) { }
    }
    _storageRenderCard();
  }

  function _storageBind() {
    var openBtn = document.getElementById('qqq-storage-open');
    if (openBtn) openBtn.addEventListener('click', function () {
      _storageOpen = !_storageOpen;
      _renderPanel();
      if (_storageOpen) {
        _storageState = { loading: true, domains: [] };
        _storageRenderCard();
        _storageLoad().then(function () {
          var hint = document.getElementById('qqq-storage-hint');
          if (hint && _storageState && !_storageState.err) {
            hint.textContent = _i('settings.storage.total', '合计 {size}', { size: _stSize(_storageTotal()) });
          }
          _storageRenderCard();
        });
      }
    });
    var card = document.getElementById('qqq-storage-card');
    if (card) _storageBindCard(card);
  }

  function _renderPanel() {
    if (!_$panel) return;
    // 获取主题色
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var bg = isDark ? '#1e1e1e' : '#fdf6e3';
    var bg2 = isDark ? '#2a2a2a' : '#eee8d5';
    var text = isDark ? '#dcd8d0' : '#656360';
    var textDim = isDark ? '#6a6660' : '#a8a6a2';
    var border = isDark ? '#333333' : '#d3c6aa';
    // ★ v9（2026-09-26 用户定案）：面板橙色全系统一到深档——滑块/重置/tab/tier 与解释器按钮同一值
    var accent = isDark ? '#c7940e' : '#d99325';
    var green = isDark ? '#8fbc5a' : '#859900';
    var red = isDark ? '#ff4444' : '#dc322f';
    _faTheme = {
      isDark: isDark, bg: bg, bg2: bg2, text: text, textDim: textDim, border: border, accent: accent, green: green,
      textOff: isDark ? '#9a958d' : '#8c8578',
      tint: isDark ? 'rgba(199,148,14,0.26)' : 'rgba(217,147,37,0.22)'
    };

    var html = '';
    // 标题行
    html += '<div style="padding:16px 20px; border-bottom:1px solid ' + border + '; display:flex; align-items:center;">';
    html += '<div style="display:flex; align-items:center; gap:12px;">';
    html += '<span style="font-size:15px; font-weight:bold; color:' + text + ';">' + _i('settings.title', '设置') + '</span>';
    html += '<button id="qqq-settings-restart" style="padding:3px 10px; border:1px solid ' + accent + '; border-radius:3px; background:transparent; color:' + accent + '; font-size:11px; cursor:default; white-space:nowrap;">' + _i('settings.restart', '重置窗口') + '</button>';
    // ★ 升级健康位（2026-09-22）：壳层快照（版本/更新状态/失败数/暂存态）+ 构建戳比对
    //   → 胶囊 + 悬停明细；SW 缓存旧 → 红色⚠️ 提示按「重置窗口」（core/update-health.js 唯一入口）
    html += '<span id="qqq-upd-health" style="font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;font-size:11px;color:' + textDim + ';">···</span>';
    html += '</div>';
    html += '</div>';

    // ★ 标签栏
    html += '<div style="display:flex; border-bottom:1px solid ' + border + ';">';
    html += '<button id="qqq-settings-tab-general" class="qqq-settings-tab" style="flex:1; padding:8px 0; border:none; border-bottom:2px solid ' + (_activeTab === 'general' ? accent : 'transparent') + '; background:transparent; color:' + (_activeTab === 'general' ? text : textDim) + '; font-size:13px; font-weight:' + (_activeTab === 'general' ? 'bold' : 'normal') + ';">' + _i('settings.tabGeneral', '常规') + '</button>';
    html += '<button id="qqq-settings-tab-advanced" class="qqq-settings-tab" style="flex:1; padding:8px 0; border:none; border-bottom:2px solid ' + (_activeTab === 'advanced' ? accent : 'transparent') + '; background:transparent; color:' + (_activeTab === 'advanced' ? text : textDim) + '; font-size:13px; font-weight:' + (_activeTab === 'advanced' ? 'bold' : 'normal') + ';">' + _i('settings.tabAdvanced', '高级') + '</button>';
    html += '</div>';

    html += '<div style="padding:12px 20px;">';

    // 筛选当前 tab 的设置项
    var tabDefs = [];
    for (var i = 0; i < SETTINGS_DEF.length; i++) {
      var dTab = SETTINGS_DEF[i].tab || 'general';
      // ★ mac：托盘项整行不显示（红点本就不退出，Cmd+Q 才是退出）
      if (SETTINGS_DEF[i].key === _CT_KEY && !_ctSupported) continue;
      if (dTab === _activeTab) tabDefs.push(SETTINGS_DEF[i]);
    }

    if (tabDefs.length === 0) {
      html += '<div style="font-size:12px; color:' + textDim + '; text-align:center; padding:40px 0;">' + _i('settings.empty', '此标签页暂无设置项') + '</div>';
    }

    // 渲染每个设置项
    for (var i = 0; i < tabDefs.length; i++) {
      var def = tabDefs[i];
      var currentVal = get(def.key, def.defaultValue);
      // ★ 系统解释器行（2026-09-26 用户定案）：零文字/零卡片框——纯左右两个大彩按钮
      var _isInterpRow = (def.type === 'interp');
      html += '<div class="qqq-setting-item" style="margin-bottom:16px;' + (_isInterpRow ? '' : ' padding:12px; border:1px solid ' + border + '; border-radius:4px; background:' + bg2 + ';') + '">';
      // ★ 标题行唯一构建点（2026-09-26 定案）：标题 + 描述同行单线——任何语言恒不换行（描述溢出省略号，
      //   悬停 title 看全文），右侧动作按钮（? / 1 by 1）恒贴行尾；描述 = 旧第二行小字，禁再占一行 Y 轴
      if (def.type !== 'interp') {
        var _descVal = def.desc ? _i(def.descKey, def.desc) : '';
        var _headRight = '';
        if (def.key === 'ai.compressLevel') {
          // 问号按钮（外观照搬 ctx-panel #ctx-help），点击跳转上下文背包文档
          _headRight += '<button class="qqq-compress-help" style="display:inline-flex;align-items:center;justify-content:center;min-width:32px;height:22px;position:relative;vertical-align:middle;font-size:13px;font-weight:bold;border:1px solid var(--border-color,#555);border-radius:3px;padding:0 6px;background:transparent;color:var(--text-primary,#eee);line-height:1;flex-shrink:0;">?</button>';
        }
        if (def.key === 'audio.volume') {
          // 「1 by 1」按钮（音效开关子卡片开合）
          _headRight += '<button id="qqq-sfx-1x1" style="padding:2px 10px; border:1px solid ' + (_sfxOpen ? accent : border) + '; border-radius:3px; background:' + (_sfxOpen ? accent + '22' : 'transparent') + '; color:' + (_sfxOpen ? accent : textDim) + '; font-size:11px; cursor:default; white-space:nowrap; flex-shrink:0;" title="' + _i('settings.sfxTooltip', '逐个音效开关') + '">1 by 1</button>';
        }
        if (def.key === 'sys.fileAssoc') {
          // 「1 by 1」按钮（文件关联明细子卡片开合）——与音量卡片同一枚按钮语言
          _headRight += '<button id="qqq-fa-1x1" style="padding:2px 10px; border:1px solid ' + (_fa1x1Open ? accent : border) + '; border-radius:3px; background:' + (_fa1x1Open ? accent + '22' : 'transparent') + '; color:' + (_fa1x1Open ? accent : textDim) + '; font-size:11px; cursor:default; white-space:nowrap; flex-shrink:0;" title="' + _i('settings.faEditor.tooltip1x1', '逐个扩展名开关') + '">1 by 1</button>';
        }
        html += '<div style="display:flex; align-items:center; gap:8px; min-width:0; overflow:hidden; margin-bottom:' + (_descVal ? '10px' : '4px') + ';">';
        html += '<span style="font-size:13px; font-weight:bold; color:' + text + '; white-space:nowrap; flex-shrink:0;">' + _i(def.labelKey, def.label) + '</span>';
        html += _descVal
          ? '<span style="font-size:11px; color:' + textDim + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1 1 0; min-width:0;" title="' + _descVal.replace(/"/g, '&quot;') + '">' + _descVal + '</span>'
          : '<span style="flex:1 1 0; min-width:0;"></span>';
        html += _headRight;
        html += '</div>';
      }

      if (def.type === 'slider-stepped') {
        var stops = def.stops || ['0', '25', '50', '75', '100'];
        var curIdx = stops.indexOf(String(currentVal));
        // ★ 显示楼层：异常存量值回落 16（免费档），防未激活用户 UI 默认闪 32
        if (curIdx < 0) curIdx = (def.key === 'ai.floorCap') ? 0 : stops.length - 1;
        var pct = Math.round((curIdx / (stops.length - 1)) * 100);
        // ★ 紧凑一行：左边标签 + 右边拉杆（无刻度数字）
        // ★ 2026-08-23: showLabel 变体（压缩档位三档）——左侧显示 stopsLabels 中文，非百分比
        var _sliderLabel = def.showLabel
          ? (def.stopsLabels ? (def.stopsLabelKeys ? _i(def.stopsLabelKeys[curIdx], def.stopsLabels[curIdx]) : def.stopsLabels[curIdx]) : stops[curIdx])
          : (stops[curIdx] + '%');
        html += '<div style="display:flex; align-items:center; gap:12px;">';
        html += '<span style="font-size:12px; color:' + (def.key === 'ai.floorCap' ? green : textDim) + '; white-space:nowrap; min-width:32px;">' + _sliderLabel + '</span>';
        // ★ 压缩档位 3 点拉杆宽度 = 音量 5 点拉杆的一半（点间距百分百一致：calc(50%-22px) = (X-44)/2，X=行宽）
        // ★ 显示楼层：拉杆几何与「自动压缩 上下文背包」完全同宽 calc(50%-22px)（2026-09-06 定版：三档点距=音量五档同一音长，每格长度三杆一致）
        var _sliderFlex = 'flex:1;';
        if (def.key === 'ai.compressLevel' || def.key === 'ai.floorCap') _sliderFlex = 'flex:0 0 calc(50% - 22px);';
        // ★ 显示楼层 专属暖绿色（2026-09-06 用户定案：VIP 功能标识色，与音量/压缩金橙色区分；左侧数值标签+圆点+已选填充一体）
        var _sliderColor = accent;
        var _dotIdle = border;
        if (def.key === 'ai.floorCap') {
          _sliderColor = green;
          _dotIdle = isDark ? 'rgba(143,188,90,0.5)' : 'rgba(133,153,0,0.5)';
        }
        html += '<div class="qqq-vol-slider" style="position:relative;' + _sliderFlex + 'height:24px;display:flex;align-items:center;user-select:none;" data-setting-key="' + def.key + '" data-stops="' + stops.join(',') + '">';
        html += '<div style="position:absolute;left:0;right:0;height:4px;border-radius:2px;background:' + border + ';"></div>';
        html += '<div style="position:absolute;left:0;height:4px;border-radius:2px;background:' + _sliderColor + ';width:' + pct + '%;"></div>';
        for (var si = 0; si < stops.length; si++) {
          var sp = Math.round((si / (stops.length - 1)) * 100);
          var isActive = si <= curIdx;
          html += '<div style="position:absolute;left:' + sp + '%;transform:translateX(-50%);width:12px;height:12px;border-radius:50%;border:2px solid ' + (isActive ? _sliderColor : _dotIdle) + ';background:' + (isActive ? _sliderColor : bg) + ';z-index:1;"></div>';
        }
        html += '</div>';
        // ★ 显示楼层：未激活用户点 32/64 → 拉杆右侧红字提示（2026-09-05；64 档 2026-09-06）
        if (def.key === 'ai.floorCap' && _floorCapHintOn) {
          // ★ 长译文布局韧性（2026-09-16）：允许换行回卷，防法语/俄语长译戳出面板（实测 fr 535px>480px）
          html += '<span style="font-size:11px; color:' + red + '; white-space:normal; word-break:break-word; line-height:1.3;">' + _i('settings.needActivation', '该功能需先激活') + '</span>';
        }
        html += '</div>';
        // ★ 音效开关子卡片（音量 1 by 1 展开态，紧随拉杆下方）
        if (def.key === 'audio.volume' && _sfxOpen) {
          html += _sfxCardHtml(bg, text, textDim, border, accent);
        }
      } else if (def.type === 'bool') {
        // 开关切换
        var boolOn = (currentVal === true || currentVal === 'true');
        var toggleId = 'qqq-setting-' + def.key.replace(/\./g, '-');
        html += '<label style="display:flex; align-items:center; gap:8px; cursor:pointer;">';
        html += '<div style="position:relative; width:44px; height:24px; border-radius:12px; background:' + (boolOn ? green : border) + '; transition:background 150ms; flex-shrink:0;">';
        html += '<div style="position:absolute; top:2px; left:' + (boolOn ? '22px' : '2px') + '; width:20px; height:20px; border-radius:50%; background:#fff; box-shadow:0 1px 3px rgba(0,0,0,0.3); transition:left 150ms;"></div>';
        html += '</div>';
        html += '<input type="checkbox" id="' + toggleId + '" ' + (boolOn ? 'checked' : '') + ' data-setting-key="' + def.key + '" style="position:absolute; opacity:0; pointer-events:none;">';
        html += '<span style="font-size:12px; color:' + text + ';">' + (boolOn ? _i('settings.on', '已开启') : _i('settings.off', '已关闭')) + '</span>';
        html += '</label>';
      } else if (def.type === 'radio') {
        // ★ 默认 AI 等级：3 个水平格子（显示 1/2/3 = 线上值 1/3/5；旧存量 2/4/6 自动换算到同组）
        if (def.key === 'ai.defaultTier') {
          // ★ 三格三选一（满行；系统解释器按钮已移至独立行——2026-09-26）
          html += '<div style="display:flex; gap:6px;">';
          var _tierRep = function (v) { var n = parseInt(v, 10); if (!(n >= 1)) return ''; return String(Math.ceil(n / 2) * 2 - 1); };
          for (var j = 0; j < def.options.length; j++) {
            var opt = def.options[j];
            var checked = (_tierRep(currentVal) === opt.value);
            html += '<label style="flex:1; min-width:40px; box-sizing:border-box; display:flex; align-items:center; justify-content:center; gap:4px; padding:6px 4px; border-radius:4px; border:2px solid ' + (checked ? accent : border) + '; background:' + (checked ? accent + '20' : 'transparent') + '; cursor:pointer; font-size:12px; color:' + text + '; user-select:none;">';
            html += '<input type="radio" name="' + def.key + '" value="' + opt.value + '" ' + (checked ? 'checked' : '') + ' data-setting-key="' + def.key + '" style="display:none;">';
            html += checked ? '<span style="font-weight:bold; color:' + accent + ';">\u2713</span>' : '';
            html += '<span>' + opt.label + '</span>';
            html += '</label>';
          }
          html += '</div>';
        } else {
          // ★ 其他 radio 项（2026-09-26 定案）：选项 + 描述同行单线——任何语言恒不换行（描述溢出省略号 + title 悬停全文）
          for (var j = 0; j < def.options.length; j++) {
            var opt = def.options[j];
            var checked = (currentVal === opt.value);
            var _optDesc = opt.descKey ? _i(opt.descKey, opt.desc || '') : (opt.desc || '');
            html += '<label style="display:flex; align-items:center; min-width:0; overflow:hidden; margin-bottom:6px; padding:6px 8px; border-radius:3px; background:' + (checked ? accent + '20' : 'transparent') + '; border:1px solid ' + (checked ? accent : 'transparent') + ';">';
            html += '<input type="radio" name="' + def.key + '" value="' + opt.value + '" ' + (checked ? 'checked' : '') + ' data-setting-key="' + def.key + '" style="margin:0 8px 0 0; flex-shrink:0; accent-color:' + accent + ';">';
            html += '<span style="font-size:12px; color:' + text + '; white-space:nowrap; flex-shrink:0;">' + (opt.labelKey ? _i(opt.labelKey, opt.label) : opt.label) + '</span>';
            if (_optDesc) html += '<span style="font-size:10px; color:' + textDim + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1 1 0; min-width:0; margin-left:8px;" title="' + _optDesc.replace(/"/g, '&quot;') + '">' + _optDesc + '</span>';
            html += '</label>';
          }
        }
      } else if (def.type === 'interp') {
        // ★ 系统解释器行（2026-09-26 用户定案 v4）：零文字/零卡片框——左右两个大按钮；
        //   标准描边按钮样式（1px 边 + 3px 小圆角 + 透明底，同面板 restart/1by1 按钮语言）；
        //   颜色差异：Node=绿 / Python=橙（2026-09-26 v7 用户定案：改用面板本体双主题色——绿 + 橙 accent，弃红）；选中态（已接管）→ 右下角圆勾徽章；无渐变/无投影
        html += '<div style="display:flex; align-items:stretch; gap:14px;">';
        var _interpCols = [['node', 'qqq-sysnode-btn'], ['python', 'qqq-syspy-btn']];
        // ★ 用户定案（2026-09-26 v7）：Python 弃红改橙——面板本体双主题色之一的 accent 橙系；
        //   v8（用户反馈「比上方 AI 等级选中格偏淡」）：accent 基础上深一档
        //   v9（2026-09-26 用户定案）：面板橙色全系统一——滑块/重置/tab/tier 与按钮同源同值（accent 升深档后完全一致）
        //   （浅 #d99325 / 暗 #c7940e；1px 细线 + 透明底）；两态同色；
        //   b = 徽章底色（随主色，与 Node 绿徽章同款处理）；Node 绿冻结（颜色自身不变）
        var _interpO = accent;
        var _interpSkins = [
          { c: green, hov: isDark ? '#8fbc5a1e' : '#8599001e', b: green },
          { c: _interpO, hov: accent + '1e', b: _interpO }
        ];
        for (var _ic = 0; _ic < _interpCols.length; _ic++) {
          var _t = _interpCols[_ic][0];
          var _st = _interpState[_t];
          var _pfx = 'settings.' + (_t === 'node' ? 'nodeInterp.' : 'pyInterp.');
          var _skin = _interpSkins[_ic];
          var _busyKey = 'busyApplying';
          var _busyFb = '正在设置…';
          if (_st.phase === 'checking') { _busyKey = 'busyChecking'; _busyFb = '正在检查…'; }
          else if (_st.phase === 'removing') { _busyKey = 'busyRemoving'; _busyFb = '正在解除…'; }
          else if (_st.phase === 'guiding') { _busyKey = 'busyGuiding'; _busyFb = '等待你操作…'; }
          var _btnText = _st.busy
            ? _i(_pfx + _busyKey, _busyFb)
            : _i(_pfx + 'btn', _t === 'node' ? '做系统 Node 解释器' : '做系统 Python 解释器');
          html += '<div style="flex:1 1 0; min-width:0; display:flex; flex-direction:column; gap:6px;">';
          var _interpOff = (_st.busy || _faBusy);   // ★ 跨域互斥（2026-10-10）：文件关联进行中禁点
          html += '<button id="' + _interpCols[_ic][1] + '" ' + (_interpOff ? 'disabled ' : '') + 'style="width:100%; box-sizing:border-box; min-height:58px; padding:10px 12px; position:relative; display:flex; align-items:center; justify-content:center; border:1px solid ' + _skin.c + '; border-radius:3px; background:transparent; color:' + _skin.c + '; font-size:13px; font-weight:bold; line-height:1.35; white-space:normal; word-break:break-word; text-align:center;"' + (_interpOff ? '' : ' onmouseover="this.style.background=&quot;' + _skin.hov + '&quot;" onmouseout="this.style.background=&quot;transparent&quot;"') + '>';
          html += _btnText;
          // ★ 选中态徽章（用户定案）：内置解释器接管中 → 右下角圆+大勾
          if (_st.mode === 'ours') {
            html += '<span aria-hidden="true" style="position:absolute; right:6px; bottom:6px; width:22px; height:22px; border-radius:50%; background:' + (_skin.b || _skin.c) + '; color:#fff; font-size:15px; line-height:22px; text-align:center; font-weight:bold; pointer-events:none;">✓</span>';
          }
          html += '</button>';
          // ★ 用户定案（2026-09-26 晚）：面板零行内消息——一切结果走 qoast 浮出
          html += '</div>';
        }
        html += '</div>';
      } else if (def.type === 'eflow') {
        // ★ E-Flow 管理（文档地基）：行内只有一枚〔管理〕按钮（高度恒定，不挤占任何既有行）；
        //   展开 = 子卡片（状态 + 四枚动作 + 原始输出）。与音量/文件关联的「1 by 1」同一套按钮语言。
        html += '<div style="display:flex; align-items:center; gap:8px;">';
        html += '<button id="qqq-eflow-open" style="padding:6px 14px; border:1px solid ' + accent + '; border-radius:3px; background:transparent; color:' + accent + '; font-size:13px; font-weight:bold; white-space:nowrap; cursor:pointer;">';
        html += _i('settings.eflow.manage', '管理');
        html += '</button>';
        // ★〔官方文档〕：紧挨在〔管理〕右边（学 → 再做，同一屏）。次级样式（灰边/正文色），不与〔管理〕抢视线。
        html += '<button id="qqq-eflow-doc" style="padding:6px 12px; border:1px solid ' + border + '; border-radius:3px; background:transparent; color:' + text + '; font-size:13px; font-weight:bold; white-space:nowrap; cursor:pointer;">';
        html += _i('settings.eflow.docOpen', '官方文档');
        html += '</button>';
        var _efHint2 = '';
        var _efHintRed = false;
        if (_eflowState && _eflowState.err) { _efHint2 = _eflowState.err; _efHintRed = true; }
        else if (_eflowState) _efHint2 = _eflowState.on ? _i('settings.eflow.hintOn', '全局接管：已开启') : _i('settings.eflow.hintOff', '全局接管：未开启');
        html += '<span id="qqq-eflow-hint" style="font-size:11px; color:' + (_efHintRed ? red : textDim) + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1 1 0; min-width:0;" title="' + _efHint2.replace(/"/g, '&quot;') + '">' + _efHint2 + '</span>';
        html += '</div>';
        if (_eflowOpen) {
          html += '<div id="qqq-eflow-card" style="margin-top:10px; padding:10px 12px; border:1px solid ' + border + '; border-radius:4px; background:' + bg + ';">' + _eflowCardInner() + '</div>';
        }
      } else if (def.type === 'storage') {
        // ★ 存储体检（2026-12-10）：行内只有一枚〔查看〕；展开 = 只读子卡片
        //   （域 · 真实占用 · 轮转口径 · 上次轮转 · 打开/清理）；关着零开销。
        html += '<div style="display:flex; align-items:center; gap:8px;">';
        html += '<button id="qqq-storage-open" style="padding:6px 14px; border:1px solid ' + accent + '; border-radius:3px; background:transparent; color:' + accent + '; font-size:13px; font-weight:bold; white-space:nowrap; cursor:pointer;">';
        html += _i('settings.storage.btn', '查看');
        html += '</button>';
        var _stHint = '';
        var _stRed = false;
        if (_storageState && _storageState.err) { _stHint = _storageState.err; _stRed = true; }
        else if (_storageState && _storageState.domains && _storageState.domains.length) { _stHint = _i('settings.storage.total', '合计 {size}', { size: _stSize(_storageTotal()) }); }
        html += '<span id="qqq-storage-hint" style="font-size:11px; color:' + (_stRed ? red : textDim) + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1 1 0; min-width:0;" title="' + _storageEsc(_stHint) + '">' + _storageEsc(_stHint) + '</span>';
        html += '</div>';
        if (_storageOpen) {
          html += '<div id="qqq-storage-card" style="margin-top:10px; padding:10px 12px; border:1px solid ' + border + '; border-radius:4px; background:' + bg + ';">' + _storageCardInner() + '</div>';
        }
      } else if (def.type === 'fileassoc') {
        // ★ 文件关联行：头行 = 标题 + 说明（自动维护）+ 右侧 1 by 1；此处按钮区 = 〔设为默认〕；
        //   参与族夺默认（72 类文本/代码 − 1 by 1 不参与 − 系统解释器族）；
        //   1 by 1 明细（同音量卡片）= 逐扩展勾选 / 组半选态 / 真值角标（绿点 = 当前真是 qd 打开）
        //   ★ 跨域互斥：任一解释器目标操作/引导中禁点（防并发写同槽位）
        html += '<div style="display:flex; align-items:center; gap:12px;">';
        html += '<button id="qqq-fa-editor-btn" ' + ((_faBusy || _interpState.python.busy || _interpState.node.busy) ? 'disabled ' : '') + 'style="flex:1 1 0; box-sizing:border-box; min-height:38px; padding:8px 12px; display:flex; align-items:center; justify-content:center; border:1px solid ' + accent + '; border-radius:3px; background:transparent; color:' + accent + '; font-size:13px; font-weight:bold; line-height:1.35; white-space:normal; word-break:break-word; text-align:center;">';
        html += _faBusy ? _i('settings.faEditor.btnBusy', '正在设置…') : _i('settings.faEditor.btn', '设为默认');
        html += '</button>';
        html += '</div>';
        // ★ 明细子卡片（`1 by 1` 展开态，紧随按钮下方；与音量音效卡片同一容器语言）
        if (_fa1x1Open) {
          html += '<div id="qqq-fa-card" style="margin-top:10px; padding:10px 12px; border:1px solid ' + border + '; border-radius:4px; background:' + bg + ';">' + _faCardInner() + '</div>';
        }
      } else if (def.type === 'number') {
        // 数字键入（范围 100-1000，单位 k）
        var numId = 'qqq-setting-' + def.key.replace(/\./g, '-');
        var min = def.min || 100;
        var max = def.max || 1000;
        var unit = def.unit || '';
        html += '<div style="display:flex; align-items:center; gap:8px;">';
        html += '<input type="number" id="' + numId + '" value="' + currentVal + '" min="' + min + '" max="' + max + '" step="10" data-setting-key="' + def.key + '" style="width:100px; padding:6px 8px; border:2px solid ' + border + '; border-radius:4px; background:' + bg + '; color:' + text + '; font-size:13px; outline:none;" onfocus="this.style.borderColor=\'' + accent + '\'" onblur="this.style.borderColor=\'' + border + '\'">';
        html += '<span style="font-size:13px; color:' + textDim + ';">' + unit + '</span>';
        html += '<span style="font-size:11px; color:' + textDim + ';">（' + min + '–' + max + '）</span>';
        html += '</div>';
      }

      html += '</div>';
    }

    html += '</div>';

    _$panel.innerHTML = html;
    // 设置背景色（必须在 innerHTML 后，否则被覆盖）
    _$panel.style.backgroundColor = bg;
    _$panel.style.color = text;

    // 关闭仅：点面板外阴影 / Esc（铁律 §4.1——内置面板不设 ✕）

    // 绑定重置窗口按钮（等价 Ctrl+Shift+R）
    var $restart = document.getElementById('qqq-settings-restart');
    if ($restart) {
      $restart.addEventListener('click', function () {
        $restart.textContent = _i('settings.restarting', '重置中...');
        $restart.style.opacity = '0.6';
        $restart.style.pointerEvents = 'none';

        // ★ 设旁路标签：主窗口 + 所有 iframe → beforeunload 全线放行
        window.__qqq_reloading = true;
        var iframes = document.querySelectorAll('iframe');
        for (var fi = 0; fi < iframes.length; fi++) {
          try { iframes[fi].contentWindow.__qqq_reloading = true; } catch (_) {}
        }
        // 直接走 location.reload()——不经过 IPC，减少故障点
        location.reload();
        // 兜底：800ms/2s 后还在 → 再试
        setTimeout(function () { location.reload(); }, 800);
        setTimeout(function () { location.reload(); }, 2000);
      });
    }

    // ★ 绑定标签页切换
    var $tabGeneral = document.getElementById('qqq-settings-tab-general');
    var $tabAdvanced = document.getElementById('qqq-settings-tab-advanced');
    if ($tabGeneral) {
      $tabGeneral.addEventListener('click', function () {
        if (_activeTab !== 'general') { _activeTab = 'general'; _renderPanel(); }
      });
    }
    if ($tabAdvanced) {
      $tabAdvanced.addEventListener('click', function () {
        if (_activeTab !== 'advanced') { _activeTab = 'advanced'; _renderPanel(); }
      });
    }

    // 绑定 bool checkbox 变更（data-setting-key 守卫：音效卡片的 qqq-sfx-check 无此属性，防空 key 写入）
    var checkboxes = _$panel.querySelectorAll('input[type="checkbox"]');
    for (var c = 0; c < checkboxes.length; c++) {
      checkboxes[c].addEventListener('change', function () {
        var key = this.getAttribute('data-setting-key');
        if (!key) return;
        set(key, this.checked);
        _renderPanel();
      });
    }

    // 绑定 radio 变更
    var radios = _$panel.querySelectorAll('input[type="radio"]');
    for (var r = 0; r < radios.length; r++) {
      radios[r].addEventListener('change', function () {
        var key = this.getAttribute('data-setting-key');
        var val = this.value;
        set(key, val);
        _renderPanel();
      });
    }

    // 绑定 stepped slider 点击
    var sliderTracks = _$panel.querySelectorAll('[data-stops]');
    for (var st = 0; st < sliderTracks.length; st++) {
      (function (track) {
        var key = track.getAttribute('data-setting-key');
        var stopsStr = track.getAttribute('data-stops');
        var stops = stopsStr.split(',');
        track.addEventListener('click', function (e) {
          var rect = track.getBoundingClientRect();
          var x = e.clientX - rect.left;
          var pct = x / rect.width;
          var idx = Math.round(pct * (stops.length - 1));
          if (idx < 0) idx = 0;
          if (idx >= stops.length) idx = stops.length - 1;
          var targetVal = stops[idx];
          // ★ 显示楼层：点拉杆先清未激活红字提示
          if (key === 'ai.floorCap') {
            _floorCapHintOn = false;
            clearTimeout(_floorCapHintTimer);
            if (targetVal === '32' || targetVal === '64') { _trySelectFloorCapVal(targetVal); return; }  // 32/64=激活功能，守卫接管
          }
          set(key, targetVal);
          _renderPanel();
        });
      })(sliderTracks[st]);
    }

    // ★ 系统解释器按钮（.py/.js 关联 → 内置解释器，唯一后端 shell/ipc-syspy.ts；独立行：左 node 右 Python）
    var $sysnodeBtn = document.getElementById('qqq-sysnode-btn');
    if ($sysnodeBtn) $sysnodeBtn.addEventListener('click', function () { _onInterpClick('node'); });
    var $syspyBtn = document.getElementById('qqq-syspy-btn');
    if ($syspyBtn) $syspyBtn.addEventListener('click', function () { _onInterpClick('python'); });

    // ★ E-Flow 管理行（管理按钮开合 + 子卡片动作；唯一内核 = eflow/eflow-core.js）
    _eflowBind();

    // ★ 存储体检行（只读报告 + 打开目录 + 转发既有清理入口）
    _storageBind();

    // ★ 文件关联行〔设为默认〕（文本/代码整族；确认框 → apply-editor → qoast 结果）
    var $faBtn = document.getElementById('qqq-fa-editor-btn');
    if ($faBtn) $faBtn.addEventListener('click', function () { _onFaClick(); });

    // ★ 文件关联 1 by 1（按钮开合；目录首次展开时拉取壳层清单 → 再拉真值角标）
    var $fa1x1 = document.getElementById('qqq-fa-1x1');
    if ($fa1x1) {
      $fa1x1.addEventListener('click', function () {
        _fa1x1Open = !_fa1x1Open;
        _renderPanel();
        if (!_fa1x1Open) return;
        if (!_faCatalog) _faLoadCatalog(function () { _renderPanel(); _faRefreshStates(); });
        else _faRefreshStates();
      });
    }
    var _faCardEl = document.getElementById('qqq-fa-card');
    if (_faCardEl) _faBindCard(_faCardEl);

    // ★ 绑定 1 by 1 音效开关（按钮开合 + 勾选框即时生效，不整面板重渲染防拉杆跳动）
    var $sfx1x1 = document.getElementById('qqq-sfx-1x1');
    if ($sfx1x1) {
      $sfx1x1.addEventListener('click', function () { _sfxOpen = !_sfxOpen; _renderPanel(); });
    }
    var sfxChecks = _$panel.querySelectorAll('.qqq-sfx-check');
    for (var sc2 = 0; sc2 < sfxChecks.length; sc2++) {
      sfxChecks[sc2].addEventListener('change', function () {
        var k = this.getAttribute('data-sfx-key');
        if (window.qqqAudio && window.qqqAudio.sfxSet) window.qqqAudio.sfxSet(k, this.checked);
      });
    }
    // ★ All / None 超链接按钮（子卡片右上角）：一键全选 / 全不选（即时生效）
    var $sfxAll = _$panel.querySelector('.qqq-sfx-all');
    if ($sfxAll) $sfxAll.addEventListener('click', function (e) { e.preventDefault(); _sfxApplyAll(true); });
    var $sfxNone = _$panel.querySelector('.qqq-sfx-none');
    if ($sfxNone) $sfxNone.addEventListener('click', function (e) { e.preventDefault(); _sfxApplyAll(false); });

    // 绑定自动压缩帮助问号（跳转上下文背包文档，无 hover 提示）
    var helpBtns = _$panel.querySelectorAll('.qqq-compress-help');
    for (var hb = 0; hb < helpBtns.length; hb++) {
      helpBtns[hb].addEventListener('click', function () {
        var _docLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh';
        window.open('https://www.gh555.com/gaea/d/qqqide?lang=' + encodeURIComponent(_docLang) + '#docs/qqqide-backpack-ops', '_blank');
      });
    }

    // 绑定 number 变更（debounce 500ms 后写入）
    var numInputs = _$panel.querySelectorAll('input[type="number"]');
    for (var n = 0; n < numInputs.length; n++) {
      numInputs[n].addEventListener('input', function () {
        var self = this;
        var key = self.getAttribute('data-setting-key');
        var def = null;
        for (var d = 0; d < SETTINGS_DEF.length; d++) {
          if (SETTINGS_DEF[d].key === key) { def = SETTINGS_DEF[d]; break; }
        }
        var val = parseInt(self.value, 10);
        if (isNaN(val)) return;
        var min = def ? (def.min || 100) : 100;
        var max = def ? (def.max || 1000) : 1000;
        if (val < min) val = min;
        if (val > max) val = max;
        clearTimeout(self._debounceTimer);
        self._debounceTimer = setTimeout(function () {
          set(key, String(val));
        }, 500);
      });
    }

    // 升级健康刷新（渲染到标题行·重置窗口右侧；core/update-health.js 唯一入口）
    if (window.__qqqUpdHealthRefresh) window.__qqqUpdHealthRefresh();
  }

  // ── 打开/关闭 ──
  function open() {
    _ensurePanel();
    _renderPanel();
    if (_$overlay) _$overlay.style.display = '';
    // Esc 关闭
    document.addEventListener('keydown', _onEsc);
    _interpSilentProbe();   // ★ 打开即静默复查（纯读）
    _faLoadCatalog(function () { _faRenderCard(); });   // ★ 明细目录每次打开都重取（纯读零进程——其他窗口改过的勾选在这里收敛）
  }

  function close() {
    if (_$overlay) _$overlay.style.display = 'none';
    document.removeEventListener('keydown', _onEsc);
  }

  function _onEsc(e) {
    if (e.key === 'Escape') {
      close();
    }
  }

  // ── 主题同步 ──
  function _syncTheme() {
    if (!_$panel || _$panel.style.display === 'none') return;
    _renderPanel(); // 重绘以获取最新主题色
    // 同时刷新 tier info 弹出窗（如果打开）
    if (_tierOverlay && _tierOverlay.style.display !== 'none' && _tierOverlay.style.display !== '') {
      _renderTierPopup();
    }
  }

  // ── 桌面快捷方式（唯一机器 = 壳层 desktop-shortcut.ts；开关真值 = OS 级账本）──
  //   ① 启动只读账本（每窗 init 各写一次 = 多份图标的放大器，已拆）
  //   ② 账本还没写过（老版本升上来）→ 把本包历史选择迁进账本一次
  //   ③ 用户改开关 → 写账本 + 对账（on = 恰好 1 个 / off = 0 个，多余的进回收站）
  var _scBusy = false;
  var _scAdopting = false;
  function _scBridge() {
    var b = window.qqqideBridge;
    return (b && b.desktop && b.desktop.syncShortcut) ? b.desktop : null;
  }
  function _scLocal() {
    var v = get('desktop.shortcut', 'true');
    return (v === true || v === 'true');
  }
  function _scToast(msg, type) {
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) { window.qqqideQoast.show(msg, { type: type || 'info', duration: 9000 }); }
    } catch (e) { /* ignore */ }
  }
  function _syncDesktopShortcut() {
    var br = _scBridge();
    if (!br || _scBusy) return;
    _scBusy = true;
    var done = function () { _scBusy = false; };
    try {
      var p = br.syncShortcut(_scLocal());
      if (p && typeof p.then === 'function') {
        p.then(function (r) {
          done();
          if (r && r.ok === false && r.error && r.error !== 'dev') {
            _scToast(_i('settings.shortcut.fail', '桌面快捷方式处理失败：') + r.error, 'error');
          }
        }, function () { done(); });
      } else { done(); }
    } catch (e) { done(); }
  }
  // 启动：以 OS 账本为准（多包/多实例同一份真值）；账本未写过 → 迁移写入一次
  function _adoptDesktopShortcut() {
    var br = _scBridge();
    if (!br || !br.shortcutState) { _syncDesktopShortcut(); return; }
    try {
      var p = br.shortcutState();
      if (!p || typeof p.then !== 'function') return;
      p.then(function (st) {
        if (!st || st.ok !== true) return;
        if (st.enabled === true || st.enabled === false) {
          if (_scLocal() !== st.enabled) {
            _scAdopting = true;
            set('desktop.shortcut', st.enabled ? 'true' : 'false');
            _scAdopting = false;
            _rerenderIfOpen();
          }
          return;
        }
        _syncDesktopShortcut();
      }, function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  // ── 初始化 ──
  function init() {
    if (_initDone) return;
    _initDone = true;
    _injectButton();
    _loadFromQgs();
    // 关闭按钮 = 收进托盘：主进程真源同步 + 跨窗变更订阅
    _ctSync();
    // 监听主题变更
    if (window.qqqideTheme) {
      window.qqqideTheme.onChange(function () {
        _syncTheme();
      });
    }
    // 桌面快捷方式：启动只读账本（不写盘）+ 变更监听
    setTimeout(function () { _adoptDesktopShortcut(); }, 2000);
    onChange('desktop.shortcut', function () { if (!_scAdopting) _syncDesktopShortcut(); });
    // ★ 语言切换 → 打开中的面板/弹窗即时按新语言重渲染（i18n.setLang 广播 qqq-lang-change）
    window.addEventListener('qqq-lang-change', function () {
      if (_$overlay && _$overlay.style.display !== 'none') _renderPanel();
      if (_tierOverlay && _tierOverlay.style.display !== 'none') _renderTierPopup();
    });
  }

  // 自动初始化（DOM 就绪后）
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(init, 50); // 等菜单渲染完
    });
  } else {
    setTimeout(init, 50);
  }

  // ════════════════════════════════════════════════════
  // Tier Info 弹出窗（AI 面板 A 按钮触发，居中窗口）
  // ════════════════════════════════════════════════════

  var _tierOverlay = null, _tierPanel = null, _tierExpanded = false;

  function _ensureTierPopup() {
    if (_tierOverlay) return;
    _tierOverlay = document.createElement('div');
    _tierOverlay.style.cssText = 'display:none; position:fixed; top:0; left:0; right:0; bottom:0; background:rgba(0,0,0,0.45); z-index:9998;';
    _tierOverlay.addEventListener('click', function(e) {
      if (e.target === _tierOverlay) _closeTierPopup();
    });
    _tierPanel = document.createElement('div');
    _tierPanel.className = 'tier-popup-panel';
    _tierOverlay.appendChild(_tierPanel);
    document.body.appendChild(_tierOverlay);
    // 滚动条 / 文字可选中 / 拖选色统一由 shell-base.css「内嵌弹窗统一块」提供（铁律 §4.1——禁面板自注入）
  }

  window.openTierPopup = function() {
    _ensureTierPopup();
    _tierExpanded = false;
    _renderTierPopup();
    _tierOverlay.style.display = '';
    document.addEventListener('keydown', _tierOnEsc);
  };

  function _closeTierPopup() {
    if (_tierOverlay) _tierOverlay.style.display = 'none';
    document.removeEventListener('keydown', _tierOnEsc);
  }

  function _tierOnEsc(e) {
    if (e.key === 'Escape') _closeTierPopup();
  }

  function _expandTierPopup() {
    _tierExpanded = true;
    _renderTierPopup();
    _tierPanel.scrollTop = 0;
  }

  function _renderTierPopup() {
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var bg = isDark ? '#1e1e1e' : '#fdf6e3';
    var text = isDark ? '#dcd8d0' : '#656360';
    var textDim = isDark ? '#6a6660' : '#a8a6a2';
    var border = isDark ? '#333333' : '#d3c6aa';
    var accent = isDark ? '#c7940e' : '#d99325';
    var red = isDark ? '#ff4444' : '#dc322f';

    var _w = _tierExpanded ? '1040px' : '520px';
    _tierPanel.style.cssText = 'position:fixed; top:50%; left:50%; transform:translate(-50%,-50%); width:' + _w + '; max-width:92vw; max-height:82vh; overflow-y:auto; z-index:9999; padding:0; border-radius:6px; box-shadow:0 8px 32px rgba(0,0,0,0.35); background:' + bg + ';';

    var html = '';
    // 标题行
    html += '<div style="padding:14px 20px; border-bottom:1px solid ' + border + '; display:flex; align-items:center;">';
    html += '<span style="font-size:15px; font-weight:bold; color:' + text + ';">' + _i('settings.tier.title', 'AI 等级说明') + '</span>';
    html += '</div>';

    html += '<div style="padding:16px 20px; font-size:13px; line-height:1.9; color:' + text + ';">';

    if (!_tierExpanded) {
      // ── 收拢态 ──
      html += '<div style="margin-bottom:12px;"><b style="color:' + accent + ';">' + _i('settings.tier.lv1', '1档：') + '</b>' + _i('settings.tier.t1', '最低智能，快、便宜。') + '</div>';
      html += '<div style="margin-bottom:14px;"><b style="color:' + accent + ';">' + _i('settings.tier.lv6', '3档：') + '</b>' + _i('settings.tier.t6', '最高智能，慢、贵。') + '</div>';
      html += '<div style="margin-bottom:4px;">' + _i('settings.tier.noAuto', 'qqqide 不再提供自动换档功能，');
      html += '<span id="tier-reason-link" style="color:' + red + '; text-decoration:underline; cursor:pointer;">' + _i('settings.tier.reason', '理由') + '</span>';
      html += '</div>';
    } else {
      // ── 展开态：完整说明 ──
      html += '<div style="margin-bottom:10px;"><b style="color:' + accent + ';">' + _i('settings.tier.lv1', '1档：') + '</b>' + _i('settings.tier.t1', '最低智能，快、便宜。') + '</div>';
      html += '<div style="margin-bottom:14px;"><b style="color:' + accent + ';">' + _i('settings.tier.lv6', '3档：') + '</b>' + _i('settings.tier.t6', '最高智能，慢、贵。') + '</div>';
      html += '<div style="margin-bottom:10px;">' + _i('settings.tier.noAutoReason', 'qqqide 不再提供自动换档功能，理由：') + '</div>';

      html += '<div style="color:' + textDim + '; line-height:1.8;">';
      html += '<p style="margin-top:0;">' + _i('settings.tier.arch', '为了方便你理解，我们划分出了如下架构：') + '</p>';
      html += '<p style="text-align:center; font-weight:bold; color:' + text + ';">project → quest → floor → house → room</p>';
      html += '<p>' + _i('settings.tier.p1', '一个 project 就是一个项目你也可以理解为就是一个文件夹，一个 quest 就是一个任务，你可以在一个任务里盖多层楼，你每发送出去一次消息就等于是盖了一层楼，也就是一个 floor，那你同时可以开多个任务（quest），每一个任务又可以盖多层楼，这很好理解。') + '</p>';
      html += '<p>' + _i('settings.tier.p2', '而在你看不到的后台，其实每一层楼都会跟服务器往返多次消息，也就是表面上你只按了一次发送，但实际上会做多次发送、和接收。') + '</p>';
      html += '<p>' + _i('settings.tier.p3', '为什么会那样？假想一种情况，比如你让服务器改一个超大项目的代码，服务器大概会多次返回查询指定代码的指令，以尽可能地了解你的本地代码，服务器的这种要求可以并行也可以串行，对于串行，服务器发送一个指令回来，你本地接收指令、按指令查询指令要求的代码（结果），再将结果发送回服务器，这样的一来一回我们叫做一个 <b>house</b>。') + '</p>';
      html += '<p>' + _i('settings.tier.p4', '而实际上，服务器可以一次提出多个要求，也就是服务器送回一次消息，你本地会「并行地」去执行多个指令，那么每一个指令我们叫他一个 <b>room</b>，每一个 room 返回一个结果，那看上去「多间 room」就组成了一个 house（对应了跟服务器的一来一回）。但非常重要的一点是，表面上看你只按了一次发送按钮：house 和 room 都是静默、自动地进行的（与服务器的交互）。') + '</p>';
      html += '<p>' + _i('settings.tier.p5', '最终看上去，一个 project 可以包含多个 quest，一个 quest 可以包含多个 floor，一个 floor 可以包含多个 house，一个 house 可以包含多个 room。') + '</p>';
      html += '<p style="margin-top:18px;"><b style="color:' + text + ';">' + _i('settings.tier.p6', '你可以休息一会儿，因为接下来就是重点。') + '</b></p>';
      html += '<p>' + _i('settings.tier.p7', '首先，你最难接受但必须接受的一个事实是：') + '</p>';
      html += '<p style="font-weight:bold; border-left:3px solid ' + red + '; padding-left:12px; color:' + text + ';">' + _i('settings.tier.p8a', '别说 project 和 quest，哪怕是同一个 floor 里面的不同 house（对应物理上的一次服务器往返），它们请求的可能都是物理隔绝的服务器（大模型），简单讲就是，服务器那边即便有缓存，但你也要假设服务器那边根本不会存在任何关于你本次任务（project、quest 或 floor）的任何记忆，也就是你首先必须要颠覆的一点认知是：') + '<span style="color:' + red + ';">' + _i('settings.tier.p8b', 'AI 根本不存在记忆。') + '</span></p>';
      html += '<p>' + _i('settings.tier.p9', '那你可能好奇，AI 是怎么记住 50 层楼之前你们的聊天内容的？你很难接受但必须接受的事实是：每一间 house，也就是哪怕是最细分的一次服务器往返，你发送给服务器的，都尽可能地带上了你之前每一层楼的所有对话、甚至工具查询结果，注意，每一次最细分的服务器往返，代表你即便不是按发送按钮而是后台自动静默的 house 级别的往返，都会尽量带上之前的一切，更别说 floor 级别的发送。而「一切」是指从第一层楼到现在的一切对话、工具调用结果，那样的一个集合也就是「上下文」。') + '</p>';
      html += '<p>' + _i('settings.tier.p10', '你的第一个问题是，那为什么没有盖两层楼就把 1M 的上下文总空间撑爆，主要原因是，根据 IDE 的策略选择不同，即便最保守的 AI IDE，也不会把 200KB 的源代码查询结果直接放进上下文，实际上大概只会截取里面 2KB 的关键行代码，而其他的工具结果，比如日志，基本都会被做成摘要，同样回到 KB 级别。') + '</p>';
      html += '<p>' + _i('settings.tier.p11', '而且 AI IDE 基本都会有自己的压缩策略，qqqide 的压缩策略是保留最近 6 层楼的完整信息，假设压缩时在最近 6 层楼之前有 200 层楼，那那 200 层楼会被压缩成最大 32KB 的摘要。压缩是一次专门的 AI 请求，就比如给 AI 1M 的文本（上下文），要求 AI 总结，返回不超过 32KB 的文本。') + '</p>';
      html += '<p>' + _i('settings.tier.p12', '我希望这就解释了，为什么在一个 quest 里，当你楼修到第 5 层，你放着不管过半年回来，你再按一次发送按钮，AI 还能跟你接着聊（似乎之前的一切它都记得），即便过了半年、模型早已更新换代……因为大模型是无状态的（不会保存关于你的任何记录），而你每一次都会发送完整上下文（它们不是储存在你本地硬盘，就是储存在中转服务器的硬盘里）。') + '</p>';
      html += '<p>' + _i('settings.tier.p13', '你可能还有一点不相信：「AI（大模型）总应该记得些什么？」。没有，什么都不记得。你认为的那些「记得」，只是你本地硬盘或者中转服务器偷偷在记的「小本本」，下次按发送按钮小本本会一起发给 AI。') + '</p>';
      html += '<p style="margin-top:18px;">' + _i('settings.tier.p14', 'ok，有了上面的认知，你可以得到第一个让你放心的结论：') + '</p>';
      html += '<p style="font-weight:bold; border-left:3px solid ' + accent + '; padding-left:12px; color:' + text + ';">' + _i('settings.tier.p15', '「无论怎样切换模型档位都不会导致记忆丢失」') + '</p>';
      html += '<p>' + _i('settings.tier.p16', '即：在任何时间点切换模型档位 → 记忆不会丢失 → 但会左右中间推论的质量。') + '</p>';
      html += '<p style="margin-top:18px;">' + _i('settings.tier.p17', '回到最原始的问题：qqqide 为什么不再提供自动换档功能。') + '</p>';
      html += '<p>' + _i('settings.tier.p18', '答案有两点：') + '</p>';
      html += '<p><b>1、</b>' + _i('settings.tier.p19', '不能保证「用最高的智能去写最重要的代码」，我们知道这一点至关重要，但总会有边界情况。') + '</p>';
      html += '<p><b>2、</b>' + _i('settings.tier.p20', '自动换档本质上是让最高智能的 AI 来评估问题复杂度（再来选择实际干活的 AI），但长远来看，每一层楼都会凭空增加至少一次「最高智能 AI」的调用，这是一笔长远账单，但如果反之，我们不用最高智能去做评估，又会增加第一点对应的风险。') + '</p>';
      html += '<p style="font-weight:bold; margin-top:16px;">' + _i('settings.tier.p21', '最终 qqqide 决定做一个更好用的换档杆，将换档权，百分百地只交在你手里。') + '</p>';
      html += '</div>';
    }

    html += '</div>';
    _tierPanel.innerHTML = html;
    _tierPanel.style.backgroundColor = bg;

    // 绑定事件（关闭仅：点面板外阴影 / Esc，铁律 §4.1）
    if (!_tierExpanded) {
      var link = document.getElementById('tier-reason-link');
      if (link) link.addEventListener('click', _expandTierPopup);
    }
  }

  // ── 导出 API ──
  window.qqqSettings = {
    init: init,
    get: get,
    set: set,
    toggle: toggle,
    onChange: onChange,
    open: open,
    close: close
  };

})();
