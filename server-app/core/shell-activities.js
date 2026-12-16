// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell-activities.js — 状态栏双活动豆腐块
//
// ① 清爽从2026（qqq-act-cool）：总消费（实扣+白嫖）0→10 ge 进度条
//    hover 瞬间弹出自定义文字框「清爽从2026」
//    点击 → 拼多多式活动弹窗（两阶段：未满 / 已满）→ 加 QQ 群 524906522 领 10 元红包
// ② 原料与基本权利（qqq-act-ge50）：总消费 0→50 ge 进度条
//    点击 → 任务清单弹窗（下载登录 ✓ / 消费达标 ✓ / 赞助行 / 底部「领取双倍 ge」）
//    领取双倍（终身一次）：门槛 = 总消费（实扣+白嫖）≥ 50；选一笔历史赞助等额补一笔
//    （支付时已按 1:1 到账一笔 = 合计总体双倍）；无赞助 → 弹赞助卡片 + qoast
// ③ 2026, 我, vibe coding（qqq-act-vibe）：循环免费窗口豆腐块
//    免费时段（UTC）：周日全天 + 每日 01:00-03:00 / 13:00-15:00
//    进度条 = 随机免费余额剩余比例；数字 = 免费中显示余额 / 非免费显示距下次倒计时
//    点击 → 活动弹窗（余额 + 免费结束倒计时 + 距离下次免费 + 时段说明）
// ④ 美丽滴眼睛（qqq-act-eye）：清爽达标（总消费≥10ge）才显示，位置紧跟最右已完成豆腐块
//    点击 → 弹窗（介绍文案一字不变 + 已入累计金额，数据源 eye_paid_yuan 运营手动录入）
// ★ 已完成活动精简（全场统一，无例外）：满格后豆腐块只显示 活动名+✓（进度条/数字/图标隐藏，外边框不变）
//   ✓ 只看 qqq-act-done（达标）；qqq-act-compact 只管精简——两者独立，未达标恒无 ✓
//
// 数据源: GET  /api/qqqide/activity             （登录）
//         POST /api/qqqide/activity/swap        （赞助双倍：额外补一笔等额，终身一次）
// 消费定义与服务器 LV/排行榜同一真理源（实扣=doer_lv_seasons，白嫖=doer_free_budgets）
// ============================================================================

function bootActivities(boot) {
  'use strict';

  // F40: 与登录页同域（能打开登录页就能拉到数据）
  var API_BASE = 'https://www.gh555.com/api';
  // ★ 2026-08-07: 双线路 failover — 5xx/网络错误时降级 direct-cn 国内直连
  var API_BASE_FALLBACK = 'https://direct-cn.gh555.com/api';
  async function _apiFetch(path, opts) {
    var urls = [API_BASE, API_BASE_FALLBACK];
    var lastErr = null;
    for (var i = 0; i < urls.length; i++) {
      try {
        var resp = await fetch(urls[i] + path, opts);
        if (resp.status < 500) return resp;
        lastErr = 'HTTP ' + resp.status;
      } catch (e) { lastErr = e.message; }
    }
    if (lastErr) console.warn('[activities] _apiFetch all lines failed:', path, lastErr);
    return null;
  }
  var POLL_MS = 120000; // ★ 2026-10-01 请求治理：60s→120s（消费变动由 billing tick 节流刷新兜底，静态时段不再每分钟每窗口打一次）
  // ★ 2026-12-14 广播风暴治理：auth 广播（主进程每 180s 一次余额/LV 拉取后推送）与 billing 事件会把**全部窗口同时唤醒**，
  //   旧实现走 force 分支绕过节流 → 一次广播 = N 个窗口 N 个请求（服务端实测单机峰值 58 次/分钟）。
  //   新口径：任何自动刷新（含 force）最密 20s 一次；隐藏窗一律不拉；只有用户动作（领取/弹窗）才 urgent 穿透。
  var MIN_GAP_MS = 20000;
  var QQ_GROUP = '524906522';

  var _data = null;        // 服务端活动状态
  var _lastFetch = 0;
  var _fetchPromise = null; // 进行中的拉取（重复调用合并等它，防并发重复请求）
  var _tipEl = null;       // 自定义即时 hover 文字框
  var _overlay = null;     // 弹窗容器（复用单例）

  var $cool = document.getElementById('qqq-act-cool');
  var $ge50 = document.getElementById('qqq-act-ge50');
  var $coolFill = document.getElementById('qqq-act-cool-fill');
  var $coolNum = document.getElementById('qqq-act-cool-num');
  var $ge50Fill = document.getElementById('qqq-act-ge50-fill');
  var $vibe = document.getElementById('qqq-act-vibe');
  var $vibeFill = document.getElementById('qqq-act-vibe-fill');
  var $vibeNum = document.getElementById('qqq-act-vibe-num');
  var $vibeName = null;    // 「2026, 我, vibe coding」名称 — 免费窗口内替换为「剩余/预算」数字
  var $vibePrefix = null; // 「剩/距下次」前缀 — 独立于等宽数字，与赞助商文字同外观
  var $eye = document.getElementById('qqq-act-eye'); // 美丽滴眼睛（清爽达标才显示，位置动态插）
  if (!$cool || !$ge50) return;

  // ── 工具 ──────────────────────────────────────────────────────────────────
  function t(key, fb) {
    try { return window._i ? window._i(key, fb) : fb; } catch (e) { return fb; }
  }

  // 轻量 HTML 转义（tip innerHTML 富文本专用；内容均为自产文本/数字）
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // 带 {param} 插值的翻译（_i 不处理插值，需直调 i18n.t）
  function tp(key, params, fb) {
    try {
      if (window.i18n && window.i18n.t) {
        var r = window.i18n.t(key, params);
        if (r && r !== key) return r;
      }
    } catch (e) { }
    return fb;
  }

  function isLoggedIn() {
    try { return !!(window.qqqLogin && window.qqqLogin.isLoggedIn()); } catch (e) { return false; }
  }

  function authToken() {
    try { return (window.qqqLogin && window.qqqLogin.getAuthToken()) || ''; } catch (e) { return ''; }
  }

  function qoast(msg, type, duration) {
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) {
        window.qqqideQoast.show(msg, { duration: duration || 4000, type: type || 'info' });
      }
    } catch (e) { }
  }

  function fmt(v) {
    var n = parseFloat(v);
    if (isNaN(n)) return '0';
    return (Math.round(n * 100) / 100).toString();
  }

  // 1 位小数四舍五入（vibe 豆腐块免费窗口内数字）
  function fmt1(v) {
    var n = parseFloat(v);
    if (isNaN(n)) return '0';
    return (Math.round(n * 10) / 10).toString();
  }

  // 手机号脱敏：前5位 + 星号 + 后4位（8615802858204 → 86158****8204），方便用户截图自证
  function maskPhone(p) {
    if (!p) return '';
    var s = String(p);
    if (s.length <= 8) return s;
    return s.slice(0, 5) + '****' + s.slice(-4);
  }

  function copyText(text) {
    return new Promise(function (resolve) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(resolve, function () { legacyCopy(text); resolve(); });
      } else { legacyCopy(text); resolve(); }
    });
  }

  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) { }
  }

  function openLogin() {
    try { if (window.qqqLogin && window.qqqLogin.login) window.qqqLogin.login(); } catch (e) { }
  }

  // ── 数据拉取 ──────────────────────────────────────────────────────────────
  function fetchStatus(force, opts) {
    var urgent = !!(opts && opts.urgent);   // 仅用户直接动作（领取/打开弹窗）可穿透两道闸
    var now = Date.now();
    if (!urgent && document.hidden) return null; // ★ 2026-10-02 请求治理：隐藏窗零请求（回前台 visibilitychange 补拉）
    // 自动刷新一律过闸：force 最密 20s、非 force 按轮询周期（= 多窗口广播风暴的结构性解）
    if (!urgent && now - _lastFetch < (force ? MIN_GAP_MS : POLL_MS)) return null;
    if (_fetchPromise) return _fetchPromise; // 进行中 → 合并等它（领取判定前 await 刷新零并发）
    _lastFetch = now;
    var token = authToken();
    if (!token) { _data = null; render(); return null; }
    _fetchPromise = _apiFetch('/qqqide/activity', {
      headers: { 'Authorization': 'Bearer ' + token },
      cache: 'no-cache'
    })
      .then(function (r) {
        if (r && r.status === 401) { _data = null; render(); return null; }
        return (r && r.ok) ? r.json() : null;
      })
      .then(function (data) {
        if (data && data.ok) { _data = data; render(); }
      })
      .catch(function () { /* 静默，保留上次数据 */ })
      .finally(function () { _fetchPromise = null; });
    return _fetchPromise;
  }

  // ── 渲染进度条 ────────────────────────────────────────────────────────────
  function render() {
    var cons = (_data && _data.consumption) || {};
    var cool = (_data && _data.cool2026) || {};
    var g50 = (_data && _data.ge50) || {};
    var total = parseFloat(cons.total_ge) || 0;

    // 清爽从2026
    var coolTarget = parseFloat(cool.target_ge) || 10;
    var coolPct = Math.max(0, Math.min(100, total / coolTarget * 100));
    if ($coolFill) $coolFill.style.width = coolPct + '%';
    if ($coolNum) $coolNum.textContent = fmt(total) + '/' + coolTarget;
    if ($cool) $cool.classList.toggle('qqq-act-done', !!cool.reached);
    // ★ 已完成 → 精简豆腐块（只显示 活动名+✓）
    if ($cool) $cool.classList.toggle('qqq-act-compact', !!cool.reached);

    // 原料与基本权利
    var g50Target = parseFloat(g50.target_ge) || 50;
    var g50Pct = Math.max(0, Math.min(100, total / g50Target * 100));
    if ($ge50Fill) $ge50Fill.style.width = g50Pct + '%';
    if ($ge50) $ge50.classList.toggle('qqq-act-done', !!g50.reached);
    // ★ 已完成 → 精简豆腐块（与清爽同式：只显示 活动名+✓）
    if ($ge50) $ge50.classList.toggle('qqq-act-compact', !!g50.reached);

    // 美丽滴眼睛：清爽达标（总消费≥10）才显示；位置 = 已完成豆腐块最右一个的右边
    //   仅清爽完成 → [清爽✓][眼睛][原料][vibe]；清爽+原料都完成 → [清爽✓][原料✓][眼睛][vibe]
    if ($eye) {
      var eyeShow = !!cool.reached;
      $eye.style.display = eyeShow ? '' : 'none';
      if (eyeShow) {
        if (!!g50.reached) {
          if ($eye.nextElementSibling !== $vibe) $ge50.parentNode.insertBefore($eye, $vibe);
        } else {
          if ($eye.nextElementSibling !== $ge50) $ge50.parentNode.insertBefore($eye, $ge50);
        }
      }
    }
  }

  // ── 自定义即时 hover 文字框 ───────────────────────────────────────────────
  function showTip(e, text, html) {
    if (!_tipEl) {
      _tipEl = document.createElement('div');
      _tipEl.className = 'qqq-act-tip';
      document.body.appendChild(_tipEl);
    }
    // ★ v944: 第三参 html 可选——富内容（「已用 xx」仅 xx 数字加粗）走 innerHTML；其余调用方照旧纯文本
    //   mousemove 高频重入 → 内容签名去重，同内容零 DOM 重写
    var sig = (html != null) ? 'h' + html : 't' + text;
    if (_tipEl.__qqqSig !== sig) {
      if (html != null) _tipEl.innerHTML = html; else _tipEl.textContent = text;
      _tipEl.__qqqSig = sig;
    }
    // ★ 必须先显形再量尺寸：样式表 .qqq-act-tip 基础样式是 display:none，旧代码 style.display='' 清内联后回落 none
    //   → 提示框永远不可见（「hover 没反应」实锤根因，同 v810 BYOK 弹窗 display 陷阱）；显形后 offsetWidth 才量得到真值
    _tipEl.style.display = 'block';
    var w = _tipEl.offsetWidth, h = _tipEl.offsetHeight;
    var x = e.clientX - w / 2;
    var y = e.clientY - h - 24; // v944: 上移量 10→24（在当前基础上垂直远离光标 14px，用户定案）
    // 边缘钳制：水平不出窗；上方空间不足 → 翻到光标下方
    var vw = window.innerWidth, vh = window.innerHeight;
    x = Math.max(8, Math.min(vw - w - 8, x));
    if (y < 8) y = Math.min(vh - h - 8, e.clientY + 16);
    _tipEl.style.left = Math.round(x) + 'px';
    _tipEl.style.top = Math.round(y) + 'px';
  }

  function hideTip() { if (_tipEl) _tipEl.style.display = 'none'; }

  // ── 弹窗基础设施（单例 overlay） ──────────────────────────────────────────
  function ensureStyle() {
    if (document.getElementById('qqq-act-style')) return;
    var st = document.createElement('style');
    st.id = 'qqq-act-style';
    st.textContent =
      '.qqq-act-overlay{position:fixed;inset:0;z-index:99998;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(0,0,0,.55);animation:qqqActFade .18s ease;}' +
      '@keyframes qqqActFade{from{opacity:0}to{opacity:1}}' +
      '@keyframes qqqActPop{from{transform:scale(.86);opacity:0}to{transform:scale(1);opacity:1}}' +
      '@keyframes qqqActShimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}' +
      '@keyframes qqqActFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}' +
      '.qqq-act-modal{position:relative;width:520px;max-width:94vw;max-height:86vh;overflow-y:auto;border-radius:16px;' +
      'background:linear-gradient(165deg,#0d1a12 0%,#0d0d1a 55%,#10131f 100%);color:#e6e6e6;' +
      'border:1.5px solid rgba(52,211,153,.35);box-shadow:0 0 34px rgba(52,211,153,.22),0 10px 40px rgba(0,0,0,.5);' +
      'animation:qqqActPop .28s cubic-bezier(.34,1.56,.64,1);padding:26px 28px 24px;forced-color-adjust:none;' +
      'user-select:text;-webkit-user-select:text;}' +
      '.qqq-act-modal.qqq-act-ge50-modal{background:linear-gradient(165deg,#141b2e 0%,#0d0d1a 60%,#1a1024 100%);' +
      'border-color:rgba(181,137,0,.4);box-shadow:0 0 34px rgba(181,137,0,.25),0 10px 40px rgba(0,0,0,.5);forced-color-adjust:none;}' +
      // 原料弹窗：暗金全链路（2026-08-24 定案）——标题/数字/高亮/CTA/进度/按钮全部 #b58900 系
      '.qqq-act-modal.qqq-act-ge50-modal h2{background:linear-gradient(135deg,#b58900,#d79921);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;}' +
      '.qqq-act-modal.qqq-act-ge50-modal .qqq-act-bignum{color:#b58900;}' +
      '.qqq-act-modal.qqq-act-ge50-modal .qqq-act-desc b{color:#d79921;}' +

      '.qqq-act-modal.qqq-act-ge50-modal .qqq-act-cta{background:linear-gradient(90deg,#b58900,#a07400);box-shadow:0 4px 18px rgba(181,137,0,.4);}' +
      // 美丽滴眼睛弹窗：淡玫瑰边框 #e8829e（2026-08-24 回退），标题字淡樱花粉 #f2a6ba 与眼睛 SVG 配对
      '.qqq-act-modal.qqq-act-eye-modal{background:linear-gradient(165deg,#24101f 0%,#0d0d1a 60%,#160f24 100%);' +
      'border-color:rgba(232,130,158,.4);box-shadow:0 0 34px rgba(232,130,158,.25),0 10px 40px rgba(0,0,0,.5);forced-color-adjust:none;}' +
      '.qqq-act-modal.qqq-act-eye-modal h2{background:linear-gradient(135deg,#f2a6ba,#e88ca4);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;}' +
      // 眼睛介绍文案左对齐（2026-08-24，仅眼睛弹窗，其余弹窗描述保持居中）
      '.qqq-act-modal.qqq-act-eye-modal .qqq-act-desc{text-align:left;}' +
      '.qqq-act-eye-paid{text-align:center;font-size:20px;font-weight:900;color:#f2a6ba;margin-top:2px;forced-color-adjust:none;}' +
      '.qqq-act-eye-link{color:#f2a6ba;text-decoration:underline;forced-color-adjust:none;}' +
      '.qqq-act-eye-link:hover{color:#ffd7e4;text-decoration:underline;}' +
      '.qqq-act-eye-list{margin:12px auto 2px;width:fit-content;min-width:230px;max-width:92%;text-align:left;forced-color-adjust:none;}' +
      '.qqq-act-eye-row{display:flex;justify-content:space-between;align-items:center;gap:14px;padding:5px 12px;border-radius:6px;background:rgba(242,166,186,.08);margin-bottom:5px;font-size:13px;forced-color-adjust:none;}' +
      '.qqq-act-eye-amt{font-weight:800;color:#f2a6ba;font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;white-space:nowrap;forced-color-adjust:none;}' +
      '.qqq-act-eye-spark{display:inline-block;background:linear-gradient(135deg,#dcdcdc,#a9a9a9);color:#000;font-weight:700;font-size:11px;padding:1px 8px;border-radius:999px;margin-left:8px;vertical-align:1px;white-space:nowrap;forced-color-adjust:none;}' +
      '.qqq-act-eye-info{color:#c8c8d8;font-size:12px;line-height:1.6;word-break:break-all;forced-color-adjust:none;}' +
      '.qqq-act-eye-svg{display:block;margin:0 auto 4px;animation:qqqActFloat 2.4s ease-in-out infinite;forced-color-adjust:none;}' +

      '.qqq-act-modal h2{margin:2px 0 2px;font-size:26px;font-weight:900;text-align:center;' +
      'background:linear-gradient(135deg,#34d399,#06b6d4);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;}' +
      '.qqq-act-modal .qqq-act-sub{margin:0 0 14px;text-align:center;font-size:13px;color:#9aa0b5;}' +
      '.qqq-act-modal .qqq-act-csub{margin:12px 0 18px;line-height:1.7;text-align:center;font-size:17px;font-weight:700;color:#34d399;}' +
      '.qqq-act-bigbar{margin:14px 0 6px;height:16px;border-radius:9px;background:rgba(255,255,255,.2);overflow:hidden;position:relative;forced-color-adjust:none;}' +
      '.qqq-act-bigfill{display:block;height:100%;border-radius:9px;' +
      'background:linear-gradient(90deg,#2aa198,#859900,#2aa198);background-size:200% 100%;animation:qqqActShimmer 2.4s linear infinite;' +
      'transition:width .8s;forced-color-adjust:none;}' +
      // 弹窗进度条配色与状态区豆腐块一一对应（2026-08-09 清爽↔vibe 互换；原料 2026-08-24 纯色暗金 #b58900 无渐变）: 清爽=绿黄 / 原料=暗金纯色 / vibe=蓝
      '.qqq-act-bigfill.qqq-act-cool-fill{background:linear-gradient(90deg,#2aa198,#859900,#2aa198);background-size:200% 100%;}' +
      '.qqq-act-bigfill.qqq-act-ge50-fill{background:#b58900;}' +
      '.qqq-act-bigfill.qqq-act-vibe-fill{background:linear-gradient(90deg,#268bd2,#2aa198,#268bd2);background-size:200% 100%;}' +
      '.qqq-act-bigfill.qqq-act-full{background:linear-gradient(90deg,#859900,#b58900,#859900);background-size:200% 100%;animation:qqqActShimmer 1.2s linear infinite;}' +
      '.qqq-act-bigfill.qqq-act-cool-fill.qqq-act-full{background:linear-gradient(90deg,#859900,#b58900,#859900);animation:qqqActShimmer 1.2s linear infinite;}' +
      '.qqq-act-bigfill.qqq-act-ge50-fill.qqq-act-full{background:#b58900;}' +
      '.qqq-act-bignum{text-align:center;font-size:15px;font-weight:700;color:#34d399;font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;}' +
      '.qqq-act-desc{margin:14px 0 18px;text-align:center;font-size:14px;line-height:1.9;color:#c8c8d8;}' +
      '.qqq-act-desc b{color:#34d399;}' +
      // 免费时段行：UTC 版 2 秒后渐隐 → 切换用户系统时区版渐显固定（2026-08-20）
      '.qqq-act-desc .qqq-act-tzswap{display:inline-block;transition:opacity .6s ease;forced-color-adjust:none;}' +
      '.qqq-act-desc .qqq-act-tzswap.qqq-act-faded{opacity:0;}' +

      // 前8次免费窗口充能框 v7（2026-08-20）：单行 8 个 54×28 圆角矩形 + 标题行总统计（已用合计/额度合计）；
      //   内部仅数字=摇出额度；填充 = 充能（剩余比例，满=该窗口没用过）；hover 瞬间弹出框只显示实际已用额度
      //   ★ v7: 参照 ctx-btn 双层 background 模式（ai-panel/index.html #ctx-btn）——上层硬切点遮罩
      //     linear-gradient(to right, transparent var(--pct), 空区色 var(--pct)) + 下层全宽固定渐变（左偏蓝→右偏黄）
      //     颜色恒定不随填充长度压缩，且无额外遮罩 DOM（v6 的 .qqq-vibe-hist-empty 缺 width → 遮罩宽度 0 全部满格，已废弃）
      //     边框 vibe 蓝（F58 误改绿已还原）；数字去阴影纯白；标题行样式恢复 F57 删除前版本（12.5px / 700 / #8fa3c8 / margin 0 0 8px）
      '.qqq-vibe-hist{margin:10px 0 2px;}' +
      '.qqq-vibe-hist-title{margin:0 0 8px;font-size:12.5px;font-weight:700;color:#8fa3c8;text-align:center;forced-color-adjust:none;}' +
      '.qqq-vibe-hist-row{display:flex;gap:4px;justify-content:center;flex-wrap:nowrap;}' +
      '.qqq-vibe-hist-item{flex:0 0 54px;width:54px;height:28px;position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;' +
      'border-radius:8px;border:1px solid rgba(63,150,216,.55);' +
      'background:linear-gradient(to right,transparent var(--pct,0%),rgba(10,12,20,.8) var(--pct,0%)),' +
      'linear-gradient(90deg,rgba(42,161,152,.85) 0%,rgba(133,153,0,.8) 100%);forced-color-adjust:none;}' +
      '.qqq-vibe-hist-num{position:relative;font-size:15px;font-weight:800;color:#fff;font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;line-height:1;}' +
      '.qqq-act-cta{display:block;width:100%;padding:12px 0;border:none;border-radius:10px;font-size:16px;font-weight:800;' +
      'background:linear-gradient(90deg,#059669,#0d9488);color:#fff;box-shadow:0 4px 18px rgba(5,150,105,.4);forced-color-adjust:none;}' +
      '.qqq-act-cta:hover{filter:brightness(1.12);}' +
      '.qqq-act-cta.qqq-act-ghost{background:rgba(255,255,255,.1);color:#cfd3e6;box-shadow:none;font-weight:600;font-size:13px;margin-top:10px;}' +
      '.qqq-act-celebrate{text-align:center;font-size:52px;animation:qqqActFloat 2s ease-in-out infinite;}' +
      // 任务清单（50ge）
      '.qqq-act-tasks{list-style:none;margin:8px 0 4px;padding:0;}' +
      '.qqq-act-task{display:flex;align-items:center;gap:10px;padding:9px 12px;margin-bottom:8px;border-radius:9px;' +
      'background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);font-size:13.5px;color:#d8d8e4;}' +
      '.qqq-act-task .qqq-act-check{flex:0 0 20px;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;' +
      'font-size:12px;font-weight:900;border:1.5px solid #5a6078;color:#5a6078;}' +
      '.qqq-act-task.qqq-act-task-done{border-color:rgba(133,153,0,.45);}' +
      '.qqq-act-task.qqq-act-task-done .qqq-act-check{border-color:#859900;background:#859900;color:#0d0d0d;}' +
      '.qqq-act-task.qqq-act-task-locked{opacity:.55;}' +
      '.qqq-act-task.qqq-act-task-recharge{transition:background .15s,border-color .15s;}' +
      '#qqq-act-task-recharge:hover{background:rgba(181,137,0,.14);border-color:#b58900;}' +
      '.qqq-act-task .qqq-act-task-go{margin-left:auto;font-size:12px;font-weight:800;color:#b58900;white-space:nowrap;}' +
      '.qqq-act-task .qqq-act-task-now{font-size:11.5px;color:#9aa0b5;white-space:nowrap;}' +
      '.qqq-act-claims{display:flex;gap:10px;margin-top:0;justify-content:center;}' +
      // 「领双倍」按钮：内容宽度居中（再收窄）+ 暗金主题色 #b58900→#a07400（2026-09-13 用户定案：回退暗金，与行内「领双倍」按钮同色）
      '.qqq-act-claim{flex:0 0 auto;max-width:80%;padding:11px 28px;border:none;border-radius:10px;font-size:13.5px;font-weight:800;color:#fff;' +
      'background:linear-gradient(90deg,#b58900,#a07400);box-shadow:0 4px 14px rgba(181,137,0,.3);forced-color-adjust:none;}' +
      '.qqq-act-claim.qqq-act-claim-dim{filter:grayscale(.55);opacity:.7;box-shadow:none;}' +
      '.qqq-act-claim:disabled{filter:grayscale(1);opacity:.55;box-shadow:none;}' +
      '.qqq-act-claim:hover:not(:disabled){filter:brightness(1.1);}' +
      // ★ 请求中 UX（2026-09-13）：主按钮点击后立即脉冲 + 改文案，防「点了没反应=bug」错觉
      '.qqq-act-claim.qqq-act-claim-pend{filter:none;opacity:.92;animation:qqqActClaimPulse 1.1s ease-in-out infinite;}' +
      '@keyframes qqqActClaimPulse{0%,100%{opacity:.7}50%{opacity:1}}' +
      // 赞助双倍：账单列表（网站同款，逐笔「领双倍」点两次确认）
      '.qqq-act-bills{margin:10px 0 4px;max-height:220px;overflow-y:auto;}' +
      '.qqq-act-bill{display:flex;align-items:center;gap:10px;padding:8px 12px;margin-bottom:6px;border-radius:9px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);font-size:13px;color:#d8d8e4;forced-color-adjust:none;}' +
      '.qqq-act-bill.qqq-act-bill-on{border-color:#ff9999;background:rgba(255,153,153,.14);}' +
      '.qqq-act-bill .qqq-act-bill-amt{font-weight:800;color:#d79921;font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;}' +
      '.qqq-act-bill .qqq-act-bill-dt{font-size:11.5px;color:#9aa0b5;}' +
      '.qqq-act-bill .qqq-act-bill-get{margin-left:auto;font-weight:800;color:#b58900;font-family:Consolas,monospace,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;white-space:nowrap;}' +
      '.qqq-act-bill .qqq-act-bill-go{flex:0 0 auto;padding:6px 14px;border:none;border-radius:8px;font-size:12.5px;font-weight:800;color:#fff;background:linear-gradient(90deg,#b58900,#a07400);forced-color-adjust:none;}' +
      '.qqq-act-bill .qqq-act-bill-go:hover{filter:brightness(1.1);}' +
      '.qqq-act-bill .qqq-act-bill-go:disabled{filter:grayscale(.6);opacity:.65;}' +
      '.qqq-act-bill .qqq-act-bill-go.qqq-act-bill-arm{background:linear-gradient(90deg,#ff6b6b,#ff8787);}' +
      
      '.qqq-act-modal2{position:relative;width:420px;max-width:90vw;border-radius:14px;padding:26px 26px 22px;text-align:center;user-select:text;-webkit-user-select:text;' +
      'background:linear-gradient(165deg,#10131f,#0d0d1a);color:#e6e6e6;border:1.5px solid rgba(52,211,153,.4);' +
      'box-shadow:0 0 30px rgba(52,211,153,.2);animation:qqqActPop .25s cubic-bezier(.34,1.56,.64,1);forced-color-adjust:none;}' +
      '.qqq-act-modal2 h3{margin:0 0 8px;font-size:19px;color:#34d399;}' +
      '.qqq-act-modal2 p{margin:0 0 18px;font-size:13.5px;line-height:1.8;color:#c8c8d8;word-break:break-all;}' +
      '.qqq-act-modal2 button{padding:9px 34px;border:none;border-radius:9px;font-size:14px;font-weight:700;color:#fff;' +
      'background:linear-gradient(90deg,#059669,#0d9488);}' +
      // 卡片选中色：统一走 shell-base.css「内嵌弹窗统一块」——传统淡橙 var(--selection-bg)/--selection-text（铁律 §4.1，禁自造色）
      '';
    document.head.appendChild(st);
  }

  function closeOverlay() {
    if (_overlay) { _overlay.remove(); _overlay = null; }
    document.removeEventListener('keydown', escHandler);
    hideTip(); // ★ 悬停中关闭弹窗时元素被移除 → mouseleave 不触发 → 防 tip 残留在屏幕上
  }

  function escHandler(e) { if (e.key === 'Escape') closeOverlay(); }

  function openOverlay(innerHtml, modalClass) {
    ensureStyle();
    closeOverlay();
    _overlay = document.createElement('div');
    _overlay.className = 'qqq-act-overlay';
    // ★ 2026-08-24：弹窗不设关闭按钮，点击外部/Esc 即关闭（按钮曾因 CSS 规则丢失裸排内容前=左上角）
    _overlay.innerHTML =
      '<div class="qqq-act-modal ' + (modalClass || '') + '">' +
      innerHtml +
      '</div>';
    document.body.appendChild(_overlay);
    _overlay.addEventListener('click', function (e) { if (e.target === _overlay) closeOverlay(); });
    document.addEventListener('keydown', escHandler);
    _overlay._esc = escHandler;
    return _overlay;
  }

  // ── 二次确认弹窗 ──────────────────────────────────────────────────────────
  function openConfirm(title, desc, btnText, onOk) {
    ensureStyle();
    closeOverlay();
    _overlay = document.createElement('div');
    _overlay.className = 'qqq-act-overlay';
    _overlay.innerHTML =
      '<div class="qqq-act-modal2">' +
      '<h3>' + title + '</h3>' +
      '<p>' + desc + '</p>' +
      '<button id="qqq-act-ok">' + (btnText || t('common.ok', '好')) + '</button>' +
      '</div>';
    document.body.appendChild(_overlay);
    _overlay.addEventListener('click', function (e) { if (e.target === _overlay) closeOverlay(); });
    _overlay.querySelector('#qqq-act-ok').addEventListener('click', function () {
      closeOverlay();
      if (onOk) onOk();
    });
    document.addEventListener('keydown', escHandler);
  }

  // ── 弹窗一：清爽从2026（两阶段） ─────────────────────────────────────────
  function copyQqGroup() {
    copyText(QQ_GROUP).then(function () {
      qoast(t('act.cool.copied', 'QQ 群号 524906522 已复制，去 QQ 搜索加群'), 'success', 5000);
    });
  }

  function openCoolPopup() {
    if (!isLoggedIn()) {
      openOverlay(
        '<h2>🧊 ' + t('act.cool.name', '清爽从2026') + '</h2>' +
        '<p class="qqq-act-sub">' + t('act.cool.popSub', '总消费满 10 ge 领 10 元红包') + '</p>' +
        '<p class="qqq-act-desc">' + t('act.cool.loginDesc', '登录后查看消费进度，进度条充满即可领 10 元红包') + '</p>' +
        '<button class="qqq-act-cta" id="qqq-act-login">' + t('act.ge50.loginBtn', '登录') + '</button>'
      );
      _overlay.querySelector('#qqq-act-login').addEventListener('click', function () { closeOverlay(); openLogin(); });
      return;
    }

    var cons = (_data && _data.consumption) || {};
    var cool = (_data && _data.cool2026) || {};
    var total = parseFloat(cons.total_ge) || 0;
    var target = parseFloat(cool.target_ge) || 10;
    var reached = !!cool.reached;
    var pct = Math.max(0, Math.min(100, total / target * 100));
    var phone = (_data && _data.phone) || '';

    var html;
    if (!reached) {
      // ★ 阶段一：未满
      html =
        '<div class="qqq-act-celebrate">🧊</div>' +
        '<h2>' + t('act.cool.name', '清爽从2026') + '</h2>' +
        '<p class="qqq-act-sub">' + t('act.cool.popSub', '总消费满 10 ge 领 10 元红包') + '</p>' +
        '<div class="qqq-act-bigbar"><span class="qqq-act-bigfill qqq-act-cool-fill" style="width:' + pct + '%"></span></div>' +
        '<div class="qqq-act-bignum">' + fmt(total) + ' / ' + target + ' ge</div>' +
        '<p class="qqq-act-desc">' +
        t('act.cool.p1', '进度条充满 = 总消费达到 <b>10 ge</b>（实扣 + 白嫖都算）！<br>即便全部白嫖，只要进度条充满，现在就可以加 QQ 群 <b>524906522</b> 领 <b>10 元红包</b>。') +
        '</p>' +
        '<button class="qqq-act-cta" id="qqq-act-copy">' + t('act.cool.copyGroup', '加 QQ 群 524906522 领 10 元红包') + '</button>';
    } else {
      // ★ 阶段二：已满 → 庆祝
      html =
        '<div class="qqq-act-celebrate">🎉</div>' +
        '<h2>' + tp('act.cool.p2Title', { phone: maskPhone(phone) }, '恭喜！' + maskPhone(phone) + ' 充能已满') + '</h2>' +
        '<p class="qqq-act-csub">' + t('act.cool.p2Subtitle', '从2026开始，更轻，更快') + '</p>' +
        '<p class="qqq-act-sub">' + t('act.cool.popSub', '总消费满 10 ge 领 10 元红包') + '</p>' +
        '<div class="qqq-act-bigbar"><span class="qqq-act-bigfill qqq-act-cool-fill qqq-act-full" style="width:100%"></span></div>' +
        '<div class="qqq-act-bignum">' + fmt(total) + ' / ' + target + ' ge ✓</div>' +
        '<p class="qqq-act-desc">' +
        t('act.cool.p2', '你的总消费已达 <b>10 ge</b>（含白嫖）！<br>加 QQ 群 <b>524906522</b>，发本窗口截图，领 <b>10 元红包</b>。') +
        '</p>' +
        '<button class="qqq-act-cta" id="qqq-act-copy">' + t('act.cool.copyGroup2', '复制群号 524906522') + '</button>';
    }
    openOverlay(html);
    _overlay.querySelector('#qqq-act-copy').addEventListener('click', copyQqGroup);
  }

  // ── 弹窗二：原料与基本权利（任务清单） ──────────────────────────────────
  // 赞助双倍（终身一次）：总消费 ≥ 50 → 选一笔历史赞助，额外补一笔等额 ge
  // （支付时已按 1:1 到账一笔 = 合计总体双倍；金额与资格由服务端裁决）
  function _fmtDay(iso) {
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      var p = function (n) { return n < 10 ? '0' + n : '' + n; };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    } catch (e) { return ''; }
  }

  // 逐笔「领双倍」：第一点武装该行，第二点确认（防误触烧掉唯一机会）
  function _swapArm(btn) {
    if (!_overlay || !btn || btn.disabled) return;
    var row = btn.closest ? btn.closest('.qqq-act-bill') : null;
    if (!row) return;
    var ge = parseInt(row.getAttribute('data-ge'), 10) || 0;
    if (!btn.classList.contains('qqq-act-bill-arm')) {
      Array.prototype.forEach.call(_overlay.querySelectorAll('.qqq-act-bill'), function (r) {
        r.classList.remove('qqq-act-bill-on');
        var b = r.querySelector('.qqq-act-bill-go');
        if (b) { b.classList.remove('qqq-act-bill-arm'); b.textContent = t('act.ge50.claim', '领双倍'); }
      });
      btn.classList.add('qqq-act-bill-arm');
      btn.textContent = tp('act.ge50.claimConfirm', { ge: ge }, '确认 +' + ge + ' ge');
      row.classList.add('qqq-act-bill-on');
      var hint = _overlay.querySelector('#qqq-act-swap-hint');
      if (hint) {
        hint.textContent = tp('act.ge50.claimHint', { ge: ge }, '终身仅此一次：再点一次确认，额外 +' + ge + ' ge 立即到账');
        hint.style.color = '#ff9999';
        hint.style.fontWeight = '700';
      }
      return;
    }
    _swapClaim(row.getAttribute('data-tip'), btn, ge);
  }

  function _swapClaim(tipId, btn, ge) {
    var token = authToken();
    if (!token) { openLogin(); return; }
    if (btn) { btn.disabled = true; btn.textContent = t('act.ge50.claiming', '领取中…'); }
    _apiFetch('/qqqide/activity/swap', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tip_id: tipId })
    })
      .then(function (r) { if (!r) return null; return r.json().catch(function () { return null; }); })
      .then(function (data) {
        if (data && data.ok && data.already) {
          closeOverlay();
          qoast(t('act.ge50.already', '你已领取过双倍（终身仅一次）'), 'info', 5000);
          fetchStatus(true, { urgent: true });
          return;
        }
        if (data && data.ok) {
          closeOverlay();
          openConfirm(
            t('act.ge50.doneTitle', '领取完成'),
            tp('act.ge50.doneDesc', { ge: data.ge || ge }, '额外 +' + (data.ge || ge) + ' ge 已到账，感谢支持！'),
            t('common.ok', '好')
          );
          fetchStatus(true, { urgent: true });
          return;
        }
        qoast((data && (data.error || data.message)) || t('act.ge50.err', '领取失败，请稍后重试'), 'error', 5000);
        if (btn) { btn.disabled = false; btn.textContent = tp('act.ge50.claimConfirm', { ge: ge }, '确认 +' + ge + ' ge'); }
      })
      .catch(function () {
        qoast(t('act.ge50.err', '领取失败，请稍后重试'), 'error', 5000);
        if (btn) { btn.disabled = false; btn.textContent = tp('act.ge50.claimConfirm', { ge: ge }, '确认 +' + ge + ' ge'); }
      });
  }

  // 账单列表视图（网站同款）：选一笔 → 「领双倍」→ 再点一次「确认」→ 额外等额 ge 到账
  function openSwapList(bills) {
    var rows = bills.map(function (b) {
      var amt = parseInt(b.amount_cny, 10) || 0;
      var ge = amt; // 额外补一笔等额（赞助支付时已按 1:1 到账一笔 = 合计双倍）
      return '<div class="qqq-act-bill" data-tip="' + b.id + '" data-ge="' + ge + '">' +
        '<span class="qqq-act-bill-amt">¥' + amt + '</span>' +
        '<span class="qqq-act-bill-dt">' + _fmtDay(b.created_at) + '</span>' +
        '<span class="qqq-act-bill-get">+' + ge + ' ge</span>' +
        '<button type="button" class="qqq-act-bill-go">' + t('act.ge50.claim', '领双倍') + '</button>' +
        '</div>';
    }).join('');
    openOverlay(
      '<div class="qqq-act-celebrate">🎁</div>' +
      '<h2>' + t('act.ge50.name', '原料与基本权利') + '</h2>' +
      '<p class="qqq-act-desc">' + t('act.ge50.pick', '选一笔历史赞助，点「领双倍」→ 再点一次「确认」即到账。终身仅此一次。') + '</p>' +
      '<div class="qqq-act-bills">' + rows + '</div>' +
      '<p class="qqq-act-desc" id="qqq-act-swap-hint" style="font-size:12px;color:#9aa0b5;margin:8px 0 4px;">&nbsp;</p>',
      'qqq-act-ge50-modal'
    );
    _overlay.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.qqq-act-bill-go') : null;
      if (btn) _swapArm(btn);
    });
  }

  // 底部「领取双倍 ge」→ 网站同款最快成交路径：
  //   已领取 → qoast；未达门槛（总消费 ≥ 50）→ qoast 提示；无赞助 → 弹赞助卡片 + qoast；否则 → 账单列表
  function openClaimFlow() {
    if (!isLoggedIn()) { openLogin(); return; }
    // ★ 请求中 UX（2026-09-13 用户实测：503 长等待期点击零反馈，易被误判为 bug）
    //   点击 → 立即「正在获取赞助记录…」+ 禁用 + 脉冲；3 秒未返回转「网络较慢，仍在获取…」
    //   结果落地（或失败）后复位；等待期用户关闭弹窗 → 丢弃本次结果，不再触发后续动作
    var $btn = _overlay && _overlay.querySelector('#qqq-act-claim-swap');
    var $ov = _overlay;
    var _slowT = null;
    var restoreClaimBtn = function () {
      if (_slowT) { clearTimeout(_slowT); _slowT = null; }
      if ($btn && $btn.isConnected) {
        $btn.disabled = false;
        $btn.classList.remove('qqq-act-claim-pend');
        $btn.textContent = t('act.ge50.claimSwap', '领取双倍 ge');
      }
    };
    if ($btn) {
      $btn.disabled = true;
      $btn.classList.add('qqq-act-claim-pend');
      $btn.textContent = t('act.ge50.claimChecking', '正在获取赞助记录…');
      _slowT = setTimeout(function () {
        if ($btn && $btn.isConnected) $btn.textContent = t('act.ge50.claimSlow', '网络较慢，仍在获取…');
      }, 3000);
    }
    var decide = function () {
      restoreClaimBtn();
      if (_overlay !== $ov) return; // 等待期弹窗已关闭 → 丢弃本次结果
      if (!_data) { qoast(t('act.ge50.loading', '数据加载中，请稍等一下再点一次'), 'info'); return; }
      var sw = _data.swap || {};
      if (sw.used) { qoast(t('act.ge50.already', '你已领取过双倍（终身仅一次）'), 'info', 5000); return; }
      var thr = parseFloat(sw.threshold_ge) || 50;
      var consTotal = parseFloat((_data.consumption || {}).total_ge) || 0;
      var thrOk = (sw.consumption_ok !== undefined && sw.consumption_ok !== null)
        ? !!sw.consumption_ok
        : (consTotal + 1e-9 >= thr);
      if (!thrOk) {
        qoast(tp('act.ge50.locked', { cur: fmt(consTotal), target: fmt(thr) },
          '总消费满 ' + fmt(thr) + ' ge 后可领取双倍（当前 ' + fmt(consTotal) + ' ge）'), 'info', 5000);
        return;
      }
      var bills = sw.bills || [];
      if (!bills.length) {
        // 无赞助 → 直接弹赞助卡片（浏览器打开 geflow 直开卡）+ qoast，与网站同款
        // ★ recharge 放第一个参数：旧壳层 openExternal 走 cmd start 通道会截断 & 后半段（新壳层已修复转义）
        var spUrl = 'https://www.gh555.com/viewer/geflow?recharge=open&lang=zh';
        if (window.qqqideBridge && window.qqqideBridge.shell && window.qqqideBridge.shell.openExternal) {
          window.qqqideBridge.shell.openExternal(spUrl);
        } else {
          window.open(spUrl, '_blank');
        }
        qoast(t('act.ge50.noBills', '你当前还没有过任何赞助'), 'info', 5000);
        return;
      }
      openSwapList(bills);
    };
    var p = fetchStatus(true, { urgent: true });   // 领取判定：用户刚点的，必须取最新的
    if (p && p.then) { p.then(decide, decide); } else { decide(); }
  }

  function openGe50Popup() {
    if (!isLoggedIn()) {
      openOverlay(
        '<h2>🎁 ' + t('act.ge50.name', '原料与基本权利') + '</h2>' +
 	'<p class="qqq-act-sub">' + t('act.ge50.popSub', '实扣 + 白嫖合计达到 50 ge 即可领取') + '</p>' +
        '<p class="qqq-act-desc">' + t('act.ge50.loginDesc', '登录后查看任务进度，满 50 ge 即可领取') + '</p>' +
        '<button class="qqq-act-cta" id="qqq-act-login">' + t('act.ge50.loginBtn', '登录') + '</button>',
        'qqq-act-ge50-modal'
      );
      _overlay.querySelector('#qqq-act-login').addEventListener('click', function () { closeOverlay(); openLogin(); });
      return;
    }

    var cons = (_data && _data.consumption) || {};
    var g = (_data && _data.ge50) || {};
    var cfg = (_data && _data.config) || {};
    var sw = (_data && _data.swap) || {};
    var total = parseFloat(cons.total_ge) || 0;
    var target = parseFloat(g.target_ge) || 50;
    var pct = Math.max(0, Math.min(100, total / target * 100));
    // ★ 2026-09-12：服务器不再回传 config 块 → 缺失时回退 50（原 .env 门槛值）；现仅作赞助卡预选金额
    var reqYuan = (cfg.recharge_required_yuan != null) ? (parseFloat(cfg.recharge_required_yuan) || 0) : 50;
    // 第三行点亮 ✓ = 有过已支付赞助（swap.bills 非空）
    var rechargeOk = !!(sw.bills && sw.bills.length);
    // 底部「领取双倍 ge」：已领取 → 置灰；未达门槛（总消费 ≥ 50）→ 弱化样式（点击给提示）
    var swUsed = !!sw.used;
    var swUsedAmt = parseFloat(sw.used_amount) || 0;
    var thr = parseFloat(sw.threshold_ge) || 50;
    var thrOk = (sw.consumption_ok !== undefined && sw.consumption_ok !== null)
      ? !!sw.consumption_ok
      : (total + 1e-9 >= thr);

    var tasks =
      '<li class="qqq-act-task qqq-act-task-done"><span class="qqq-act-check">✓</span>' +
      t('act.ge50.task1', '下载并登录 qqqide') + '</li>' +

      '<li class="qqq-act-task ' + (total >= target ? 'qqq-act-task-done' : 'qqq-act-task-locked') + '">' +
      '<span class="qqq-act-check">' + (total >= target ? '✓' : '') + '</span>' +
      t('act.ge50.task2', '总消费达到 50 ge（实扣 + 白嫖合计）') + ' · ' + fmt(total) + '/' + target +
      '</li>';

    // ★ 第三行：赞助入口——整行永久可点、不限次数（每次点击直达网站赞助卡片看二维码）
    //    与第二行完全独立（消费未达 50 也能随时赞助）；已赞助过（≥1 笔）→ 点亮 ✓ 但保持可点（可继续赞助多笔，最终任选一笔领双倍）
    if (reqYuan > 0) {
      tasks +=
        '<li id="qqq-act-task-recharge" class="qqq-act-task qqq-act-task-recharge ' + (rechargeOk ? 'qqq-act-task-done' : 'qqq-act-task-locked') + '" ' +
        'title="' + t('act.ge50.task3GoTitle', '点击赞助，不限次数') + '">' +
        '<span class="qqq-act-check">' + (rechargeOk ? '✓' : '') + '</span>' +
        t('act.ge50.task3', '至少一笔赞助') +
        '<span class="qqq-act-task-go">' + t('act.ge50.task3Go', '赞助 →') + '</span>' +
        '</li>';
    }

    // 底部单按钮（二合一）：网站同款「领取双倍 ge」入口（点击后核门槛/无赞助弹赞助卡/否则开账单列表）
    var doneLabel = swUsedAmt > 0
      ? tp('act.ge50.claimSwapDone', { ge: fmt(swUsedAmt) }, '✓ 已领取双倍 +' + fmt(swUsedAmt) + ' ge')
      : '✓ ' + t('act.ge50.claimed', '已领取');
    var claims =
      '<div class="qqq-act-claims">' +
      (swUsed
        ? '<button class="qqq-act-claim" id="qqq-act-claim-swap" disabled>' + doneLabel + '</button>'
        : '<button class="qqq-act-claim' + (thrOk ? '' : ' qqq-act-claim-dim') + '" id="qqq-act-claim-swap">' +
          t('act.ge50.claimSwap', '领取双倍 ge') + '</button>') +
      '</div>';

    var html =
      '<div class="qqq-act-celebrate">🎁</div>' +
      '<h2>' + t('act.ge50.name', '原料与基本权利') + '</h2>' +
      '<p class="qqq-act-csub">' + t('act.ge50.subtitle', '你滴上下文资产现在归你，即便你不再用 qqqide，一切历史，仍在你手上') + '</p>' +
      '<p class="qqq-act-sub">' + t('act.ge50.popSub', '实扣 + 白嫖合计达到 50 ge 即可领取') + '</p>' +
      '<div class="qqq-act-bigbar"><span class="qqq-act-bigfill qqq-act-ge50-fill' + (total >= target ? ' qqq-act-full' : '') + '" style="width:' + pct + '%"></span></div>' +
      '<div class="qqq-act-bignum">' + fmt(total) + ' / ' + target + ' ge</div>' +
      '<ul class="qqq-act-tasks">' + tasks + '</ul>' +
      claims;

    openOverlay(html, 'qqq-act-ge50-modal');
    var $swap = _overlay.querySelector('#qqq-act-claim-swap');
    if ($swap && !$swap.disabled) $swap.addEventListener('click', openClaimFlow);
    // ★ 第三行整行点击 → 网站赞助卡片直达（自动弹赞助卡 + 预选 ¥{reqYuan}，广告页豁免）
    //    不限次数、不校验消费门槛（第二/三行完全独立）——任何状态点击都最快看到二维码
    // ★ recharge 必须放第一个参数：旧壳层 openExternal 走 cmd start 通道会截断 & 后半段（新壳层已修复转义）
    var $task3 = _overlay.querySelector('#qqq-act-task-recharge');
    if ($task3) {
      $task3.addEventListener('click', function () {
        var url = 'https://www.gh555.com/viewer/geflow?recharge=' + reqYuan + '&lang=zh';
        if (window.qqqideBridge && window.qqqideBridge.shell && window.qqqideBridge.shell.openExternal) {
          window.qqqideBridge.shell.openExternal(url);
        } else {
          window.open(url, '_blank');
        }
      });
    }
  }

  // ── 美丽滴眼睛文案：联网抓服务器最新（doc 系统 page qqqide-video），离线/失败兜底 zh.json ──
  var _eyeDoc = null;        // 解析后的服务器文案 HTML（<p class="qqq-act-desc">…×N）
  var _eyeDocFetched = false;

  // 服务器段落内两个已知站内链接 → 客户端外链映射；其余标签剥成纯文本（安全兜底）
  function mapEyeLinks(p) {
    var s = String(p);
    s = s.replace(/<a href="#eye"[^>]*>([\s\S]*?)<\/a>/g, function (m, txt) { return '\u0001R' + txt + '\u0001'; });
    s = s.replace(/<a href="javascript:[^"]*"[^>]*>([\s\S]*?)<\/a>/g, function (m, txt) { return '\u0001S' + txt + '\u0001'; });
    s = s.replace(/<[^>]+>/g, '');
    s = s.replace(/\u0001R([\s\S]*?)\u0001/g, '<a class="qqq-act-eye-link" data-eye-link="records">$1</a>');
    s = s.replace(/\u0001S([\s\S]*?)\u0001/g, '<a class="qqq-act-eye-link" data-eye-link="spark">$1</a>');
    return s;
  }

  // 从 doc 系统 HTML 提取「美丽滴眼睛」卡片正文（badge 标题匹配，body 内每 <p> 一段）
  function parseEyeCard(html) {
    try {
      var cards = String(html).split('<div class="qqq-activity-card"');
      for (var i = 1; i < cards.length; i++) {
        var card = cards[i];
        var bm = card.match(/qqq-activity-badge[^>]*>([^<]*)</);
        if (!bm) continue;
        if (bm[1].trim() !== '美丽滴眼睛') continue; // 服务器内容恒为中文源
        var bodyM = card.match(/qqq-activity-body">([\s\S]*?)<\/div>\s*<\/div>/);
        if (!bodyM) return null;
        var ps = [];
        var pre = /<p>([\s\S]*?)<\/p>/g;
        var m;
        while ((m = pre.exec(bodyM[1])) !== null) ps.push(mapEyeLinks(m[1]));
        if (!ps.length) return null;
        var out = [];
        for (var j = 0; j < ps.length; j++) out.push('<p class="qqq-act-desc">' + ps[j] + '</p>');
        return out.join('');
      }
    } catch (e) { }
    return null;
  }

  // 拉取服务器最新眼睛文案（_apiFetch 双线路 failover），成功且弹窗正开 → 立即重渲染
  function fetchEyeDocText() {
    if (_eyeDocFetched) return;
    _eyeDocFetched = true;
    _apiFetch('/docs/page?product=qqqide&slug=qqqide-video&format=html')
      .then(function (r) { return r ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.ok || !data.page || !data.page.content) return;
        var parsed = parseEyeCard(data.page.content);
        if (!parsed) return;
        _eyeDoc = parsed;
        if (_overlay && _overlay.querySelector('.qqq-act-eye-modal')) openEyePopup();
      })
      .catch(function () { });
  }

  // ── 弹窗四：美丽滴眼睛（真实用户福利 · 现金发放记录） ──────────────────
  function openEyePopup() {
    // 尚未拉到服务器文案 → 每次打开重试（成功一次后永久生效）；弹窗开着时拉取成功会自动重渲染
    if (!_eyeDoc) { _eyeDocFetched = false; fetchEyeDocText(); }
    if (!isLoggedIn()) {
      openOverlay(
        '<div class="qqq-act-celebrate"><svg class="qqq-act-eye-svg" width="110" height="56" viewBox="0 0 110 56" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="qqqEyeLid" x1="0" y1="0" x2="110" y2="0"><stop offset="0" stop-color="#f6b8c8"/><stop offset="1" stop-color="#e88ca4"/></linearGradient><radialGradient id="qqqEyeIris" cx="50%" cy="42%" r="58%"><stop offset="0" stop-color="#fadce4"/><stop offset="1" stop-color="#ee9fb5"/></radialGradient></defs><path d="M9 30 Q55 10 101 30 Q55 50 9 30 Z" fill="#fbe7ec" stroke="url(#qqqEyeLid)" stroke-width="2.8" stroke-linejoin="round"/><circle cx="55" cy="29" r="12" fill="url(#qqqEyeIris)"/><circle cx="55" cy="29" r="12" fill="none" stroke="#f0a7bc" stroke-width="1.4"/><circle cx="55" cy="29" r="4.6" fill="#b75c79"/><circle cx="59" cy="25" r="3.4" fill="#fff" opacity=".95"/><circle cx="52" cy="31" r="1.4" fill="#fff" opacity=".6"/></svg></div>' +
        '<h2>' + t('act.eye.name', '美丽滴眼睛') + '</h2>' +
        '<p class="qqq-act-desc">' + t('act.eye.loginDesc', '登录后查看已入金额') + '</p>' +
        '<button class="qqq-act-cta" id="qqq-act-login">' + t('act.ge50.loginBtn', '登录') + '</button>',
        'qqq-act-eye-modal'
      );
      _overlay.querySelector('#qqq-act-login').addEventListener('click', function () { closeOverlay(); openLogin(); });
      return;
    }
    var eyePaid = (_data && _data.eye_paid_yuan !== undefined && _data.eye_paid_yuan !== null) ? parseFloat(_data.eye_paid_yuan) : 0;
    if (isNaN(eyePaid)) eyePaid = 0;
    var eyeListHtml = '';
    if (_data && _data.eye_paid_list && _data.eye_paid_list.length) {
      var pad2 = function (n) { return n < 10 ? '0' + n : '' + n; };
      var rows2 = _data.eye_paid_list.map(function (it) {
        var d = new Date(it.created_at);
        var ds = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
        // 备注为内部数据，任何地方不显示（成交明细行 = +金额 · 日期 · 星火徽章）
        var spark = (it.spark_enabled && it.spark_paid_yuan > 0)
          ? '<span class="qqq-act-eye-spark">' + tp('act.eye.sparkPaid', { v: fmt(it.spark_paid_yuan) }, '✨星火已入 ¥' + fmt(it.spark_paid_yuan)) + '</span>' : '';
        return '<div class="qqq-act-eye-row"><span class="qqq-act-eye-amt">+¥' + fmt(it.amount_yuan) + '</span><span class="qqq-act-eye-info">' + ds + spark + '</span></div>';
      }).join('');
      eyeListHtml = '<div class="qqq-act-eye-list">' + rows2 + '</div>';
    }
    openOverlay(
      '<div class="qqq-act-celebrate"><svg class="qqq-act-eye-svg" width="110" height="56" viewBox="0 0 110 56" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="qqqEyeLid" x1="0" y1="0" x2="110" y2="0"><stop offset="0" stop-color="#f6b8c8"/><stop offset="1" stop-color="#e88ca4"/></linearGradient><radialGradient id="qqqEyeIris" cx="50%" cy="42%" r="58%"><stop offset="0" stop-color="#fadce4"/><stop offset="1" stop-color="#ee9fb5"/></radialGradient></defs><path d="M9 30 Q55 10 101 30 Q55 50 9 30 Z" fill="#fbe7ec" stroke="url(#qqqEyeLid)" stroke-width="2.8" stroke-linejoin="round"/><circle cx="55" cy="29" r="12" fill="url(#qqqEyeIris)"/><circle cx="55" cy="29" r="12" fill="none" stroke="#f0a7bc" stroke-width="1.4"/><circle cx="55" cy="29" r="4.6" fill="#b75c79"/><circle cx="59" cy="25" r="3.4" fill="#fff" opacity=".95"/><circle cx="52" cy="31" r="1.4" fill="#fff" opacity=".6"/></svg></div>' +
      '<h2>' + t('act.eye.name', '美丽滴眼睛') + '</h2>' +
      '<p class="qqq-act-csub">' + t('act.eye.sub', 'qqqide 真实用户福利') + '</p>' +
      (_eyeDoc || (
      '<p class="qqq-act-desc">' + t('act.eye.intro', '征集 qqqide 能感动你滴小点，不管质量，不管播放量，放到你滴 b站空间，一个视频 80人民币起（不低于80人民币，但不涉及到实际功能（实机操作）滴视频价格可能减半），现金立入。') +
      ' <a class="qqq-act-eye-link" data-eye-link="records">' + t('act.eye.linkRecords', '查看成交记录') + '</a></p>' +
      '<p class="qqq-act-desc">' + t('act.eye.tail', '当视频播放量逐渐增大，自动接入') +
      '<a class="qqq-act-eye-link" data-eye-link="spark">' + t('act.eye.linkSpark', '星火计划') + '</a>' + t('act.eye.tailEnd', '。') + '</p>'
      )) +
      '<div class="qqq-act-eye-paid">' + tp('act.eye.paid', { v: fmt(eyePaid) }, '已入：' + fmt(eyePaid)) + '</div>' + eyeListHtml,
      'qqq-act-eye-modal'
    );
    // ★ 两外链：查看成交记录 → 网站 #eye；星火计划 → 网站 #video&spark=1（自动触发星火卡片光效）
    var $eyeLinks = _overlay.querySelectorAll('.qqq-act-eye-link');
    Array.prototype.forEach.call($eyeLinks, function (el) {
      el.addEventListener('click', function () {
        var isRecords = el.getAttribute('data-eye-link') === 'records';
        // ★ 参数顺序：spark=1 前置（旧壳层 openExternal 走 cmd start 通道会截断 & 后半段；新壳层已修复转义）
        var url = 'https://www.gh555.com/gaea/d/qqqide' + (isRecords ? '?lang=zh#eye' : '?spark=1&lang=zh#video');
        if (window.qqqideBridge && window.qqqideBridge.shell && window.qqqideBridge.shell.openExternal) {
          window.qqqideBridge.shell.openExternal(url);
        } else {
          window.open(url, '_blank');
        }
      });
    });
  }

  // ── ③ 2026, 我, vibe coding（循环免费窗口豆腐块） ──────────────────────
  // 免费时段: 周日全天 + 每日 01:00-03:00 / 13:00-15:00 (UTC)
  function isFreeWindow(utcMs) {
    var d = new Date(utcMs);
    var day = d.getUTCDay();
    if (day === 0) return true;
    var h = d.getUTCHours();
    return (h >= 1 && h < 3) || (h >= 13 && h < 15);
  }
  // 免费时段判定唯一真理源出口（AI 面板 iframe 白嫖楼层计数直调；改公式只有这里一处）
  try { window.__qqqIsFreeWindow = isFreeWindow; } catch (e) { }

  function nextFreeBoundary(utcMs) {
    var d = new Date(utcMs);
    var day = d.getUTCDay();
    var h = d.getUTCHours();
    if (isFreeWindow(utcMs)) {
      if (day === 0) { d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 1); return d.getTime(); }
      if (h >= 1 && h < 3) { d.setUTCHours(3, 0, 0, 0); return d.getTime(); }
      d.setUTCHours(15, 0, 0, 0); return d.getTime();
    }
    if (h < 1) { d.setUTCHours(1, 0, 0, 0); return d.getTime(); }
    if (h < 13) { d.setUTCHours(13, 0, 0, 0); return d.getTime(); }
    d.setUTCHours(1, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 1); return d.getTime();
  }

  // 免费时段本地化：把 UTC 小时换算成用户系统时区（按当前偏移，跨日取模），如 +8 时区 → 09:00-11:00/21:00-23:00
  function localFreeSpan() {
    var offMin = -new Date().getTimezoneOffset(); // 本地领先 UTC 的分钟数（东八区 = +480）
    function loc(h) {
      var m = (h * 60 + offMin) % 1440;
      if (m < 0) m += 1440;
      return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    }
    return loc(1) + '-' + loc(3) + '/' + loc(13) + '-' + loc(15);
  }

  // 用户系统时区名（Intl 权威，失败兜底 UTC）
  function localTzName() {
    try {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz) return tz;
    } catch (e) { }
    return 'UTC';
  }

  function fmtHMS(ms) {
    if (ms <= 0) return '00:00:00';
    var s = Math.ceil(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    s = s % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function vibeUtcNow() {
    try {
      if (window._sseTimeAnchor && window._sseTimeAnchor.perfNow && window._sseTimeAnchor.utcMs) {
        return window._sseTimeAnchor.utcMs + (performance.now() - window._sseTimeAnchor.perfNow);
      }
    } catch (e) { }
    return Date.now();
  }

  function vibeState(utcMs) {
    return { free: isFreeWindow(utcMs), remaining: nextFreeBoundary(utcMs) - utcMs };
  }

  var _vibeFree = null;
  var _vibeLastFetch = 0;

  // force=true 忽略 60s 冷却（弹窗打开时强制拉最新，含前8次窗口历史）
  function fetchVibeBudget(force) {
    var token = authToken();
    if (!token) return Promise.resolve(null);
    var now = Date.now();
    if (!force && now - _vibeLastFetch < 60000) return Promise.resolve(null);
    _vibeLastFetch = now;
    return fetch('https://direct-cn.gh555.com/api/qqq/free-budget', {
      headers: { 'Authorization': 'Bearer ' + token },
      cache: 'no-cache'
    })
      .then(function (r) { if (!r.ok) return null; return r.json(); })
      .then(function (data) { if (data && data.ok) _vibeFree = data; return data; })
      .catch(function () { return null; });
  }

  function vibeBudget() {
    // 服务端 remaining_ge/budget_ge 是字符串（FormatGe），必须 parseFloat
    var d = _vibeFree;
    var rem = NaN, bud = 0, bonus = 0;
    if (d) {
      if (d.remaining_ge !== undefined && d.remaining_ge !== null && d.remaining_ge !== '') rem = parseFloat(d.remaining_ge);
      if (d.budget_ge !== undefined && d.budget_ge !== null && d.budget_ge !== '') bud = parseFloat(d.budget_ge);
      if (typeof d.season_bonus === 'number') bonus = d.season_bonus; else if (d.season_bonus) bonus = parseFloat(d.season_bonus);
    }
    return { rem: rem, bud: bud, valid: isFinite(rem) && rem >= 0, bonus: bonus };
  }

  // 当前赛季号（与官网「赛季N」、Solar House「第 N 季」同口径 = 服务端累计序号 + 1）
  //   ① 免费预算响应 season_idx（与 bonus 同一次拉取，恒最新）→ ② LV 快照 season_short 尾号（服务端下发的累计序号）
  //   两源皆服务端真值；都拿不到返回 0 → 标签退化为不带数字（禁本地推算、禁出错数字）
  function vibeSeasonNo() {
    var d = _vibeFree;
    if (d && typeof d.season_idx === 'number' && d.season_idx >= 0) return d.season_idx + 1;
    try {
      var lv = window.qqqLogin && window.qqqLogin.getLvData ? window.qqqLogin.getLvData() : null;
      var m = lv && lv.season_short ? /W(\d+)\s*$/.exec(String(lv.season_short)) : null;
      if (m) return parseInt(m[1], 10) + 1;
    } catch (e) { }
    return 0;
  }

  // 加成标签（赛季号现算，禁写死）
  function vibeBonusLabel(bonus) {
    var sn = vibeSeasonNo();
    return tp('act.vibe.popBonus', { n: sn > 0 ? sn : '', v: fmt(bonus) },
      '赛季' + (sn > 0 ? sn : '') + '加成 +' + fmt(bonus) + ' ge');
  }

  function renderVibe() {
    if (!$vibe || !$vibeNum) return;
    var st = vibeState(vibeUtcNow());
    var b = vibeBudget();

    // ★ 免费窗口内：豆腐块名称「2026, 我, vibe coding」替换为「剩余/预算」数字（如 1.3 / 4.1，1 位小数）
    //   非免费 / 未登录 / 余额未拉到 → 显示回活动名
    if (!$vibeName) $vibeName = $vibe.querySelector('.qqq-act-name');
    if ($vibeName) {
      var _vn = (st.free && b.valid)
        ? fmt1(b.rem) + ' / ' + fmt1(b.bud)
        : t('act.vibe.name', '2026, 我, vibe coding');
      if ($vibeName.textContent !== _vn) $vibeName.textContent = _vn; // ★ 值同零写（2026-10-02 审计）
    }

    // ★ 统一：免费中「剩」+ 倒计时，非免费「距下次」+ 倒计时（不再需要点开弹窗才看到剩余时间）
    //   进度条 = 免费中余额剩余比例（余额未拉到则满格）/ 非免费 0%
    var prefix = st.free ? t('act.vibe.shortFree', '剩') : t('act.vibe.shortNext', '距下次');
    // 前缀插在等宽数字之前（widget 直接子节点）→ 继承 body 默认 UI 字体，与赞助商文字 100% 同外观；数字保持等宽
    if (!$vibePrefix) {
      $vibePrefix = document.createElement('span');
      $vibePrefix.className = 'qqq-act-txt';
      $vibe.insertBefore($vibePrefix, $vibeNum);
    }
    var _vp = prefix + ' ';
    if ($vibePrefix.textContent !== _vp) $vibePrefix.textContent = _vp;
    var _vt = fmtHMS(st.remaining);
    if ($vibeNum.textContent !== _vt) $vibeNum.textContent = _vt; // ★ 值同零写（2026-10-02 审计）
    if ($vibeFill) {
      if (st.free && b.valid) {
        $vibeFill.style.width = Math.max(0, Math.min(100, b.bud > 0 ? b.rem / b.bud * 100 : 100)) + '%';
      } else if (st.free) {
        $vibeFill.style.width = '100%';
      } else {
        $vibeFill.style.width = '0%';
      }
    }

    // 弹窗内倒计时实时刷新（若打开）
    // ★ 免费中 → 不显示「距离下次免费」（与「免费将结束」自相矛盾），改为状态提示
    var $end = document.getElementById('qqq-vibe-end');
    var $next = document.getElementById('qqq-vibe-next');
    if ($end) $end.textContent = st.free
      ? tp('act.vibe.popFreeNow', { time: fmtHMS(st.remaining) }, '🟢 免费中 · 免费将结束 ' + fmtHMS(st.remaining))
      : t('act.vibe.popNotInWindow', '当前不在免费时段');
    if ($next) $next.textContent = st.free
      ? t('act.vibe.popInWindow', '🟢 正在免费时段 · 随机免费余额已开启')
      : tp('act.vibe.popNext', { time: fmtHMS(st.remaining) }, '⏳ 距离下次免费 ' + fmtHMS(st.remaining));
  }

  // 弹窗入口：先强制拉最新数据（含前8次窗口历史）再渲染，失败用已有缓存兜底
  function openVibePopup() {
    fetchVibeBudget(true).then(function () {
      renderVibePopup();
    }).catch(function () {
      renderVibePopup();
    });
  }

  // 免费窗口 ID（free_YYYY-MM-DDTHH，UTC）→ 本地起止时间标签（hover 提示第一行）
  //   v944 定案：全天 24h（周日 T00）→ 波浪号 + 两端完整「YYYY-MM-DD HH:MM ~ YYYY-MM-DD HH:MM」
  //             每日 2h（T01/T13）→ 无波浪号旧式「YYYY-MM-DD HH:MM-HH:MM」（跨本地日 → 尾部补全日期防误读）
  //   解析失败/旧服务端无该字段 → 返回 ''（调用方回退仅显示已用额度）
  function vibeWinLabel(winId) {
    var m = /^free_(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(String(winId || ''));
    if (!m) return '';
    var startMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], 0, 0);
    var durH = (+m[4] === 0) ? 24 : 2; // T00 = 周日 24h 窗口；T01/T13 = 每日 2h 窗口
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    function hm(x) { return p2(x.getHours()) + ':' + p2(x.getMinutes()); }
    function dt(x) { return x.getFullYear() + '-' + p2(x.getMonth() + 1) + '-' + p2(x.getDate()) + ' ' + hm(x); }
    var s = new Date(startMs), e = new Date(startMs + durH * 3600000);
    if (durH === 24) return dt(s) + ' ~ ' + dt(e); // 全天：波浪号 + 两端完整日期时间
    var sameDay = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth() && s.getDate() === e.getDate();
    return sameDay ? dt(s) + '-' + hm(e) : dt(s) + '-' + dt(e);
  }

  // 「前8次免费窗口」区域 v4：单行圆角矩形充能框 + 标题行总统计（已用合计 / 额度合计，如 31.8 / 61.3）
  //   每框 54×28：内部仅数字 = 该窗口摇出额度；背景填充百分比 = 充能（剩余比例，满=没用过）
  //   hover → 瞬间弹出自定义框：第一行 = 该窗口的本地日期时段（哪一天/哪个时段），第二行 = 实际已用额度
  //   ★ 已用 0 → 第二行整行不显示，只留时间行（v6 用户定案）；无窗口 ID 且已用 0 → 保留已用行兜底（防空白框）
  //   （data-win = 窗口 ID，data-used = 已用额度，供事件绑定）
  function vibeHistoryHtml() {
    var d = _vibeFree;
    if (!d || !Array.isArray(d.history) || !d.history.length) return '';
    var sumBud = 0, sumCon = 0, items = [];
    d.history.forEach(function (h) {
      var bud = parseFloat(h.budget_ge);
      var con = parseFloat(h.consumed_ge);
      var rem = parseFloat(h.remaining_ge);
      if (!isFinite(bud) || bud <= 0) return;
      if (!isFinite(rem) || rem < 0) rem = 0;
      if (!isFinite(con) || con < 0) con = 0;
      sumBud += bud; sumCon += con;
      var pct = Math.max(0, Math.min(100, rem / bud * 100));
      // ★ v7: 参照 ctx-btn 双层 background——item 内联 CSS 变量 --pct，上层硬切点遮罩 + 下层全宽固定渐变，颜色恒定不随填充长度压缩
      items.push('<div class="qqq-vibe-hist-item" style="--pct:' + pct + '%" data-used="' + fmt1(con) + '"' +
        ' data-win="' + String(h.window_id || '').replace(/[^0-9A-Za-z_-]/g, '') + '">' +
        '<span class="qqq-vibe-hist-num">' + fmt1(bud) + '</span></div>');
    });
    if (!items.length) return '';
    var title = tp('act.vibe.histTitle', { used: fmt1(sumCon), budget: fmt1(sumBud) },
      '前 8 次免费窗口：' + fmt1(sumCon) + ' / ' + fmt1(sumBud));
    return '<div class="qqq-vibe-hist"><div class="qqq-vibe-hist-title">' + title + '</div>' +
      '<div class="qqq-vibe-hist-row">' + items.join('') + '</div></div>';
  }

  function renderVibePopup() {
    var st = vibeState(vibeUtcNow());
    var b = vibeBudget();

    var budgetHtml;
    if (!isLoggedIn()) {
      budgetHtml = '<p class="qqq-act-desc" style="margin-bottom:6px;">' + t('act.vibe.popLogin', '登录后查看随机捞到滴免费余额') + '</p>';
    } else if (b.valid) {
      var pct = Math.max(0, Math.min(100, b.bud > 0 ? b.rem / b.bud * 100 : 100));
      budgetHtml =
        '<div class="qqq-act-bigbar"><span class="qqq-act-bigfill qqq-act-vibe-fill" style="width:' + pct + '%"></span></div>' +
        '<div class="qqq-act-bignum">💎 ' + fmt(b.rem) + ' / ' + fmt(b.bud) + ' ge' +
        (b.bonus > 0 ? ' <span style="font-size:14px;font-weight:700;color:#e0b400;">' + vibeBonusLabel(b.bonus) + '</span>' : '') +
        '</div>';
    } else if (st.free) {
      // 免费中但余额尚未拉到（请求中/失败）→ 加载态，不误报未登录
      budgetHtml = '<p class="qqq-act-desc" style="margin-bottom:6px;">' + t('act.vibe.popLoading', '随机免费余额加载中…') + '</p>';
    } else {
      // 非免费时段：无活动余额可展示
      budgetHtml = '<p class="qqq-act-csub">' + t('act.vibe.popNoBudget', '随机免费额度在免费时间窗发放') + '</p>';
    }

    var html =
      '<div class="qqq-act-celebrate">💎</div>' +
      '<h2>' + t('act.vibe.name', '2026, 我, vibe coding') + '</h2>' +
      budgetHtml +
      vibeHistoryHtml() +
      '<p class="qqq-act-desc">' +
      '<span id="qqq-vibe-end">' + (st.free
        ? tp('act.vibe.popFreeNow', { time: fmtHMS(st.remaining) }, '🟢 免费中 · 免费将结束 ' + fmtHMS(st.remaining))
        : t('act.vibe.popNotInWindow', '当前不在免费时段')) +
      '</span><br>' +
      '<span id="qqq-vibe-next">' + (st.free
        ? t('act.vibe.popInWindow', '🟢 正在免费时段 · 随机免费余额已开启')
        : tp('act.vibe.popNext', { time: fmtHMS(st.remaining) }, '⏳ 距离下次免费 ' + fmtHMS(st.remaining))) + '</span><br>' +
      '<span id="qqq-vibe-window" class="qqq-act-tzswap">' + t('act.vibe.popWindow', '📅 免费时段：(UTC) 周日全天+每日01:00-03:00/13:00-15:00') + '</span>' +
      '</p>';

    openOverlay(html);

    // ★ 历史充能框 hover —— 第一行 = 该免费窗口的本地起止时间（全天=波浪号式 / 2h=无波浪号旧式）
    //   第二行 = 该窗口实际已用额度（v944: 正文常规字重，仅「已用 xx」的 xx 数字加粗）
    //   ★ 已用 0 → 该行整行不渲染，只显示时间行；窗口 ID 缺失/解析失败 → 回退仅显示已用额度
    Array.prototype.forEach.call(_overlay.querySelectorAll('.qqq-vibe-hist-item'), function (el) {
      var used = el.getAttribute('data-used') || '';
      var lbl = vibeWinLabel(el.getAttribute('data-win'));
      // 富文本：仅数字加粗——翻译模板里 {v} 唯一，转义后替换为 <b>xx</b>（兜底：译文缺 {v} 时末尾补数字）
      var usedHtml = escHtml(t('act.vibe.histUsed', '已用 {v}'));
      usedHtml = usedHtml.indexOf('{v}') >= 0
        ? usedHtml.replace('{v}', '<b>' + escHtml(used) + '</b>')
        : usedHtml + ' <b>' + escHtml(used) + '</b>';
      // ★ 已用 0 → 整行不显示（仅时间行）；无时间行可显示时保留已用行兜底（防空框）
      var usedZero = parseFloat(used) === 0;
      var hideUsedLine = usedZero && !!lbl;
      var tip = hideUsedLine ? lbl : (lbl ? lbl + '\n' : '') + tp('act.vibe.histUsed', { v: used }, '已用 ' + used);
      var tipHtml = hideUsedLine ? escHtml(lbl) : (lbl ? escHtml(lbl) + '\n' : '') + usedHtml;
      el.addEventListener('mouseenter', function (e) { showTip(e, tip, tipHtml); });
      el.addEventListener('mousemove', function (e) { showTip(e, tip, tipHtml); });
      el.addEventListener('mouseleave', hideTip);
    });

    // ★ 免费时段行：先显示 (UTC) 版 2 秒 → 渐隐 → 切换用户系统时区版（时间区间同步换算）→ 渐显固定
    var $win = document.getElementById('qqq-vibe-window');
    if ($win) {
      var tz = localTzName();
      var localText = tp('act.vibe.popWindowLocal', { tz: tz, span: localFreeSpan() },
        '📅 (' + tz + ') 周日全天+每日' + localFreeSpan());
      setTimeout(function () {
        $win.classList.add('qqq-act-faded');
        setTimeout(function () {
          $win.textContent = localText;
          $win.classList.remove('qqq-act-faded');
        }, 650);
      }, 2000);
    }
  }

  // ★ 木鱼报喜 — 统一音频机器（主进程 AudioEngine），音量跟主路拉杆（yz: → webapp/assets/yz/；文件必须 ASCII 名——miniaudio C 层解不了中文路径 2026-09-03 实锤）
  function _vibeMuyu() {
    try {
      var mv = 1.0;
      try { if (window.qqqAudio) { mv = window.qqqAudio.getMainVolume(); } } catch (_) { }
      if (window.qqqideBridge && window.qqqideBridge.audio && window.qqqideBridge.audio.play) {
        window.qqqideBridge.audio.play('yz:muyu.mp3', { volume: mv }).catch(function () { });
      }
    } catch (_) { }
  }

  // ── 事件绑定 ──────────────────────────────────────────────────────────────
  $cool.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); hideTip(); openCoolPopup(); });

  $ge50.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); hideTip(); openGe50Popup(); });

  // 美丽滴眼睛
  if ($eye) {
    $eye.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); hideTip(); openEyePopup(); });
  }

  if ($vibe) {
    $vibe.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); hideTip(); openVibePopup(); });
    // ★ 2026-10-02 请求治理：动态节奏——免费窗口内 60s（剩余预算展示需要）/ 非免费 300s
    //   （非免费时段倒计时由客户端本地推算，无需高频拉服务器；计费事件与登录变化仍即时补拉）
    (function _vibeTick() {
      if (!document.hidden) fetchVibeBudget(); // ★ 2026-10-02: 隐藏窗跳过（回前台 visibilitychange 补拉）
      setTimeout(_vibeTick, vibeState(vibeUtcNow()).free ? 60000 : 300000);
    })();
    // ★ 2026-09-03: 每次进入免费时段（白嫖时间滴起点）→ 木鱼报喜。
    //   仅实时跨边沿进入才响——启动时已在免费段内不响（那不是「进入」）；与 renderVibe 合并同一 1s 滴答
    var _vibeWasFree = isFreeWindow(vibeUtcNow());
    var _vibeDirty = false;
    setInterval(function () {
      var _vibeNowFree = isFreeWindow(vibeUtcNow());
      if (_vibeNowFree && !_vibeWasFree) _vibeMuyu(); // 木鱼边缘检测照常（跨边沿报喜不因隐藏丢）
      _vibeWasFree = _vibeNowFree;
      // ★ 2026-10-02 性能审计：隐藏窗零 DOM 写（省每秒布局链）——回前台补渲染
      if (document.hidden) { _vibeDirty = true; return; }
      renderVibe();
    }, 1000);
    renderVibe();
    // ★ 2026-10-02 请求治理：隐藏期间被跳过的轮询/渲染，回前台一次补齐
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (_vibeDirty) { _vibeDirty = false; renderVibe(); }
      fetchStatus(false);
      fetchVibeBudget();
    });
  }

  // 登录状态变化 → 立即刷新
  try {
    if (window.qqqLogin && window.qqqLogin.onStateChange) {
      // ★ 2026-12-14：广播回调降为**非 force**（原来 force 绕过节流 → N 窗口 × 每次广播各打一次）
      window.qqqLogin.onStateChange(function () { fetchStatus(false); setTimeout(function () { fetchVibeBudget(); }, 200); });
    }
  } catch (e) { }

  // 建楼计费事件 → 立即刷新（消费实时变化；≥60s 节流防高频计费连打——服务端洪峰二次治理）
  var _tickLastTs = 0;
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'qqq-lv-tick') {
      var _now = Date.now();
      if (_now - _tickLastTs < 60000) return;
      _tickLastTs = _now;
      fetchStatus(true); fetchVibeBudget();
    }
  });

  // 定时轮询
  fetchStatus(true);
  setInterval(function () { fetchStatus(false); }, POLL_MS);

  // 眼睛文案：后台预热拉取服务器最新（失败静默，弹窗打开时自动重试）
  fetchEyeDocText();
}
