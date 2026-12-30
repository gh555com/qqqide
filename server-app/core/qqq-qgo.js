// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// qqq-qgo.js — qgo 皮肤工厂（qd Grow Ornament）中心
//
// 入口 = 顶栏主题切换按钮（月亮/太阳）：
//   · 点击 = 原样切换亮/暗（一击必中，逻辑仍归 core/qqqide-theme.js）
//   · 悬停 = 下方展开中心大矩形（紧挨按钮）；留驻判定 = 指针在金虚线实际围出的形状内
//            （皮肤正方形 ∪ 中心矩形，两矩形各自判定 —— 禁外接框：外接框会把两矩形之间
//             的顶栏横带也算成安全区，指针掠过那排 AI 视口豆腐块时中心不收、豆腐块下拉
//             反而盖到中心头上），且展开后至少显示 1s 才允许收起
// 中心 = 一行一个 go 卡片（380×100 = 原 568×148 等比缩 1/3）：横幅底图 + 对白行（随机一句，
//        名字前缀不翻译）+ 赞助前三行（冠/亚/季）+ hover 两枚主按钮（居中、走马灯霓虹虚线边）
//        + 已装配右下角大钩（加粗边框 + 超大勾）
// 右缘 = 锚点右缘（#qqq-wc-close）：禁再钳到「窗口宽 − 8」—— 那条 8px 缝会露出 AI 面板
//        任务豆腐块，指针一扫到就弹任务列表、把中心顶没（2026-12-27 实测复现）。
// 购买 = 赞助（无购买概念：出厂一切 go 都能直接用）：排行榜 + 1/5/15/30/60/100 ge
//        赞助按钮 + 上传二创作品（点击复制邮箱）；没设品牌的人只打印脱敏手机号。
// 数据源：GET  /api/qqqide/qgo/board?go=<id>（公开）
//        POST /api/qqqide/qgo/sponsor {go, amount_ge}（登录 + ge 扣款）
// 皮肤应用：window.qqqideTheme.setSkin(id) —— '' = 无涂装（经典 Solarized 黑白主题）
// ============================================================================

(function () {
  'use strict';
  if (window.qqqQgo) return;

  // 二创投稿联系邮箱（唯一真理源）
  var CONTACT_EMAIL = 'info@gh555.com';

  // ── go 注册表（唯一真理源；将来加皮肤只在这里加一条 + 对应皮肤素材/样式）──
  var GOS = [
    {
      id: 'muya',
      skin: 'muya',              // '' = 该 go 不提供涂装
      name: '暮雅',              // 主角名：固定不翻译
      code: 'M·Y',
      ver: '0.1',
      banner: 'goods/皮肤/暮雅/assets/涂装中心卡片背景.png',
      lines: ['shell.qgo.muya.l1', 'shell.qgo.muya.l2', 'shell.qgo.muya.l3'],
      skipLineWhenEquipped: 1,   // 已装配时不说第 2 句（「你会跟我连接吗？」）
      skipLineOnFirstOpen: 2,    // 第一次 hover 不说第 3 句（「你刚来过」——那之前根本没人来过）
    },
  ];

  var LINE_FALLBACK = {
    'shell.qgo.muya.l1': '我在上面',
    'shell.qgo.muya.l2': '你会跟我连接吗？',
    'shell.qgo.muya.l3': '你刚来过',
  };

  var SPONSOR_AMOUNTS = [1, 5, 15, 30, 60, 100];

  // ── 小工具 ──────────────────────────────────────────────────────────────
  function _i(key, fb) {
    try { if (window._i) { var v = window._i(key, fb); if (v) return v; } } catch (_) { }
    return fb;
  }
  function _T(key, fb, map) {
    var v = _i(key, fb);
    if (map) { for (var k in map) { if (Object.prototype.hasOwnProperty.call(map, k)) v = v.split('{' + k + '}').join(String(map[k])); } }
    return v;
  }
  function _qoast(msg, opts) {
    try { if (window.qqqideQoast && window.qqqideQoast.show) window.qqqideQoast.show(msg, opts || {}); } catch (_) { }
  }
  function openExternal(url) {
    try {
      var b = window.qqqideBridge;
      if (b && b.shell && b.shell.openExternal) { b.shell.openExternal(url); return; }
    } catch (_) { }
    try { window.open(url, '_blank'); } catch (_) { }
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (_) { return false; }
  }
  function copyText(text) {
    try {
      var b = window.qqqideBridge;
      if (b && b.clipboard && b.clipboard.writeText) {
        return b.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
      }
    } catch (_) { }
    return Promise.resolve(legacyCopy(text));
  }
  function authToken() {
    try { return (window.qqqLogin && window.qqqLogin.getAuthToken && window.qqqLogin.getAuthToken()) || ''; } catch (_) { return ''; }
  }
  function doLogin() {
    try { if (window.qqqLogin && window.qqqLogin.login) window.qqqLogin.login(); } catch (_) { }
  }

  // 网络基址：壳层 netOrigin 桥优先（与 ai-panel/net-base.js 同源规则），否则默认直连域名
  var _apiBase = null;
  function apiBase() {
    if (_apiBase) return Promise.resolve(_apiBase);
    var def = 'https://direct-cn.gh555.com';
    try {
      var no = window.qqqideBridge && window.qqqideBridge.netOrigin;
      if (no && typeof no.get === 'function') {
        return no.get().then(function (s) {
          var b = (s && /^https:\/\/[A-Za-z0-9.\-]+$/.test(String(s.base || ''))) ? String(s.base) : def;
          _apiBase = b;
          return b;
        }).catch(function () { _apiBase = def; return def; });
      }
    } catch (_) { }
    _apiBase = def;
    return Promise.resolve(def);
  }

  function currentSkin() {
    try { return (window.qqqideTheme && window.qqqideTheme.getSkin && window.qqqideTheme.getSkin()) || ''; } catch (_) { return ''; }
  }
  function bannerUrl(go) {
    try { return new URL(go.banner, document.baseURI).href; } catch (_) { return go.banner; }
  }

  // ── 状态 ────────────────────────────────────────────────────────────────
  var _btn = null;
  var _center = null;
  var _open = false;
  var _shownAt = 0;         // 本次展开时刻（最短驻留计时起点）
  var _hideTimer = 0;
  var MIN_VISIBLE_MS = 1000; // 中心至少显示 1s：指针划走也不立刻收
  var _lines = {};          // goId -> 本次展开选中的对白下标（每次展开重掷）
  var SEEN_KEY = 'qqq.qgo.seen.';   // + goId：是否已经展开过（首次用的那句「你刚来过」只在来过之后才成立）
  function _seenRead(goId) {
    try { return window.localStorage.getItem(SEEN_KEY + goId) === '1'; } catch (_) { return false; }
  }
  function _seenMark(goId) {
    try { window.localStorage.setItem(SEEN_KEY + goId, '1'); } catch (_) { }
  }
  var _boards = {};         // goId -> { at, sponsors, total_ge }
  var _boardPending = {};
  var _modalOverlay = null;
  var _modal = null;
  var _modalGo = null;
  var _tip = null;

  // ── 中心（hover 展开的大矩形）────────────────────────────────────────────
  function ensureCenter() {
    if (_center) return;
    _center = document.createElement('div');
    _center.id = 'qgo-center';
    GOS.forEach(function (go) {
      _center.appendChild(buildCard(go));
    });
    document.body.appendChild(_center);
  }

  function buildCard(go) {
    var card = document.createElement('div');
    card.className = 'qgo-card';
    card.setAttribute('data-go', go.id);
    card.style.setProperty('--qgo-banner', 'url("' + bannerUrl(go) + '")');

    var line = document.createElement('div');
    line.className = 'qgo-line';
    card.appendChild(line);

    var foot = document.createElement('div');
    foot.className = 'qgo-foot';
    var sp = document.createElement('div');
    sp.className = 'qgo-sponsors';
    foot.appendChild(sp);
    card.appendChild(foot);

    // 两枚大按钮上下排列：上 = 装配 / 取消装配，下 = 购买
    var acts = document.createElement('div');
    acts.className = 'qgo-acts';
    var bEq = document.createElement('button');
    bEq.type = 'button';
    bEq.className = 'qgo-btn qgo-act-equip';
    bEq.addEventListener('click', function (e) { e.stopPropagation(); toggleEquip(go); });
    var bBuy = document.createElement('button');
    bBuy.type = 'button';
    bBuy.className = 'qgo-btn qgo-act-buy';
    bBuy.textContent = _i('shell.qgo.buy', '购买');
    bBuy.addEventListener('click', function (e) { e.stopPropagation(); openPurchase(go); });
    acts.appendChild(bEq);
    acts.appendChild(bBuy);
    card.appendChild(acts);

    var chk = document.createElement('div');
    chk.className = 'qgo-check';
    chk.innerHTML = (window.qqqIcons && window.qqqIcons.html) ? window.qqqIcons.html('check') : '';
    card.appendChild(chk);

    paintCard(card, go);
    return card;
  }

  function _lineAllowed(go, idx, equipped) {
    if (equipped && typeof go.skipLineWhenEquipped === 'number' && idx === go.skipLineWhenEquipped) return false;
    if (!_seenRead(go.id) && typeof go.skipLineOnFirstOpen === 'number' && idx === go.skipLineOnFirstOpen) return false;
    return true;
  }

  function lineText(go, equipped) {
    var idx = _lines[go.id];
    if (typeof idx === 'number' && !_lineAllowed(go, idx, equipped)) idx = undefined;
    if (typeof idx !== 'number') {
      var pick = [];
      for (var i = 0; i < go.lines.length; i++) if (_lineAllowed(go, i, equipped)) pick.push(i);
      if (!pick.length) pick = [0];
      idx = pick[Math.floor(Math.random() * pick.length)];
    }
    _lines[go.id] = idx;
    var key = go.lines[idx];
    return _i(key, LINE_FALLBACK[key] || '');
  }

  function paintCard(card, go) {
    var equipped = currentSkin() === go.skin && !!go.skin;
    card.classList.toggle('qgo-equipped', equipped);
    var line = card.querySelector('.qgo-line');
    if (line) line.textContent = go.name + ' ' + go.code + ':  ' + lineText(go, equipped);
    var acts = card.querySelector('.qgo-acts');
    if (acts) {
      var bBuy = acts.querySelector('.qgo-act-buy');
      var bEq = acts.querySelector('.qgo-act-equip');
      if (bBuy) bBuy.textContent = _i('shell.qgo.buy', '购买');
      if (bEq) {
        bEq.textContent = equipped ? _i('shell.qgo.unequip', '取消装配') : _i('shell.qgo.equip', '装配');
        bEq.classList.toggle('qgo-btn-equip', !equipped);
        bEq.classList.toggle('qgo-btn-unequip', equipped);
      }
    }
    var chk = card.querySelector('.qgo-check');
    if (chk) chk.style.display = equipped ? '' : 'none';
    paintSponsors(go.id);
  }

  function paintSponsors(goId) {
    if (!_center) return;
    var card = _center.querySelector('.qgo-card[data-go="' + goId + '"]');
    if (!card) return;
    var box = card.querySelector('.qgo-sponsors');
    if (!box) return;
    box.innerHTML = '';
    var b = _boards[goId];
    var list = (b && b.sponsors) ? b.sponsors.slice(0, 3) : [];
    for (var i = 0; i < list.length; i++) box.appendChild(sponsorNode(list[i], i));
  }

  function sponsorNode(sp, idx) {
    var wrap = document.createElement('span');
    wrap.className = 'qgo-sp';
    var ico = document.createElement('span');
    var icoName = idx === 0 ? 'crown' : (idx === 1 ? 'medal-2' : 'medal-3');
    ico.className = 'qqi qgo-sp-ico' + (idx === 0 ? ' qgo-crown' : '') + ' qqi-' + icoName;
    wrap.appendChild(ico);
    var nm;
    if (sp.url) {
      nm = document.createElement('a');
      nm.href = sp.url;
      nm.title = sp.url;
      nm.rel = 'noopener noreferrer';
      nm.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openExternal(sp.url); });
    } else {
      nm = document.createElement('span');
    }
    nm.className = 'qgo-sp-name';
    nm.textContent = sp.name || '';
    wrap.appendChild(nm);
    return wrap;
  }

  function repaintAll() {
    if (!_center) return;
    var cards = _center.querySelectorAll('.qgo-card');
    for (var i = 0; i < cards.length; i++) {
      var id = cards[i].getAttribute('data-go');
      for (var j = 0; j < GOS.length; j++) if (GOS[j].id === id) paintCard(cards[i], GOS[j]);
    }
  }

  // 横向锚点 = 中间面板右缘（X 关闭钮右缘），不是皮肤正方形右缘；纵向紧贴按钮下缘
  function positionCenter() {
    if (!_btn || !_center) return;
    var w = _center.offsetWidth || 406;
    var right = 0;
    var anchors = [document.getElementById('qqq-wc-close'), document.getElementById('qqq-main'), _btn];
    for (var i = 0; i < anchors.length; i++) {
      if (!anchors[i]) continue;
      var ar = anchors[i].getBoundingClientRect();
      if (ar.width > 0) { right = ar.right; break; }
    }
    if (!right) right = _btn.getBoundingClientRect().right;
    // 右缘钉死锚点右缘，只在越出窗口时按窗口宽贴边（不内缩留缝）
    var left = Math.round(right - w);
    if (left + w > window.innerWidth) left = window.innerWidth - w;
    if (left < 0) left = 0;
    _center.style.left = left + 'px';
    _center.style.top = _btn.getBoundingClientRect().bottom + 'px';
    if (_center.classList.contains('qgo-open')) _paintContour();
  }

  // ── 集合描边（金虚线无缝外框）──────────────────────────────────────────────
  //   皮肤正方形 + 下方中心矩形 = 一整片：并集外沿一条 1px 金虚线（暗档再垫 1px 黑晕圈），
  //   两矩形贴合的那条横边不画（无缝）。语言与 AI 视口豆腐块+下拉同源。
  var _contourHost = null;
  var _contourRO = null;

  function _contourSeg(x, y, w, h, css) {
    var d = document.createElement('div');
    d.style.cssText = 'position:absolute; left:' + x + 'px; top:' + y + 'px; width:' + w + 'px; height:' + h + 'px; ' + css;
    _contourHost.appendChild(d);
  }

  function _paintContour() {
    if (!_center || !_btn) return;
    if (!_contourHost) {
      _contourHost = document.createElement('div');
      _contourHost.id = 'qgo-contour';
      // z-index 100004：压过 AI 视口下拉（99999）与下拉金虚线（100002），也压过中心自身（100003）
      _contourHost.style.cssText = 'position:fixed; left:0; top:0; width:0; height:0; z-index:100004; pointer-events:none;';
      document.body.appendChild(_contourHost);
    }
    _contourHost.textContent = '';
    if (!_open || !_center.classList.contains('qgo-open')) return;
    var P = _btn.getBoundingClientRect();
    var Q = _center.getBoundingClientRect();
    if (!P.width || !Q.width) return;
    var PL = Math.round(P.left), PT = Math.round(P.top), PR = Math.round(P.right), PB = Math.round(P.bottom);
    var QL = Math.round(Q.left), QT = Math.round(Q.top), QR = Math.round(Q.right), QB = Math.round(Q.bottom);
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var GOLD = 'var(--primary-color)';
    var HALO = 'rgba(0,0,0,0.9)';
    var topL = Math.max(0, PL - QL);     // 中心顶边左侧段（按钮之外）
    var topR = Math.max(0, QR - PR);     // 中心顶边右侧段（按钮之外）
    var botL = Math.max(0, QL - PL);     // 按钮底边外露段（中心比按钮窄时才出现）
    var botR = Math.max(0, PR - QR);

    if (dark) {
      _contourSeg(PL - 1, PT - 1, (PR - PL) + 2, 0, 'border-top:1px solid ' + HALO + ';');
      _contourSeg(PL - 1, PT, 0, PB - PT, 'border-left:1px solid ' + HALO + ';');
      _contourSeg(PR, PT, 0, PB - PT, 'border-left:1px solid ' + HALO + ';');
      if (topL >= 2) _contourSeg(QL - 1, QT - 1, topL + 1, 0, 'border-top:1px solid ' + HALO + ';');
      if (topR >= 2) _contourSeg(PR, QT - 1, topR + 1, 0, 'border-top:1px solid ' + HALO + ';');
      _contourSeg(QL - 1, QT, 0, QB - QT, 'border-left:1px solid ' + HALO + ';');
      _contourSeg(QR, QT, 0, QB - QT, 'border-left:1px solid ' + HALO + ';');
      _contourSeg(QL - 1, QB, (QR - QL) + 2, 0, 'border-top:1px solid ' + HALO + ';');
      if (botL >= 2) _contourSeg(PL - 1, PB, botL + 1, 0, 'border-top:1px solid ' + HALO + ';');
      if (botR >= 2) _contourSeg(QR, PB, botR + 1, 0, 'border-top:1px solid ' + HALO + ';');
    }
    _contourSeg(PL, PT, PR - PL, 0, 'border-top:1px dashed ' + GOLD + ';');
    _contourSeg(PL, PT, 0, PB - PT, 'border-left:1px dashed ' + GOLD + ';');
    _contourSeg(PR - 1, PT, 0, PB - PT, 'border-left:1px dashed ' + GOLD + ';');
    if (topL >= 2) _contourSeg(QL, QT, topL, 0, 'border-top:1px dashed ' + GOLD + ';');
    if (topR >= 2) _contourSeg(PR - 1, QT, topR + 1, 0, 'border-top:1px dashed ' + GOLD + ';');
    _contourSeg(QL, QT, 0, QB - QT, 'border-left:1px dashed ' + GOLD + ';');
    _contourSeg(QR - 1, QT, 0, QB - QT, 'border-left:1px dashed ' + GOLD + ';');
    _contourSeg(QL, QB - 1, QR - QL, 0, 'border-top:1px dashed ' + GOLD + ';');
    if (botL >= 2) _contourSeg(PL, PB - 1, botL, 0, 'border-top:1px dashed ' + GOLD + ';');
    if (botR >= 2) _contourSeg(QR - 1, PB - 1, botR + 1, 0, 'border-top:1px dashed ' + GOLD + ';');
  }

  function _contourWatch() {
    if (typeof ResizeObserver === 'function' && _center) {
      if (!_contourRO) _contourRO = new ResizeObserver(function () { if (_open) _paintContour(); });
      _contourRO.disconnect();
      _contourRO.observe(_center);
    }
  }

  function showCenter() {
    if (!_btn) return;
    if (_open) { cancelHide(); return; }   // 已展开：只撤销待收计时，不重掷对白
    ensureCenter();
    _open = true;
    _shownAt = Date.now();
    cancelHide();
    // 每次展开：重掷对白（「每一次展开卡片时随机打印一句话」）
    for (var i = 0; i < GOS.length; i++) delete _lines[GOS[i].id];
    repaintAll();
    for (var s = 0; s < GOS.length; s++) _seenMark(GOS[s].id);   // 本次已展开过 → 下次起「你刚来过」才成立
    document.documentElement.classList.add('qgo-open');
    positionCenter();
    _center.classList.add('qgo-open');
    _paintContour();
    _contourWatch();
    for (var j = 0; j < GOS.length; j++) fetchBoard(GOS[j].id, false);
  }

  function hideCenter() {
    cancelHide();
    _open = false;
    document.documentElement.classList.remove('qgo-open');
    if (_center) _center.classList.remove('qgo-open');
    if (_contourHost) _contourHost.textContent = '';
  }

  // 悬停安全区 = 金虚线实际围出的形状（皮肤正方形 ∪ 中心矩形）——两矩形各自判定，
  // 禁取其外接框：外接框把「皮肤正方形左侧、中心矩形上方」的顶栏横带也算进安全区，
  // 指针一进那排 AI 视口豆腐块（高 z-index 的下拉盖过中心），中心就不收、豆腐块反客为主。
  function _rectHas(el, x, y) {
    if (!el) return false;
    var b = el.getBoundingClientRect();
    if (!b.width || !b.height) return false;
    return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
  }

  function _ptInSafe(x, y) {
    if (x < 0 || y < 0) return false;
    return _rectHas(_btn, x, y) || _rectHas(_center, x, y);
  }

  // 向内缩 pad：指针从窗口边缘滑出去时坐标恰好落在 rect 边上，不能当「还在框内」
  function _rectHasInset(el, x, y, pad) {
    if (!el) return false;
    var b = el.getBoundingClientRect();
    if (!b.width || !b.height) return false;
    return x >= b.left + pad && x <= b.right - pad && y >= b.top + pad && y <= b.bottom - pad;
  }
  function _ptInSafeInset(x, y, pad) {
    if (x < 0 || y < 0) return false;
    return _rectHasInset(_btn, x, y, pad) || _rectHasInset(_center, x, y, pad);
  }

  var _lastX = -1, _lastY = -1;

  function cancelHide() {
    if (_hideTimer) { clearTimeout(_hideTimer); _hideTimer = 0; }
  }

  // 指针驱动的收起：先吃满最短驻留（MIN_VISIBLE_MS），到点再收；
  // 到点时复核最后已知指针位置 —— 仍在金虚线形状内则不复收（事件丢失/指针停在框内的双保险）。
  function requestHide() {
    if (!_open) return;
    var wait = MIN_VISIBLE_MS - (Date.now() - _shownAt);
    if (wait <= 0) { if (!_ptInSafe(_lastX, _lastY)) hideCenter(); return; }
    if (_hideTimer) return;
    _hideTimer = setTimeout(function () {
      _hideTimer = 0;
      if (_open && !_ptInSafe(_lastX, _lastY)) hideCenter();
    }, wait);
  }

  // 指针留驻判定：指针在金虚线实际形状内 → 留；出框 → 排队收起（≥ 1s）
  function onMove(e) {
    _lastX = e.clientX; _lastY = e.clientY;
    if (!_open) return;
    if (_ptInSafe(_lastX, _lastY)) { cancelHide(); return; }
    requestHide();
  }

  // ── 排行榜数据 ───────────────────────────────────────────────────────────
  function fetchBoard(goId, force) {
    var c = _boards[goId];
    if (!force && c && (Date.now() - c.at) < 15000) { paintSponsors(goId); return Promise.resolve(c); }
    if (_boardPending[goId]) return _boardPending[goId];
    var p = apiBase().then(function (base) {
      return fetch(base + '/api/qqqide/qgo/board?go=' + encodeURIComponent(goId), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; });
    }).then(function (d) {
      _boardPending[goId] = null;
      if (d && d.ok) {
        _boards[goId] = { at: Date.now(), sponsors: d.sponsors || [], total_ge: d.total_ge || 0 };
        paintSponsors(goId);
        if (_modalGo === goId) paintBoard();
        return _boards[goId];
      }
      if (_modalGo === goId) paintBoard(true);
      return null;
    }).catch(function () {
      _boardPending[goId] = null;
      if (_modalGo === goId) paintBoard(true);
      return null;
    });
    _boardPending[goId] = p;
    return p;
  }

  // ── 装配 / 取消装配 ──────────────────────────────────────────────────────
  function toggleEquip(go) {
    var T = window.qqqideTheme;
    if (!T || !T.setSkin || !go.skin) return;
    var cur = T.getSkin ? T.getSkin() : '';
    T.setSkin(cur === go.skin ? '' : go.skin);
    repaintAll();
  }

  // ── 购买（赞助）大卡片 ────────────────────────────────────────────────────
  function ensureModal() {
    if (_modalOverlay) return;
    _modalOverlay = document.createElement('div');
    _modalOverlay.id = 'qgo-modal-overlay';
    _modalOverlay.addEventListener('click', function (e) { if (e.target === _modalOverlay) closePurchase(); });
    _modal = document.createElement('div');
    _modal.id = 'qgo-modal';
    _modalOverlay.appendChild(_modal);
    document.body.appendChild(_modalOverlay);
    document.addEventListener('keydown', function (e) {
      if ((e.key === 'Escape' || e.keyCode === 27) && _modalGo) closePurchase();
    });
  }

  function ensureTip() {
    if (_tip) return _tip;
    _tip = document.createElement('div');
    _tip.id = 'qgo-tip';
    document.body.appendChild(_tip);
    return _tip;
  }

  function openPurchase(go) {
    // 赞助大卡片盖整屏（遮罩 9998 < 下拉遮罩 99998）：先收掉 AI 视口下拉，否则点不到卡片
    try { if (window.qqqideViewport && window.qqqideViewport.closeDropdown) window.qqqideViewport.closeDropdown(); } catch (_) { }
    hideCenter();
    ensureModal();
    _modalGo = go.id;
    _modal.innerHTML = '';

    var head = document.createElement('div');
    head.className = 'qgo-m-head';
    var title = document.createElement('span');
    title.className = 'qgo-m-title';
    title.textContent = go.name + ' ' + go.code + ': ' + go.ver;
    var sub = document.createElement('span');
    sub.className = 'qgo-m-sub';
    sub.textContent = _i('shell.qgo.boardTitle', '（购买=冠名）排行榜');
    head.appendChild(title);
    head.appendChild(sub);
    _modal.appendChild(head);

    var amts = document.createElement('div');
    amts.className = 'qgo-m-amounts';
    amts.title = _i('shell.qgo.sponsorHint', '点击金额即可赞助（ge）');
    SPONSOR_AMOUNTS.forEach(function (n) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'qgo-amt';
      b.textContent = n + ' ge';
      b.addEventListener('click', function () { doSponsor(go, n, b); });
      amts.appendChild(b);
    });
    _modal.appendChild(amts);

    var body = document.createElement('div');
    body.className = 'qgo-m-body';
    _modal.appendChild(body);

    var foot = document.createElement('div');
    foot.className = 'qgo-m-foot';
    foot.appendChild(buildUploadButton(go));
    _modal.appendChild(foot);

    _modalOverlay.classList.add('qgo-open');
    paintBoard();
    fetchBoard(go.id, true);
  }

  function closePurchase() {
    _modalGo = null;
    if (_modalOverlay) _modalOverlay.classList.remove('qgo-open');
    if (_tip) _tip.classList.remove('qgo-tip-on');
  }

  function buildUploadButton(go) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qgo-upload';
    btn.textContent = _i('shell.qgo.upload', '上传二创作品');
    var email = go.email || CONTACT_EMAIL;
    function showTip() {
      var tip = ensureTip();
      tip.textContent = _T('shell.qgo.uploadTip',
        '二创「{name}」的写真或视频，发邮件到：{email}，如被采用，将有机会获得激活码。',
        { name: go.name, email: email });
      var r = btn.getBoundingClientRect();
      tip.classList.add('qgo-tip-on');
      var tw = tip.offsetWidth || 340;
      var th = tip.offsetHeight || 40;
      var left = Math.min(r.left, window.innerWidth - tw - 8);
      if (left < 8) left = 8;
      var top = r.top - th - 8;
      if (top < 8) top = r.bottom + 8;
      tip.style.left = left + 'px';
      tip.style.top = top + 'px';
    }
    function hideTip() { if (_tip) _tip.classList.remove('qgo-tip-on'); }
    btn.addEventListener('mouseenter', showTip);
    btn.addEventListener('mouseleave', hideTip);
    btn.addEventListener('click', function () {
      copyText(email).then(function (ok) {
        if (ok) _qoast(_T('shell.qgo.copied', '已复制 {email}', { email: email }), { type: 'success' });
        else _qoast(_i('shell.qgo.copyFail', '复制失败'), { type: 'error' });
      });
    });
    return btn;
  }

  function paintBoard(failed) {
    if (!_modal || !_modalGo) return;
    var body = _modal.querySelector('.qgo-m-body');
    if (!body) return;
    body.innerHTML = '';
    var b = _boards[_modalGo];
    if (!b) {
      var m = document.createElement('div');
      m.className = 'qgo-msg';
      m.textContent = failed ? _i('shell.qgo.loadFail', '加载失败，请重试') : _i('shell.qgo.loading', '加载中...');
      body.appendChild(m);
      return;
    }
    var list = b.sponsors || [];
    if (!list.length) {
      var e = document.createElement('div');
      e.className = 'qgo-msg';
      e.textContent = _i('shell.qgo.empty', '还没有人赞助');
      body.appendChild(e);
      return;
    }
    list.forEach(function (sp, i) {
      var row = document.createElement('div');
      row.className = 'qgo-rank-row';

      var no = document.createElement('span');
      no.className = 'qgo-rank-no';
      if (i < 3) {
        no.classList.add('qgo-rank-medal');
        var icoName = i === 0 ? 'crown' : (i === 1 ? 'medal-2' : 'medal-3');
        no.innerHTML = (window.qqqIcons && window.qqqIcons.html) ? window.qqqIcons.html(icoName) : String(i + 1);
      } else {
        no.textContent = String(sp.rank || (i + 1));
      }
      row.appendChild(no);

      var nm;
      if (sp.url) {
        nm = document.createElement('a');
        nm.href = sp.url;
        nm.title = sp.url;
        nm.rel = 'noopener noreferrer';
        nm.addEventListener('click', function (e) { e.preventDefault(); openExternal(sp.url); });
      } else {
        nm = document.createElement('span');
      }
      nm.className = 'qgo-rank-name';
      nm.textContent = sp.name || '';
      row.appendChild(nm);

      var amt = document.createElement('span');
      amt.className = 'qgo-rank-amt';
      amt.textContent = (sp.total_ge || 0) + ' ge';
      row.appendChild(amt);

      body.appendChild(row);
    });
  }

  function doSponsor(go, amount, btn) {
    var tok = authToken();
    if (!tok) {
      _qoast(_i('shell.qgo.loginFirst', '请先登录后再赞助'), { type: 'info' });
      doLogin();
      return;
    }
    if (btn) btn.disabled = true;
    apiBase().then(function (base) {
      return fetch(base + '/api/qqqide/qgo/sponsor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ go: go.id, amount_ge: amount })
      });
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, d: d }; });
    }).then(function (res) {
      if (btn) btn.disabled = false;
      var d = res.d || {};
      if (res.status === 200 && d.ok) {
        if (d.board) {
          _boards[go.id] = { at: Date.now(), sponsors: d.board.sponsors || [], total_ge: d.board.total_ge || 0 };
          paintSponsors(go.id);
          if (_modalGo === go.id) paintBoard();
        } else {
          fetchBoard(go.id, true);
        }
        _qoast(_T('shell.qgo.sponsorOk', '感谢赞助 {n} ge', { n: amount }), { type: 'success' });
        return;
      }
      if (res.status === 401) {
        _qoast(_i('shell.qgo.loginFirst', '请先登录后再赞助'), { type: 'info' });
        doLogin();
        return;
      }
      if (d.error === 'INSUFFICIENT_BALANCE' || d.code === 'INSUFFICIENT_BALANCE' || d.error === 'insufficient_balance') {
        _qoast(_i('shell.qgo.insufficient', 'ge 不足'), { type: 'error' });
        return;
      }
      _qoast(_i('shell.qgo.fail', '操作失败，请重试'), { type: 'error' });
    }).catch(function () {
      if (btn) btn.disabled = false;
      _qoast(_i('shell.qgo.fail', '操作失败，请重试'), { type: 'error' });
    });
  }

  // ── 启动 ────────────────────────────────────────────────────────────────
  function init() {
    _btn = document.getElementById('qqq-theme-toggle');
    if (!_btn) return;
    _btn.addEventListener('mouseenter', showCenter);
    document.addEventListener('mousemove', onMove);
    // 指针离开窗口（含跌进 iframe）→ 坐标作废；展开期所有 AI iframe 已 pointer-events:none，
    // 正常不会走到这条，留作兜底（否则最后坐标仍在框内会让中心永远收不起）。
    document.addEventListener('mouseleave', function (e) {
      // 指针离开窗口（含跌进 iframe）→ 坐标作废；展开期所有 AI iframe 已 pointer-events:none。
      // 但拖窗区（-webkit-app-region:drag）吞事件时也会派 mouseleave，坐标仍是最后所在点——
      // 该点仍在金虚线形状内（内缩 2px，避开从窗口边缘滑出的恰好在框边）= 指针其实没离框，不收。
      if (e && typeof e.clientX === 'number' && _ptInSafeInset(e.clientX, e.clientY, 2)) return;
      _lastX = -1; _lastY = -1; if (_open) requestHide();
    });
    window.addEventListener('resize', function () { if (_open) positionCenter(); });
    try {
      if (window.qqqideTheme && window.qqqideTheme.onSkinChange) {
        window.qqqideTheme.onSkinChange(function () { repaintAll(); });
      }
      if (window.qqqideTheme && window.qqqideTheme.onChange) {
        window.qqqideTheme.onChange(function () { if (_open) _paintContour(); });
      }
    } catch (_) { }
    try {
      window.addEventListener('qqq-lang-change', function () { if (_open) repaintAll(); });
    } catch (_) { }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.qqqQgo = {
    gos: GOS,
    openCenter: showCenter,
    closeCenter: hideCenter,
    openPurchase: function (id) {
      for (var i = 0; i < GOS.length; i++) if (GOS[i].id === id) { openPurchase(GOS[i]); return; }
    },
  };
})();
