// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ═══ my-shares.js ═══
// 「我的分享」—— 两种分享的统一清单（主窗口 · 全窗居中悬浮；开=渲染 / 关=DOM 即毁，零常驻）
//   · 对话分享（/p/{id}）  ← GET /api/share/mine
//   · 页面发布（/d/{id}/…）← GET /api/deploy/mine
//   · 入口唯一 = 菜单行2 ★ 右侧那枚手绘图标（gaea-host _renderMySharesButton）——无文字，只画图形
//     ★ AI 分享面板里的第二页签「我的分享」已删：那是有循环依赖（得先点某个回答才看得见）的第二套清单
//   · 两张卡片 = 两个标签页；默认对话分享；对话为空而页面有内容 → 落到页面（不让人落在一张空表上）
//   · 清单 = 在架清单（+ 守夜人还没清完的短暂窗口）：到期 / 撤销 / 删除 ⇒ 守夜人真删字节 → 条目消失
//     ⇒ 不写墓碑、不留历史档案——「到期即真删」是隐私承诺，不是缺陷
//   · 动作唯一真值 = 服务端接口；撤销 / 删除走二段确认（点一次变「确认…？」，3 秒回落）
//   · 与收藏夹（floor-favs.js）同构：同一套 overlay 形态 / 同一套内嵌弹窗统一块（滚动条·拖选·暗色边界）

(function () {
  'use strict';
  if (window.top !== window) return;   // 仅主窗口（AI 面板里没有这扇门）

  // ★ 写请求恒走 www（灰云直连源站，无边缘超时）——与分享 / 登录 / 页面发布同一宿主口径
  var API = 'https://www.gh555.com/api';
  var WEB = 'https://www.gh555.com';
  var TAB_CHAT = 'chat';
  var TAB_PAGE = 'page';
  var CONFIRM_MS = 3000;

  var _ov = null;        // 面板 overlay（null = 关着）
  var _tab = TAB_CHAT;
  var _q = '';
  var _data = null;      // { chat: [], page: [] }（null = 未加载）
  var _err = '';         // 失败/未登录文案（空 = 正常）
  var _busy = false;
  var _seq = 0;          // 请求序号（并发重拉只认最后一次；只增不回退）
  var _searchTimer = null;

  function _i(key, fb, params) {
    try { return window._i ? window._i(key, fb, params) : fb; } catch (_) { return fb; }
  }
  function _qoast(msg, kind) {
    try {
      if (window.qqqideQoast && window.qqqideQoast.show) window.qqqideQoast.show(msg, { type: kind || 'info' });
    } catch (_) { }
  }
  function _bridge() { try { return window.qqqideBridge || null; } catch (_) { return null; } }
  function _token() {
    try { if (window.qqqLogin && window.qqqLogin.getAuthToken) return window.qqqLogin.getAuthToken() || ''; } catch (_) { }
    return '';
  }

  function _copyLink(url) {
    var ok = false;
    try {
      var b = _bridge();
      if (b && b.clipboard && b.clipboard.writeText) { b.clipboard.writeText(url); ok = true; }
    } catch (_) { }
    if (!ok) {
      try { navigator.clipboard.writeText(url); ok = true; } catch (_) { }
    }
    if (ok) _qoast(_i('ai.share.copied', '链接已复制'), 'success');
    else _qoast(_i('ai.share.fail', '操作失败：{0}', { 0: 'clipboard' }), 'error');
  }
  function _openUrl(url) {
    try { var b = _bridge(); if (b && b.openExternal) { b.openExternal(url); return; } } catch (_) { }
    try { window.open(url, '_blank'); } catch (_) { }
  }

  // ── API（唯一宿主 www；失败如实带 code 回来，禁吞）──
  function _api(path, opts) {
    opts = opts || {};
    var tk = _token();
    if (!tk) return Promise.reject({ status: 401, code: 'NEED_LOGIN' });
    var headers = { Authorization: 'Bearer ' + tk };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(API + path, { method: opts.method || 'GET', headers: headers, body: opts.body }).then(function (r) {
      return r.text().then(function (t) {
        var j = null;
        try { j = t ? JSON.parse(t) : null; } catch (_) { }
        if (!r.ok || !j || j.ok === false) {
          throw { status: r.status, code: (j && j.code) || ('HTTP ' + r.status), payload: j };
        }
        return j;
      });
    });
  }
  function _one(path) {
    return _api(path).then(function (res) {
      return { ok: true, list: (res && res.list) || [] };
    }, function (e) { return { ok: false, err: e }; });
  }

  // ── 取数（两域并行；一域挂不拖垮另一域，但失败必须上屏）──
  function _load() {
    if (!_token()) {
      _busy = false;
      _data = null;
      _err = _i('mys.needLogin', '登录 qd 账号后查看我的分享');
      _render();
      return Promise.resolve();
    }
    var seq = ++_seq;
    _busy = true;
    _err = '';
    _render();
    return Promise.all([_one('/share/mine'), _one('/deploy/mine')]).then(function (arr) {
      if (seq !== _seq) return;
      _busy = false;
      var chat = arr[0].ok ? arr[0].list : [];
      var page = arr[1].ok ? arr[1].list : [];
      var bad = !arr[0].ok ? arr[0].err : (!arr[1].ok ? arr[1].err : null);
      _err = bad ? _failText(bad) : '';
      _data = { chat: chat, page: page };
      if (!chat.length && page.length) _tab = TAB_PAGE;   // 不让人落在一张空表上
      _render();
    });
  }
  function _failText(e) {
    if (e && (e.status === 401 || e.code === 'NEED_LOGIN')) return _i('mys.needLogin', '登录 qd 账号后查看我的分享');
    return _i('mys.fail', '加载失败');
  }

  function _call(path, body, okMsg) {
    return _api(path, { method: 'POST', body: JSON.stringify(body) }).then(function () {
      _qoast(okMsg, 'success');
      _load();                                    // 重拉（不在本地硬删）
    }, function (e) {
      if (e && e.status === 402) {
        _qoast(_i('ai.share.noBalance', '余额不足，需要 {0} ge', { 0: (e.payload && e.payload.needed_ge) || '?' }), 'error');
        return;
      }
      _qoast(_i('ai.share.fail', '操作失败：{0}', { 0: (e && e.code) || 'unknown' }), 'error');
    });
  }

  // ── 展示口径（唯一）──
  function _dead(it) { return !!(it && (it.revoked || it.expired)); }
  function _ymd(s) { return String(s || '').slice(0, 10); }
  function _fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MiB';
  }
  function _leftDays(it) {
    var t = Date.parse((it && it.expires_at) || '');
    if (!t) return null;
    var d = Math.ceil((t - Date.now()) / 86400000);
    return d > 0 ? d : 0;
  }
  function _statusText(it) {
    if (it.revoked) return _i('ai.share.revoked', '已撤销');
    if (it.expired) return _i('ai.share.expired', '已到期');
    if (it.tier === 'forever') return _i('ai.share.forever', '永久有效');
    var d = _leftDays(it);
    if (d === null) return '';
    return _i('mys.leftDays', '剩 {0} 天', { 0: d });
  }
  function _metaText(it, isChat) {
    var parts = [];
    if (it.created_at) parts.push(_ymd(it.created_at));
    if (it.tier !== 'forever' && it.expires_at) parts.push(_i('ai.share.expires', '到期 {0}', { 0: _ymd(it.expires_at) }));
    if (isChat) parts.push(_i('ai.share.viewsShort', '{0} 次阅读', { 0: it.views || 0 }));
    else parts.push(_i('mys.files', '{0} 个文件', { 0: it.files || 0 }));
    parts.push(_fmtBytes(isChat ? ((it.bytes || 0) + (it.assets_bytes || 0)) : (it.bytes || 0)));
    return parts.join(' · ');
  }

  // ── 清单：在架在前（created_at 倒序），已失效沉底（守夜人还没清完的短暂窗口）──
  function _visible() {
    var all = (_data && _data[_tab]) || [];
    var q = String(_q || '').trim().toLowerCase();
    var live = [], dead = [];
    for (var i = 0; i < all.length; i++) {
      var it = all[i];
      if (!it) continue;
      if (q) {
        var hay = (String(it.title || '') + '\n' + String(it.name || '') + '\n' + String(it.id || '')).toLowerCase();
        if (hay.indexOf(q) < 0) continue;
      }
      (_dead(it) ? dead : live).push(it);
    }
    var byNew = function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); };
    live.sort(byNew); dead.sort(byNew);
    return live.concat(dead);
  }

  // ── 行 ──
  function _mkAct(label, cls, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'qqq-mys-act' + (cls ? ' ' + cls : '');
    b.textContent = label;
    b.addEventListener('click', function (e) { e.stopPropagation(); onClick(b); });
    return b;
  }
  // 二段确认：第一次点 = 换字待确认（3 秒回落）；再点同钮才真发
  function _confirm(btn, label, fn) {
    if (btn.getAttribute('data-armed') === '1') {
      btn.removeAttribute('data-armed');
      fn();
      return;
    }
    var orig = btn.textContent;
    btn.setAttribute('data-armed', '1');
    btn.textContent = label;
    setTimeout(function () {
      if (btn.getAttribute('data-armed') === '1') {
        btn.removeAttribute('data-armed');
        btn.textContent = orig;
      }
    }, CONFIRM_MS);
  }
  function _acts(it, isChat) {
    var out = [];
    var url = WEB + (isChat ? '/p/' : '/d/') + it.id;
    if (!it.revoked) {
      out.push(_mkAct(_i('ai.share.copy', '复制链接'), '', function () { _copyLink(url); }));
      out.push(_mkAct(_i('ai.share.open', '在浏览器打开'), '', function () { _openUrl(url); }));
    }
    if (isChat) {
      // 续期只对付费有期限档露出：免费档服务端 409（否则每日续一期 = 永久免费在架），永久档无需续
      if (!it.revoked && it.tier !== 'trial' && it.tier !== 'forever') {
        out.push(_mkAct(_i('ai.share.extend', '续期 1 年（1 ge）'), '', function () {
          _call('/share/extend', { id: it.id, tier: 'year' }, _i('ai.share.extended', '已续期'));
        }));
      }
      if (!it.revoked) {
        out.push(_mkAct(_i('ai.share.revoke', '撤销'), 'danger', function (b) {
          _confirm(b, _i('mys.confirmRevoke', '确认撤销？'), function () {
            _call('/share/revoke', { id: it.id }, _i('ai.share.revoked2', '已撤销'));
          });
        }));
      }
      out.push(_mkAct(_i('ai.share.remove', '删除'), 'danger', function (b) {
        _confirm(b, _i('mys.confirmRemove', '确认删除？'), function () {
          _call('/share/delete', { id: it.id }, _i('ai.share.removed', '已删除'));
        });
      }));
    } else if (!it.revoked) {
      // 页面发布：撤销 = purge（连行一起删，我的发布里没有第二条删除语义）
      out.push(_mkAct(_i('ai.share.revoke', '撤销'), 'danger', function (b) {
        _confirm(b, _i('mys.confirmRevoke', '确认撤销？'), function () {
          _call('/deploy/revoke', { id: it.id, purge: true }, _i('ai.share.revoked2', '已撤销'));
        });
      }));
    }
    return out;
  }
  function _row(it) {
    var isChat = _tab === TAB_CHAT;
    var row = document.createElement('div');
    row.className = 'qqq-mys-row' + (_dead(it) ? ' dead' : '');

    var head = document.createElement('div');
    head.className = 'qqq-mys-row-h';
    var name = document.createElement('div');
    name.className = 'qqq-mys-name';
    var titleText = isChat ? String(it.title || '') : String(it.name || '');
    name.textContent = titleText || String(it.id || '');
    name.title = name.textContent;
    var st = document.createElement('div');
    st.className = 'qqq-mys-status';
    st.textContent = _statusText(it);
    head.appendChild(name);
    head.appendChild(st);

    var meta = document.createElement('div');
    meta.className = 'qqq-mys-meta';
    meta.textContent = _metaText(it, isChat);

    var acts = document.createElement('div');
    acts.className = 'qqq-mys-acts';
    var list = _acts(it, isChat);
    for (var i = 0; i < list.length; i++) acts.appendChild(list[i]);

    row.appendChild(head);
    row.appendChild(meta);
    if (list.length) row.appendChild(acts);
    return row;
  }

  // ── 面板 ──
  function _panelKey(e) {
    if (e && e.key === 'Escape' && _ov) { e.stopPropagation(); e.preventDefault(); _close(); }
  }
  var _langRefresh = function () { if (_ov) _render(); };

  function _close() {
    if (!_ov) return;
    try { document.removeEventListener('keydown', _panelKey, true); } catch (_) { }
    try { window.removeEventListener('qqq-lang-change', _langRefresh); } catch (_) { }
    try { if (_searchTimer) { clearTimeout(_searchTimer); _searchTimer = null; } } catch (_) { }
    try { if (_ov.parentNode) _ov.parentNode.removeChild(_ov); } catch (_) { }
    _ov = null;
  }

  function _open() {
    _close();
    _tab = TAB_CHAT;
    _q = '';
    _data = null;
    _err = '';
    _busy = false;

    var ov = document.createElement('div');
    ov.className = 'qqq-mys-overlay';
    var panel = document.createElement('div');
    panel.className = 'qqq-mys-panel';

    var head = document.createElement('div');
    head.className = 'qqq-mys-head';
    var title = document.createElement('div');
    title.className = 'qqq-mys-title';
    head.appendChild(title);

    var tabs = document.createElement('div');
    tabs.className = 'qqq-mys-tabs';
    var cards = [];
    [[TAB_CHAT, 'mys.tabChat', '对话分享'], [TAB_PAGE, 'mys.tabPage', '页面发布']].forEach(function (d) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'qqq-mys-card';
      var nm = document.createElement('span');
      nm.className = 'qqq-mys-card-name';
      var n = document.createElement('span');
      n.className = 'qqq-mys-card-n';
      b.appendChild(nm);
      b.appendChild(n);
      b.addEventListener('click', function () {
        if (_tab === d[0]) return;
        _tab = d[0];
        _render();
      });
      tabs.appendChild(b);
      cards.push({ el: b, nameEl: nm, nEl: n, tab: d[0], key: d[1], fb: d[2] });
    });

    var search = document.createElement('input');
    search.type = 'text';
    search.className = 'qqq-mys-search';
    search.maxLength = 200;
    search.addEventListener('input', function () {
      _q = search.value || '';
      if (_searchTimer) clearTimeout(_searchTimer);
      _searchTimer = setTimeout(function () { _searchTimer = null; _renderList(); }, 120);
    });

    var listEl = document.createElement('div');
    listEl.className = 'qqq-mys-list';

    panel.appendChild(head);
    panel.appendChild(tabs);
    panel.appendChild(search);
    panel.appendChild(listEl);
    ov.appendChild(panel);
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) _close(); });
    panel.addEventListener('mousedown', function (e) { e.stopPropagation(); });

    document.body.appendChild(ov);
    _ov = ov;
    _ov._title = title;
    _ov._search = search;
    _ov._list = listEl;
    _ov._cards = cards;
    document.addEventListener('keydown', _panelKey, true);
    window.addEventListener('qqq-lang-change', _langRefresh);

    _render();
    _load();
    setTimeout(function () { try { search.focus(); } catch (_) { } }, 0);
  }

  function _render() {
    if (!_ov) return;
    _ov._title.textContent = _i('ai.share.tabMine', '我的分享');
    _ov._search.placeholder = _i('mys.searchPh', '搜索标题或链接');
    var cards = _ov._cards;
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      c.nameEl.textContent = _i(c.key, c.fb);
      c.nEl.textContent = _data ? String((_data[c.tab] || []).length) : '';
      if (c.tab === _tab) c.el.classList.add('on'); else c.el.classList.remove('on');
    }
    _renderList();
  }

  // 错就说错，禁拿「还没有分享过…」盖住登录 / 网络故障
  function _errBox() {
    var w = document.createElement('div');
    w.className = 'qqq-mys-warn';
    w.textContent = _err;
    return w;
  }
  function _retryRow() {
    var wrap = document.createElement('div');
    wrap.className = 'qqq-mys-retry';
    wrap.appendChild(_mkAct(_i('mys.retry', '重试'), '', function () { _load(); }));
    return wrap;
  }

  function _renderList() {
    if (!_ov) return;
    var listEl = _ov._list;
    listEl.textContent = '';

    if (!_data) {
      var ph = document.createElement('div');
      ph.className = 'qqq-mys-empty';
      ph.textContent = _err ? _err : _i('ai.share.loading', '加载中…');
      listEl.appendChild(ph);
      if (_err && _token()) listEl.appendChild(_retryRow());
      return;
    }

    if (_err) {
      listEl.appendChild(_errBox());
      if (_token()) listEl.appendChild(_retryRow());
    }

    var rows = _visible();
    if (!rows.length) {
      if (_err) return;
      var e = document.createElement('div');
      e.className = 'qqq-mys-empty';
      e.textContent = _q ? _i('mys.noMatch', '没有匹配的分享')
        : (_tab === TAB_CHAT
          ? _i('mys.emptyChat', '还没有分享过对话 · 在任意回答下方点分享钮')
          : _i('mys.emptyPage', '还没有发布过页面 · 在 Roam 里右键文件夹 → 发布页面…'));
      listEl.appendChild(e);
      return;
    }
    var frag = document.createDocumentFragment();
    for (var i = 0; i < rows.length; i++) frag.appendChild(_row(rows[i]));
    listEl.appendChild(frag);
  }

  window.qqqMyShares = { open: _open, close: _close, isOpen: function () { return !!_ov; } };
})();
