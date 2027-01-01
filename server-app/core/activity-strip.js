// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// activity-strip.js — 状态区活动条（服务器真理渲染器）
//
// 一句话：**这一整块 UI 属于服务器，客户端只是画笔。**
//   · 槽位（豆腐块）、卡片（点开的窗）、文案、数值、颜色、宽度、顺序、显隐
//     —— 全部来自 GET /api/qqqide/activity 的 ui 字段；
//   · 多步交互（选账单 / 领取 / 确认）—— 由 POST /api/qqqide/activity/act
//     回吐新卡片，客户端只负责替换渲染；
//   · 本文件不含任何活动名、活动文案、活动规则、活动颜色表。
//     新增 / 下架 / 改档 / 加活动 = 只改服务端，客户端零升级。
//   · 无本地兜底：没登录 / 拉不到 / 服务端没给槽位 → 区域宽度归零、什么都不画。
//
// 契约见 gaea/internal/http/handlers_qqqide_activity_ui.go（唯一真理源）。
//
// 性能：
//   · 一次 GET 覆盖整条 + 全部卡片（每张卡片随槽位一起下发，点开零请求）；
//   · 倒计时在本地每秒 tick，只改文本节点（零布局重建）；
//   · 服务端给 next = 状态切换时刻（免费窗口起止），到点才重拉；
//     轮询间隔 = 服务端 ttl（默认 120s），隐藏窗口零请求，广播刷新 20s 闸门；
//   · 内容签名不变 → 零 DOM 写。
//
// 能力协商：请求带 caps=act1,ad1（按真实能力拼，不是版本号）——服务端只给有 ad1 的客户端发
// 投放面槽位；广告窗由壳层独立创建（主进程验签/校验/播放），本文件只发 start / 收事件 / 发 claim。
// ============================================================================

function bootActivityStrip(boot) {
  'use strict';
  var $strip = document.getElementById('qqq-act-strip');
  if (!$strip) return;

  var API_BASES = ['https://www.gh555.com/api', 'https://direct-cn.gh555.com/api'];
  var MIN_GAP_MS = 20000;   // 任何自动刷新最密 20s（多窗口广播风暴闸门）
  var POLL_MS = 120000;     // 服务端没给 ttl 时的默认轮询

  var _ui = null;           // {at, ttl, slots:[...]}
  var _skew = 0;            // 服务器时钟 − 本地时钟（ms）
  var _nextAt = 0;          // 最近一个需要重拉的时刻（ms）
  var _pollTimer = 0;
  var _lastFetch = 0;
  var _inflight = null;
  var _sig = '';            // 槽位内容签名（不变 → 零 DOM 写）
  var _overlay = null;      // 卡片单例
  var _modal = null;
  var _acts = [];           // 当前卡片动作表（data-act 下标）
  var _tipEl = null;
  var _fw = null;           // {in:bool, at:ms} 免费时段状态（服务器下发，本地只推边界）
  var _fwPrev = null;       // 上一帧状态（跨边沿进窗口 = 木鱼报喜）

  // ── 基础 ────────────────────────────────────────────────────────────────
  function lang() {
    try { if (window.i18n && window.i18n.getLang) return String(window.i18n.getLang() || 'zh'); } catch (e) { }
    return 'zh';
  }
  // 双语选择：全匹配 → 主语言 → zh → en → 第一个值
  function pick(o, fb) {
    if (o === null || o === undefined) return fb || '';
    if (typeof o === 'string') return o;
    var l = lang(), base = l.split('-')[0];
    var v = o[l] || o[base] || o.zh || o.en;
    if (v === undefined || v === null) {
      for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) { v = o[k]; break; } }
    }
    return (v === undefined || v === null) ? (fb || '') : String(v);
  }
  function token() {
    try { return (window.qqqLogin && window.qqqLogin.getAuthToken && window.qqqLogin.getAuthToken()) || ''; } catch (e) { return ''; }
  }
  function toast(msg, type) {
    if (!msg) return;
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) {
        window.qqqideQoast.show(msg, { type: type || 'info', duration: 4000 });
      }
    } catch (e) { }
  }
  function openExternal(url) {
    if (!url) return;
    try {
      if (window.qqqideBridge && window.qqqideBridge.shell && window.qqqideBridge.shell.openExternal) {
        window.qqqideBridge.shell.openExternal(url);
        return;
      }
    } catch (e) { }
    try { window.open(url, '_blank'); } catch (e2) { }
  }
  function copyText(text, msg) {
    function done() { if (msg) toast(msg, 'success'); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text)).then(done, function () { legacyCopy(text); done(); });
        return;
      }
    } catch (e) { }
    legacyCopy(text); done();
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text);
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
    } catch (e) { }
  }
  function hasIcon(name) {
    try { return !!(name && window.qqqIcons && window.qqqIcons.has && window.qqqIcons.has(name)); } catch (e) { return false; }
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtLeft(toSec, kind) {
    var ms = toSec * 1000 - (Date.now() + _skew);
    if (!isFinite(ms) || ms < 0) ms = 0;
    var s = Math.ceil(ms / 1000);
    var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    if (kind === 'dhm') {
      return (d > 0 ? d + 'd ' : '') + h + 'h ' + pad2(m) + 'm';
    }
    if (d > 0) return d + 'd ' + pad2(h) + ':' + pad2(m) + ':' + pad2(ss);
    return pad2(h) + ':' + pad2(m) + ':' + pad2(ss);
  }

  // 能力串：有投放面桥（preload 暴露 qqqideBridge.ad.open）才声明 ad1
  function caps() {
    var out = 'act1';
    try { if (window.qqqideBridge && window.qqqideBridge.ad && window.qqqideBridge.ad.open) out += ',ad1'; } catch (e) { }
    return out;
  }

  // ── 网络 ────────────────────────────────────────────────────────────────
  function apiFetch(path, opts) {
    var t = token();
    if (!t) return Promise.resolve(null);
    opts = opts || {};
    opts.headers = opts.headers || {};
    opts.headers['Authorization'] = 'Bearer ' + t;
    opts.cache = 'no-cache';
    var i = 0;
    function once() {
      if (i >= API_BASES.length) return Promise.resolve(null);
      var base = API_BASES[i++];
      return fetch(base + path, opts).then(function (r) {
        if (r && r.status >= 500) return once();
        return r;
      }, function () { return once(); });
    }
    return once();
  }

  function fetchUI(urgent) {
    var now = Date.now();
    if (!urgent && document.hidden) return Promise.resolve(null);       // 隐藏窗零请求
    if (!urgent && now - _lastFetch < MIN_GAP_MS) return Promise.resolve(null);
    if (_inflight) return _inflight;
    _lastFetch = now;
    if (!token()) { applyUI(null); return Promise.resolve(null); }
    var tz = -new Date().getTimezoneOffset();
    var path = '/qqqide/activity?ui=1&lang=' + encodeURIComponent(lang()) + '&tz=' + tz + '&caps=' + encodeURIComponent(caps());
    _inflight = apiFetch(path).then(function (r) {
      if (!r || r.status === 401) return null;
      return r.ok ? r.json() : null;
    }).then(function (data) {
      applyUI(data && data.ui);
      return data;
    }).catch(function () { return null; }).then(function (d) {
      _inflight = null;
      return d;
    });
    return _inflight;
  }

  function applyUI(ui) {
    if (!ui || !ui.slots) { _ui = null; _sig = ''; render(); return; }
    _ui = ui;
    _skew = (ui.at ? ui.at * 1000 : Date.now()) - Date.now();
    var nxt = 0;
    for (var i = 0; i < ui.slots.length; i++) {
      var n = ui.slots[i] && ui.slots[i].next;
      if (n > 0) {
        var ms = n * 1000 - _skew;
        if (!nxt || ms < nxt) nxt = ms;
      }
    }
    _nextAt = nxt;
    for (var f = 0; f < ui.slots.length; f++) {
      var sf = ui.slots[f];
      if (sf && typeof sf.inwin === 'boolean' && sf.next) {
        _fw = { in: !!sf.inwin, at: sf.next * 1000 - _skew };
        break;
      }
    }
    render();
    scheduleTick();
  }

  // ── 渲染：槽位 ──────────────────────────────────────────────────────────
  function render() {
    var slots = (_ui && _ui.slots) || [];
    var sig;
    try { sig = JSON.stringify(slots); } catch (e) { sig = String(Math.random()); }
    if (sig === _sig) return;                    // 内容未变 → 零 DOM 写
    _sig = sig;
    while ($strip.firstChild) $strip.removeChild($strip.firstChild);
    for (var i = 0; i < slots.length; i++) {
      var el = buildSlot(slots[i]);
      if (el) $strip.appendChild(el);
    }
  }

  function buildSlot(s) {
    if (!s || s.on === 0 || s.on === false) return null;
    var el = document.createElement('span');
    el.className = 'qqq-act-widget';
    el.setAttribute('data-tint', s.tint || 'green');
    if (s.imp) el.setAttribute('data-imp', String(s.imp));
    if (s.done) el.classList.add('qqq-act-done', 'qqq-act-compact');

    var head = document.createElement('span');
    head.className = 'qqq-act-head';
    if (s.icon && hasIcon(s.icon)) {
      var ic = document.createElement('span');
      ic.className = 'qqq-act-icon';
      ic.appendChild(window.qqqIcons.el(s.icon, 'font-size:13px'));
      head.appendChild(ic);
    }
    var name = document.createElement('span');
    name.className = 'qqq-act-name';
    // nameParts（可选）：[{s:"文本"} | {i:"图标名"}] 行内混排（如 L·♥·V·E 的空心心形）；没给就读纯文本 name
    if (s.nameParts && s.nameParts.length) {
      for (var pi = 0; pi < s.nameParts.length; pi++) {
        var np = s.nameParts[pi];
        if (!np) continue;
        if (np.i) {
          if (!hasIcon(np.i)) continue;
          var nic = document.createElement('span');
          nic.className = 'qqq-act-nic';
          nic.appendChild(window.qqqIcons.el(np.i));
          name.appendChild(nic);
        } else if (np.s) {
          name.appendChild(document.createTextNode(pick(np.s)));
        }
      }
    } else {
      name.textContent = pick(s.name);
    }
    head.appendChild(name);
    el.appendChild(head);

    if (typeof s.pct === 'number' && s.pct >= 0) {
      var track = document.createElement('span');
      track.className = 'qqq-act-track';
      var fill = document.createElement('span');
      fill.className = 'qqq-act-fill';
      fill.style.width = Math.max(0, Math.min(100, s.pct * 100)) + '%';
      track.appendChild(fill);
      el.appendChild(track);
    }
    if (s.prefix) {
      var pre = document.createElement('span');
      pre.className = 'qqq-act-txt';
      pre.textContent = pick(s.prefix) + ' ';
      el.appendChild(pre);
    }
    var v = valueEl(s.value);
    if (v) el.appendChild(v);

    el.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation(); hideTip();
      if (s.card) openCard(s.card, s);
    });
    return el;
  }

  function valueEl(v) {
    if (!v) return null;
    var el = document.createElement('span');
    el.className = 'qqq-act-num';
    if (v.t === 'cd') {
      el.setAttribute('data-cd', String(v.to));
      el.setAttribute('data-cdfmt', v.fmt || 'hms');
      el.textContent = fmtLeft(v.to, v.fmt);
    } else {
      el.textContent = (v.v !== null && typeof v.v === 'object') ? pick(v.v, '') : String(v.v === undefined || v.v === null ? '' : v.v);
    }
    return el;
  }

  // ── 渲染：卡片 ──────────────────────────────────────────────────────────
  function openCard(card, slot) {
    closeCard();
    _overlay = document.createElement('div');
    _overlay.className = 'qqq-act-overlay';
    _modal = document.createElement('div');
    _modal.className = 'qqq-act-modal';
 	    _overlay.appendChild(_modal);
	    document.body.appendChild(_overlay);
	    _overlay.addEventListener('click', function (e) { if (e.target === _overlay) closeCard(); });
	    _modal.addEventListener('click', _onCardClick);
	    document.addEventListener('keydown', _esc);
	    paintCard(card, slot);
  }

  function _esc(e) { if (e.key === 'Escape') closeCard(); }

  function closeCard() {
    hideTip();
    if (_overlay && _overlay.parentNode) _overlay.parentNode.removeChild(_overlay);
    _overlay = null; _modal = null; _acts = [];
    document.removeEventListener('keydown', _esc);
  }

  function paintCard(card, slot) {
    if (!_modal || !card) return;
    _acts = [];
    var tint = card.tint || (slot && slot.tint) || 'green';
    _modal.setAttribute('data-tint', tint);
    var w = Math.max(320, Math.min(720, card.w || 560));
    _modal.style.width = w + 'px';
    while (_modal.firstChild) _modal.removeChild(_modal.firstChild);

    if (card.icon && hasIcon(card.icon)) {
      var icw = document.createElement('div');
      icw.className = 'qqq-act-card-icon';
      icw.appendChild(window.qqqIcons.el(card.icon, 'font-size:26px'));
      _modal.appendChild(icw);
    }
    if (card.title) {
      var h = document.createElement('div');
      h.className = 'qqq-act-card-title';
      h.textContent = pick(card.title);
      _modal.appendChild(h);
    }
    if (card.sub) {
      var sub = document.createElement('div');
      sub.className = 'qqq-act-card-sub';
      sub.textContent = pick(card.sub);
      _modal.appendChild(sub);
    }
   	    var blocks = card.blocks || [];
	    for (var i = 0; i < blocks.length; i++) {
	      var el = blockEl(blocks[i]);
	      if (el) _modal.appendChild(el);
	    }
	  }

  // 卡片内折叠区开关（纯本地：只切 hidden，零请求）
  function toggleFold(id) {
    if (!_modal || !id) return;
    var folds = _modal.querySelectorAll('.qqq-act-fold');
    var box = null;
    for (var i = 0; i < folds.length; i++) {
      if (folds[i].getAttribute('data-fold') === String(id)) { box = folds[i]; break; }
    }
    if (!box) return;
    box.hidden = !box.hidden;
    var links = _modal.querySelectorAll('.qqq-act-fold-link');
    for (var j = 0; j < links.length; j++) {
      if (links[j].getAttribute('data-fold-link') === String(id)) {
        links[j].setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
      }
    }
  }

	  function _onCardClick(e) {
	    var t = e.target;
	    while (t && t !== _modal && !(t.hasAttribute && t.hasAttribute('data-act'))) {
	      t = t.parentNode;
	    }
    if (!t || t === _modal) return;
    var idx = parseInt(t.getAttribute('data-act'), 10);
    var act = _acts[idx];
    if (!act) return;
    e.preventDefault(); e.stopPropagation();
    runAct(act, t);
  }

  function bindAct(el, act) {
    if (!act) return el;
    _acts.push(act);
    el.setAttribute('data-act', String(_acts.length - 1));
    if (act.k === 'api' || act.k === 'url' || act.k === 'login') el.classList.add('qqq-act-act');
    return el;
  }

  function blockEl(b) {
    if (!b || !b.t) return null;
    var el;
    switch (b.t) {
      case 'bar':
        el = document.createElement('div');
        el.className = 'qqq-act-bar' + (b.full ? ' qqq-act-bar-full' : '');
        var f = document.createElement('span');
        f.className = 'qqq-act-bar-fill';
        f.style.width = Math.max(0, Math.min(100, (b.pct || 0) * 100)) + '%';
        el.appendChild(f);
        return el;
      case 'big':
        el = document.createElement('div');
        el.className = 'qqq-act-big';
        el.textContent = String(b.v === undefined ? '' : b.v);
        if (b.unit) {
          var u = document.createElement('span');
          u.className = 'qqq-act-big-unit';
          u.textContent = ' ' + b.unit;
          el.appendChild(u);
        }
        return el;
      case 'num':
        el = document.createElement('div');
        el.className = 'qqq-act-line';
        el.textContent = String(b.v === undefined ? '' : b.v);
        return el;
      case 'note':
        el = document.createElement('div');
        el.className = 'qqq-act-note';
        el.textContent = pick(b.v);
        return el;
      case 'hr':
        el = document.createElement('div');
        el.className = 'qqq-act-hr';
        return el;
      case 'fold':
        el = document.createElement('div');
        el.className = 'qqq-act-fold';
        el.setAttribute('data-fold', String(b.id || ''));
        el.hidden = !b.open;
        var fbs = b.blocks || [];
        for (var fi = 0; fi < fbs.length; fi++) {
          var fel = blockEl(fbs[fi]);
          if (fel) el.appendChild(fel);
        }
        return el;
      case 'p':
        el = document.createElement('p');
        el.className = 'qqq-act-p';
        var parts = b.parts || [];
        for (var i = 0; i < parts.length; i++) {
          var pt = parts[i];
          if (pt.cd) {
            var sp = document.createElement('span');
            sp.className = 'qqq-act-cd';
            if (pt.pre) sp.appendChild(document.createTextNode(pick(pt.pre)));
            var num = document.createElement('span');
            num.className = 'qqq-act-cdnum';
            num.setAttribute('data-cd', String(pt.cd.to));
            num.setAttribute('data-cdfmt', pt.cd.fmt || 'hms');
            num.textContent = fmtLeft(pt.cd.to, pt.cd.fmt);
            sp.appendChild(num);
            if (pt.post) sp.appendChild(document.createTextNode(pick(pt.post)));
            el.appendChild(sp);
            continue;
          }
          var txt = pick(pt.v);
          if (pt.url) {
            var a = document.createElement('a');
            a.className = 'qqq-act-link';
            a.href = 'javascript:void(0)';
            a.textContent = txt;
            (function (u) { a.addEventListener('click', function (e) { e.preventDefault(); openExternal(u); }); })(pt.url);
            el.appendChild(a);
          } else if (pt.fold) {
            // 折叠触发片段：点它展开/收起同卡片内的 {t:"fold",id} 块
            var fl = document.createElement('a');
            fl.className = 'qqq-act-link qqq-act-fold-link';
            fl.href = 'javascript:void(0)';
            fl.setAttribute('data-fold-link', String(pt.fold));
            fl.setAttribute('aria-expanded', 'false');
            fl.textContent = txt;
            fl.addEventListener('click', function (e) { e.preventDefault(); toggleFold(this.getAttribute('data-fold-link')); });
            el.appendChild(fl);
          } else if (pt.c) {
            // 服务端下发的颜色 token（ok = 绿 / bad = 红）：只上色，色值归主题
            var cs = document.createElement('span');
            cs.className = 'qqq-act-hl ' + (pt.c === 'ok' ? 'qqq-act-hl-ok' : 'qqq-act-hl-bad');
            cs.textContent = txt;
            el.appendChild(cs);
          } else {
            el.appendChild(document.createTextNode(txt));
          }
        }
        return el;
      case 'cells':
        el = document.createElement('div');
        el.className = 'qqq-act-cells';
        var items = b.items || [];
        for (var c = 0; c < items.length; c++) {
          var it = items[c];
          var cell = document.createElement('div');
          cell.className = 'qqq-act-cell';
          cell.style.setProperty('--pct', Math.max(0, Math.min(100, (it.pct || 0) * 100)) + '%');
          var cn = document.createElement('span');
          cn.className = 'qqq-act-cell-num';
          cn.textContent = String(it.v === undefined ? '' : it.v);
          cell.appendChild(cn);
          if (it.tip) {
            (function (cellEl, tipText) {
              cellEl.addEventListener('mouseenter', function (e) { showTip(e, tipText); });
              cellEl.addEventListener('mousemove', function (e) { showTip(e, tipText); });
              cellEl.addEventListener('mouseleave', hideTip);
            })(cell, pick(it.tip));
          }
          el.appendChild(cell);
        }
        return el;
      case 'rows':
        el = document.createElement('div');
        el.className = 'qqq-act-rows';
        var rs = b.items || [];
        for (var r = 0; r < rs.length; r++) {
          (function (row) {
            var line = document.createElement('div');
            line.className = 'qqq-act-row';
            var l = document.createElement('span');
            l.className = 'qqq-act-row-l';
            l.textContent = pick(row.l, '');
            line.appendChild(l);
            if (row.m) {
              var m = document.createElement('span');
              m.className = 'qqq-act-row-m';
              m.textContent = pick(row.m);
              line.appendChild(m);
            }
            if (row.r) {
              var rr = document.createElement('span');
              rr.className = 'qqq-act-row-r';
              rr.textContent = pick(row.r);
              line.appendChild(rr);
            }
            if (row.btn) {
              var btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'qqq-act-mini';
              btn.textContent = pick(row.btn);
              bindAct(btn, row.act);
              line.appendChild(btn);
            }
            el.appendChild(line);
          })(rs[r]);
        }
        return el;
      case 'tasks':
        el = document.createElement('div');
        el.className = 'qqq-act-tasks';
        var ts = b.items || [];
        for (var t2 = 0; t2 < ts.length; t2++) {
          (function (task) {
            var li = document.createElement('div');
            li.className = 'qqq-act-task' + (task.on ? ' qqq-act-task-on' : '');
            var chk = document.createElement('span');
            chk.className = 'qqq-act-check';
            chk.textContent = task.on ? '✓' : '';
            li.appendChild(chk);
            var tx = document.createElement('span');
            tx.className = 'qqq-act-task-tx';
            tx.textContent = pick(task.v);
            li.appendChild(tx);
            if (task.go) {
              var go = document.createElement('span');
              go.className = 'qqq-act-task-go';
              go.textContent = pick(task.go);
              li.appendChild(go);
            }
            if (task.act) { bindAct(li, task.act); li.classList.add('qqq-act-task-link'); }
            el.appendChild(li);
          })(ts[t2]);
        }
        return el;
      case 'ad':
        // 投放面：按钮把控制权交给壳层（独立广告窗；主进程验签/校验/播放）
        el = document.createElement('button');
        el.type = 'button';
        el.className = 'qqq-act-cta';
        el.textContent = pick(b.btn, '▶');
        bindAct(el, { k: 'ad', cid: b.cid, manifest: b.manifest, dur: b.dur });
        return el;
      case 'btn':
        el = document.createElement('button');
        el.type = 'button';
        el.className = 'qqq-act-cta' + (b.style === 'dim' ? ' qqq-act-cta-dim' : '') + (b.style === 'ghost' ? ' qqq-act-cta-ghost' : '');
        el.textContent = pick(b.v);
        bindAct(el, b.act || { k: 'close' });
        return el;
    }
    return null;
  }

  // ── 动作执行（全部由服务器数据驱动）──────────────────────────────────
  function runAct(act, el) {
    if (!act) return;
    if (act.k === 'ad') { runAd(act, el); return; }
    if (act.k === 'close') { closeCard(); return; }
    if (act.k === 'url') { openExternal(act.url); return; }
    if (act.k === 'copy') { copyText(act.text, pick(act.msg)); return; }
    if (act.k === 'login') {
      closeCard();
      try { if (window.qqqLogin && window.qqqLogin.login) window.qqqLogin.login(); } catch (e) { }
      return;
    }
    if (act.k === 'api') {
      var oldText = el ? el.textContent : '';
      if (el && el.tagName === 'BUTTON') {
        var pend = pick(act.pend);
        if (pend) el.textContent = pend;
        el.disabled = true;
      }
      apiFetch(act.path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(act.body || {})
      }).then(function (r) {
        return r ? r.json().catch(function () { return null; }) : null;
      }).then(function (data) {
        if (el && el.tagName === 'BUTTON') { el.disabled = false; el.textContent = oldText; }
        if (!data || !data.ok) {
          toast((data && data.error) || '操作失败，请稍后重试', 'error');
          return;
        }
        var ui = data.ui || {};
        if (ui.toast) toast(pick(ui.toast.s), ui.toast.type);
        if (ui.card) paintCard(ui.card, null);
        if (ui.refresh) fetchUI(true);
      }).catch(function () {
        if (el && el.tagName === 'BUTTON') { el.disabled = false; el.textContent = oldText; }
        toast('操作失败，请稍后重试', 'error');
      });
    }
  }

  // ── 投放面（看广告）：start → 壳层开独立广告窗 → done 事件 → claim ────────
  function adBridge() {
    try { return (window.qqqideBridge && window.qqqideBridge.ad) || null; } catch (e) { return null; }
  }

  function runAd(act, el) {
    var ad = adBridge();
    if (!ad || !ad.open) { toast('请更新 qd 后再试', 'info'); return; }
    if (!act.cid || !act.manifest) return;
    if (el && el.tagName === 'BUTTON') el.disabled = true;
    apiFetch('/qqqide/activity/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'ad.start', cid: act.cid })
    }).then(function (r) { return r ? r.json().catch(function () { return null; }) : null; })
      .then(function (data) {
        if (el && el.tagName === 'BUTTON') el.disabled = false;
        if (!data || !data.ok) { toast((data && data.error) || '操作失败，请稍后重试', 'error'); return; }
        var dur = act.dur || (data.ad && data.ad.dur) || 15;
        Promise.resolve(ad.open({ cid: act.cid, manifest: act.manifest, dur: dur, lang: lang() }))
          .then(function (res) { if (!res || !res.ok) toast((res && res.error) || '广告加载失败', 'error'); },
            function () { toast('广告加载失败', 'error'); });
      })
      .catch(function () {
        if (el && el.tagName === 'BUTTON') el.disabled = false;
        toast('操作失败，请稍后重试', 'error');
      });
  }

  function claimAd(cid) {
    apiFetch('/qqqide/activity/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'ad.claim', cid: cid })
    }).then(function (r) { return r ? r.json().catch(function () { return null; }) : null; })
      .then(function (data) {
        if (!data || !data.ok) { toast((data && data.error) || '领取失败', 'error'); return; }
        var ui = data.ui || {};
        if (ui.toast) toast(pick(ui.toast.s), ui.toast.type);
        if (ui.card && _modal) paintCard(ui.card, null);
        if (ui.refresh) fetchUI(true);
      })
      .catch(function () { toast('领取失败', 'error'); });
  }

  (function bindAdEvents() {
    var ad = adBridge();
    if (!ad || !ad.onEvent) return;
    try {
      ad.onEvent(function (ev) {
        if (ev && ev.type === 'done' && ev.cid) claimAd(ev.cid);
      });
    } catch (e) { }
  })();

  // ── hover 提示（卡片内 cell 用；与状态区同款外观）─────────────────────
  function showTip(e, text) {
    if (!text) return;
    if (!_tipEl) {
      _tipEl = document.createElement('div');
      _tipEl.className = 'qqq-act-tip';
      document.body.appendChild(_tipEl);
    }
    if (_tipEl.textContent !== text) _tipEl.textContent = text;
    _tipEl.style.display = 'block';
    var w = _tipEl.offsetWidth, h = _tipEl.offsetHeight;
    var x = e.clientX - w / 2, y = e.clientY - h - 24;
    var vw = window.innerWidth, vh = window.innerHeight;
    x = Math.max(8, Math.min(vw - w - 8, x));
    if (y < 8) y = Math.min(vh - h - 8, e.clientY + 16);
    _tipEl.style.left = Math.round(x) + 'px';
    _tipEl.style.top = Math.round(y) + 'px';
  }
  function hideTip() { if (_tipEl) _tipEl.style.display = 'none'; }

  // 木鱼报喜（音量跟主音量拉杆；音频文件必须 ASCII 名，C 层解不了中文路径）
  function muyu() {
    try {
      var mv = 1.0;
      try { if (window.qqqAudio) mv = window.qqqAudio.getMainVolume(); } catch (e) { }
      if (window.qqqideBridge && window.qqqideBridge.audio && window.qqqideBridge.audio.play) {
        window.qqqideBridge.audio.play('yz:muyu.mp3', { volume: mv }).catch(function () { });
      }
    } catch (e) { }
  }

  // 免费时段判定出口（ai-panel 白嫖楼层采集机直调；值为服务器下发 + 本地边界推演，禁本地排班表）
  try { window.__qqqIsFreeWindow = function () { return freeNow(); }; } catch (e) { }

  // ── 每秒 tick：只改倒计时文本；到 next 才重拉 ─────────────────────────
  var _tickTimer = 0;
  function scheduleTick() {
    if (_tickTimer) return;
    _tickTimer = setInterval(tick, 1000);
    tick();
  }
  function freeNow() {
    if (!_fw) return false;
    return _fw.in ? Date.now() < _fw.at : Date.now() >= _fw.at;
  }

  function tick() {
    if (document.hidden) return;                 // 隐藏窗零 DOM 写
    // 进入免费时段边沿 → 木鱼报喜（首帧不响；与旧行为一致：启动时已在窗口内不算「进入」）
    var _curFw = freeNow();
    if (_fwPrev === null) _fwPrev = _curFw;
    else if (_curFw && !_fwPrev) muyu();
    _fwPrev = _curFw;
    var nodes = document.querySelectorAll('[data-cd]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var to = parseFloat(n.getAttribute('data-cd'));
      if (!isFinite(to)) continue;
      var txt = fmtLeft(to, n.getAttribute('data-cdfmt') || 'hms');
      if (n.textContent !== txt) n.textContent = txt;
    }
    if (_nextAt && Date.now() >= _nextAt) {
      _nextAt = 0;
      fetchUI(true);
    }
  }

  // ── 轮询与唤醒 ──────────────────────────────────────────────────────────
  function startPoll() {
    if (_pollTimer) clearInterval(_pollTimer);
    var ttl = (_ui && _ui.ttl ? _ui.ttl : 120) * 1000;
    _pollTimer = setInterval(function () { fetchUI(false); }, Math.max(MIN_GAP_MS, ttl || POLL_MS));
  }

  var _tickMsgLast = 0;
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'qqq-lv-tick') {
      var now = Date.now();
      if (now - _tickMsgLast < 60000) return;   // 建楼计费事件节流
      _tickMsgLast = now;
      fetchUI(true);
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) fetchUI(true);
  });
  try {
    if (window.qqqLogin && window.qqqLogin.onStateChange) {
      window.qqqLogin.onStateChange(function () { fetchUI(true); startPoll(); });
    }
  } catch (e) { }

  // 首屏：没有数据就什么都不画（区域宽度天然归零）
  fetchUI(true).then(startPoll, startPoll);
}
