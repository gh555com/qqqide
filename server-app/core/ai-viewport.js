// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ai-viewport.js - AI 视口组件
//
// 菜单栏 row-1 的横向豆腐块容器。每个豆腐块 = AI 能看到的一个项目文件夹。
// - 空态：虚线框 + "+"
// - 有项目：实线框 + 文件夹图标（手绘 SVG = core/qqq-icons.js）+ 文件夹名 + "−"
// - hover 项目块：展开该文件夹的目录树下拉（级联子目录向右展开）
// - hover "+" 块：展开最近 20 个主文件夹下拉（qgs global 持久化）
// - 单击目录树中任意项：附加到 AI 对话
// - 单击最近文件夹：在当前窗口添加（空窗口→主文件夹，有主文件夹→辅文件夹）
//
// 持久化层级: global(最近文件夹，唯一真源 core/recent-folders.js) → project(editor tabs) → quest → floor → house → room
//
// API: window.qqqideViewport = { build, addProject, removeProject, getProjects, getMainProject }
// ============================================================================

(function () {
  'use strict';

  const bridge = window.qqqideBridge;

  // ---- state ----
  let projects = []; // [{path, name}]
  let container = null;
  let activeDropdown = null; // currently visible dropdown element
  let _ddFocusLast = true;   // 下拉在场期间的窗口焦点快照（打开瞬间种子，列表关闭即停采样）
  let activeSubmenus = [];   // all open submenu elements

  // ── git 未提交计数 badge ──
  // ★ 轮询机器 v2: 「活动驱动 + 静默退避」——全渲染层唯一周期性 git 重活。六原则:
  //   ① 就绪门控——启动恢复全部完成后才武装（壳层揭幕信号 qqq-ui-ready；
  //      空白窗用 core 就绪 +15s 兜底），首轮再静置 8s
  //   ② 可见+焦点门控——窗口隐藏或失焦 → 暂停（60s 兜底重查防失联）；回前台/可见
  //      立即补一轮。焦点初始态 = document.hasFocus()（后台窗口绝不凭空轮询）；
  //      每轮/每踢再按 hasFocus 自愈一次（防漏 focus 事件）
  //   ③ 活动驱动——IDE 内文件落盘即时踢（window.qqqGitPoll.kick）:
  //      AI 写工具（shell-rpc 'qqq-file-written'）/ AI run_command 完成
  //      （panel-a4 → 'qqq-fs-activity'）/ 编辑器保存（editor.js）/
  //      Roam 文件操作（q2-roam _vigBump fc）/ git goods 变更操作 /
  //      下载·导出落盘。2.5s 防抖合并突发 + 距上轮 15s 最小间隔
  //      （活跃期密度上限 = 15s 节拍）
  //   ④ 静默退避——连续无变化轮数翻倍: 30s→60s→120s；任何变化清零
  //      （闲时最长 2 分钟一次 = 外部改动兜底心跳）
  //   ⑤ 非仓库退避——git 非零退出（非仓库/路径失效）10 分钟重探一次
  //   ⑥ 硬错误退避——spawn 级失败（git 缺失/被杀）60s→×2→10min 封顶；成功清零
  //   副产物: 单仓库连续慢 ≥2 轮 → 一次性提示开启 untracked cache（2~10× 提速，
  //   仅用户点击才写仓库配置；先 --test-untracked-cache 探测支持性）
  var _gitBadgeCache = {};       // path → { count, error }
  var _gitBadgeEls = {};         // path → badge DOM element (direct reference)
  var _gitPoll = {
    gateStarted: false, armed: false, timer: null, running: false,
    kickPending: false,        // 踢落在一轮运行中 → 轮末补一轮
    roundChanged: false,       // 本轮是否出现计数变化（静默退避输入）
    bin: null,                 // git 路径（会话级缓存；硬错误时清空重解析）
    lastDur: 0,                // 上轮最慢单仓库耗时 ms（自适应间隔依据）
    lastRoundEnd: 0,           // 上轮结束墙钟（踢最小间隔依据）
    lastChangeTs: 0,           // 最近一次计数变化墙钟（诊断）
    quiet: 0,                  // 连续无变化轮数（静默退避依据）
    lastKickSrc: '',           // 最近一次活动踢来源（诊断）
    failBackoff: 0,            // 硬错误退避 ms（0 = 正常）
    focused: true,             // init 后立即校正为 document.hasFocus()
    nonRepo: {},               // path → 重探时间戳（非仓库退避）
    slowHits: {},              // path → 连续慢轮数
    ucAsked: {},               // path → 1（本会话已提示/已处理）
    rounds: 0, errors: 0, kicks: 0, spawns: 0   // 诊断（window.qqqGitPoll.stats()）
  };
  try { _gitPoll.focused = !!document.hasFocus(); } catch (_) { }
  var _GIT_POLL_MIN_MS = 30000, _GIT_POLL_MAX_MS = 120000;
  var _GIT_SLOW_MS = 1500, _GIT_SLOW_RESET_MS = 1200, _GIT_UC_HITS = 2;
  var _GIT_KICK_DEBOUNCE_MS = 2500, _GIT_KICK_GAP_MS = 15000, _GIT_NONREPO_MS = 600000;

  // ★ 2026-12-16 自动 git 调用的唯一硬化前缀（#28 / #29 规则）——不接受每处各写一遍。
  //   仓库自带的 .git/config 能指挥 git 执行外部程序：
  //     core.fsmonitor = <程序>  —— status / diff 会去跑它
  //     core.hooksPath = <目录>  —— 写索引类命令会跑那目录里的钩子脚本
  //     core.pager     = <程序>  —— 终端分页器被换成它
  //   所以**自动发起**的 git 调用一律在命令行上钉死关掉这三项，不看仓库配置。
  //   （core.hooksPath= 空值 = 不启用钩子目录；与不传时的钩子行为做过 on/off 对照。）
  //   用户显式发起的操作（git 面板里点提交/拉取）不在本出口内，钩子语义保留。
  var _GIT_AUTO_HARDEN = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', '-c', 'core.pager=cat'];
  function _gitAutoArgs(args) { return _GIT_AUTO_HARDEN.concat(args || []); }

  function _gitPollPaused() {
    return document.hidden || !_gitPoll.focused;
  }

  // 统一排程入口（单一 timer 字段——任何重排先清旧定时器，杜绝双发）
  function _gitPollRequest(ms) {
    if (!_gitPoll.armed) return;
    if (_gitPoll.running) { _gitPoll.kickPending = true; return; }
    if (_gitPoll.timer) { clearTimeout(_gitPoll.timer); _gitPoll.timer = null; }
    _gitPoll.timer = setTimeout(_gitPollRound, ms);
  }

  function _gitPollDelay() {
    if (_gitPoll.failBackoff > 0) return _gitPoll.failBackoff;
    // 静默退避: 30s → 60s → 120s（连续无变化翻倍，任何变化清零）
    var q = Math.min(_gitPoll.quiet, 3);
    var d = Math.min(_GIT_POLL_MIN_MS * Math.pow(2, q), _GIT_POLL_MAX_MS);
    if (_gitPoll.lastDur > _GIT_SLOW_RESET_MS) {
      d = Math.max(d, Math.min(_gitPoll.lastDur * 10, _GIT_POLL_MAX_MS));
    }
    return d;
  }

  function _gitPollSchedule() {
    // 轮末：有挂起的活动踢 → 略后再补一轮（消解与上一轮的写竞争）
    if (_gitPoll.kickPending) { _gitPoll.kickPending = false; _gitPollRequest(_GIT_KICK_DEBOUNCE_MS + 3000); return; }
    _gitPollRequest(_gitPollDelay());
  }

  // 焦点/可见回归踢（立即补一轮，300ms 让位当前帧）
  function _gitPollFocusKick() {
    if (!_gitPoll.armed || _gitPollPaused()) return;
    _gitPollRequest(300);
  }

  // ★ 活动踢（文件落盘信号 → 即时刷新，2.5s 防抖 + 距上轮 15s 最小间隔）
  function _gitPollKick(reason) {
    if (!_gitPoll.armed) return;
    if (!document.hidden && document.hasFocus()) _gitPoll.focused = true;   // 焦点自愈
    if (_gitPollPaused()) return;      // 不可见不跑（聚焦/可见回归时自会补一轮）
    _gitPoll.kicks++;
    _gitPoll.lastKickSrc = reason || '';
    var gap = Math.max(0, (_gitPoll.lastRoundEnd || 0) + _GIT_KICK_GAP_MS - Date.now());
    _gitPollRequest(Math.max(_GIT_KICK_DEBOUNCE_MS, gap));
  }

  function _gitPollRound() {
    if (!_gitPoll.armed || _gitPoll.running) return;
    // 焦点自愈（防漏 focus 事件；后台窗口绝不凭空轮询）
    if (!document.hidden && document.hasFocus()) _gitPoll.focused = true;
    if (!projects.length) { _gitPollSchedule(); return; }
    if (_gitPollPaused()) {
      // 暂停期不跑；恢复路径 = visibilitychange / focus → 踢；60s 兜底重查防失联
      _gitPollRequest(60000);
      return;
    }
    _gitPoll.running = true;
    _gitPoll.roundChanged = false;
    var maxOne = 0, hardErr = false;
    var idx = 0;
    (function next() {
      if (idx >= projects.length) return Promise.resolve();
      var p = projects[idx++];
      if ((_gitPoll.nonRepo[p.path] || 0) > Date.now()) return next();   // 非仓库退避中
      var pt0 = performance.now();
      return Promise.resolve(_checkOneGitBadge(p)).then(function (res) {
        var pd = performance.now() - pt0;
        if (pd > maxOne) maxOne = pd;
        if (res === 'hard') hardErr = true;
        _gitSlowTrack(p.path, pd);
        return next();
      });
    })().catch(function () { }).then(function () {
      _gitPoll.running = false;
      _gitPoll.rounds++;
      if (maxOne > 0) _gitPoll.lastDur = maxOne;
      _gitPoll.lastRoundEnd = Date.now();
      // 静默退避输入：任何计数变化/状态转换 → 清零；无变化 → 翻倍档位
      if (_gitPoll.roundChanged) { _gitPoll.quiet = 0; _gitPoll.lastChangeTs = Date.now(); }
      else if (_gitPoll.quiet < 9) _gitPoll.quiet++;
      if (hardErr) {
        _gitPoll.errors++;
        _gitPoll.failBackoff = _gitPoll.failBackoff ? Math.min(_gitPoll.failBackoff * 2, 600000) : 60000;
      } else {
        _gitPoll.failBackoff = 0;
      }
      _gitPollSchedule();
    });
  }

  function _gitSlowTrack(path, pd) {
    if (pd > _GIT_SLOW_MS) {
      var n = (_gitPoll.slowHits[path] || 0) + 1;
      _gitPoll.slowHits[path] = n;
      if (n >= _GIT_UC_HITS) _gitUcHint(path, pd);
    } else if (pd < _GIT_SLOW_RESET_MS) {
      _gitPoll.slowHits[path] = 0;
    }
  }

  // ★ 大仓库提速提示（2026-09-24）: untracked cache = git 官方针对「大工作区 +
  //   大量未跟踪文件」的索引缓存（2~10×）。每仓库每会话至多提示一次；
  //   一切仓库配置写入仅发生在用户点击后（零静默写盘）。
  function _gitUcHint(path, pd) {
    if (_gitPoll.ucAsked[path]) return;
    _gitPoll.ucAsked[path] = 1;
    var name = String(path).split(/[\\/]/).filter(Boolean).pop() || path;
    var sec = (pd / 1000).toFixed(1);
    (async function () {
      try {
        var cfg = await bridge.qz.spawn({
          cmd: _gitPoll.bin || 'git',
          args: _gitAutoArgs(['-C', path, 'config', '--get', 'core.untrackedCache']),
          timeout: 8000
        });
        // 已开过 → 静默（慢是别的原因，别再打扰）
        if (cfg && cfg.exitCode === 0 && String(cfg.stdout || '').trim() === 'true') return;
      } catch (_) { }
      if (!window.qqqideQoast) return;
      try {
        window.qqqideQoast.show(
          window._i('gitPoll.ucHint',
            '⚠️ 大仓库 {name} 的 git 状态扫描较慢（{sec}s/次）——开启 untracked cache 可提速 2~10 倍',
            { name: name, sec: sec }),
          {
            duration: 0, type: 'warning',
            action: {
              label: window._i('gitPoll.ucEnable', '开启'),
              onClick: function () { _gitUcEnable(path, name); }
            }
          });
      } catch (_) { }
    })();
  }

  async function _gitUcEnable(path, name) {
    var gitBin = _gitPoll.bin || 'git';
    function _qoast(msg, type, dur) {
      try { window.qqqideQoast.show(msg, { duration: dur || 9000, type: type || 'info' }); } catch (_) { }
    }
    function _fail() { _qoast(window._i('gitPoll.ucFail', '该仓库不支持 untracked cache（可能非本地磁盘），未做任何修改'), 'warning', 0); }
    try {
      var t = await bridge.qz.spawn({ cmd: gitBin, args: _gitAutoArgs(['-C', path, 'update-index', '--test-untracked-cache']), timeout: 20000 });
      if (!t || t.exitCode !== 0) { _fail(); return; }
      var e1 = await bridge.qz.spawn({ cmd: gitBin, args: _gitAutoArgs(['-C', path, 'update-index', '--untracked-cache']), timeout: 20000 });
      if (!e1 || e1.exitCode !== 0) { _fail(); return; }
      try { await bridge.qz.spawn({ cmd: gitBin, args: _gitAutoArgs(['-C', path, 'config', 'core.untrackedCache', 'true']), timeout: 8000 }); } catch (_) { }
      _gitPoll.slowHits[path] = 0;
      _gitPoll.lastDur = 0;   // 下一轮立即重测真实耗时
      _qoast(window._i('gitPoll.ucDone', '✓ 已为 {name} 开启 untracked cache，下次扫描起生效', { name: name }), 'info', 9000);
    } catch (e) { _fail(); }
  }

  // 返回: 'ok' = 成功 / 'soft' = git 跑了但非零退出（非仓库/路径失效——10 分钟退避） /
  //       'hard' = spawn 级失败（git 缺失/被杀——进退避 + 下轮重解析路径）
  async function _checkOneGitBadge(proj) {
    try {
      if (!_gitPoll.bin) {
        var gitBin = 'git';
        if (bridge.components && bridge.components.getBin) {
          try { var bin = await bridge.components.getBin('git'); if (bin) gitBin = bin; } catch (_) { }
        }
        _gitPoll.bin = gitBin;   // 会话级缓存: 每轮每仓库 2 次 IPC → 全程 2 次
      }
      _gitPoll.spawns++;
      // ★ 2026-12-10 硬化的第 1 处（PR#29 的规则，取规则不取补丁）：
      //   仓库 .git/config 里写了 core.fsmonitor=<程序> 时，`git status` 会去执行它 ——
      //   克隆来的、解包来的、别人递来的目录都能这么干（本地 = 我们已经在跑的进程权限）。
      //   所有自动 git 调用一律经 _gitAutoArgs（唯一出口），不依赖对方的配置。
      var r = await bridge.qz.spawn({
        cmd: _gitPoll.bin,
        args: _gitAutoArgs(['-C', proj.path, 'status', '--porcelain']),
        timeout: 20000   // 8s→20s: 大仓库给它跑完的机会（超时不再常态误判）
      });
      if (!r || r.exitCode !== 0) {
        // 非仓库/路径失效 → 10 分钟退避（禁每轮空转）
        _gitPoll.nonRepo[proj.path] = Date.now() + _GIT_NONREPO_MS;
        var prevS = _gitBadgeCache[proj.path];
        _gitBadgeCache[proj.path] = { error: true };
        if (!prevS || !prevS.error) _gitPoll.roundChanged = true;
        return 'soft';
      }
      var count = (r.stdout || '').split('\n').filter(Boolean).length;
      var prev = _gitBadgeCache[proj.path];
      _gitBadgeCache[proj.path] = { count: count, error: false };
      if (_gitPoll.nonRepo[proj.path]) delete _gitPoll.nonRepo[proj.path];   // 已恢复为仓库
      if (!prev || prev.error || prev.count !== count) _gitPoll.roundChanged = true;
      _updateBadgeDOM(proj.path, count);
      // ★ 密钥脱敏触发器（secret-guard.js）：porcelain 原文变化才干活（上升沿）
      try {
        window.dispatchEvent(new CustomEvent('qqq:git-dirty', {
          detail: { path: proj.path, porcelain: r.stdout || '', count: count }
        }));
      } catch (_) { }
      return 'ok';
    } catch (e) {
      _gitPoll.bin = null;   // 可能 git 尚未就绪（组件安装中）/被拦 → 下轮重解析
      _gitBadgeCache[proj.path] = { error: true };
      return 'hard';
    }
  }

  function _updateBadgeDOM(path, count) {
    var el = _gitBadgeEls[path];
    if (!el) return;
    if (count > 0) {
      el.style.display = '';
      el.textContent = String(count);  // ★ 真实数字全显示，禁 99+ 截断
      // ★ 仅超三位（≥1000）才加宽适配，1-3 位豆腐块/字号零变化
      el.classList.toggle('aiv-git-wide', String(count).length > 3);
    } else {
      el.style.display = 'none';
    }
    _scheduleFit(); // ★ badge 宽度变化影响预算 → 重算
  }

  function _armGitPoll() {
    if (_gitPoll.armed) return;
    _gitPoll.armed = true;
    _gitPollRequest(8000);   // 亮相后再静置 8s（恢复尾巴让路）
  }

  function _startGitBadgePolling() {
    if (_gitPoll.gateStarted) return;
    _gitPoll.gateStarted = true;
    // ② 可见门控接线
    document.addEventListener('visibilitychange', function () { if (!document.hidden) _gitPollFocusKick(); });
    window.addEventListener('focus', function () { _gitPoll.focused = true; _gitPollFocusKick(); });
    window.addEventListener('blur', function () { _gitPoll.focused = false; });
    // ① 就绪门控: 壳层揭幕信号（qqq-ui-ready，shell.js 在启动面板撤除时派发）→ 武装
    if (window.__qqqUiShown) { _armGitPoll(); return; }
    window.addEventListener('qqq-ui-ready', _armGitPoll, { once: true });
    // 兜底: 无 AI 面板信号的窗口（空白窗/降级路径）→ core 就绪 15s 后武装；
    // 极限兜底 90s（任何异常都绝不永久失联）
    var _t0 = Date.now();
    var iv = setInterval(function () {
      if (_gitPoll.armed) { clearInterval(iv); return; }
      if (window.__qqqCoreReady) { clearInterval(iv); setTimeout(_armGitPoll, 15000); }
      else if (Date.now() - _t0 > 90000) { clearInterval(iv); _armGitPoll(); }
    }, 3000);
  }

  // 诊断入口（DevTools）: 轮数/踢数/生成进程数/静默档/退避/非仓库名单
  window.qqqGitPoll = {
    stats: function () {
      var nr = [], now = Date.now();
      for (var k in _gitPoll.nonRepo) { if (_gitPoll.nonRepo[k] > now) nr.push(k); }
      return {
        armed: _gitPoll.armed, running: _gitPoll.running, rounds: _gitPoll.rounds,
        errors: _gitPoll.errors, kicks: _gitPoll.kicks, spawns: _gitPoll.spawns,
        quiet: _gitPoll.quiet, lastKickSrc: _gitPoll.lastKickSrc, nextDelayMs: _gitPollDelay(),
        lastDurMs: Math.round(_gitPoll.lastDur), backoffMs: _gitPoll.failBackoff,
        lastChangeMsAgo: _gitPoll.lastChangeTs ? (now - _gitPoll.lastChangeTs) : -1,
        nonRepo: nr, slowHits: _gitPoll.slowHits,
        projects: projects.map(function (p) { return p.path; })
      };
    },
    kick: function (reason) { _gitPollKick(reason); }
  };

  // ---- module-level state (dropdown stays forever until explicit dismiss) ----
  let _activeBlockEl = null;
  let _dirCache = new Map(); // per-dropdown cache: key=dirPath, value=entries[]
  let _hoverTimer = null;
  function cancelHover() { if (_hoverTimer) { clearTimeout(_hoverTimer); _hoverTimer = null; } }

  // ---- ★ 超窄窗口自适应机器（2026-09-16）: 三档降级 全名 → 均分 → 图标态 ----
  //   背景: 旧 flex-wrap:wrap 会换行撑破 30px 固定高菜单行；旧名字固定 140px 不可缩。
  //   机制: 容器 flex:1 1 auto 恒=可用宽（外部决定，与内容无关）→ 此处按预算均分名字宽
  //         统一档位（不各自为政）→ 预算不足统一转图标态（aiv-noname）→ 极限溢出滚轮横滚兜底。
  //   ⚠ 魔法数字与 shell-main.css 同步: gap=6 / 容器 padding=16 / 固定块成本≈72
  var AIV_NAME_MIN = 32;    // 名字可读下限（≈3字符级）: 低于此值名字无识别价值 → 全部块转图标态
  var AIV_NAME_MAX = 140;   // 名字上限（与 .aiv-block-name 设计一致）
  var AIV_BLOCK_FIXED = 72; // 每块固定成本估算（padding16+icon19+rm22+平均badge15）
  var _fitRaf = 0;

  function _scheduleFit() {
    if (_fitRaf) return;
    _fitRaf = requestAnimationFrame(function () { _fitRaf = 0; _fitViewport(); });
  }

  function _fitViewport() {
    if (!container || !projects.length) return;
    var n = projects.length;
    var avail = container.clientWidth;
    if (avail <= 0) return;
    var per = Math.floor((avail - 16 - 6 * n) / n - AIV_BLOCK_FIXED);
    if (per >= AIV_NAME_MIN) {
      if (per > AIV_NAME_MAX) per = AIV_NAME_MAX;
      if (container.style.getPropertyValue('--aiv-name-w') !== per + 'px') {
        container.style.setProperty('--aiv-name-w', per + 'px');
      }
      container.classList.remove('aiv-noname');
      // 单向防溢校正（估算误差兜底；最多 2 轮只减不增，防振荡）
      for (var i = 0; i < 2 && container.scrollWidth > container.clientWidth + 1; i++) {
        var over = container.scrollWidth - container.clientWidth;
        per = Math.max(AIV_NAME_MIN, per - Math.ceil(over / n) - 1);
        container.style.setProperty('--aiv-name-w', per + 'px');
      }
    } else {
      container.classList.add('aiv-noname');
    }
  }

  // ★ 模糊匹配：空格 = AND，逐字符顺序匹配
  function _fuzzyMatch(query, target) {
    var lower = target.toLowerCase();
    var pos = 0;
    for (var i = 0; i < query.length; i++) {
      pos = lower.indexOf(query[i], pos);
      if (pos === -1) return false;
      pos++;
    }
    return true;
  }

  // ★ 每目录独立快照 + 滚动位置
  var _lastHoveredSubdirByPath = {};
  var _scrollPosByPath = {};
  var SNAPSHOT_MAX_ENTRIES = 500;

  function _setSnapshot(parentDir, childName) {
    _lastHoveredSubdirByPath[parentDir] = childName;
    var keys = Object.keys(_lastHoveredSubdirByPath);
    if (keys.length > SNAPSHOT_MAX_ENTRIES) { delete _lastHoveredSubdirByPath[keys[0]]; }
  }

  // ★ 每目录排序偏好：'n'=文件名倒序(默认), 'm'=修改时间倒序
  var _sortPrefByPath = {};
  var SORT_PREFS_KEY = 'ai.viewport.sortPrefs';
  // ★ 树展开快照（项目级，key=主文件夹自身路径 → 树的宿主=项目，跟项目走）
  var TREE_SNAPS_KEY = 'ai.viewport.treeSnapshots';
  // ★ 滚动位置（OS 级，key=任意目录绝对路径 → 偏好属于目录本身）
  var SCROLL_POS_KEY = 'ai.viewport.scrollPositions';

  // ★ OS 级持久化桥 (2026-08-07 F3): %LOCALAPPDATA%/qqqide/ai.sq3
  //   语义: key=目录/文件绝对路径 → 偏好属于目录，跨主文件夹/跨绿色包/跨窗口一致
  function _osBridge() {
    var b = bridge.aiState;
    if (!b || typeof b.get !== 'function') return null;
    return b;
  }

  function _getOnlyDb() {
    var mainProj = projects[0];
    if (!mainProj || !mainProj.path) return null;
    if (!window.qgs || typeof window.qgs.project !== 'function') return null;
    var onlyPath = mainProj.path.replace(/\\/g, '/').replace(/\/$/, '') + '/_qqq/alphal/only.sq3';
    return window.qgs.project(onlyPath, 'qqq.only', { v: 1, form: 'doc' });
  }

  function _loadSortPrefs() {
    var os = _osBridge();
    if (os) {
      // ★ OS 级主通道
      os.get(SORT_PREFS_KEY).then(function (data) {
        if (data && typeof data === 'object') { _sortPrefByPath = data; return; }
        // ★ 迁移：OS 无数据 → 读旧 only.sq3 → 写入 OS → 删旧 key
        _migrateFromOnlyDb(SORT_PREFS_KEY, function (v) { _sortPrefByPath = v; });
      }).catch(function () { });
      return;
    }
    // 降级: 旧项目级通道（无 OS 桥环境）
    var db = _getOnlyDb();
    if (!db) return;
    db.get(SORT_PREFS_KEY).then(function (data) {
      if (data && typeof data === 'object') { _sortPrefByPath = data; }
    }).catch(function () { });
  }

  // ★ 一次性迁移：旧 only.sq3 → OS 级 ai.sq3，成功后删除旧 key
  function _migrateFromOnlyDb(key, apply) {
    var db = _getOnlyDb();
    if (!db) return;
    db.get(key).then(function (data) {
      if (!data || typeof data !== 'object' || !Object.keys(data).length) return;
      apply(data);
      var os = _osBridge();
      if (os) {
        os.set(key, data).catch(function () { });
        if (db.del) { db.del(key).catch(function () { }); }
      }
    }).catch(function () { });
  }

  function _saveSortPrefs() {
    var os = _osBridge();
    if (os) { os.set(SORT_PREFS_KEY, _sortPrefByPath).catch(function () { }); return; }
    var db = _getOnlyDb();
    if (!db) return;
    // ★ setNow 而非 set：确保 Ctrl+R 热重载前已刷盘
    if (db.setNow) db.setNow(SORT_PREFS_KEY, _sortPrefByPath).catch(function () { });
    else db.set(SORT_PREFS_KEY, _sortPrefByPath).catch(function () { });
  }

  // ★ 树展开快照：项目级持久化到 only.sq3（key=主文件夹自身路径 → 跟项目走正确）
  function _loadViewportState() {
    var db = _getOnlyDb();
    if (!db) return;
    db.get(TREE_SNAPS_KEY).then(function (data) {
      if (data && typeof data === 'object') { _treeSnapshots = data; }
    }).catch(function () { });
    // ★ 滚动位置: OS 级读取（原项目级 key 不再读）
    var os = _osBridge();
    if (os) {
      os.get(SCROLL_POS_KEY).then(function (data) {
        if (data && typeof data === 'object') { _scrollPosByPath = data; return; }
        // ★ 迁移：旧 only.sq3 → OS
        _migrateFromOnlyDb(SCROLL_POS_KEY, function (v) { _scrollPosByPath = v; });
      }).catch(function () { });
    }
  }

  function _saveViewportState() {
    var db = _getOnlyDb();
    if (db) {
      if (db.setNow) {
        db.setNow(TREE_SNAPS_KEY, _treeSnapshots).catch(function () { });
      } else {
        db.set(TREE_SNAPS_KEY, _treeSnapshots).catch(function () { });
      }
    }
    // ★ 滚动位置: OS 级写入
    var os = _osBridge();
    if (os) { os.set(SCROLL_POS_KEY, _scrollPosByPath).catch(function () { }); }
  }

  // ★ 滚动位置防抖落盘：滚动中高频触发，关闭下拉/beforeunload 兜底全量刷
  var _scrollPersistTimer = null;
  function _scheduleScrollPersist() {
    if (_scrollPersistTimer) return;
    _scrollPersistTimer = setTimeout(function () {
      _scrollPersistTimer = null;
      _saveScrollPosOnly();
    }, 800);
  }
  function _saveScrollPosOnly() {
    var os = _osBridge();
    if (os) { os.set(SCROLL_POS_KEY, _scrollPosByPath).catch(function () { }); }
  }

  // ★ 筛选框：模糊匹配+空格AND，筛选时清除子列表。右边 N/M 排序按钮。
  function _createFilterBar(scrollContainer, dirPath) {
    var bar = document.createElement('div');
    bar.className = 'aiv-filter-bar';
    bar.style.cssText = 'display:flex; padding:4px 6px; flex-shrink:0; border-bottom:1px solid var(--border-color); align-items:center; gap:4px; position:relative; z-index:60;'; // ★ z-index 60 > 滑轨 50：筛选框/排序按钮点击不被滑轨命中区截胡
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'aiv-filter-input';
    input.placeholder = window._i('shell.viewport.filterPh', '筛选...');
    input.setAttribute('data-i18n-placeholder', 'shell.viewport.filterPh');   // ★ 语言切换自动保鲜
    input.style.cssText =
      'flex:1; background:var(--base2); border:1px solid var(--border-color); ' +
      'border-radius:2px; padding:4px 6px; font-size:12px; color:var(--text-primary); ' +
      'outline:none; box-sizing:border-box;';
    input.addEventListener('input', function () {
      var val = this.value;
      var outer = scrollContainer._outer || scrollContainer.parentElement;
      _closeDescendantSubmenus(outer);
      var rows = scrollContainer.querySelectorAll(':scope > .aiv-dd-row');
      if (!val) {
        rows.forEach(function (r) { r.style.display = ''; });
        return;
      }
      var tokens = val.toLowerCase().split(/\s+/).filter(Boolean);
      rows.forEach(function (row) {
        var name = (row.dataset.name || '').toLowerCase();
        var match = tokens.every(function (t) { return _fuzzyMatch(t, name); });
        row.style.display = match ? '' : 'none';
      });
    });
    bar.appendChild(input);

    // ---- N / M 排序按钮 ----
    function _makeSortBtn(label, mode) {
      var btn = document.createElement('button');
      btn.className = 'aiv-sort-btn';
      btn.textContent = label;
      btn.title = mode === 'n' ? window._i('shell.viewport.sortByName', '按文件名排序') : window._i('shell.viewport.sortByMtime', '按修改时间排序');
      btn.setAttribute('data-i18n-title', mode === 'n' ? 'shell.viewport.sortByName' : 'shell.viewport.sortByMtime');   // ★ 语言切换自动保鲜
      btn.style.cssText =
        'width:24px; height:24px; border:1px solid var(--border-color); border-radius:2px; ' +
        'color:var(--text-primary); font-size:12px; font-weight:bold; ' +
        'cursor:pointer; padding:0; line-height:22px; text-align:center; flex-shrink:0; ' +
        'transition:none;';
      btn.style.background = 'transparent';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        e.preventDefault();
        var cur = _sortPrefByPath[dirPath] || 'n';
        if (cur === mode) return;
        // ★ 只持久化非默认值：m 存，n 删（默认即 n，省存储）
        if (mode === 'm') {
          _sortPrefByPath[dirPath] = 'm';
        } else {
          delete _sortPrefByPath[dirPath];
        }
        _saveSortPrefs();
        _dirCache.delete(dirPath + '|n');
        _dirCache.delete(dirPath + '|m');
        _dirCache.delete(dirPath);  // 清理旧 key（无 mode 后缀）
        // ★ 切换按钮高亮：只有 mode 匹配的亮，其余透明
        var allBtns = bar.querySelectorAll('.aiv-sort-btn');
        allBtns.forEach(function (b) { b.style.background = 'transparent'; });
        btn.style.background = 'var(--gold-accent-bg)';
        // ★ 重新渲染本列表：清空 + 重新 loadDirInto
        var outer = scrollContainer._outer || scrollContainer.parentElement;
        _closeDescendantSubmenus(outer);
        while (scrollContainer.firstChild) { scrollContainer.removeChild(scrollContainer.firstChild); }
        loadDirInto(scrollContainer, dirPath, outer._projectRoot);
      });
      return btn;
    }
    var nBtn = _makeSortBtn('N', 'n');
    var mBtn = _makeSortBtn('M', 'm');
    var curMode = _sortPrefByPath[dirPath] || 'n';
    if (curMode === 'n') {
      nBtn.style.background = 'var(--gold-accent-bg)';
    } else {
      mBtn.style.background = 'var(--gold-accent-bg)';
    }
    bar.appendChild(nBtn);
    bar.appendChild(mBtn);

    return bar;
  }

  function _closeDescendantSubmenus(outer) {
    if (!outer) return;
    if (outer._childSub) { closeSubmenuTree(outer._childSub); outer._childSub = null; }
  }

  // ---- 树展开快照：每个顶层文件夹记住关闭前的完整路径链 ----
  var _treeSnapshots = {}; // projectPath → [relPath1, relPath2, ...]
  // relPath = dirPath.substring(projectRoot.length)，如 ["src", "src/app", "src/app/components"]

  // 原生滚动条由 qh 真理机器接管隐藏，此处不再注入

  // ---- helpers ----
  function basename(p) {
    if (!p) return '';
    const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
    return parts[parts.length - 1] || p;
  }

  function truncName(name, max) {
    max = max || 22;
    return name.length > max ? name.slice(0, max) + '…' : name;
  }

  // ★ 中部截断（字符位宽）：首部占剩余空间，尾部固定 N 字符，省略号置中
  // 用字符数而非字节数——字节宽度未可预测（ASCII=1b, 中文=3b, 同字节数宽度差3倍）
  function truncMiddle(name, maxLen, tailChars) {
    maxLen = maxLen || 26;
    tailChars = tailChars || 12; // 覆盖 .configtion .config.js 等长后缀
    if (name.length <= maxLen) return name;
    var headLen = maxLen - tailChars - 1; // -1 为「…」
    if (headLen < 2) headLen = 2;
    var head = name.slice(0, headLen);
    var tail = name.slice(-tailChars);
    return head + '…' + tail;
  }

  function pathJoin(a, b) {
    if (!a) return b;
    if (a.endsWith('/') || a.endsWith('\\')) return a + b;
    return a + (a.includes('\\') ? '\\' : '/') + b;
  }

  var SKIP_DIRS = ['node_modules', '.git'];

  // ★ 自然排序：数字部分按数值比较，非数字部分按字符串比较
  //   如 q1 < q2 < q10 < q11（而非字典序 q1 < q10 < q11 < q2）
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
        if (ap !== bp) return ap < bp ? -1 : 1;
      }
    }
    return 0;
  }

  var CACHE_TTL = 10000;  // 缓存 10 秒后过期，下次 hover 重新读盘
  async function listDir(p, sortMode) {
    var mode = sortMode || _sortPrefByPath[p] || 'n';
    var cacheKey = p + '|' + mode;
    var cached = _dirCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.entries;
    try {
      // ★ bridge.fs.list 主进程已并行 stat，直接返回 mtimeMs
      var entries = await bridge.fs.list(p);
      entries.sort(function (x, y) {
        if (x.isDir !== y.isDir) return x.isDir ? -1 : 1;
        if (mode === 'm') {
          return (y.mtimeMs || 0) - (x.mtimeMs || 0);
        }
        // 默认 'n'：文件名倒序（数字大的在上）
        return naturalCompare(y.name, x.name);
      });
      _dirCache.set(cacheKey, { entries, ts: Date.now() });
      return entries;
    } catch (e) {
      return [];
    }
  }

  // ---- 最近文件夹：唯一真源 = core/recent-folders.js（数据 + 行渲染）----
  //   合并/去重/墓碑/双写/跨窗口同步/行渲染全在模块内 —— 本文件禁再写第二套算法
  //   （旧实现本文件 + shell-menu.js 各一份读-改-写，两窗口同时写会互相抹条目）。
  function _recents() {
    return (window.qqqRecentFolders && typeof window.qqqRecentFolders === 'object') ? window.qqqRecentFolders : null;
  }

  function _qgsNs() {
    if (window.qgs && typeof window.qgs.ns === 'function') {
      return window.qgs.ns('qqqide', { v: 1, form: 'doc' });
    }
    return null;
  }

  // 写入唯一入口（roam / 菜单 / 本文件全部走它；路径归一与垃圾过滤在模块内）
  function _bumpRecent(folderPath) {
    var r = _recents();
    if (r) r.bump(folderPath).catch(function () { });
  }

  // 异步校验主文件夹锁：若该项目已被其他实例/窗口锁定，从视口移除
  // 仅在 ?folder= 新窗口场景使用，作为主进程 claimProject 仲裁的兜底（2026-08-10 改 query）
  function _verifyFolderLock(folderPath) {
    // 延迟 2s 再检查（主进程仲裁先行，渲染层只做展示层兜底）
    setTimeout(function () {
      var pl = bridge && bridge.projectLock;
      if (!pl) return;
      pl.query(folderPath).then(function (res) {
        if (!res || !res.locked) return; // 无锁/僵尸/本实例无锁 → 安全
        if (res.self) return; // 本实例自己的锁（主进程仲裁已持有）→ 跳过，避免自误判
        var idx = -1;
        for (var i = 0; i < projects.length; i++) {
          if (projects[i].path === folderPath) { idx = i; break; }
        }
        if (idx > 0) {
          console.warn('[ai-viewport] locked by another instance for ' + folderPath + ' (pid=' + (res.holder && res.holder.pid) + '), removing from viewport');
          projects.splice(idx, 1);
          saveProjects();
          render();
          _notifyChanged();
        } else if (idx === 0) {
          // ★ 主文件夹被占用 → 清空整个视口（2026-08-13 定案，替代旧「保留+警告」）：
          //   旧行为留下残血窗口——视口带整套成员但面板永不绑定，边界漏洞黑洞。
          //   清空 = 干净新窗口，用户手动添加其他项目即可重新开始。
          clearAllProjects(folderPath);
        }
      }).catch(function () { /* 查询失败不阻断 */ });
    }, 2000);
  }

  // ★ URL 显式指定主文件夹（?restore=1&folder=X / ?fresh=1&folder=X）→ 不参与全局恢复点竞争
  function _urlSpecifiesMain() {
    try { return window.location.search.indexOf('folder=') !== -1; } catch (_) { return false; }
  }

  // ★ fresh=1 空白新窗口同样不参与全局恢复点竞争（铁律 8.3：restore/fresh 窗口不写 last_main_folder）
  //   修复（2026-08-08）：?fresh=1 无 folder= 时 _urlSpecifiesMain() 为 false → 原守卫漏放行
  function _isFreshWindow() {
    try { return window.location.search.indexOf('fresh=1') !== -1; } catch (_) { return false; }
  }

  // ═══ OS 级工作空间唯一真理源（2026-08-08 定案: 独立 ws.sq3）═══
  //   语义: 主文件夹 + 出战阵营 = 工作空间记忆，存 %LOCALAPPDATA%/qqqide/ws.sq3
  //   （kope/roam/ai 同款：OS 级独立单库，跨绿色包/跨 dev/跨窗口一致，异常退出不丢）
  //   ★ 独立库意义: 彻底删除工作空间记忆 = 删 ws.sq3，不污染 ai.sq3 的
  //     sortPrefs/scrollPositions/recent 等其他记忆块
  //   key 设计: lastMainFolder 单值 + formation.{mainPath} 每主文件夹一条阵营
  //   → 不同主文件夹阵营天然隔离，无互相覆盖竞态；同主文件夹仅一窗口（项目锁）→ 无并发写
  //   恢复优先级: 启动目录 global.sq3（last_main_folder）→ OS ws.sq3 兜底 + 回写 global.sq3
  var WS_LAST_KEY = 'lastMainFolder';
  var WS_FORM_PREFIX = 'formation.';
  // 最近文件夹的 OS key 不在这里：整块记忆（含墓碑）唯一归属 core/recent-folders.js

  // ★ 工作空间 OS 桥（独立 ws.sq3；老壳层无 wsState 桥 → null，降级本地链，不写回 ai.sq3）
  function _wsBridge() {
    if (!bridge || !bridge.wsState || typeof bridge.wsState.get !== 'function') return null;
    return bridge.wsState;
  }

  function _normPath(p) {
    return (p || '').replace(/\\/g, '/').replace(/\/$/, '');
  }

  // ★ 路径存在性校验（恢复记忆前验证，防死路径 → 面板永久空白轮询；网络盘暂时不可达 → 跳过本次恢复）
  function _pathExists(p) {
    if (!bridge || !bridge.fs || typeof bridge.fs.stat !== 'function') return Promise.resolve(true);
    return bridge.fs.stat(p).then(function (st) { return !!st; }).catch(function () { return false; });
  }

  // 写 OS：lastMainFolder + 本主文件夹的阵营（ipc-ws-state set = 立即 tmp+rename 原子落盘）
  //   lastMainFolder 仅空白启动窗口写（与 _persistLastMainFolder 同规则，防 restore/fresh 窗口覆盖全局恢复点）；
  //   formation 按 mainPath 隔离，任何窗口写自己的阵营，无竞争
  function _saveWorkspaceToOs() {
    var ws = _wsBridge();
    if (!ws) return;
    if (projects.length === 0 || !projects[0].path) return;
    var mainFolder = _normPath(projects[0].path);
    // lastMainFolder 仅空白启动窗口写（铁律 8.3）；restore 窗口 URL 必带 folder= 已挡，
    //   fresh=1 无 folder 时 _urlSpecifiesMain() 为 false → 显式补 fresh 判定（2026-08-08）
    if (!_urlSpecifiesMain() && !_isFreshWindow()) {
      ws.set(WS_LAST_KEY, mainFolder).catch(function () { });
    }
    var auxs = [];
    for (var _wi = 1; _wi < projects.length; _wi++) {
      var _ap = _normPath(projects[_wi].path);
      if (_ap) auxs.push(_ap);
    }
    ws.set(WS_FORM_PREFIX + mainFolder, auxs).catch(function () { });
    // 最近文件夹不在这里刷：写入即落盘（模块内双写 + 墓碑），此处再写 = 第二入口
  }

  // 恢复收尾（统一路径）: 排序偏好 + 视口状态 + 落盘（回写 local global.sq3 + 刷新 OS）+ 渲染
  function _finishRestore() {
    _loadSortPrefs();
    _loadViewportState();
    saveProjects();
    render();
    _notifyChanged();
    _restoreRecentsFromOs();
    // ★ 空白启动恢复后锁自检（2026-08-13 定案）：主文件夹被另一窗口/实例占用
    //   → 清空整个视口得干净新窗口（杜绝残血窗口）。面板 claim 失败兜底见 panel-quest。
    if (projects.length > 0 && projects[0].path) {
      _verifyFolderLock(projects[0].path);
    }
  }

  // 最近文件夹启动收尾：模块负责 local ∪ OS 并集合并 + 一侧为空时双写建立真理
  //   （旧实现在本文件里再跑一遍合并，与 shell-menu.js 形成第二套算法——已收口）
  function _restoreRecentsFromOs() {
    var r = _recents();
    if (r) r.refresh().catch(function () { });
  }

  // 恢复：OS ws.sq3 兜底（main + formation 一起）；saveProjects → _persistLastMainFolder 自动回写本地 global.sq3
  function _restoreWorkspaceFromOs() {
    var ws = _wsBridge();
    if (!ws) {
      _restoreLastMainFolder();
      return;
    }
    ws.get(WS_LAST_KEY).then(function (mainFolder) {
      if (!mainFolder || typeof mainFolder !== 'string') {
        // ★ OS 无记忆 → global.sq3 旧链恢复
        _restoreLastMainFolder();
        return;
      }
      mainFolder = _normPath(mainFolder);
      // ★ 死路径校验: OS 记忆指向已删除目录 → 本地链再试（同样校验），防恢复死项目永久空白
      _pathExists(mainFolder).then(function (exists) {
        if (!exists) { _restoreLastMainFolder(); return; }
        if (!projects.some(function (p) { return p.path === mainFolder; })) {
          projects.push({ path: mainFolder, name: basename(mainFolder) });
          _bumpRecent(mainFolder);
        }
        // 阵营恢复（OS 优先，only.sq3 兜底）
        ws.get(WS_FORM_PREFIX + mainFolder).then(function (auxs) {
          if (auxs && Array.isArray(auxs)) {
            for (var _fi = 0; _fi < auxs.length; _fi++) {
              var _fp = _normPath(auxs[_fi]);
              if (!_fp || projects.some(function (p) { return p.path === _fp; })) continue;
              projects.push({ path: _fp, name: basename(_fp) });
            }
          } else {
            _restoreFormationFromOnlyStore(mainFolder);
          }
          _finishRestore();
        }).catch(function () {
          _restoreFormationFromOnlyStore(mainFolder);
          _finishRestore();
        });
      });
    }).catch(function () { _restoreLastMainFolder(); });
  }

  // ★ 空白启动恢复链（2026-08-08 定案）:
  //   ① 启动目录 global.sq3（last_main_folder）有记忆 → 本地优先直接用
  //      （本地记忆 = 本包/本目录曾用过的真实历史，多绿色包互不串）
  //   ② 本地无记忆 → OS ws.sq3 兜底（跨包/目录迁移恢复）→ saveProjects 自动回写本地 global.sq3
  function _restoreWorkspaceLocalFirst() {
    var s = _qgsNs();
    var tryLocal = function () {
      if (!s || typeof s.get !== 'function') return Promise.resolve(false);
      return s.get('last_main_folder').then(function (folderPath) {
        if (!folderPath || typeof folderPath !== 'string') return false;
        folderPath = _normPath(folderPath);
        // ★ 死路径校验: 本地记忆指向已删除目录 → 跳过（交给 OS 链/空白自愈），防恢复死项目永久空白
        return _pathExists(folderPath).then(function (exists) {
          if (!exists) return false;
          if (!projects.some(function (p) { return p.path === folderPath; })) {
            projects.push({ path: folderPath, name: basename(folderPath) });
            _bumpRecent(folderPath);
          }
          // 阵营: OS ws.sq3 → only.sq3 兜底
          var ws = _wsBridge();
          var done = function () { _finishRestore(); };
          if (!ws) { _restoreFormationFromOnlyStore(folderPath); done(); return true; }
          ws.get(WS_FORM_PREFIX + folderPath).then(function (auxs) {
            if (auxs && Array.isArray(auxs)) {
              for (var _fi = 0; _fi < auxs.length; _fi++) {
                var _fp = _normPath(auxs[_fi]);
                if (!_fp || projects.some(function (p) { return p.path === _fp; })) continue;
                projects.push({ path: _fp, name: basename(_fp) });
              }
            } else {
              _restoreFormationFromOnlyStore(folderPath);
            }
            done();
          }).catch(function () {
            _restoreFormationFromOnlyStore(folderPath);
            done();
          });
          return true;
        });
      }).catch(function () { return false; });
    };
    tryLocal().then(function (usedLocal) {
      if (!usedLocal) _restoreWorkspaceFromOs();
    });
  }

  // ★ 持久化"上次主文件夹"到 global.sq3（供空白启动恢复）
  //   资格：仅空白启动窗口（无 folder= 参数）写入（F-2026-08-06 时序防护）：
  //   restore/fresh 窗口写入会与旧窗口互相覆盖全局恢复点，多窗口下最后写入者赢
  //   → 空白启动恢复到错误主文件夹（本次主从错乱 bug 的直接原因之一）
  function _persistLastMainFolder() {
    // ★ fresh=1 空白新窗口同样不写全局恢复点（铁律 8.3，2026-08-08 补漏）
    if (_urlSpecifiesMain() || _isFreshWindow()) return;
    if (projects.length === 0 || !projects[0].path) return;
    try {
      var s = _qgsNs();
      // ★ setNow 确保 Ctrl+R 前已刷盘（非 debounced set）
      if (s) {
        if (s.setNow) s.setNow('last_main_folder', projects[0].path).catch(function () { });
        else s.set('last_main_folder', projects[0].path).catch(function () { });
      }
    } catch (_) { }
  }

  function _restoreLastMainFolder() {
    try {
      var s = _qgsNs();
      if (!s) return;
      s.get('last_main_folder').then(function (folderPath) {
        if (!folderPath || typeof folderPath !== 'string') return;
        folderPath = _normPath(folderPath);
        // ★ 死路径校验: 本地记忆指向已删除目录 → 空白窗口（用户手动添加自愈），防面板永久空转
        _pathExists(folderPath).then(function (exists) {
          if (!exists) return;
          if (projects.some(function (p) { return p.path === folderPath; })) return;
          projects.push({ path: folderPath, name: basename(folderPath) });
          _bumpRecent(folderPath);
          _restoreFormationFromOnlyStore(folderPath);
          // ★ 此时 projects[0] 已就位，加载排序偏好 + 视口状态
          _loadSortPrefs();
          _loadViewportState();
          saveProjects();
          render();
          _notifyChanged();
          _restoreRecentsFromOs();
          // ★ 降级链同样锁自检（2026-08-13）：主文件夹被占用 → 清空视口
          _verifyFolderLock(folderPath);
        });
      }).catch(function () { });
    } catch (_) { }
  }

  function loadProjects() {
    // 新窗口（?fresh=1）：强制清空，零项目
    if (window.location.search.indexOf('fresh=1') !== -1) {
      projects = [];
      var m = window.location.search.match(/[?&]folder=([^&]+)/);
      if (m) {
        try {
          var folderPath = decodeURIComponent(m[1]);
          if (folderPath) {
            projects.push({ path: folderPath, name: basename(folderPath) });
            _bumpRecent(folderPath);
            _verifyFolderLock(folderPath);
            // ★ 2026-08-20: fresh 窗口同样恢复出战阵营（OS 优先 → only.sq3 兜底）
            _restoreFormationForMain(folderPath);
          }
        } catch (_) { }
      }
      return;
    }
    // restore 模式（?restore=1&folder=xxx）：从 URL 取主文件夹，only.sq3 恢复阵营
    if (window.location.search.indexOf('restore=1') !== -1) {
      projects = [];
      var rm = window.location.search.match(/[?&]folder=([^&]+)/);
      if (rm) {
        try {
          var rFolderPath = decodeURIComponent(rm[1]);
          if (rFolderPath) {
            projects.push({ path: rFolderPath, name: basename(rFolderPath) });
            _bumpRecent(rFolderPath);
            _verifyFolderLock(rFolderPath);
            // ★ 2026-08-20: restore 统一走 OS 优先链（旧只查 only.sq3, OS 权威数据丢失）
            _restoreFormationForMain(rFolderPath);
          }
        } catch (_) { }
      }
      render();
      _notifyChanged();
      return;
    }
    // ★ 空白启动：启动目录 global.sq3 优先 → OS ws.sq3 兑底回写（本地优先，跨包不串）
    _restoreWorkspaceLocalFirst();
  }

  // ★ 出战阵营持久化：写入主项目的 only.sq3（项目级资产，随目录迁移）
  function _saveFormationToOnlyStore() {
    var mainProj = projects[0];
    if (!mainProj || !mainProj.path) return;
    try {
      if (!window.qgs || typeof window.qgs.project !== 'function') return;
      var onlyPath = mainProj.path.replace(/\\/g, '/').replace(/\/$/, '') + '/_qqq/alphal/only.sq3';
      var auxPaths = [];
      for (var i = 1; i < projects.length; i++) {
        auxPaths.push(projects[i].path);
      }
      var onlyDb = window.qgs.project(onlyPath, 'qqq.only', { v: 1, form: 'doc' });
      if (onlyDb) onlyDb.set('ai.formation', auxPaths).catch(function () { });
    } catch (_) { }
  }

  // ★ 主文件夹阵营恢复统一入口（2026-08-20 定案: 加号选中 / restore / fresh 三路径共用）
  //   链: OS ws.sq3 formation.{main} 优先（工作空间唯一真理源）→ only.sq3 ai.formation 兜底（项目资产）
  //   收尾统一 saveProjects: formation 一次写完整（杜绝 "先写空再补" 瞬时污染 → 恢复失败永久丢失 b/c）
  //   调用方必须传主文件夹路径（内部 _normPath 归一, 与 _saveWorkspaceToOs 写入 key 同形态）
  function _restoreFormationForMain(mainFolderPath) {
    mainFolderPath = _normPath(mainFolderPath);
    var ws = _wsBridge();
    var fromOnly = function () { _restoreFormationFromOnlyStore(mainFolderPath); };
    if (!ws) { fromOnly(); return; }
    ws.get(WS_FORM_PREFIX + mainFolderPath).then(function (auxs) {
      if (!auxs || !Array.isArray(auxs)) { fromOnly(); return; }
      // OS 权威（含空数组 = 用户明确无辅文件夹, 不走 only.sq3 兜底）
      for (var _fi = 0; _fi < auxs.length; _fi++) {
        var _fp = _normPath(auxs[_fi]);
        if (!_fp || projects.some(function (p) { return p.path === _fp; })) continue;
        projects.push({ path: _fp, name: basename(_fp) });
      }
      _dedupProjects();
      saveProjects();
      render();
      _notifyChanged();
    }).catch(function () { fromOnly(); });
  }

  // ★ 从主项目 only.sq3 恢复出战阵营（项目级资产，跨重启/跨迁移）
  function _restoreFormationFromOnlyStore(mainFolderPath) {
    try {
      if (!window.qgs || typeof window.qgs.project !== 'function') return;
      var onlyPath = mainFolderPath.replace(/\\/g, '/').replace(/\/$/, '') + '/_qqq/alphal/only.sq3';
      var onlyDb = window.qgs.project(onlyPath, 'qqq.only', { v: 1, form: 'doc' });
      if (!onlyDb) return;
      onlyDb.get('ai.formation').then(function (auxPaths) {
        if (!auxPaths || !Array.isArray(auxPaths) || auxPaths.length === 0) return;
        _dedupProjects();
        for (var i = 0; i < auxPaths.length; i++) {
          var aux = auxPaths[i];
          if (typeof aux !== 'string' || !aux) continue;
          if (!projects.some(function (p) { return p.path === aux; })) {
            projects.push({ path: aux, name: basename(aux) });
          }
        }
        saveProjects();
        render();
        _notifyChanged();
      }).catch(function () { });
    } catch (_) { }
  }

  // ★ 去重兜底：确保 projects 中无重复路径
  function _dedupProjects() {
    var seen = {};
    var clean = [];
    for (var i = 0; i < projects.length; i++) {
      var p = projects[i].path;
      if (!seen[p]) { seen[p] = true; clean.push(projects[i]); }
    }
    if (clean.length !== projects.length) {
      console.warn('[ai-viewport] dedup: ' + projects.length + ' → ' + clean.length);
      projects = clean;
      return true;
    }
    return false;
  }

  function saveProjects() {
    _dedupProjects();
    _saveFormationToOnlyStore();
    _persistLastMainFolder();
    // ★ OS 级工作空间唯一真理（异常退出不丢）
    _saveWorkspaceToOs();
  }
  // beforeunload：阵营 + recent + 排序偏好 + 视口状态 + 上次主文件夹同步刷盘
  window.addEventListener('beforeunload', function () {
    try {
      // 最近文件夹：模块兜底刷盘（已加载才写，永不拿空表覆盖）
      var _recentMod = _recents();
      if (_recentMod) { _recentMod.flush().catch(function () { }); }
      _persistLastMainFolder();
      // 阵营 + 树展开快照 → only.sq3（项目资产）
      var mainProj = projects[0];
      if (mainProj && mainProj.path && window.qgs && typeof window.qgs.project === 'function') {
        var onlyPath = mainProj.path.replace(/\\/g, '/').replace(/\/$/, '') + '/_qqq/alphal/only.sq3';
        var onlyDb = window.qgs.project(onlyPath, 'qqq.only', { v: 1, form: 'doc' });
        if (onlyDb && onlyDb.setNow) {
          var auxPaths = [];
          for (var i = 1; i < projects.length; i++) { auxPaths.push(projects[i].path); }
          onlyDb.setNow('ai.formation', auxPaths);
          onlyDb.setNow(TREE_SNAPS_KEY, _treeSnapshots);
        }
      }
      // 排序偏好 + 滚动位置 → OS 级 ai.sq3（key=目录绝对路径，跨项目一致）
      var os = _osBridge();
      if (os) {
        os.set(SORT_PREFS_KEY, _sortPrefByPath).catch(function () { });
        os.set(SCROLL_POS_KEY, _scrollPosByPath).catch(function () { });
      }
      // ★ OS 级工作空间唯一真理（beforeunload 同步刷盘）
      _saveWorkspaceToOs();
    } catch (_) { }
  });
  // ---- close active dropdown: save snapshot then destroy ----
  function closeDropdown() {
    // ★ 关闭前快照：将当前展开路径链存入 _treeSnapshots → 持久化
    if (activeDropdown && activeDropdown._projectRoot) {
      if (activeDropdown._expandedChain && activeDropdown._expandedChain.length > 0) {
        _treeSnapshots[activeDropdown._projectRoot] = activeDropdown._expandedChain.slice();
        _saveViewportState();
      }
    }
    cancelHover();
    closeAllSubmenus();
    if (activeDropdown) {
      activeDropdown.remove();
      activeDropdown = null;
    }
    if (_activeBlockEl) { _activeBlockEl.classList.remove('aiv-block-active'); _activeBlockEl = null; }
    // ★ 关闭遮罩 + 恢复 iframe 点击（两种下拉共用）
    _aivRemoveBackdrop();
    _setAiIframesPointerEvents('');
    _ddContourWatch();  // ★ 集合描边：下拉已关 → 清轮廓层
  }

  // ---- 透明遮罩：铺满菜单栏以下区域，拦截点击关闭下拉 ----
  // ★ 菜单行1 不铺遮罩（2026-09-27 用户定案）：行1 属 app-region:drag 拖窗区，系统把
  //   mousedown 当标题栏拖动吞掉（DOM 收不到点击）→ 行内空白/控件点不掉下拉。
  //   打开期间由 html.aiv-dd-open 让行1+容器临时 no-drag（shell-main.css），
  //   行1 的点击收口统一走 build() 里的 document 级 mousedown（见 _isOutsideDropdown）。
  var _aivBackdrop = null;
  function _aivEnsureBackdrop() {
    if (_aivBackdrop) return;
    document.documentElement.classList.add('aiv-dd-open');
    _aivBackdrop = document.createElement('div');
    _aivBackdrop.style.cssText = 'position:fixed; left:0; right:0; bottom:0; z-index:99998; background:transparent;';
    _aivBackdrop.style.top = (container ? container.getBoundingClientRect().bottom : 32) + 'px';
    // ★ 任何键均关闭（用户定案：无论左键右键，点击列表外都关）
    _aivBackdrop.addEventListener('mousedown', function () { closeDropdown(); });
    document.body.appendChild(_aivBackdrop);
  }
  function _aivRemoveBackdrop() {
    document.documentElement.classList.remove('aiv-dd-open');
    if (_aivBackdrop) { _aivBackdrop.remove(); _aivBackdrop = null; }
  }

  function closeAllSubmenus() {
    activeSubmenus.forEach(s => {
      if (s._parentRow) { s._parentRow.classList.remove('aiv-breadcrumb'); s._parentRow = null; }
      try { s.remove(); } catch (_) { }
    });
    activeSubmenus = [];
    _ddContourWatch();
  }

  // ---- ★ 集合描边（2026-09-27 用户定案 v3）：整片下拉 = 激活豆腐块 + 全部列 的并集，
  //   只画最外圈一条轮廓；凡会被画两次的线段（豆腐块底边↔列顶边贴合段、相邻列贴边缝）
  //   整段不画——列自身边界恒透明（shell-main.css 暗主题），唯一绘制者 = 本段落层。
  //   几何不变量（改 showDropdown/openSubmenu 定位公式必须同步复核）：
  //     ① dd.left === 激活块 rect.left，dd.top === 激活块 rect.bottom
  //     ② 各子菜单列 top/height 与 dd 同源（rootTop/maxH）、水平贴边 gap=0 → 并集 ≡ 包围盒
  var _ddContourHost = null;
  var _ddContourRaf = 0;
  var _ddContourRO = null;
  var _ddContourBound = false;

  function _ddContourSeg(x, y, w, h, css) {
    var d = document.createElement('div');
    d.style.cssText = 'position:absolute; left:' + x + 'px; top:' + y + 'px; width:' + w + 'px; height:' + h + 'px; ' + css;
    _ddContourHost.appendChild(d);
  }

  function _ddContourPaint() {
    // 列包围盒（不变量② → 并集即包围盒）
    var L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
    var cols = [activeDropdown].concat(activeSubmenus);
    for (var i = 0; i < cols.length; i++) {
      var c = cols[i];
      if (!c || !c.isConnected) continue;
      var r = c.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.left < L) L = r.left;
      if (r.top < T) T = r.top;
      if (r.right > R) R = r.right;
      if (r.bottom > B) B = r.bottom;
    }
    if (!isFinite(L)) return;
    L = Math.round(L); T = Math.round(T); R = Math.round(R); B = Math.round(B);
    if (R - L < 2 || B - T < 2) return;

    // 与激活豆腐块相贴的顶边区间 [JS,JE] = 内部缝（不画；左跳子菜单可能让列伸到块左侧，段外照常画）
    var JS = null, JE = null;
    if (_activeBlockEl && _activeBlockEl.isConnected) {
      var br = _activeBlockEl.getBoundingClientRect();
      if (br.width > 0 || br.height > 0) {
        JS = Math.max(L, Math.round(br.left));
        JE = Math.min(R, Math.round(br.right));
        if (JE - JS < 1) { JS = null; JE = null; }
      }
    }

    var GOLD = 'var(--primary-color)';
    var HALO = 'rgba(0,0,0,0.9)';
    // 黑晕圈（外圈 1px 垫底；贴块区间让位——块自身边框无晕圈）
    if (JS === null) {
      _ddContourSeg(L - 1, T - 1, R - L + 2, 0, 'border-top:1px solid ' + HALO + ';');
    } else {
      if (JS - L >= 2) _ddContourSeg(L - 1, T - 1, JS - L + 1, 0, 'border-top:1px solid ' + HALO + ';');
      if (R - JE >= 2) _ddContourSeg(JE, T - 1, R - JE + 1, 0, 'border-top:1px solid ' + HALO + ';');
    }
    _ddContourSeg(R, T, 0, B - T + 1, 'border-left:1px solid ' + HALO + ';');
    _ddContourSeg(L - 1, B, R - L + 2, 0, 'border-top:1px solid ' + HALO + ';');
    _ddContourSeg(L - 1, T, 0, B - T, 'border-left:1px solid ' + HALO + ';');
    // 金虚线（轮廓本体；顶边 -1px 咬合块右边框末像素，转角不断线）
    if (JS === null) {
      _ddContourSeg(L, T, R - L, 0, 'border-top:1px dashed ' + GOLD + ';');
    } else {
      if (JS - L >= 2) _ddContourSeg(L, T, JS - L, 0, 'border-top:1px dashed ' + GOLD + ';');
      if (R - JE >= 2) _ddContourSeg(JE - 1, T, R - JE + 1, 0, 'border-top:1px dashed ' + GOLD + ';');
    }
    _ddContourSeg(L, T, 0, B - T, 'border-left:1px dashed ' + GOLD + ';');
    _ddContourSeg(R - 1, T, 0, B - T, 'border-left:1px dashed ' + GOLD + ';');
    _ddContourSeg(L, B - 1, R - L, 0, 'border-top:1px dashed ' + GOLD + ';');
  }

  function _renderDdContour() {
    _ddContourRaf = 0;
    if (!_ddContourHost) {
      _ddContourHost = document.createElement('div');
      _ddContourHost.style.cssText = 'position:fixed; left:0; top:0; width:0; height:0; z-index:100002; pointer-events:none;';
      document.body.appendChild(_ddContourHost);
    }
    _ddContourHost.textContent = '';
    document.documentElement.classList.remove('aiv-contour-fail');
    if (document.documentElement.getAttribute('data-theme') !== 'dark') return;  // 浅色主题：列自带边框照旧
    if (!activeDropdown || !activeDropdown.isConnected) return;
    try {
      _ddContourPaint();
    } catch (_) {
      // 兜底：段落层画不出来 → 撤掉半截段落 + 回 CSS 恢复列自带金虚线边框（绝不留无边界整片）
      _ddContourHost.textContent = '';
      document.documentElement.classList.add('aiv-contour-fail');
    }
  }

  function _scheduleDdContour() {
    if (_ddContourRaf) return;
    _ddContourRaf = requestAnimationFrame(_renderDdContour);
  }

  function _ddContourWatch() {
    if (!_ddContourBound) {
      _ddContourBound = true;
      window.addEventListener('resize', _scheduleDdContour);
      // 主题切换（暗↔浅）→ 轮廓层开关
      try {
        new MutationObserver(_scheduleDdContour).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      } catch (_) { }
    }
    if (typeof ResizeObserver === 'function') {
      if (!_ddContourRO) _ddContourRO = new ResizeObserver(_scheduleDdContour);
      _ddContourRO.disconnect();
      if (activeDropdown && activeDropdown.isConnected) _ddContourRO.observe(activeDropdown);
      for (var i = 0; i < activeSubmenus.length; i++) {
        if (activeSubmenus[i] && activeSubmenus[i].isConnected) _ddContourRO.observe(activeSubmenus[i]);
      }
    }
    _renderDdContour();
  }

  // ★ 飞块动画：左键点击后，小矩形从点击位置飞到目标 AI 面板底部键入区
  var _flyBlock = null;
  function _animateFlyToPanel(rowEl, targetPanelId) {
    // 取消上一次动画
    if (_flyBlock) { _flyBlock.remove(); _flyBlock = null; }
    var srcRect = rowEl.getBoundingClientRect();
    if (srcRect.width === 0 && srcRect.height === 0) return;
    // 目标面板
    var zoneId = targetPanelId === 0 ? 'qqq-wing-left' : targetPanelId === 2 ? 'qqq-wing-right' : 'qqq-ai-zone';
    var zone = document.getElementById(zoneId);
    if (!zone) return;
    var dstRect = zone.getBoundingClientRect();
    if (dstRect.width === 0 || dstRect.height === 0) return;
    // 目标 Y：面板底部键入框区域（距底部 ~60px）
    var dstX = dstRect.left + dstRect.width / 2;
    var dstY = dstRect.bottom - 60;
    // 创建飞块
    var block = document.createElement('div');
    var startW = Math.round(srcRect.width * 0.55);
    var startH = Math.round(srcRect.height * 0.5);
    block.style.cssText =
      'position:fixed; z-index:999999; pointer-events:none; ' +
      'background:var(--yellow,#b58900); border-radius:2px; ' +
      'width:' + startW + 'px; height:' + startH + 'px; ' +
      'left:' + srcRect.left + 'px; top:' + srcRect.top + 'px; ' +
      'transition:left 0.32s cubic-bezier(0.25,0.46,0.45,0.94), ' +
      'top 0.32s cubic-bezier(0.25,0.46,0.45,0.94), ' +
      'width 0.32s cubic-bezier(0.25,0.46,0.45,0.94), ' +
      'height 0.32s cubic-bezier(0.25,0.46,0.45,0.94); ' +
      'opacity:0.95;';
    document.body.appendChild(block);
    _flyBlock = block;
    // 下一帧触发位移+缩放
    requestAnimationFrame(function () {
      block.style.left = (dstX - 12) + 'px';   // 终点 24×14
      block.style.top = (dstY - 7) + 'px';
      block.style.width = '24px';
      block.style.height = '14px';
    });
    // 前 260ms 保持不透明，最后 60ms 淡出消失
    setTimeout(function () {
      if (_flyBlock !== block) return;
      block.style.transition = 'opacity 0.06s ease-out';
      block.style.opacity = '0';
    }, 260);
    // 动画结束后清理
    setTimeout(function () {
      if (_flyBlock === block) { block.remove(); _flyBlock = null; }
    }, 380);
  }

  // ★ 冻结/恢复 AI iframe 点击：打开下拉时切断 iframe 交互，点击透传到遮罩
  function _setAiIframesPointerEvents(val) {
    var zones = ['qqq-wing-left', 'qqq-ai-zone', 'qqq-wing-right'];
    for (var i = 0; i < zones.length; i++) {
      var zone = document.getElementById(zones[i]);
      if (!zone) continue;
      var iframe = zone.querySelector('iframe');
      if (iframe) {
        iframe.style.pointerEvents = val;
      }
    }
  }

  // Close a submenu and all its descendant submenus
  function closeSubmenuTree(sub) {
    if (!sub) return;
    if (sub._childSub) { closeSubmenuTree(sub._childSub); sub._childSub = null; }
    if (sub._parentRow) { sub._parentRow.classList.remove('aiv-breadcrumb'); sub._parentRow = null; }
    const idx = activeSubmenus.indexOf(sub);
    if (idx !== -1) activeSubmenus.splice(idx, 1);
    try { sub.remove(); } catch (_) { }
    _ddContourWatch();  // ★ 集合描边：列移除 → 重算外轮廓
  }

  // ---- attach to AI: 路由到目标面板（缺省 = 当前金色 q2 的面板）----
  // ★ 唯一真理喂 AI 管线：编辑器右键 / 视口左键 / 悬浮预览层顶部「喂面板」三点 均走此入口
  //   参数：filePath 必填，isDir 可选（默认自动判断），lineRange 可选（如 "L15-L18"），
  //        target 可选（0 左 / 1 中 / 2 右）——显式给了就只喂它，面板缺席也绝不改投别的面板
  //        （悬浮预览层的左/右箭头就是这个语义：用户点的是哪个面板就喂哪个）。
  //        src 可选 = 来源标记（'roam' 文件漫游 / 'edit' 编辑器右键 / 'ovl' 悬浮预览层）——
  //        只用于履历（vig aifeed 的来源拆分），不参与路由
  //   将来要改目标面板路由/格式，只改这一处
  //   ★ 冷开翼不丢件（2026-12-13）：掰开翼板首建的 iframe 里脚本可能还没挂上 → 轮询等
  //     qqqideAiAttach 就位（≤5s）再投；5s 还没就位则如实上屏报错
  //     （禁旧写法「postMessage 一发了之」——面板未就绪时那条消息没人接，等于静默丢件）。
  //   ★ 履历唯一计数点（2026-12-29）：投递成功（chip 真的插进编辑框）这一刻记 aifeed —
  //     n=文件数 · d=文件夹 · r/e/o=来源；一切喂 AI 入口都走本函数，禁各调用方另记。
  function _feedToAiPanel(filePath, isDir, lineRange, target, src) {
    if (typeof isDir !== 'boolean') {
      isDir = !filePath.match(/\.[a-zA-Z0-9]+$/);
    }
    var _explicit = (typeof target === 'number' && target >= 0 && target <= 2);
    if (!_explicit) {
      target = typeof window.__qqq_aiTarget === 'number' ? window.__qqq_aiTarget : 1;
    }
    if (target !== 0 && target !== 2) target = 1;
    var zoneId = target === 0 ? 'qqq-wing-left' : target === 2 ? 'qqq-wing-right' : 'qqq-ai-zone';
    var _tries = 0, _MAX_TRIES = 25;   // 25 × 200ms = 5s（冷开翼 iframe 就绪上限）
    var _fail = function () {
      try {
        var nm = String(filePath || '').split(/[\\/]/).pop();
        if (window.qqqideQoast && window.qqqideQoast.show) {
          window.qqqideQoast.show(window._i ? window._i('ai.attachPanelNotReady', 'AI 面板未就绪，未能附加：') + nm : ('AI 面板未就绪，未能附加：' + nm), { type: 'error', duration: 4000 });
        } else { console.warn('[ai-viewport] feedToAi fail:', filePath); }
      } catch (_) { }
    };
    (function _deliver() {
      var zone = document.getElementById(zoneId);
      var aiFrame = zone ? zone.querySelector('iframe') : null;
      if (!aiFrame || !aiFrame.contentWindow) {
        if (_explicit) {                         // 显式目标：等它长出来，不改投
          if (++_tries <= _MAX_TRIES) { setTimeout(_deliver, 200); return; }
          _fail(); return;
        }
        aiFrame = document.querySelector('#qqq-ai-zone iframe');   // 缺省路径：中面板兜底（旧行为不变）
        if (!aiFrame || !aiFrame.contentWindow) return;
      }
      var cw = null;
      try { cw = aiFrame.contentWindow; } catch (_) { cw = null; }
      if (cw && typeof cw.qqqideAiAttach === 'function') {
        try {
          cw.qqqideAiAttach(filePath, isDir, lineRange || null);
        } catch (e) { console.warn('[ai-viewport] feedToAi error:', e); }
        // 履历：喂给 AI 的文件数（投递成功即计；来源拆分 r=Roam / e=编辑器 / o=悬浮预览层）
        try {
          var _afAdd = { n: 1 };
          if (isDir) _afAdd.d = 1;
          if (src === 'roam') _afAdd.r = 1; else if (src === 'edit') _afAdd.e = 1; else if (src === 'ovl') _afAdd.o = 1;
          if (bridge && bridge.vig && typeof bridge.vig.bump === 'function') bridge.vig.bump('aifeed', _afAdd);
        } catch (_) { }
        // ★ 投递音（2026-12-14 用户定案）：只在「真投进面板」这一刻响一声，且只在这里响——
        //   编辑器右键「附带 / 喂给 AI」、A4 差异窗 op 菜单、Roam a 键、悬浮预览顶行三点
        //   全都是本函数的调用方，一格覆盖全部路径（禁各调用方自写第二套播放）。
        //   音 = shell-rpc 那台唯一音频机器的 'enter'（yz:a2.mp3，与 Roam 键声同一个声音、
        //   同一张 300ms 去重表 → 同一次操作绝不响两声）；开关仍由设置「Roam文件操作」组统管。
        try { if (typeof window.__qqqSfx === 'function') window.__qqqSfx('enter'); } catch (_) { }
        return;
      }
      if (++_tries <= _MAX_TRIES) { setTimeout(_deliver, 200); return; }   // 面板脚本未就位 → 再等一拍
      _fail();
    })();
  }
  window.__qqq_aiFeedFile = _feedToAiPanel;

  function attachToAi(filePath, isDir) {
    _feedToAiPanel(filePath, isDir, null);
  }

  // ═══ ★ qh 滑条拖拽真理机（2026-10-02 泄漏根治）：全局唯一 document 监听 + 全局唯一主题观察 ═══
  //   历史实锤（只读探针）：每容器各挂 2 个 document 监听 + 1 个 documentElement MutationObserver——
  //   活体节点上的 observer 被永久注册表保活 → 回调闭包反向拖住整棵下拉树（97 份树/6830 行泄漏实锤）。
  //   约定：拖拽状态全局单份（同时只会拖一个滑条）；主题切换只扫活体 .qh-scroll-thumb。
  var _qhDrag = null;
  var _qhDocBound = false;
  function _qhBindDocOnce() {
    if (_qhDocBound) { return; }
    _qhDocBound = true;
    document.addEventListener('mousemove', function (e) {
      var d = _qhDrag;
      if (!d) { return; }
      var sh = d.inner.scrollHeight, ch = d.inner.clientHeight;
      if (sh <= ch) { return; }
      var thumbH = Math.max(24, (ch / sh) * ch);
      var ratio = (e.clientY - d.startY) / Math.max(1, (ch - thumbH));
      d.inner.scrollTop = Math.max(0, Math.min(sh - ch, d.startScroll + ratio * (sh - ch)));
    });
    document.addEventListener('mouseup', function (e) {
      var d = _qhDrag;
      if (!d) { return; }
      _qhDrag = null;
      var at = (e && e.clientX != null) ? document.elementFromPoint(e.clientX, e.clientY) : null;
      if (at && d.track.contains(at)) {
        d.thumb.style.width = '12px'; d.thumb.style.right = '0';
      } else {
        d.thumb.style.width = '2px'; d.thumb.style.right = '10px';
      }
    });
    try {
      new MutationObserver(function () {
        var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        var c = isDark ? '#fff' : '#000';
        var list = document.querySelectorAll('.qh-scroll-thumb');
        for (var i = 0; i < list.length; i++) { try { list[i].style.background = c; } catch (_) { } }
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch (_) { }
  }

  // ---- 滚动容器包装：外层不滚 + 自定义变形滚动条（照抄 q3 roam）----
  function _wrapScrollContainer(outer, depth) {
    // 外层禁止滚动（覆盖 CSS !important）
    outer.style.setProperty('overflow-y', 'hidden', 'important');
    outer.style.setProperty('overflow-x', 'hidden', 'important');
    var inner = document.createElement('div');
    inner.className = 'aiv-scroll-inner';
    inner.style.cssText = 'width:100%; height:100%; overflow-y:auto; overflow-x:hidden; ' +
      'scrollbar-width:none; -ms-overflow-style:none;';
    inner._depth = depth;
    inner._direction = outer._direction; // 方向决策需要
    inner._outer = outer;
    outer._scroll = inner;
    // 点击列表空白处 → 关闭当前列表弹出滴下级子菜单
    inner.addEventListener('click', function (e) {
      if (e.target !== inner) return;
      if (outer._childSub) { closeSubmenuTree(outer._childSub); outer._childSub = null; }
    });

    // ★ 自定义变形滚动条（滑轨锚定在外层，同步内层滚动）
    // ★ 无滑轨绘制（2026-09-16）: 滑轨仅作 12px hover 命中区，零背景（开放厨房式纯滚动块）；参数对齐 AI 面板聊天区 qh 标准
    // ★ 独立命中区（2026-09-16）: 滑轨 100% 遮挡光标事件（点击绝不穿透到下层行，防误点文件喂 AI）；hover 变粗 / 点击跳转 / 滚轮转发滚屏
    var sbOuter = document.createElement('div');
    sbOuter.className = 'qh-scroll-track';
    sbOuter.style.cssText = 'position:absolute; right:0; top:0; bottom:0; width:12px; z-index:50;';
    var sbThumb = document.createElement('div');
    sbThumb.className = 'qh-scroll-thumb';
    function _qhCol() {
      var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      return { c: isDark ? '#fff' : '#000' };
    }
    var _co = _qhCol();
    sbThumb.style.cssText = 'position:absolute; right:10px; width:2px; min-height:24px; border-radius:0; ' +
      'display:none; background:' + _co.c + '; cursor:pointer; opacity:0.6; forced-color-adjust:none; pointer-events:auto; ' +
      'transition: width 0.1s ease, right 0.1s ease, opacity 0.1s ease;';
    _qhBindDocOnce();   // ★ 全局单份拖拽/主题机制（每容器零 document 级残留——泄漏根治）
    // ★ 颜色恒定（2026-09-16）: hover/拖拽只变宽绝不加深——对齐 roam / AI 面板聊天区（曾升 opacity 1 = 纯黑条，白主题视觉过重）
    sbOuter.addEventListener('mouseenter', function () {
      sbThumb.style.width = '12px'; sbThumb.style.right = '0';
    });
    sbOuter.addEventListener('mouseleave', function () {
      if (_qhDrag && _qhDrag.thumb === sbThumb) { return; }
      sbThumb.style.width = '2px'; sbThumb.style.right = '10px';
    });
    function _syncSB() {
      var sh = inner.scrollHeight, ch = inner.clientHeight;
      if (sh <= ch) { sbThumb.style.display = 'none'; sbOuter.style.display = 'none'; return; }
      sbThumb.style.display = '';
      sbOuter.style.display = '';
      var thumbH = Math.max(24, (ch / sh) * ch);
      var maxTop = ch - thumbH;
      sbThumb.style.height = thumbH + 'px';
      sbThumb.style.top = ((inner.scrollTop / (sh - ch)) * maxTop) + 'px';
    }
    inner.addEventListener('scroll', function () {
      _syncSB();
      if (inner._dirPath) { _scrollPosByPath[inner._dirPath] = inner.scrollTop; }
      _scheduleScrollPersist();
    });
    sbOuter.addEventListener('mousedown', function (e) {
      if (e.target === sbThumb || e.button !== 0) return;
      var sh = inner.scrollHeight, ch = inner.clientHeight;
      if (sh <= ch) return;
      var ratio = (e.clientY - sbOuter.getBoundingClientRect().top) / ch;
      inner.scrollTop = Math.max(0, Math.min(sh - ch, Math.round(ratio * (sh - ch))));
      e.preventDefault();
    });
    // ★ 滚轮转发（2026-09-16）: 滑轨遮挡事件后，滚轮在本区域照常滚屏
    sbOuter.addEventListener('wheel', function (e) {
      var sh = inner.scrollHeight, ch = inner.clientHeight;
      if (sh <= ch) return;
      var d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      inner.scrollTop += d;
      e.preventDefault();
    }, { passive: false });
    // ★ 拖拽：只挂自身 mousedown，移动/松开统一由全局机派发（禁用每容器 document 监听——泄漏根因）
    sbThumb.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      _qhDrag = { inner: inner, thumb: sbThumb, track: sbOuter, startY: e.clientY, startScroll: inner.scrollTop };
      sbThumb.style.width = '12px'; sbThumb.style.right = '0';   // ★ F107: 抓住即粗
      e.preventDefault(); e.stopPropagation();
    });
    setTimeout(_syncSB, 50);
    // 仅监听直接子节点变更（行平铺无嵌套），subtree:false 省去递归遍历开销
    // （observer↔自容器 自成一体：容器被释放时二者成闭包环可回收——外部零挂靠才是关键）
    var _sbObs = new MutationObserver(function () { setTimeout(_syncSB, 30); });
    _sbObs.observe(inner, { childList: true });

    sbOuter.appendChild(sbThumb);
    outer.appendChild(sbOuter);
    outer.appendChild(inner);
    return inner;
  }

  // ---- 层级水印：列表底部显示深度编号，位置指示焦点面板（左/中/右）----
  function _stampDepth(container, depth) {
    var stamp = document.createElement('div');
    var target = typeof window.__qqq_aiTarget === 'number' ? window.__qqq_aiTarget : 1;
    // 构建 CSS：左面板→靠左，中面板→居中，右面板→靠右
    var cssText = 'position:absolute; bottom:12px; ' +
      'font-size:64px; font-weight:900; line-height:1; font-family:Verdana,sans-serif,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji; ' +
      'color:var(--text-primary); opacity:0.90; pointer-events:none; ' +
      'z-index:1; user-select:none; white-space:nowrap;';
    if (target === 0) {
      cssText += ' left:8px; transform:none;';
    } else if (target === 2) {
      cssText += ' left:auto; right:8px; transform:none;';
    } else {
      cssText += ' left:50%; transform:translateX(-50%);';
    }
    stamp.style.cssText = cssText;
    stamp.textContent = String(depth);
    container.appendChild(stamp);
  }

  // ---- render: directory tree dropdown ----
  function showDropdown(blockEl, project) {
    // ★ 先关闭旧的（会存快照）
    if (activeDropdown) { closeDropdown(); }
    if (!blockEl.isConnected) return;
    _activeBlockEl = blockEl;

    const rect = blockEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const dd = document.createElement('div');
    dd.className = 'aiv-dropdown';
    dd._depth = 1;
    const topPx = rect.bottom;
    dd.style.cssText =
      'position:fixed; z-index:99999; ' +
      'left:' + rect.left + 'px; top:' + topPx + 'px; ' +
      'min-width:240px; max-width:360px; height:' + Math.max(200, window.innerHeight - topPx - 8) + 'px;';

    blockEl.classList.add('aiv-block-active');

    dd._projectRoot = project.path;
    var ddScroll = _wrapScrollContainer(dd, 1);
    // ★ 最顶层列表也加筛选框
    var filterBar = _createFilterBar(ddScroll, project.path);
    dd.insertBefore(filterBar, dd.firstChild);
    // ★ 快照还原：检查该目录是否有保存的展开链
    var snap = _treeSnapshots[project.path];
    if (snap && snap.length > 0) {
      ddScroll._pendingChain = snap.slice();
    }
    loadDirInto(ddScroll, project.path, project.path);
    _stampDepth(dd, 1);
    document.body.appendChild(dd);
    activeDropdown = dd;
    _ddFocusLast = document.hasFocus();
    _ddContourWatch();  // ★ 集合描边：新列加入 → 重算外轮廓
    // ★ 遮罩 + 冻结 iframe（点击外部关闭）
    _aivEnsureBackdrop();
    _setAiIframesPointerEvents('none');
  }

  // 返回手绘图标名（core/qqq-icons.js；emoji 图标已废除）
  // ★ 2026-10-04 f51 用户定案：文件夹/通用文件用 Roam 专用 13 网格形状（folder-r/file-r——与 Roam 列表同款观感；径向 1:1 渲染）
  function fileIconFor(name, isDir) {
    if (isDir) return 'folder-r';
    const m = String(name).toLowerCase().match(/\.([a-z0-9]+)$/);
    const ext = m ? m[1] : '';
    if (['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'ape'].indexOf(ext) !== -1) return 'audio';
    if (['mp4', 'avi', 'mkv', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', 'ts', '3gp'].indexOf(ext) !== -1) return 'video';
    if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico', 'tiff', 'tif', 'heic', 'avif'].indexOf(ext) !== -1) return 'image';
    if (['zip', 'rar', '7z', 'tar', 'gz', 'xz', 'bz2'].indexOf(ext) !== -1) return 'zip';
    if (['pdf'].indexOf(ext) !== -1) return 'pdf';
    if (['doc', 'docx', 'rtf'].indexOf(ext) !== -1) return 'doc';
    if (['xls', 'xlsx', 'csv'].indexOf(ext) !== -1) return 'xls';
    if (['ppt', 'pptx'].indexOf(ext) !== -1) return 'ppt';
    if (['exe', 'msi', 'dll'].indexOf(ext) !== -1) return 'exe';
    return 'file-r';
  }

  async function loadDirInto(parentEl, dirPath, projectRoot) {
    parentEl._dirPath = dirPath;  // ★ 标记路径，供滚动保存+快照还原
    const entries = await listDir(dirPath);
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:6px 12px; color:var(--base1); font-size:11px;';
      empty.textContent = window._i('shell.viewport.empty', '(空)');
      parentEl.appendChild(empty);
      return;
    }
    for (const ent of entries) {
      // Skip known-heavy directories to prevent OOM from hover-triggered listing
      if (ent.isDir && SKIP_DIRS.indexOf(ent.name) !== -1) continue;
      const row = document.createElement('div');
      row.className = 'aiv-dd-row';
      row.style.cssText =
        'display:flex; align-items:center; padding:4px 10px; cursor:pointer; ' +
        'font-size:14px; font-weight:300; color:var(--text-primary); white-space:nowrap; position:relative; ' +
        'width:100%; box-sizing:border-box;';
      // ★ 恒红目录（规则清单唯一源 core/qqq-reddirs.js）：_qqq / _qqqvault / _qqq/quests
      //   加大一号 + 粗体 + 红色
      if (ent.isDir && window.qqqRedDir(ent.name, pathJoin(dirPath, ent.name))) {
        row.style.cssText += 'font-size:16px; font-weight:700; color:var(--red);';
        row.classList.add('aiv-dd-home');  // ★ hover 时保持红色不变色（CSS 兜底）
      }
      // ★ 标记行属性，供快照还原匹配
      row.dataset.name = ent.name;
      row.dataset.isDir = ent.isDir ? 'true' : 'false';
      row._dirFullPath = pathJoin(dirPath, ent.name);  // ★ 全路径标记，供快照还原精确匹配
      const icon = document.createElement('span');
      const icName = fileIconFor(ent.name, ent.isDir);
      icon.className = 'qqi qqi-' + icName;
      // ★ 2026-10-04 f51：Roam 专用形状（13 网格）按 13px 渲染 = 1:1 纯色实线；其余 16 网格形状维持 12px
      icon.style.cssText = 'margin-right:6px; font-size:' + (icName === 'folder-r' || icName === 'file-r' ? '13px' : '12px') + ';';
      const label = document.createElement('span');
      label.textContent = truncMiddle(ent.name, 26, 12);
      label.title = ent.name;  // 完整名称在 hover tooltip 显示
      label.style.cssText = 'overflow:hidden; text-overflow:ellipsis;';
      row.appendChild(icon); row.appendChild(label);

      row._hovered = false;
      row.addEventListener('mouseenter', () => {
        if (!ent.isDir) return;
        // 1000ms 防抖：杀旧计时器，标 hovered，起新计时器
        cancelHover();
        row._hovered = true;
        var depth = (parentEl._depth || 0) + 1;
        var subPath = pathJoin(dirPath, ent.name);
        var outer = parentEl._outer || parentEl; // inner scroll wrapper → outer container
           _hoverTimer = setTimeout(() => {
          _hoverTimer = null;
          if (!row._hovered) return; // 光标已离开，跳过
          if (outer._childSub) { closeSubmenuTree(outer._childSub); outer._childSub = null; }
          // ★ 每目录快照：记住最后展开的子目录
          _lastHoveredSubdirByPath[dirPath] = ent.name;
          const sub = openSubmenu(row, subPath, depth, projectRoot);        if (sub) {
            sub._justOpened = Date.now();
            outer._childSub = sub;
          }
        }, 150);
      });
      row.addEventListener('mouseleave', () => {
        row._hovered = false;
      });

      const fullPath = pathJoin(dirPath, ent.name);

      // 左键 → 附加到 AI 对话 + 飞块动画
      row.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return; // 只响应左键
        e.stopPropagation();
        e.preventDefault();
        attachToAi(fullPath, ent.isDir);
        // 飞块动画：小矩形从点击行飞向目标 AI 面板
        var target = typeof window.__qqq_aiTarget === 'number' ? window.__qqq_aiTarget : 1;
        _animateFlyToPanel(row, target);
      });
      row.addEventListener('click', (e) => { e.stopPropagation(); });

      // 右键 → 弹出上下文菜单，保持当前行 hover 效果
      row.addEventListener('contextmenu', (e) => {
        e.stopPropagation();
        e.preventDefault();
        function _setRowHighlight(r) {
          var dk = document.documentElement.getAttribute('data-theme') === 'dark';
          r._origRowStyle = r.style.cssText;
          r.style.cssText += ';background:' + (dk ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.12)') + '!important;color:' + (dk ? '#fff' : '#000') + '!important;';
          _ctxMenuRow = r;
        }
        if (_ctxMenuRow) _ctxMenuRow.style.cssText = _ctxMenuRow._origRowStyle;
        _setRowHighlight(row);
        if (ent.isDir) {
          // 文件夹：右键 → 打开新搜索标签（多实例）
          if (window.qqqideOpenSearch) window.qqqideOpenSearch(fullPath, true);
        } else {
          // 文件：右键 → 弹出文件上下文菜单
          showFileContextMenu(e, fullPath, projectRoot);
        }
      });

      parentEl.appendChild(row);
    }
    // ★ 行全部挂载后重置防抖窗口，防止行刚出现时光标恰在其上触发连锁展开
    parentEl._justOpened = Date.now();

    // ★ 快照还原：若本层有待展开链，自动触发下一级
    if (parentEl._pendingChain && parentEl._pendingChain.length > 0) {
      var nextRel = parentEl._pendingChain[0];
      // ★ 提取最后一段（兼容 "src" 和 "src/app" 两种格式）
      var targetName = nextRel.split(/[\\/]/).pop();
      var rows3 = parentEl.querySelectorAll(':scope > .aiv-dd-row');
      var foundRow = null;
      for (var ri3 = 0; ri3 < rows3.length; ri3++) {
        if (rows3[ri3].dataset.isDir === 'true') {
          // 先精确匹配完整相对路径（含父级路径，防同名目录串号），再降级匹配 basename
          var matchName = targetName;
          var fullRel = pathJoin(dirPath, targetName).replace(/\\/g, '/');
          var rowFull = (rows3[ri3]._dirFullPath || pathJoin(dirPath, rows3[ri3].dataset.name)).replace(/\\/g, '/');
          if (rowFull === fullRel) { foundRow = rows3[ri3]; break; }
          if (rows3[ri3].dataset.name === matchName) { foundRow = rows3[ri3]; break; }
        }
      }
      if (foundRow) {
        var subPath3 = pathJoin(dirPath, targetName);
        var depth3 = (parentEl._depth || 0) + 1;
        var outer3 = parentEl._outer || parentEl;
        if (outer3._childSub) { closeSubmenuTree(outer3._childSub); }
        outer3._childSub = null;
        var sub3 = openSubmenu(foundRow, subPath3, depth3, projectRoot);
        if (sub3) {
          sub3._justOpened = Date.now();
          outer3._childSub = sub3;
          // 剩余链传递到下一级滚动容器
          parentEl._pendingChain.shift();
          if (parentEl._pendingChain.length > 0) {
            var nextScroll2 = sub3.querySelector('.aiv-scroll-inner');
            if (nextScroll2) {
              nextScroll2._pendingChain = parentEl._pendingChain;
            }
          }
        }
      }
      parentEl._pendingChainRestored = true;  // ★ 标记旧系统已完成还原
      // 无论是否找到匹配行，清理链防止残留
      parentEl._pendingChain = null;
    }
    // ★ 每目录独立快照还原：旧系统未处理时，按每个目录自己记忆的最终子目录展开
    if (!parentEl._pendingChainRestored) {
      var savedChild = _lastHoveredSubdirByPath[dirPath];
      if (savedChild && (parentEl._depth || 0) < 20) {
        var rows5 = parentEl.querySelectorAll(':scope > .aiv-dd-row');
        for (var ri5 = 0; ri5 < rows5.length; ri5++) {
          if (rows5[ri5].dataset.isDir === 'true' && rows5[ri5].dataset.name === savedChild &&
              rows5[ri5].style.display !== 'none') {
            var subPath5 = pathJoin(dirPath, savedChild);
            var depth5 = (parentEl._depth || 0) + 1;
            var outer5 = parentEl._outer || parentEl;
            if (outer5._childSub) { closeSubmenuTree(outer5._childSub); }
            outer5._childSub = null;
            var sub5 = openSubmenu(rows5[ri5], subPath5, depth5, projectRoot);
            if (sub5) {
              sub5._justOpened = Date.now();
              outer5._childSub = sub5;
              // ★ 还原下级列表的滚动位置
              if (_scrollPosByPath[subPath5] !== undefined) {
                var si5 = sub5.querySelector('.aiv-scroll-inner');
                if (si5) {
                  var c5 = setInterval(function () {
                    if (si5.scrollHeight > _scrollPosByPath[subPath5] || si5.scrollHeight <= si5.clientHeight) {
                      si5.scrollTop = Math.min(_scrollPosByPath[subPath5], si5.scrollHeight);
                      clearInterval(c5);
                    }
                  }, 50);
                  setTimeout(function () { clearInterval(c5); }, 2000);
                }
              }
            }
            break;
          }
        }
      }
    }
    // ★ 还原本列表的滚动位置
    if (_scrollPosByPath[dirPath] !== undefined) {
      parentEl.scrollTop = Math.min(_scrollPosByPath[dirPath], parentEl.scrollHeight || 0);
    }
  }

  // ── 文件右键上下文菜单 ──
  var _ctxMenu = null;
  var _ctxMenuRow = null; // 右键时高亮的行
  function closeCtxMenu() {
    if (_ctxMenuRow) {
      // ★ 恢复原始样式
      if (_ctxMenuRow._origRowStyle) _ctxMenuRow.style.cssText = _ctxMenuRow._origRowStyle;
      _ctxMenuRow._origRowStyle = null;
      _ctxMenuRow = null;
    }
    if (_ctxMenu) { _ctxMenu.remove(); _ctxMenu = null; }
  }
  function showFileContextMenu(e, filePath, projectRoot) {
    closeCtxMenu();
    var pop = document.createElement('div');
    pop.className = 'aiv-file-ctx-menu';
    pop.style.cssText =
      'position:fixed; z-index:999999; ' +
      'left:' + e.clientX + 'px; top:' + e.clientY + 'px; ' +
      'min-width:140px; background:var(--card-bg); ' +
      'border:1px solid var(--border-color); border-radius:3px; ' +
      'box-shadow:0 4px 16px rgba(0,0,0,.18); padding:4px 0;';

    function addRow(label, onClick) {
      var row = document.createElement('div');
      row.style.cssText =
        'display:flex; align-items:center; padding:5px 14px; ' +
        'cursor:pointer; font-size:12px; color:var(--text-primary); ' +
        'white-space:nowrap; user-select:none;';
      row.textContent = label;
      row.addEventListener('mouseenter', function () { row.style.background = 'var(--background-color)'; });
      row.addEventListener('mouseleave', function () { row.style.background = ''; });
      row.addEventListener('click', function (ev) {
        ev.stopPropagation();
        closeCtxMenu();
        onClick();
      });
      pop.appendChild(row);
    }

    // Row 1: editx — 编辑文件
    addRow(window._i('shell.viewport.editx', '编辑文件'), function () {
      document.dispatchEvent(new CustomEvent('qqq-file-open', { detail: { path: filePath, preview: true } }));
    });

    // Row 2: open — 在系统中打开
    addRow(window._i('shell.viewport.openInOs', '在系统中打开'), function () {
      try {
        if (bridge && bridge.shell) {
          if (bridge.shell.openPath) {
            bridge.shell.openPath(filePath);
          } else if (bridge.shell.openExternal) {
            bridge.shell.openExternal(window.qqqFileUrl(filePath));
          }
        }
      } catch (_) { }
    });

    // Row 3: timeline — 时间线
    addRow(window._i('shell.viewport.timeline', '时间线'), function () {
      if (bridge && bridge.timeline && bridge.timeline.openDiffWindow) {
        var _tlFail = function () {
          // 打开链失败必须如实提示（禁静默吞错——「点击零反应」体验根治）
          try { if (window.qqqideQoast) window.qqqideQoast.show(window._i('editor.timelineOpenFail', '时间线窗口打开失败，请稍后重试'), { type: 'warn', duration: 5000 }); } catch (_) { }
        };
        try {
          var r = bridge.timeline.openDiffWindow({ filePath: filePath, projectRoot: projectRoot });
          if (r && r.then) {
            r.then(function (res) { if (res && res.ok === false) { _tlFail(); } }).catch(_tlFail);
          }
        } catch (_) { _tlFail(); }
      }
    });

    // Row 4: copy path — 复制路径
    addRow(window._i('shell.viewport.copyPath', '复制路径'), function () {
      var text = filePath;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(function () { fallbackCopy(text); });
      } else {
        fallbackCopy(text);
      }
      function fallbackCopy(t) {
        var ta = document.createElement('textarea');
        ta.value = t;
        ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (_) { }
        document.body.removeChild(ta);
      }
    });

    document.body.appendChild(pop);
    _ctxMenu = pop;

    // 全局点击关闭
    setTimeout(function () {
      document.addEventListener('mousedown', function _dismiss(e) {
        if (_ctxMenu && !_ctxMenu.contains(e.target)) {
          closeCtxMenu();
          document.removeEventListener('mousedown', _dismiss, true);
        }
      }, true);
    }, 0);
  }

  function openSubmenu(rowEl, dirPath, depth, projectRoot) {
    if (!rowEl.isConnected) return null;
    const sub = document.createElement('div');
    sub.className = 'aiv-submenu';
    sub._depth = depth || 1;
    const rect = rowEl.getBoundingClientRect();
    const rootTop = activeDropdown ? activeDropdown.getBoundingClientRect().top : rect.top;
    const maxH = Math.max(200, window.innerHeight - rootTop - 8);
    sub.style.cssText =
      'position:fixed; z-index:100000; ' +
      'min-width:220px; max-width:340px; height:' + maxH + 'px;';
    // ★ 方向决策基于父容器边缘（空间够不够放 340px 列表）
    //    定位贴合父行边缘（用户视觉跟行走）
    var estW = 340;
    var gap = 0;
    var parentEdge = rowEl.parentElement.getBoundingClientRect();
    var parentDir = rowEl.parentElement && rowEl.parentElement._direction;
    var goRight;
    if (parentDir === undefined) {
      var spaceR = window.innerWidth - parentEdge.right;
      var spaceL = parentEdge.left;
      goRight = (spaceR >= spaceL);
    } else {
      if (parentDir) {
        goRight = (window.innerWidth - parentEdge.right >= estW);
      } else {
        goRight = !(parentEdge.left >= estW);
      }
    }
    sub._direction = goRight;
    // 所有层级统一用黄色 f0e9a0；暗主题方向成对
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      sub.style.setProperty('background', goRight ? '#1e211e' : '#232a23', 'important');
    } else {
      sub.style.setProperty('background', '#f0e9a0', 'important');
    }
    // 定位：右跳贴父容器右边缘，左跳用 CSS right 贴父容器左边缘（消除 estW≠实际宽度造成的空隙）
    if (goRight) {
      var leftX = parentEdge.right + gap;
      if (leftX + estW > window.innerWidth) leftX = window.innerWidth - estW;
      sub.style.left = leftX + 'px';
      sub.style.right = 'auto';
    } else {
      sub.style.right = (window.innerWidth - parentEdge.left) + 'px';
      sub.style.left = 'auto';
      // 如果左侧空间不够，退化为 left:0（不溢出屏幕）
      if (parentEdge.left < estW) {
        sub.style.left = '0px';
        sub.style.right = 'auto';
      }
    }
    sub.style.top = rootTop + 'px';

    // breadcrumb: mark the parent row so the path stays highlighted
    rowEl.classList.add('aiv-breadcrumb');
    sub._parentRow = rowEl;
    sub._projectRoot = projectRoot;  // ★ 必须在 filterBar 之前设置，sort 按钮需要

    var subScroll = _wrapScrollContainer(sub, sub._depth);
    // ★ 子列表也加筛选框
    var filterBar2 = _createFilterBar(subScroll, dirPath);
    sub.insertBefore(filterBar2, sub.firstChild);
    _stampDepth(sub, sub._depth);
    document.body.appendChild(sub);
    activeSubmenus.push(sub);
    _ddContourWatch();  // ★ 集合描边：新列加入 → 重算外轮廓

    // ★ 记录展开链到根下拉（用于关闭时快照）
    if (activeDropdown) {
      if (!activeDropdown._expandedChain) activeDropdown._expandedChain = [];
      // ★ splice(depth-1) 删除 depth-1 及之后的所有元素
      //    不会产生稀疏数组（.length = N 当数组更短时会产生空洞）
      // ★ splice(depth-2)：depth≥2，splice(depth-2) 清掉从本级开始之后的所有路径
      //    例如 depth=2(第1级) splice(0) 清空 → 同级切换不会残留旧路径
      activeDropdown._expandedChain.splice(depth - 2);
      var rel = dirPath.substring(projectRoot.length).replace(/^[\\/]+/, '');
      activeDropdown._expandedChain.push(rel);
    }

    loadDirInto(subScroll, dirPath, projectRoot);
    return sub;
  }

  // ---- render: blocks ----
  function render() {
    if (!container) return;
    container.innerHTML = '';
    _dedupProjects(); // ★ 兜底：渲染前强制去重，防异步竞态导入重复项目

    // each existing project → solid block
    projects.forEach((proj, idx) => {
      const block = createBlock(proj, idx);
      container.appendChild(block);
    });

    // trailing "add" block (dashed)
    container.appendChild(createAddBlock());
    _scheduleFit(); // ★ 块增删 → 重新均分名字预算
  }

  function createBlock(proj, idx) {
    const block = document.createElement('div');
    block.className = 'aiv-block aiv-block-filled';
    block.title = proj.path;

    const icon = document.createElement('span');
    icon.className = 'qqi qqi-folder';
    icon.style.cssText = 'font-size:12px; margin-right:4px;';

    const name = document.createElement('span');
    name.className = 'aiv-block-name';
    name.textContent = truncName(proj.name);

    const rmBtn = document.createElement('span');
    rmBtn.className = 'aiv-block-rm';
    if (idx === 0) {
      // 主文件夹未可删除，显示 ★ 标记
      rmBtn.textContent = '★';
      rmBtn.title = window._i('shell.viewport.mainFolder', '主文件夹（未可移除）');
      rmBtn.setAttribute('data-i18n-title', 'shell.viewport.mainFolder');   // ★ 语言切换自动保鲜（updateDom）
      rmBtn.style.cssText = 'color:var(--yellow,#b58900);font-size:14px;cursor:default;font-weight:bold;';
    } else {
      rmBtn.textContent = '−';
      rmBtn.title = window._i('shell.viewport.removeProject', '移除此项目');
      rmBtn.setAttribute('data-i18n-title', 'shell.viewport.removeProject');   // ★ 语言切换自动保鲜
      rmBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        closeDropdown();               // ★ 弹确认框前先收掉悬停下拉（模态期间不留悬空列表）
        const ok = await confirmRemove(proj);
        if (ok) {
          removeProject(idx);
        }
      });
    }

    block.appendChild(icon);
    block.appendChild(name);

    // git uncommitted badge
    var badge = document.createElement('span');
    badge.className = 'aiv-git-badge';
    badge.style.display = 'none';
    badge.textContent = '';
    _gitBadgeEls[proj.path] = badge;
    block.appendChild(badge);

    block.appendChild(rmBtn);

    // hover → 150ms 防抖后展开下拉（防止光标掠过误触 + 限制 readdir 频率）
    // ★ 展开唯一手势，窗口有无焦点均可（无焦点悬停照常展开——未激活窗口里可直接看目录树）
    var _blockHoverTimer = null;
    block.addEventListener('mouseenter', () => {
      if (_blockHoverTimer) return; // 已在计时中
      _blockHoverTimer = setTimeout(() => {
        _blockHoverTimer = null;
        showDropdown(block, proj);
      }, 150);
    });
    block.addEventListener('mouseleave', () => {
      if (_blockHoverTimer) { clearTimeout(_blockHoverTimer); _blockHoverTimer = null; }
    });
    // ★ 光标左键点击 → ① 先在 Roam 中直达该项目文件夹，② 再收起本块下拉——开合全归 hover，点击不再管开合
    //   定位唯一入口 = shell-overlay __qqq_roamRevealPath（目录 → roam.navTo；自动确保 Roam 标签存在并激活；
    //   路径缺失 → 爬升最近祖先 + qoast）。窗口有无焦点均可（点击本身即激活窗口）。
    //   定位机器缺失 → 回退展开目录树（绝不死点击）。
    block.addEventListener('click', () => {
      if (_blockHoverTimer) { clearTimeout(_blockHoverTimer); _blockHoverTimer = null; }
      if (typeof window.__qqq_roamRevealPath === 'function') {
        try { window.__qqq_roamRevealPath(proj.path); } catch (_) { }
        closeDropdown();
      } else {
        showDropdown(block, proj);   // 定位机器缺失兜底
      }
    });
    // 右键 → 打开新搜索标签（多实例）
    block.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (window.qqqideOpenSearch) window.qqqideOpenSearch(proj.path, true);
    });

    return block;
  }

  function createAddBlock() {
    const block = document.createElement('div');
    block.className = 'aiv-block aiv-block-empty';
    block.title = window._i('shell.viewport.addProject', '添加项目文件夹到 AI 视口');
    block.setAttribute('data-i18n-title', 'shell.viewport.addProject');   // ★ 语言切换自动保鲜

    const plus = document.createElement('span');
    plus.className = 'aiv-block-plus';
    plus.textContent = '+';

    block.appendChild(plus);

    // 光标左键点击 → 原生对话框选择新文件夹（有无焦点均可）
    block.addEventListener('click', async (e) => {
      closeDropdown();
      if (_activeBlockEl) { _activeBlockEl.classList.remove('aiv-block-active'); _activeBlockEl = null; }
      // ★ 默认落点 = 项目基地（从源头治住「对话框开到 Downloads、新手就地挑一个」）
      var opts = {
        properties: ['openDirectory'],
        title: window._i('shell.viewport.selectFolder', '选择要添加到 AI 视口的文件夹'),
      };
      try {
        if (window.qqqideSeat && window.qqqideSeat.baseHint) {
          var hint = await window.qqqideSeat.baseHint();
          if (hint) opts.defaultPath = hint;
        }
      } catch (_h) { }
      const result = await bridge.dialog.open(opts);
      if (result && !result.canceled && result.filePaths && result.filePaths.length > 0) {
        addProject(result.filePaths[0]);
      }
    });

    // hover → 150ms 防抖后展开最近 20 个主文件夹下拉（与豆腐块同式：防光标掠过误触 + 限频读盘）
    // ★ 窗口有无焦点均可（与豆腐块对齐——未激活窗口里直接悬停即可看列表）
    var _addHoverTimer = null;
    block.addEventListener('mouseenter', () => {
      if (_addHoverTimer) return;
      _addHoverTimer = setTimeout(() => {
        _addHoverTimer = null;
        _showRecentDropdown(block);
      }, 150);
    });
    block.addEventListener('mouseleave', () => {
      if (_addHoverTimer) { clearTimeout(_addHoverTimer); _addHoverTimer = null; }
    });


    return block;
  }

  // ---- recent folders dropdown (hover "+" block) ----
  // 数据/合并/墓碑/双写/行渲染唯一真源 = core/recent-folders.js（本文件只做装配）。
  // 打开即直读两侧存储刷新；行尾 × → 模块 remove（写墓碑，防并集复活）→ 列表就地重绘。
  function _showRecentDropdown(blockEl) {
    closeDropdown();
    if (!blockEl.isConnected) return;
    _activeBlockEl = blockEl;
    blockEl.classList.add('aiv-block-active');

    var rect = blockEl.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    // 先刷新后渲染（直读两侧存储，绕渲染层缓存）→ 外部写入立即出现在下拉
    var r = _recents();
    var p = r ? r.refresh() : Promise.resolve([]);
    p.then(function () { _renderRecentDropdown(blockEl); }, function () { _renderRecentDropdown(blockEl); });
  }

  // 删除一条记忆：只删历史，不动已加进视口的项目（两件事）
  function _removeRecent(path) {
    var r = _recents();
    if (!r) return;
    r.remove(path).then(function (res) {
      if (res && res.ok === false && window.qqqideQoast) {
        // 没真正落盘 → 模块已回滚内存态并广播重绘；这里只管把原因说清楚（禁静默失败）
        var _msg = (window._i ? window._i('common.delete', '删除') : '删除') + ' · ' +
          (window._i ? window._i('common.failed', '失败') : '失败');
        window.qqqideQoast.show(_msg, { type: 'warn', duration: 5000 });
      }
    }).catch(function () { });
    // 重绘由模块广播统一驱动（单点，禁这里再画一次）
  }

  // 模块广播（本窗口删除 / 其他窗口增删）→ 开着的加号下拉就地重绘（单帧合并）
  var _recentRepaintRaf = 0;
  function _scheduleRecentRepaint() {
    if (_recentRepaintRaf) return;
    _recentRepaintRaf = requestAnimationFrame(function () {
      _recentRepaintRaf = 0;
      if (!_activeBlockEl || !activeDropdown) return;
      if (!activeDropdown.classList.contains('aiv-recent-dropdown')) return;
      _renderRecentDropdown(_activeBlockEl);
    });
  }
  (function () {
    var r = _recents();
    if (r && typeof r.onChange === 'function') r.onChange(_scheduleRecentRepaint);
  })();

  function _renderRecentDropdown(blockEl) {
    if (!blockEl.isConnected || _activeBlockEl !== blockEl) return;  // 已关闭 / 已切换
    // 异步重入防御：清掉可能存在的旧 dd（不调 closeDropdown —— 它会清身份 _activeBlockEl）
    if (activeDropdown) { try { activeDropdown.remove(); } catch (_) { } activeDropdown = null; }

    var rect = blockEl.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    var topPx = rect.bottom;
    var maxH = Math.max(200, window.innerHeight - topPx - 8);

    var dd = document.createElement('div');
    dd.className = 'aiv-dropdown aiv-recent-dropdown';
    dd.style.cssText =
      'position:fixed; z-index:99999; ' +
      'left:' + rect.left + 'px; top:' + topPx + 'px; ' +
      'min-width:280px; max-width:420px; height:' + maxH + 'px;';

    // 列表已由模块归一（去重/滤波碑/atime 降序）——本处只需装配
    var r = _recents();
    var list = r ? r.list() : [];

    if (list.length === 0) {
      var emptyRow = document.createElement('div');
      emptyRow.style.cssText = 'padding:10px 12px; font-size:12px; color:var(--text-muted); font-style:italic;';
      emptyRow.textContent = window._i ? window._i('shell.viewport.noRecent', '暂无最近记录，点击 + 选择文件夹') : '暂无最近记录，点击 + 选择文件夹';
      dd.appendChild(emptyRow);
    } else {
      list.forEach(function (f) {
        // 行结构（图标/名字/路径/行尾 ×）= 模块唯一实现；x 在右，与 search 记忆下拉的左位区分
        var row = r.buildRow(f, {
          vPad: 8, hPad: 12, fontSize: 14, fontWeight: 300, iconSize: 13,
          className: 'aiv-row aiv-recent-row',
          onRemove: function (entry) { _removeRecent(entry.path); }
        });

        row.addEventListener('mousedown', function (e) {
          e.stopPropagation();
          e.preventDefault();
          closeDropdown();
          blockEl.classList.remove('aiv-block-active');
          _bumpRecent(f.path);
          // 在当前窗口添加：空窗口→主文件夹，有主文件夹→辅文件夹
          addProject(f.path);
        });

        dd.appendChild(row);
      });
    }

    document.body.appendChild(dd);
    activeDropdown = dd;
    _ddFocusLast = document.hasFocus();
    _ddContourWatch();  // ★ 集合描边：新列加入 → 重算外轮廓
    // ★ 遮罩 + 冻结 iframe（点击外部关闭）
    _aivEnsureBackdrop();
    _setAiIframesPointerEvents('none');
  }

  // ── 内置确认弹框（first-run 同款风格；跨系统外观一致——禁原生系统弹窗）──
  //   语义：确认=true / 取消|Esc=false / 遮罩点击不关闭（破坏性操作防误触）；
  //   键盘：Enter = 主操作（确认）/ Esc = 取消（焦点被用户挪到「取消」上时 Enter 归它）；
  //   语言切换实时刷新；防重入（已有弹窗 → false）。
  //   opts.danger=true → 主操作钮淡玫红底（＝「按回车就走它」的默认钮记号，颜色全走主题变量）。
  var _aivConfirmOv = null;
  function _askConfirm(getTexts, detailText, opts) {
    return new Promise(function (resolve) {
      if (_aivConfirmOv) { resolve(false); return; }
      var ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.45);' +
        'z-index:1000001;display:flex;align-items:center;justify-content:center;';
      var panel = document.createElement('div');
      panel.style.cssText = 'width:500px;max-width:92vw;box-sizing:border-box;' +
        'background:var(--background-color);color:var(--text-primary);' +
        'border:1px solid var(--border-strong);border-radius:10px;' +
        'box-shadow:0 12px 48px rgba(0,0,0,0.5);padding:26px 28px 20px;' +
        'font-size:14px;line-height:1.7;';

      var h = document.createElement('div');
      h.style.cssText = 'font-size:15px;font-weight:600;margin:0 0 12px;';
      var msg = document.createElement('div');
      msg.style.cssText = 'margin:0;white-space:pre-line;';
      var detail = document.createElement('div');
      detail.style.cssText = 'margin:8px 0 0;font-size:12px;color:var(--text-muted);word-break:break-all;';
      detail.textContent = detailText || '';
      detail.style.display = detailText ? '' : 'none';

      var o = opts || {};
      // 两钮同源基样式（常量一份，禁「取消钮抄主钮 cssText」——那会把玫红底/粗体一并抄过去）
      var BTN_CSS = 'padding:7px 20px;border:1px solid var(--border-strong);border-radius:6px;' +
        'background:transparent;color:var(--text-secondary);font-size:13px;';
      var btnOk = document.createElement('button');
      btnOk.type = 'button';
      btnOk.style.cssText = BTN_CSS;
      var btnCancel = document.createElement('button');
      btnCancel.type = 'button';
      btnCancel.style.cssText = BTN_CSS;
      if (o.danger) {
        // 淡玫红底 = 默认钮（回车即走这条）。色值只认主题变量 —— 亮/暗主题自动跟随。
        btnOk.style.background = 'var(--btn-danger-bg)';
        btnOk.style.borderColor = 'var(--btn-danger-border)';
        btnOk.style.color = 'var(--btn-danger-text)';
        btnOk.style.fontWeight = '600';
        btnOk.addEventListener('mouseenter', function () { btnOk.style.background = 'var(--btn-danger-bg-hover)'; });
        btnOk.addEventListener('mouseleave', function () { btnOk.style.background = 'var(--btn-danger-bg)'; });
      }

      function _fill() {   // i18n 填充（语言切换时重刷——开着弹窗切语言不锁旧文案）
        var t = {};
        try { t = getTexts() || {}; } catch (e) { t = {}; }
        h.textContent = t.title || '';
        msg.textContent = t.msg || '';
        btnOk.textContent = t.ok || window._i('common.confirm', '确定');
        btnCancel.textContent = t.cancel || window._i('common.cancel', '取消');
      }
      _fill();

      var _closed = false;
      function _close(result) {
        if (_closed) return;   // 幂等：回车连发 / 按钮与键盘同批，只结算一次
        _closed = true;
        document.removeEventListener('keydown', _onKey, true);
        window.removeEventListener('qqq-lang-change', _fill);
        if (_aivConfirmOv && _aivConfirmOv.parentNode) { try { _aivConfirmOv.parentNode.removeChild(_aivConfirmOv); } catch (e) { /* ignore */ } }
        _aivConfirmOv = null;
        resolve(result);
      }
      // 捕获阶段拦在一切下层快捷键之前（否则回车会漏到 AI 面板的「发送」等热键上）。
      var _onKey = function (e) {
        if (!e || _closed) return;
        if (e.isComposing || e.keyCode === 229) return;            // 输入法组合中的回车让路
        if (e.key === 'Escape' || e.key === 'Esc') { e.stopPropagation(); e.preventDefault(); _close(false); return; }
        if (e.key === 'Enter') {
          var ae = document.activeElement;
          if (ae === btnCancel) return;                            // 用户显式把焦点挪到取消 → 意图优先
          if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
          e.stopPropagation(); e.preventDefault(); _close(true);
        }
      };
      btnOk.addEventListener('click', function (e) { e.stopPropagation(); _close(true); });
      btnCancel.addEventListener('click', function (e) { e.stopPropagation(); _close(false); });
      document.addEventListener('keydown', _onKey, true);
      window.addEventListener('qqq-lang-change', _fill);

      var row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;margin-top:22px;';
      row.appendChild(btnOk);      // 布局与 first-run 一致：主操作在左
      row.appendChild(btnCancel);
      panel.appendChild(h);
      panel.appendChild(msg);
      panel.appendChild(detail);
      panel.appendChild(row);
      ov.appendChild(panel);
      document.body.appendChild(ov);
      _aivConfirmOv = ov;
    });
  }

  // ★ 移除项目确认 = 内置弹框（first-run 同款风格；原生系统弹窗已废——各系统外观一致）
  function confirmRemove(proj) {
    return _askConfirm(function () {
      return {
        title: window._i('shell.viewport.removeTitle', '移除项目'),
        msg: window._i('shell.viewport.removeConfirm', '确定从 AI 视口移除「{n}」？').split('{n}').join(proj.name),
        ok: window._i('shell.viewport.removeBtn', '移除'),
        cancel: window._i('common.cancel', '取消'),
      };
    }, proj.path, { danger: true });
  }

  // ---- notify: CustomEvent (same window) + postMessage (AI iframe) ----
  function _notifyChanged() {
    var detail = { projects: projects };
    // 同窗口订阅者（file-explorer 等）
    window.dispatchEvent(new CustomEvent('qqq-ai-viewport-changed', { detail: detail }));
    // AI iframe（跨 frame 通信必须用 postMessage）—— 广播到左/中/右所有面板
    var zones = ['qqq-wing-left', 'qqq-ai-zone', 'qqq-wing-right'];
    for (var i = 0; i < zones.length; i++) {
      var zone = document.getElementById(zones[i]);
      if (!zone) continue;
      var aiFrame = zone.querySelector('iframe');
      if (aiFrame && aiFrame.contentWindow) {
        try {
          aiFrame.contentWindow.postMessage({ type: 'qqq-ai-viewport-changed', projects: projects }, '*');
        } catch (_) { }
      }
    }
  }

  // ---- 项目路径收口（唯一谓词；落座机器与 addProject 共用）----
  //   两条硬禁（都不是评价用户品味，而是会写坏我们自己）：
  //     program — 项目域与程序域必须互斥：项目 = 运行目录 / 在其内部 / 含它
  //               （前者 → 家目录随换版进交换域；后两者 → 时间线/索引把整包或整盘当项目扫）
  //               三种关系共用一句判定 + 一条话术（提示里带上运行目录真身，用户看到路径自然就懂）
  //     root    — 盘根（家目录/时间线/搜索会把整盘当项目扫）
  let _progRoot = null;
  function _clsNorm(p) {
    var s = String(p || '').replace(/\\/g, '/');
    while (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.slice(0, -1);
    return s;
  }
  function _progRootGet() {
    if (_progRoot !== null) return Promise.resolve(_progRoot);
    var bi = window.qqqBootInfo;
    if (bi && bi.appRoot) { _progRoot = _clsNorm(bi.appRoot); return Promise.resolve(_progRoot); }
    if (bridge && bridge.app && bridge.app.root) {
      return bridge.app.root().catch(function () { return ''; }).then(function (r) {
        _progRoot = _clsNorm(r);
        return _progRoot;
      });
    }
    _progRoot = '';
    return Promise.resolve('');
  }
  function classifyProjectPath(folderPath) {
    var raw = _clsNorm(folderPath);
    if (!raw) return Promise.resolve({ ok: false, code: 'empty' });
    if (/^[a-zA-Z]:$/.test(raw) || raw === '/') return Promise.resolve({ ok: false, code: 'root' });
    return _progRootGet().then(function (prog) {
      if (!prog) return { ok: true };
      var plat = (window.qqqBootInfo && window.qqqBootInfo.platform) || 'win32';
      var fold = plat !== 'linux';
      var a = fold ? raw.toLowerCase() : raw;
      var b = fold ? prog.toLowerCase() : prog;
      if (a === b || a.indexOf(b + '/') === 0 || b.indexOf(a + '/') === 0) return { ok: false, code: 'program' };
      return { ok: true };
    }).catch(function () { return { ok: true }; });
  }

  // 拒收处置：只如实提示——永不回落铸造（用户挑的路径被拒后另造一个基地 = 看不懂的副作用；
  //   自动建目录只走 seat.run 的正规入口 = 发送闸门 / 真首启）
  function _rejectProjectPath(folderPath, cls) {
    var code = (cls && cls.code) || 'empty';
    console.warn('[ai-viewport] project path rejected: ' + folderPath + ' (' + code + ')');
    var msg;
    if (code === 'root') {
      msg = window._i('shell.viewport.rejectRoot', '磁盘根目录不能作为项目');
    } else if (code === 'program') {
      // 提示里的路径按用户看得见的写法给（Windows 反斜杠——与资源管理器一致，降低理解成本）
      var disp = _progRoot || '';
      //   只有 Windows 才转反斜杠（mac / linux 的路径就是正斜杠，转了就变成看不懂的写法）
      if (((window.qqqBootInfo && window.qqqBootInfo.platform) || 'win32') === 'win32') disp = disp.replace(/\//g, '\\');
      msg = window._i('shell.viewport.rejectProgram', '该目录与本窗口 qd 的运行目录（{p}）有包含关系，不能添加进 AI 视口', { p: disp });
    } else {
      return;   // empty = 防御分支（正常入口由系统对话框给路径），零用户可见话术
    }
    if (window.qqqideQoast) window.qqqideQoast.show(msg, { duration: 6000, type: 'warning' });
  }

  // ---- public API ----
  function addProject(folderPath) {
    const name = basename(folderPath);
    _dedupProjects(); // ★ 先去重，再判断重复
    // no duplicates
    if (projects.some(p => p.path === folderPath)) return;
    classifyProjectPath(folderPath).then(function (cls) {
      if (!cls || !cls.ok) { _rejectProjectPath(folderPath, cls || { code: 'empty' }); return; }
      // 当视口为空时（即将成为主文件夹），异步校验锁
      if (projects.length === 0) {
        _verifyFolderLockBeforeAdd(folderPath, name);
      } else {
        _doAddProject(folderPath, name);
      }
    });
  }

  function _doAddProject(folderPath, name) {
    // ★ 空视口 → 该文件夹将成为主文件夹（2026-08-20 修复: 随从阵营丢失）
    //   旧逻辑立即 saveProjects → formation.{main} 被写空（projects 只有主文件夹）
    //   → 异步恢复又覆盖（瞬时污染, 恢复失败则 b/c 永久丢失）。
    //   现先渲染主文件夹, 阵营恢复完成后才统一落盘（formation 一次写完整）。
    var becameMain = projects.length === 0;
    projects.push({ path: folderPath, name: name });
    _bumpRecent(folderPath);
    if (becameMain) {
      render();
      _notifyChanged();
      _restoreFormationForMain(folderPath);
      return;
    }
    saveProjects();
    render();
    _notifyChanged();
  }

  // 空视口添加主文件夹前的锁预检（2026-08-10 改 query：主进程原子仲裁先行，此处仅预检展示层）
  function _verifyFolderLockBeforeAdd(folderPath, name) {
    var pl = bridge && bridge.projectLock;
    if (!pl) { _doAddProject(folderPath, name); return; }
    pl.query(folderPath).then(function (res) {
      if (res && res.locked && !res.self) {
        // 其他实例活锁 → 拒绝添加
        console.warn('[ai-viewport] lock pre-check failed for ' + folderPath + ' (pid=' + (res.holder && res.holder.pid) + ')');
        if (window.qqqideQoast) {
          window.qqqideQoast.show(window._i('shell.viewport.openElsewhere', '⚠️ 该项目已在另一个窗口作为主文件夹打开'), { duration: 6000, type: 'warn' });
        }
        return;
      }
      // 无锁 / 僵尸锁 / 本实例自己的锁 → 允许添加（最终仲裁 = 面板 claimProject）
      _doAddProject(folderPath, name);
    }).catch(function () { _doAddProject(folderPath, name); });
  }

  function removeProject(idx) {
    if (idx < 0 || idx >= projects.length) return;
    // 主文件夹（索引 0）未可删除
    if (idx === 0) {
      console.warn('[ai-viewport] cannot remove main project');
      return;
    }
    projects.splice(idx, 1);
    saveProjects();
    render();
    _notifyChanged();
  }

  function getProjects() { return projects.slice(); }

  function getMainProject() {
    return projects.length > 0 ? projects[0] : null;
  }

  function build(host) {
    container = host;
    container.className = 'aiv-container';
    // 最近文件夹首载（幂等）：模块自己订阅跨窗口变化，本文件不再持有第二份内存态
    var _recentMod = _recents();
    if (_recentMod) { _recentMod.ensure().catch(function () { }); }
    loadProjects();
    _loadSortPrefs();
    _loadViewportState();
    render();
    // ★ 超窄窗口兜底（2026-09-16）: 豆腐块已收缩到极限（名字全隐图标态）仍横向溢出时，
    //   滚轮纵向滚动转换为横向滚动——滚动条全隐，没有这层溢出块将永远不可达
    container.addEventListener('wheel', function (e) {
      if (container.scrollWidth <= container.clientWidth + 1) return; // 无溢出 → 不拦截
      var d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!d) return;
      var step = e.deltaMode === 1 ? 40 : 1; // 行模式设备放大步进
      container.scrollLeft += d * step;
      e.preventDefault();
    }, { passive: false });
    // ★ 容器宽度变化（窗口缩放/控件变化）→ 重新均分（容器 flex:1 1 auto 恒=可用宽，零振荡）
    if (typeof ResizeObserver !== 'undefined') {
      var _aivFitRO = new ResizeObserver(function () { _scheduleFit(); });
      _aivFitRO.observe(container);
    }
    _scheduleFit();
    // ★ 关闭下拉：左键点击列表外任何位置（窗口内+窗口外）
    function _isOutsideDropdown(target) {
      if (!activeDropdown) return false;
      if (activeDropdown.contains(target)) return false;
      if (target.closest && target.closest('.aiv-submenu')) return false;
      if (target.closest && target.closest('.aiv-block')) return false;
      // ★ qgo 中心与下拉共存（2026-12-27 用户定案）：展开期点中心（装配 / 购买）不算「点外部」——
      //   否则 mousedown 在捕获阶段先把列表收掉，点装配时看不到 AI 面板即时换肤。
      if (target.closest && target.closest('#qgo-center') && document.documentElement.classList.contains('qgo-open')) return false;
      return true;
    }
    function _dismissDropdown() {
      if (!activeDropdown) return;
      closeDropdown();
      document.querySelectorAll('.aiv-block-active').forEach(function (el) { el.classList.remove('aiv-block-active'); });
    }
    // ★ 点击列表外任何区域关闭（2026-09-27 用户定案）——遮罩只铺菜单行1 以下；行1 自身
    //   （菜单栏/拖窗空隙/豆腐块右侧空白/缩放·语言·主题·窗口按钮…）没有遮罩，必须在此收口。
    //   任何键（左/中/右）落在列表外一律关闭；'.aiv-block' 豆腐块除外（左键=切自己的列表、
    //   右键=开搜索标签，语义不属「点外部」）。行1 拖窗区靠 html.aiv-dd-open 让出拖拽权才收得到事件。
    document.addEventListener('mousedown', function (e) {
      if (!activeDropdown) return;
      var t = e.target;
      if (t && t.closest && _isOutsideDropdown(t)) _dismissDropdown();
    }, true);
    // ★ 遮罩已内置到 showDropdown / _showRecentDropdown / closeDropdown（模块级）
    //    此处不再 monkey-patch，保持单一真理源
    window.qqqideViewport.closeDropdown = closeDropdown;

    // ★ 跨窗口同步 (2026-08-07 F3): 其他窗口写入 OS ai.sq3 → 广播 → 本窗口内存态跟随
    if (bridge.aiState && bridge.aiState.onChanged) {
      bridge.aiState.onChanged(function (msg) {
        if (!msg || msg.deleted) return;
        if (msg.key === SORT_PREFS_KEY && typeof msg.value === 'object') {
          _sortPrefByPath = msg.value;
        } else if (msg.key === SCROLL_POS_KEY && typeof msg.value === 'object') {
          _scrollPosByPath = msg.value;
        }
      });
    }

    // ★ git badge 轮询
    _startGitBadgePolling();
    // Escape 键关闭（任何情况下都可操作）
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && activeDropdown) _dismissDropdown();
    });
    // ★ 字母/数字键收口（2027-01-01 用户定案）：下拉在场 + 焦点不在层内筛选框 → 任意 a-z / 0-9
    //   键 = 整个收（点外部 / Esc / 失焦之外的第四条手势，省去「找个地方点左键」的尴尬）。
    //   不吞键（焦点在编辑器里时该键照常输入）；组合键是快捷键不算「打字」；输入法组合让路。
    document.addEventListener('keydown', function (e) {
      if (!activeDropdown) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!e.key || e.key.length !== 1 || !/[a-z0-9]/i.test(e.key)) return;
      var ae = document.activeElement;
      if (ae && ae.classList && ae.classList.contains('aiv-filter-input')) return;
      _dismissDropdown();
    }, true);
    // 窗口失焦轮询兜底（100ms 间隔）：只认「焦点 → 失焦」落差收口（关掉失焦前已打开的列表）；
    // 无焦点 hover 打开的列表保留可见（展开手势与焦点无关——未激活窗口里列表恒可看）
    // ★ 只在下拉在场期间采样（打开瞬间已种子 _ddFocusLast）：没有列表 = 无物可收，不再 10Hz 常驻整个窗口寿命
    setInterval(function () {
      if (!activeDropdown) return;
      var f = document.hasFocus();
      if (_ddFocusLast && !f) _dismissDropdown();
      _ddFocusLast = f;
    }, 100);

  }

  // ★ 锁冲突全清（2026-08-13 定案）：主文件夹被占用 → 清空整个视口（干净新窗口）。
  //   幂等：projects 已空直接返回。同时清除恢复源（global last_main_folder + OS
  //   lastMainFolder/formation），防下次启动又恢复同一被锁项目 → 无限残血。
  //   only.sq3 ai.formation 不动（项目资产，占用方窗口仍在用，其保存 LWW 收敛）。
  function clearAllProjects(blockedPath) {
    if (projects.length === 0) return false;
    var blocked = blockedPath || (projects[0] && projects[0].path) || '';
    console.warn('[ai-viewport] lock conflict on MAIN project, clearing entire viewport: ' + blocked);
    projects = [];
    closeDropdown();
    // 清除恢复源（防下次启动又恢复被锁项目）
    try {
      var s = _qgsNs();
      if (s && s.del) { s.del('last_main_folder').catch(function () { }); }
    } catch (_) { }
    var ws = _wsBridge();
    if (ws) {
      if (blocked) { ws.del(WS_FORM_PREFIX + _normPath(blocked)).catch(function () { }); }
      ws.del(WS_LAST_KEY).catch(function () { });
    }
    saveProjects(); // projects 空 → 空守卫不写 only.sq3/lastMainFolder，只收敛
    render();
    _notifyChanged();
    if (window.qqqideQoast) {
      window.qqqideQoast.show(window._i('shell.viewport.clearedBusy', '⚠️ 主文件夹已被另一窗口占用，AI 视口已清空为干净窗口'), { duration: 6000, type: 'warn' });
    }
    return true;
  }

  // ★ 焦点面板路由：AI 面板获得焦点 → 更新 __qqq_aiTarget（0左/1中/2右）
  //   编辑器右键「喂给 AI」标签箭头 + 层级水印位置 + 视口注入目标全部跟随
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'qqq-ai-panel-focused' && typeof e.data.panel === 'number') {
      if (e.data.panel >= 0 && e.data.panel <= 2) window.__qqq_aiTarget = e.data.panel;
      return;
    }
  });

  // 监听 AI 面板发来的锁冲突通知：从视口移除被锁的项目 / 清空整个视口
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'qqq-ai-viewport-clear-all') {
      // ★ 面板 claim 失败/锁丢失重仲裁失败兜底 → 清空整个视口（幂等）
      clearAllProjects(e.data.path);
      return;
    }
    if (e.data && e.data.type === 'qqq-ai-viewport-remove-project' && e.data.path) {
      var p = e.data.path;
      var idx = -1;
      for (var i = 0; i < projects.length; i++) {
        if (projects[i].path === p) { idx = i; break; }
      }
      if (idx > 0) {
        console.warn('[ai-viewport] lock conflict: removing project ' + p);
        projects.splice(idx, 1);
        saveProjects();
        render();
        _notifyChanged();
      } else if (idx === 0) {
        // ★ 主文件夹不可因锁冲突移除（F-2026-08-06）：移除即 AI 面板绑定错乱 + quest 全空
        console.warn('[ai-viewport] lock conflict on MAIN project ' + p + ', keeping');
      }
    }
  });

  // ★ 焦点面板路由：文件附加到当前金色 q2 的 AI 面板
  window.__qqq_aiTarget = 1;  // 默认中面板
  window.__qqq_updateAiTarget = function (n) {
    if (typeof n === 'number' && n >= 0 && n <= 2) window.__qqq_aiTarget = n;
  };
  // （attachToAi 在模块顶部统一定义，此处不再重复）

  // ★ 暴露清除所有快照的入口
  function clearSnapshots() {
    _lastHoveredSubdirByPath = {};
    _scrollPosByPath = {};
    var os = _osBridge();
    if (os) { os.set(SCROLL_POS_KEY, _scrollPosByPath).catch(function () { }); }
  }
  window.qqqideViewport = { build, addProject, removeProject, getProjects, getMainProject, closeDropdown, isDropdownOpen: function () { return !!activeDropdown; }, clearSnapshots, clearAllProjects, bumpRecent: _bumpRecent, classifyProjectPath };
})();
