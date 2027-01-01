// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// age-card.js — 年龄申报卡片（主窗口模态 · 用户级）
//
// 触发：AI 面板首次发送 → 服务端 428 NEED_AGE_DECLARE → 面板调用 parent.qqqAgeCard.ask(submit)
// 两步：① 问「是否已满 18 周岁」——一次点击即提交，无二次确认
//       ② 第二张卡片是纯告知卡（无任何按钮）：已满 → 标准模式；未满 → 未成年人模式（逐条列明限制）
//       第二张卡片点卡片以外任意区域即关闭（Esc 亦可）
//       两张卡片都给出更改本信息的联系方式
// 提交：submit(adult) 由面板侧执行（AiGateway.ageDeclare → POST /api/v3/me/age · 只存一位布尔）
// 样式：复用 .qqq-act-overlay / .qqq-act-modal（qd 卡片居中），只补 .qqq-age-* 内部件
// ============================================================================

(function () {
  'use strict';
  if (window.top !== window.self) return;   // 仅主窗口

  var _ov = null, _pn = null;
  var _open = false;
  var _step = 0;            // 0 = 问年龄；1 = 结果卡
  var _adult = false;
  var _busy = false;
  var _err = '';
  var _submit = null;
  var _resolve = null;
  var _promise = null;

  function $(id) { return document.getElementById(id); }
  function setText(id, t) { var n = $(id); if (n && n.textContent !== t) n.textContent = t; }
  function _i(key, fb) { try { if (typeof window._i === 'function') return window._i(key, fb); } catch (e) { } return fb; }

  function build() {
    if (_ov) return;
    _ov = document.createElement('div');
    _ov.className = 'qqq-act-overlay';
    _ov.style.display = 'none';
    _pn = document.createElement('div');
    _pn.className = 'qqq-act-modal qqq-age-card';
    _pn.setAttribute('data-tint', 'green');
    _pn.setAttribute('role', 'dialog');
    _pn.setAttribute('aria-modal', 'true');
    _pn.innerHTML =
      '<div class="qqq-act-card-title" id="qqq-age-title"></div>' +
      '<div class="qqq-age-lead" id="qqq-age-lead"></div>' +
      '<div id="qqq-age-q">' +
        '<div class="qqq-age-question" id="qqq-age-question"></div>' +
        '<div class="qqq-age-actions">' +
          '<button type="button" class="qqq-act-cta" id="qqq-age-yes"></button>' +
          '<button type="button" class="qqq-act-cta qqq-act-cta-ghost" id="qqq-age-no"></button>' +
        '</div>' +
        '<div class="qqq-age-err" id="qqq-age-err"></div>' +
      '</div>' +
      '<div id="qqq-age-r" style="display:none">' +
        '<ul class="qqq-age-limits" id="qqq-age-limits"></ul>' +
        '<div class="qqq-age-contact" id="qqq-age-contact"></div>' +
      '</div>';
    _ov.appendChild(_pn);
    document.body.appendChild(_ov);

    $('qqq-age-yes').addEventListener('click', function () { choose(true); });
    $('qqq-age-no').addEventListener('click', function () { choose(false); });
    _ov.addEventListener('click', function (e) { if (e.target === _ov && _step === 1) close(); });
    document.addEventListener('keydown', function (e) {
      if (_open && _step === 1 && e.key === 'Escape') close();
    });
    // 切语言时打开中的卡片立即重绘（长命 DOM 禁烧译文）
    window.addEventListener('qqq-lang-change', function () {
      if (!_open) return;
      if (_step === 1) paintResult(); else paintAsk();
    });
  }

  function paintAsk() {
    setText('qqq-age-title', _i('age.title', '年龄确认'));
    setText('qqq-age-lead', _i('age.lead', '根据《生成式人工智能服务管理暂行办法》、国家标准 GB/T 45654-2025《网络安全技术 生成式人工智能服务安全基本要求》及四川省互联网信息办公室有关要求，首次使用生成式人工智能服务前须确认使用者是否已满 18 周岁。'));
    setText('qqq-age-question', _i('age.question', '你是否已满 18 周岁？'));
    setText('qqq-age-yes', _busy ? _i('age.submitting', '正在提交…') : _i('age.yes', '是 · 已满 18 周岁'));
    setText('qqq-age-no', _i('age.no', '否 · 未满 18 周岁'));
    setText('qqq-age-err', _err || '');
    var y = $('qqq-age-yes'), n = $('qqq-age-no');
    if (y) y.disabled = _busy;
    if (n) n.disabled = _busy;
    $('qqq-age-q').style.display = '';
    $('qqq-age-r').style.display = 'none';
  }

  function paintResult() {
    setText('qqq-age-title', _adult ? _i('age.adultTitle', '已满 18 周岁') : _i('age.minorTitle', '未成年人模式'));
    setText('qqq-age-lead', _adult
      ? _i('age.adultBody', '你选择了「是」，代表你已满 18 周岁。GH Health 将按标准模式为你提供生成式人工智能服务。')
      : _i('age.minorBody', '你选择了「否」，代表你未满 18 周岁。本服务将进入未成年人模式，并作以下限制：'));
    var ul = $('qqq-age-limits');
    if (ul) {
      while (ul.firstChild) ul.removeChild(ul.firstChild);
      if (!_adult) {
        var items = [
          _i('age.minorLimit1', '不开放付费：激活码、赞助证明等兑换与充值一律暂停；'),
          _i('age.minorLimit2', '每日累计使用 2 小时，达到后当日暂停生成，次日自动恢复。')
        ];
        for (var i = 0; i < items.length; i++) {
          var li = document.createElement('li');
          li.textContent = items[i];
          ul.appendChild(li);
        }
        ul.style.display = '';
      } else {
        ul.style.display = 'none';
      }
    }
    _renderContact(_i('age.contact', '如需更改本信息，请联系 info@gh555.com 或 +86 19232854249。'));
    $('qqq-age-q').style.display = 'none';
    $('qqq-age-r').style.display = '';
  }

  // ── 联系行：邮箱 / 电话→可点击复制的链接（颜色走卡片超链接色 --act-c2）──
  var _CONTACT_RE = /([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)|(\+\d(?:[\d\s()-]{6,}\d))/g;

  function _renderContact(text) {
    var el = $('qqq-age-contact');
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    var last = 0, m;
    _CONTACT_RE.lastIndex = 0;
    while ((m = _CONTACT_RE.exec(text))) {
      if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
      el.appendChild(_contactLink(m[0].trim()));
      last = m.index + m[0].length;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
  }

  function _contactLink(token) {
    var a = document.createElement('a');
    a.className = 'qqq-act-link qqq-age-link';
    a.href = 'javascript:void(0)';
    a.textContent = token;
    a.addEventListener('click', function (e) { e.preventDefault(); _copyText(token); });
    return a;
  }

  function _copyText(text) {
    function ok() { _copyTip(_i('common.copied', '已复制'), 'ok'); }
    function bad() { _copyTip(_i('shell.overlay.copyFailed', '复制失败'), 'bad'); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text)).then(ok, function () { if (_legacyCopy(text)) ok(); else bad(); });
        return;
      }
    } catch (e) { }
    if (_legacyCopy(text)) ok(); else bad();
  }

  function _legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text);
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      var done = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!done;
    } catch (e) { return false; }
  }

  function _copyTip(msg, kind) {
    try {
      if (window.qqqideQoast && typeof window.qqqideQoast.show === 'function') {
        window.qqqideQoast.show(msg, { type: kind === 'bad' ? 'error' : 'success', duration: 2000 });
        return;
      }
    } catch (e) { }
    // 兜底：无 qoast 时把提示落在联系行尾部（禁静默）
    var el = $('qqq-age-contact');
    if (!el) return;
    var old = el.querySelector('.qqq-age-copytip');
    if (old) el.removeChild(old);
    var t = document.createElement('span');
    t.className = 'qqq-age-copytip' + (kind === 'bad' ? ' qqq-age-copytip-bad' : '');
    t.textContent = msg;
    el.appendChild(t);
    setTimeout(function () { if (t.parentNode === el) el.removeChild(t); }, 1800);
  }

  function choose(adult) {
    if (_busy || _step !== 0 || !_open) return;
    _busy = true; _err = '';
    paintAsk();
    var p;
    try { p = _submit ? _submit(adult) : false; } catch (e) { p = false; }
    Promise.resolve(p).then(function (ok) {
      _busy = false;
      if (!_open) return;
      if (!ok) { _err = _i('age.fail', '提交失败，请重试'); paintAsk(); return; }
      _adult = !!adult;
      _step = 1;
      paintResult();
      // 提交成功即放行（面板原样重试请求）；结果卡留屏可读 —— 点卡片以外任意区域关闭
      var res = _resolve; _resolve = null; _promise = null;
      if (res) { try { res(true); } catch (e) { } }
    }, function () {
      _busy = false;
      if (!_open) return;
      _err = _i('age.fail', '提交失败，请重试');
      paintAsk();
    });
  }

  function close() {
    _open = false; _step = 0; _busy = false; _err = ''; _adult = false; _submit = null;
    if (_ov) _ov.style.display = 'none';
    // 未提交就被关（异常路径）→ 视为未申报
    if (_resolve) { var res = _resolve; _resolve = null; _promise = null; try { res(false); } catch (e) { } }
  }

  function ask(submit) {
    if (_promise) return _promise;                          // 同一次申报进行中：共用同一结果
    if (_open && _step === 1) return Promise.resolve(true); // 已提交成功，结果卡还在屏上
    build();
    _submit = (typeof submit === 'function') ? submit : null;
    _busy = false; _err = ''; _adult = false; _step = 0; _open = true;
    paintAsk();
    _ov.style.display = 'flex';
    _promise = new Promise(function (res) { _resolve = res; });
    return _promise;
  }

  window.qqqAgeCard = { ask: ask, close: close };
})();
