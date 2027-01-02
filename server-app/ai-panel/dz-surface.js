// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// dz-surface.js — dz 区（D / 1 2 3 / Z 那一格）表面皮 + 任意交互总线
//
// 服务端 ui.surfaces.tier 给一份签名文档时：整格换成文档（<iframe sandbox="">，无脚本），
//   挂载器复用主窗 activity-strip 的同一个 qqqActDoc.fill —— 热区（hits）与活数（live）由父层叠。
//   服务端不给皮 / 验签失败 / 加载失败 → 内置按钮原样可用（只切显隐，原 DOM 一个不动）。
//
// 热区 act（文档说什么就做什么；不认识的动作静默忽略 = 老客户端遇新动作零副作用）：
//   {k:"cmd", n, a}         客户端指令表 DZ_CMD（tier / dline / z / byok / card / notice / doc / url / toast）
//   {k:"tier", v} {k:"dline"} {k:"z"}   三条核心交互的直接写法（等价 cmd）
//   {k:"api", path, body}   投服务端：回包的 ui.cmds 逐条按序执行（逻辑在服务端，换逻辑只改服务端）
//   {k:"slot", id} {k:"notice", id?} {k:"url", url} {k:"toast", s, type}
//
// 活数名字（DZ_SRC）：tier.1/3/5（选中）· tier.lbl1/3/5 · tier.cur · dline.txt · dline.sel ·
//   dline.run · byok.on · byok.lbl · byok.cfg
// ============================================================================

(function () {
  'use strict';

  var SURFACE_ID = 'tier';
  var _box = null, _group = null;
  var _mounted = false, _rev = null, _theme = '';
  var _docSync = null;
  var _booted = false, _tries = 0;

  // ── 环境（主窗能力都在 parent 上：表面皮数据 · 文档挂载器 · 壳层桥）──────────
  function parentWin() { try { return (window.parent && window.parent !== window) ? window.parent : null; } catch (e) { return null; } }
  function actDoc() { try { var p = parentWin() || window; return p.qqqActDoc || null; } catch (e) { return null; } }
  function adBridge() { try { var p = parentWin() || window; return (p.qqqideBridge && p.qqqideBridge.ad) || null; } catch (e) { return null; } }
  function sdApi() { try { var p = parentWin() || window; return p.qqqSd || null; } catch (e) { return null; } }
  function themeName() { try { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; } }

  function toast(msg, type) {
    if (!msg) return;
    try {
      var p = parentWin();
      if (p && p.qqqideQoast && p.qqqideQoast.show) { p.qqqideQoast.show(msg, { type: type || 'info', duration: 4000 }); return; }
    } catch (e) { }
    try { if (window.qqqideQoast && window.qqqideQoast.show) window.qqqideQoast.show(msg, { type: type || 'info', duration: 4000 }); } catch (e2) { }
  }
  function pickText(o) {
    if (o === null || o === undefined) return '';
    if (typeof o === 'string') return o;
    var l = 'zh';
    try { var p = parentWin(); if (p && p.i18n && p.i18n.getLang) l = String(p.i18n.getLang() || 'zh'); } catch (e) { }
    var base = l.split('-')[0];
    var v = o[l] || o[base] || o.zh || o.en;
    if (v === undefined || v === null) {
      for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) { v = o[k]; break; } }
    }
    return (v === undefined || v === null) ? '' : String(v);
  }

  // ── 活数源（状态归本面板；文档只读名字）─────────────────────────────────
  function tierRep() {
    var t = (typeof selectedTier !== 'undefined' && typeof selectedTier === 'number') ? selectedTier : 3;
    try { if (typeof _tierRepOf === 'function') return _tierRepOf(t); } catch (e) { }
    return t;
  }
  function dVoucher() { return (typeof _dVoucher !== 'undefined' && _dVoucher) ? _dVoucher : { count: 0, active: false }; }
  function dSel() {
    try {
      if (typeof _dSelected !== 'function' || !_dSelected()) return false;
      return !!dVoucher().active;
    } catch (e) { return false; }
  }
  function dTxt() {
    var v = dVoucher();
    if (v.active) {
      var sec = 0;
      try { sec = (typeof _dLeftSec === 'function') ? _dLeftSec() : 0; } catch (e) { sec = 0; }
      var m = Math.ceil(sec / 60);
      if (!(m >= 0)) m = 0;
      return m > 9999 ? 'D9999+' : 'D' + m;
    }
    var c = v.count || 0;
    return 'D' + (c > 999 ? 999 : c);
  }
  function zOn() {
    try {
      var b = window.qqqByok;
      if (!b || typeof b.questZOn !== 'function') return false;
      var qid = (typeof questActiveId !== 'undefined' && questActiveId) ? questActiveId : '';
      return !!b.questZOn(qid);
    } catch (e) { return false; }
  }
  function zCfg() {
    try {
      var b = window.qqqByok;
      if (!b || typeof b.isConfigured !== 'function') return false;
      return !!b.isConfigured(b.get ? b.get() : null);
    } catch (e) { return false; }
  }

  var DZ_SRC = {
    'tier.cur': function () { return String(tierRep()); },
    'tier.1': function () { return (tierRep() === 1 && !dSel()) ? '1' : ''; },
    'tier.3': function () { return (tierRep() === 3 && !dSel()) ? '1' : ''; },
    'tier.5': function () { return (tierRep() === 5 && !dSel()) ? '1' : ''; },
    'tier.lbl1': function () { return '1'; },
    'tier.lbl3': function () { return '2'; },
    'tier.lbl5': function () { return '3'; },
    'dline.txt': dTxt,
    'dline.sel': function () { return dSel() ? '1' : ''; },
    'dline.run': function () { return dVoucher().active ? '1' : ''; },
    'byok.on': function () { return zOn() ? '1' : ''; },
    'byok.lbl': function () { return 'Z'; },
    'byok.cfg': function () { return zCfg() ? '1' : ''; }
  };

  // ── 挂载（同一格：文档在 → 隐内置按钮；没文档 / 失败 → 内置按钮原样）─────
  function legacyOn(on) { if (_group) { try { _group.classList.toggle('dz-doc-on', !!on); } catch (e) { } } }
  function clearBox() { if (_box) { while (_box.firstChild) _box.removeChild(_box.firstChild); } }
  function sync() { if (!_mounted) return; try { if (_docSync) _docSync(); } catch (e) { } }

  function unmount() {
    if (_mounted) clearBox();
    _mounted = false; _rev = null; _theme = ''; _docSync = null;
    legacyOn(false);
  }

  function tryMount() {
    var q = actDoc();
    var s = null;
    try { s = (q && q.surface) ? q.surface(SURFACE_ID) : null; } catch (e) { s = null; }
    if (!s || !s.doc || !s.doc.url) { unmount(); return; }
    var th = themeName();
    if (_mounted && _rev === s.rev && _theme === th) return;
    mount(s, th);
  }

  function mount(s, th) {
    var ad = adBridge();
    var q = actDoc();
    if (!_box || !ad || typeof ad.doc !== 'function' || !q || typeof q.fill !== 'function') { unmount(); return; }
    var d = s.doc || {};
    var rev = s.rev;
    Promise.resolve(ad.doc({ url: String(d.url), id: SURFACE_ID, theme: th })).then(function (info) {
      if (!info || !info.ok || !info.src) { if (_mounted && _rev === rev) unmount(); return; }
      // 等回包期间可能切了主题 / 服务端又下发了新 rev → 只认最新那次
      var q2 = actDoc();
      var s2 = null;
      try { s2 = (q2 && q2.surface) ? q2.surface(SURFACE_ID) : null; } catch (e) { s2 = null; }
      if (!s2 || !s2.doc || String(s2.doc.url) !== String(d.url) || s2.rev !== rev || themeName() !== th) return;
      paint(s2, info, th);
    }, function () { /* 拉不到 → 保持内置按钮（禁空白） */ });
  }

  function paint(s, info, th) {
    var q = actDoc();
    if (!q || typeof q.fill !== 'function' || !_box) { unmount(); return; }
    var d = s.doc || {};
    var w = Math.max(40, Math.min(520, Number(d.w) || 154));
    var h = Math.max(16, Math.min(160, Number(d.h) || 25));
    clearBox();
    _box.style.width = w + 'px';
    _box.style.height = h + 'px';
    _docSync = q.fill(_box, info, { src: DZ_SRC, onAct: dzAct });
    _mounted = true; _rev = s.rev; _theme = th;
    legacyOn(true);
    sync();
  }

  // ── 交互总线 ────────────────────────────────────────────────────────────
  function dzCmd(name, a) {
    var fn = DZ_CMD[String(name || '')];
    if (!fn) return;
    try { fn(a || {}); } catch (e) { }
  }

  function dzAct(act) {
    if (!act || typeof act !== 'object') return;
    var k = String(act.k || '');
    if (k === 'cmd') { dzCmd(act.n, act.a || {}); return; }
    if (k === 'tier') { dzCmd('tier', { v: act.v }); return; }
    if (k === 'dline') { dzCmd('dline', {}); return; }
    if (k === 'z') { dzCmd('z', {}); return; }
    if (k === 'api') { dzApi(act); return; }
    if (k === 'slot') {
      var q = actDoc();
      if (q && q.slot && !q.slot(String(act.id || ''))) toast('活动已结束');
      return;
    }
    if (k === 'notice') { var qn = actDoc(); if (qn && qn.notice) qn.notice(act.id ? String(act.id) : ''); return; }
    if (k === 'url') { dzCmd('url', { url: act.url }); return; }
    if (k === 'toast') { dzCmd('toast', { s: act.s, type: act.type }); return; }
  }

  // 服务端算好的任意逻辑：POST 一次 → ui.cmds 逐条按序执行（同一条 act 语法）
  function dzApi(act) {
    var path = String(act.path || '');
    if (!/^\/api\/qqqide\/[A-Za-z0-9_\/.-]{1,80}$/.test(path)) return;
    if (typeof _dJSON !== 'function') return;
    var body = (act.body && typeof act.body === 'object') ? act.body : {};
    Promise.resolve(_dJSON(path, 'POST', body)).then(function (res) {
      var j = res && res.j;
      if (!j || !j.ok) { toast((j && j.error) || '操作失败，请稍后重试', 'error'); return; }
      var ui = j.ui || {};
      if (ui.toast) toast(pickText(ui.toast.s), ui.toast.type);
      if (Array.isArray(ui.cmds)) { for (var i = 0; i < ui.cmds.length; i++) dzAct(ui.cmds[i]); }
      if (ui.card) { var q = actDoc(); if (q && q.card) q.card(ui.card); }
    }, function () { toast('操作失败，请稍后重试', 'error'); });
  }

  var DZ_CMD = {
    tier: function (a) {
      var v = Number(a && a.v);
      if (!(v >= 1 && v <= 6)) return;
      try { if (typeof _dSetSelected === 'function') _dSetSelected(false); } catch (e) { }
      try { if (typeof _zSetOff === 'function') _zSetOff(); } catch (e) { }
      try { if (typeof selectTier === 'function') selectTier(v); } catch (e2) { }
      sync();
    },
    dline: function () {
      var b = document.getElementById('tier-d');
      if (b && typeof b.click === 'function') { try { b.click(); } catch (e) { } }
      sync();
    },
    z: function () {
      var b = document.getElementById('byok-btn');
      if (b && typeof b.click === 'function') { try { b.click(); } catch (e) { } }
      sync();
    },
    byok: function () { try { if (window.qqqByok && window.qqqByok.open) window.qqqByok.open(); } catch (e) { } },
    card: function (a) {
      var q = actDoc();
      if (!q) return;
      if (a && a.card && q.card) { q.card(a.card); return; }
      if (a && a.id && q.slot) { if (!q.slot(String(a.id))) toast('活动已结束'); }
    },
    notice: function (a) { var q = actDoc(); if (q && q.notice) q.notice(a && a.id ? String(a.id) : ''); },
    doc: function (a) {
      var sd = sdApi();
      if (!sd || typeof sd.openDoc !== 'function' || !a || !a.url) return;
      Promise.resolve(sd.openDoc({ url: String(a.url), id: String(a.id || '') })).then(function (r) {
        if (!r || !r.ok) toast((r && r.error) || '内容加载失败', 'error');
      }, function () { toast('内容加载失败', 'error'); });
    },
    url: function (a) {
      var u = String((a && a.url) || '');
      if (!/^https:\/\//i.test(u)) return;
      try {
        var p = parentWin();
        if (p && p.qqqideBridge && p.qqqideBridge.shell && p.qqqideBridge.shell.openExternal) {
          p.qqqideBridge.shell.openExternal(u);
          return;
        }
      } catch (e) { }
      try { window.open(u, '_blank'); } catch (e2) { }
    },
    toast: function (a) { toast(pickText(a && a.s), a && a.type); }
  };

  // ── 启动 ────────────────────────────────────────────────────────────────
  function boot() {
    if (_booted) return;
    if (!actDoc()) {                          // 主窗脚本可能还没跑到（iframe 先加载）→ 退避重试
      if (_tries++ < 20) setTimeout(boot, 500);
      return;
    }
    _booted = true;
    _group = document.querySelector('.tier-group');
    if (!_group) return;
    _box = document.createElement('div');
    _box.className = 'dz-doc';
    _group.appendChild(_box);
    try {
      var q = actDoc();
      if (q && q.onSurface) q.onSurface(function () { try { tryMount(); } catch (e) { } });
    } catch (e) { }
    // 主题切换 → 文档按主题重挂（壳层给 <html data-qtheme="dark">）
    window.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'qqqide-theme-change') { try { tryMount(); } catch (e2) { } }
    });
    tryMount();
  }

  window.qqqDzSurface = { sync: sync, refresh: tryMount, cmd: dzCmd, act: dzAct };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
