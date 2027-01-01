// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// dline-card.js — D 线兑换卡片（主窗口模态 · 用户级）
//
// 触发：AI 面板（iframe）dz 区点 D 且窗口未生效 → postMessage {type:'qqq-dline-card'}
// 为什么在主窗：兑换是账号级动作（不是某个面板/某个任务的事）——弹层必须落在整个窗口正中，
//   与在线人数弹窗同级；3 个面板里点 D 永远只有这同一个弹层。
// 数据（唯一真理 = 服务端）：
//   GET  /api/qqqide/voucher         → {voucher:{count,active,...}, balance_wge}
//   POST /api/qqqide/voucher/redeem  → 1 ge + 1 券 → +60 分钟（可连续累加）
// 成交：关闭弹层 → 源面板 {type:'qqq-dline-redeemed'}（选中 D）→ 其余面板 {type:'qqq-dline-voucher'}
// 样式：复用活动卡片的 .qqq-act-overlay / .qqq-act-modal（qd 卡片居中），只补 .qqq-dl-* 内部件
// ============================================================================

(function () {
  'use strict';

  var API_BASES = ['https://www.gh555.com/api', 'https://direct-cn.gh555.com/api'];
  var PANEL_ZONES = ['qqq-wing-left', 'qqq-ai-zone', 'qqq-wing-right'];

  var _ov = null;        // 遮罩（单例）
  var _pn = null;        // 卡片
  var _srcW = null;      // 请求方 iframe 的 window（成交后回投）
  var _v = null;         // 最新 voucher 状态（服务端下发）
  var _busy = false;     // 兑换进行中
  var _open = false;
  var _err = '';        // 本次兑换失败原因（券/余额不足之外的服务端原因）

  function token() {
    try { return (window.qqqLogin && window.qqqLogin.getAuthToken && window.qqqLogin.getAuthToken()) || ''; } catch (e) { return ''; }
  }
  function toast(msg, type) {
    try { if (window.qqqideQoast && window.qqqideQoast.show) window.qqqideQoast.show(msg, { type: type || 'info', duration: 4000 }); } catch (e) { }
  }
  function el(id) { return document.getElementById(id); }
  function setTxt(id, t) { var n = el(id); if (n && n.textContent !== t) n.textContent = t; }

  // 服务端唯一真理：同一条链两跳（坏一跳换下一跳；网络异常 → null）
  function api(path, method) {
    var t = token();
    if (!t) return Promise.resolve(null);
    var i = 0;
    function once() {
      if (i >= API_BASES.length) return Promise.resolve(null);
      var base = API_BASES[i++];
      return fetch(base + path, {
        method: method || 'GET',
        headers: { 'Authorization': 'Bearer ' + t, 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
        cache: 'no-cache'
      }).then(function (r) {
        if (r && r.status >= 500) return once();
        return r.json().catch(function () { return null; });
      }, function () { return once(); });
    }
    return once();
  }

  function build() {
    if (_ov) return;
    _ov = document.createElement('div');
    _ov.className = 'qqq-act-overlay';
    _pn = document.createElement('div');
    _pn.className = 'qqq-act-modal qqq-dl-card';
    _pn.setAttribute('data-tint', 'gold');
    _pn.innerHTML =
      '<div class="qqq-act-card-title">DeepSeekv4.1flash 1214 满血</div>' +
      '<div class="qqq-act-card-sub">消耗 1 ge + 1 张赞助证明，换取 1 小时 DeepSeekv4.1flash 1214 满血</div>' +
      '<div class="qqq-dl-num" id="qqq-dl-num">0</div>' +
      '<div class="qqq-dl-cap">赞助证明剩余</div>' +
      '<div class="qqq-dl-why" id="qqq-dl-why"></div>' +
      '<div class="qqq-dl-btns">' +
      '<button type="button" class="qqq-act-cta" id="qqq-dl-yes">是</button>' +
      '<button type="button" class="qqq-act-cta qqq-act-cta-ghost" id="qqq-dl-no">取消</button>' +
      '</div>';
    _ov.appendChild(_pn);
    document.body.appendChild(_ov);
    _ov.addEventListener('click', function (e) { if (e.target === _ov) close(); });
    el('qqq-dl-no').addEventListener('click', close);
    el('qqq-dl-yes').addEventListener('click', redeem);
  }

  function paint() {
    if (!_pn) return;
    var cnt = (_v && _v.count) || 0;
    var bal = (_v && typeof _v.balance_wge === 'number') ? _v.balance_wge : null;
    var noV = cnt <= 0;
    var noGe = (bal != null && bal < 10000);
    setTxt('qqq-dl-num', String(cnt));
    setTxt('qqq-dl-why', noV ? '缺少赞助证明' : (noGe ? 'ge 余额不足 1 ge' : _err));
    var yes = el('qqq-dl-yes');
    if (yes) { yes.textContent = _busy ? '…' : '是'; yes.disabled = noV || noGe || _busy; }
  }

  function open(srcWin) {
    if (!token()) { toast('请先登录', 'warning'); return; }
    build();
    _srcW = srcWin || null;
    _v = null; _busy = false; _err = ''; _open = true;
    _ov.style.display = '';
    paint();
    api('/qqqide/voucher').then(function (j) {
      if (!_open) return;
      if (j && j.ok) {
        _v = j.voucher || { count: 0 };
        if (typeof j.balance_wge === 'number') _v.balance_wge = j.balance_wge;
      }
      paint();
    });
  }

  function close() {
    _open = false; _srcW = null; _busy = false; _err = '';
    if (_ov) _ov.style.display = 'none';
  }

  // 成交后：源面板选中 D；其余面板只同步券数/生效态
  function notify(v, src) {
    if (src) { try { src.postMessage({ type: 'qqq-dline-redeemed', voucher: v }, '*'); } catch (e) { } }
    for (var i = 0; i < PANEL_ZONES.length; i++) {
      var z = document.getElementById(PANEL_ZONES[i]);
      var fr = z ? z.querySelector('iframe') : null;
      var w = fr && fr.contentWindow;
      if (!w || w === src) continue;
      try { w.postMessage({ type: 'qqq-dline-voucher', voucher: v }, '*'); } catch (e) { }
    }
  }

  function redeem() {
    if (_busy) return;
    var src = _srcW;
    _busy = true; paint();
    api('/qqqide/voucher/redeem', 'POST').then(function (j) {
      _busy = false;
      if (j && j.ok) {
        var v = j.voucher || {};
        if (typeof j.balance_wge === 'number') v.balance_wge = j.balance_wge;
        close();
        notify(v, src);
        return;
      }
      if (!j) { _err = '网络异常，请稍后重试'; paint(); return; }
      var code = j.code || j.error || '';
      _err = (code === 'NO_VOUCHER') ? '缺少赞助证明' : (code === 'NO_GE' ? 'ge 余额不足 1 ge' : '兑换失败，请稍后重试');
      paint();
      // 失败后对一次账（券可能刚被别处用掉）——账实一改，上面那句原因也会被新状态覆盖
      api('/qqqide/voucher').then(function (j2) {
        if (j2 && j2.ok) {
          _v = j2.voucher || _v;
          if (typeof j2.balance_wge === 'number') _v.balance_wge = j2.balance_wge;
        }
        paint();
      });
    });
  }

  window.addEventListener('message', function (e) {
    if (!e.data || e.data.type !== 'qqq-dline-card') return;
    open(e.source);
  });
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && _open) close();
  });

  window.qqqDLineCard = { open: open, close: close };
})();
