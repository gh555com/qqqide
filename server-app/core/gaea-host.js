// ============================================================================
// gaea-host.js — gaea goods host (v2)
//
// A-Zone host that manages pluggable goods.
//
// Goods Protocol v2 (current). Add `protoVer: 2` to opt in.
// v1 goods (no protoVer) work forever — host maps legacy fields automatically.
//
//   window.qqqGaea.register({
//     id: 'kope-a',
//     title: 'kope-a',
//     version: '1.0.0',
//     protoVer: 2,   // optional, defaults to 1
//     type: 'process',           // 'panel' (default) | 'process' (后台进程)
//     lifecycle: 'attached',     // 'attached'=随主窗口生死(默认) | 'independent'=独立程序
//     panel: { build(host, ctx) {} },           // A-zone main panel
//     tabs: { 'roam': { title:'roam', build(host,ctx){} } },  // X-zone gaea tabs
//     services: { 'paste': { start(ctx){}, stop(){} } },       // background
//     commands: ['kope-a.exportDoc'],
//     provides: ['audio'],                      // cross-goods exports (reserved)
//     uses: [],                                 // cross-goods deps (reserved)
//   })
//
//   ctx = { bridge, monaco, state, onCommand }
//
// Legacy compat: { url } or { build } or { render } → mapped to panel.
// ============================================================================
(function () {
  'use strict';

  const bridge = window.qqqideBridge;
  const goods = new Map();       // id -> def (full manifest)
  const instances = new Map();   // id -> { iframe?, el?, destroy?, services:Map, tabs:Map }
  let _activeId = null;
  let _hostEl = null;
  let _contentEl = null;
  let _tabBarEl = null;
  let _ghHealthEl = null;
  let _built = false;
  const _pendingShow = [];
  // ★ A 区默认面板
  var _defaultPanelId = 'kope-a';

  // ── inbox badge state (gaea-host 直管 WS，独立于 iframe 生命周期) ──
  var _inboxUnread = 0;
  var _inboxWs = null;
  var _inboxDoerID = '';
  var _inboxReconnectTimer = null;
  var _inboxReconnectDelay = 0;   // 指数退避（5s×2 封顶 30s），连上清零
  var _inboxHidden = false;       // 主窗口不可见 → 节能（断 WS + 60s 轮询求和）
  var _inboxBgPollTimer = null;
  var _inboxVisBound = false;
  var _inboxBadgeEl = null;
  var _inboxBtnEl = null;
  // ★ inbox 多开共享总线客户端表（多开实例零自建连接，推送/未读全走本窗唯一 WS）
  var _dmClients = [];

  // ---- ctx factory ----
  function makeCtx(id) {
    return {
      bridge: bridge,
      monaco: window.qqqEditor || null,
      state: (window.qgs && window.qgs.simple)
        ? window.qgs.simple(id, { cloud: true })
        : { get(){return Promise.resolve(null);}, set(){return Promise.resolve(false);} },
      onCommand(cmd, data) {
        document.dispatchEvent(new CustomEvent('qqq-command', { detail: { cmd, ...(data||{}) } }));
      },
    };
  }

  // ---- Build DOM ----
  function build(mount) {
    _hostEl = mount;
    _hostEl.innerHTML = '';
    _hostEl.style.cssText = 'height:100%; display:flex; flex-direction:column; overflow:hidden;';

    // ★ A 区切换已移至菜单行2 "qqq" hover 下拉。此处不再渲染 <select>。

    // Tab bar moved to menu row 2 (qqq-goods-bar)
    _tabBarEl = document.getElementById('qqq-goods-bar');

    _contentEl = document.createElement('div');
    _contentEl.className = 'gaea-panel-body';
    _contentEl.style.cssText = 'flex:1; overflow:hidden; position:relative;';
    _hostEl.appendChild(_contentEl);

    // ★ GH Health 商标位 — A 区固定底部，独立于任何 goods
    _ghHealthEl = document.createElement('div');
    _ghHealthEl.className = 'gaea-gh-health';
    _ghHealthEl.textContent = 'GH HEALTH';
    _ghHealthEl.style.cssText = 'flex:0 0 auto; text-align:center; padding:9px 0; font-size:9px; opacity:0.5; cursor:pointer; font-family:Tahoma,sans-serif,Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,qd-emoji;';
    _ghHealthEl.addEventListener('click', function () {
      var br = window.qqqideBridge;
      if (br && br.shell && br.shell.openExternal) {
        br.shell.openExternal('https://www.gh555.com/gaea/d/qqqide');
      }
    });
    _hostEl.appendChild(_ghHealthEl);

    _built = true;

    _renderBrandMenu();
    _initInboxWS();

    const pending = _pendingShow.splice(0);
    pending.forEach(id => show(id));
    // （roam tab 由 tab-manager 自管：init 硬创建 + 关闭/ResizeObserver 自愈——此处无需兜底）
  }

  // ---- Tab bar (renders into menu row 2 toolbar) ----
  // ★ 菜单行2 仅 search / git 按钮（均无 A 区面板，点不切换 A 区）

  // ★ 收藏夹按钮（core/floor-favs.js）——goods 组尾入栏（inbox 之后）
  var _favBtnEl = null;
  function _favTipApply(btn) {
    try { btn.title = window._i ? window._i('fav.tip', '收藏夹') : '收藏夹'; } catch (_) { btn.title = '收藏夹'; }
  }
  function _renderFavButton() {
    var btn = document.createElement('button');
    btn.className = 'gaea-tab-btn qqq-goods-btn qqq-fav-btn';
    btn.textContent = '\u2605';
    btn.style.cssText =
      'height:22px; padding:0 8px; margin:0 1px; border:1px solid var(--border-color); border-radius:3px;' +
      'background:transparent;' +
      'color:var(--text-primary);' +
      'transition: background 0.15s;';
    _favTipApply(btn);
    btn.addEventListener('click', function () {
      try { if (window.qqqFloorFavs && window.qqqFloorFavs.open) window.qqqFloorFavs.open(); } catch (_) { }
    });
    _tabBarEl.appendChild(btn);
    _favBtnEl = btn;
  }
  window.addEventListener('qqq-lang-change', function () { if (_favBtnEl) _favTipApply(_favBtnEl); });

  // ★ 我的分享按钮（core/my-shares.js）——★ 右侧、无文字、只一枚手绘实心分享图形
  //   （★ 是实心字重，空心三环并排会轻一档 → 用 act-share-on；图标只认 qqq-icons 唯一源）
  var _mysBtnEl = null;
  function _mysTipApply(btn) {
    try { btn.title = window._i ? window._i('ai.share.tabMine', '我的分享') : '我的分享'; } catch (_) { btn.title = '我的分享'; }
  }
  function _renderMySharesButton() {
    var btn = document.createElement('button');
    btn.className = 'gaea-tab-btn qqq-goods-btn qqq-mys-btn';
    btn.dataset.gaeaId = 'mys';   // 菜单行2 收纳机器按它认件（shell-menu-fit ORDER）
    btn.style.cssText =
      'height:22px; padding:0 8px; margin:0 1px; border:1px solid var(--border-color); border-radius:3px;' +
      'background:transparent; color:var(--text-primary); transition: background 0.15s;' +
      'display:inline-flex; align-items:center;';
    var ic = document.createElement('span');
    ic.className = (window.qqqIcons ? window.qqqIcons.cls('act-share-on') : 'qqi qqi-act-share-on');
    ic.style.fontSize = '15px';
    btn.appendChild(ic);
    _mysTipApply(btn);
    btn.addEventListener('click', function () {
      try { if (window.qqqMyShares && window.qqqMyShares.open) window.qqqMyShares.open(); } catch (_) { }
    });
    _tabBarEl.appendChild(btn);
    _mysBtnEl = btn;
  }
  window.addEventListener('qqq-lang-change', function () { if (_mysBtnEl) _mysTipApply(_mysBtnEl); });

  function renderTabBar() {
    if (!_tabBarEl) return;
    // ★ 2026-08-18 / 2026-09-27: 重建前清理 kmd·qmd 按钮残留 tooltip（hover 中切换 goods 会销毁按钮，tip 不残留）
    var _ktipOlds = document.querySelectorAll('.qqq-roam-tip[data-owner="kmd-btn"], .qqq-roam-tip[data-owner="qmd-btn"]');
    for (var _to = 0; _to < _ktipOlds.length; _to++) _ktipOlds[_to].remove();
    _tabBarEl.innerHTML = '';
    var toolbarIds = ['search', 'git', 'kmd', 'qmd', 'dsecret']; // qmd 2026-09-08 ConPTY 真终端（Win10 1809+）
    for (var ti = 0; ti < toolbarIds.length; ti++) {
      var id = toolbarIds[ti];
      if (!goods.has(id)) continue;
      var def = goods.get(id);
      var btn = document.createElement('button');
      btn.className = 'gaea-tab-btn qqq-goods-btn';
      // ★ goods 品牌名恒原文直读（全小写品牌名铁律——不参与 i18n；曾包 _i 动态键 goods.{id}.title 致控制台 Missing 连刷）
      btn.textContent = def.title || id;
      btn.dataset.gaeaId = id;
      btn.title = def.title || id;
      btn.style.cssText =
        'height:22px; padding:0 10px; margin:0 1px; border:1px solid var(--border-color); border-radius:3px;' +
        'background:transparent;' +
        'color:var(--text-primary);' +
        'transition: background 0.15s;';
      (function (gid) {
        btn.addEventListener('click', function () { open(gid); });
      })(id);
      // ★ 2026-08-18 / 2026-09-27: kmd·qmd 按钮 hover 召回提示（x 键双语义：短按→kmd / 长按→qmd）
      //   长文分多行（.qqq-tip-multi）+ 更大字号；同 Roam 标签 .qqq-roam-tip 体系
      if (id === 'kmd' || id === 'qmd') {
        (function (gid, btnEl, tipKey, tipFb) {
          btnEl.removeAttribute('title'); // 原生延迟 tooltip 会与自定义 tip 叠加，去掉
          var tip = null;
          function showTip() {
            if (!tip) {
              tip = document.createElement('div');
              tip.className = 'qqq-roam-tip qqq-tip-multi';
              tip.dataset.owner = gid + '-btn';
              document.body.appendChild(tip);
            }
            // 每次显示现算（语言切换后 hover 不留旧语言快照）
            tip.textContent = window._i ? window._i(tipKey, tipFb) : tipFb;
            var r = btnEl.getBoundingClientRect();
            tip.style.display = 'block';
            tip.style.left = Math.max(4, Math.min(r.left, window.innerWidth - tip.offsetWidth - 4)) + 'px';
            var below = r.bottom + 8;
            tip.style.top = (below + tip.offsetHeight > window.innerHeight - 4 && r.top - tip.offsetHeight - 8 > 0)
              ? (r.top - tip.offsetHeight - 8) + 'px'
              : below + 'px';
          }
          function hideTip() { if (tip) tip.style.display = 'none'; }
          btnEl.addEventListener('mouseenter', showTip);
          btnEl.addEventListener('mouseleave', hideTip);
        })(id, btn, id === 'kmd' ? 'shell.goods.kmdXTip' : 'shell.goods.qmdXTip',
          id === 'kmd'
            ? '短按 x 键打开一个新 kmd，按之前可选中 Roam 文件或文件夹，以带上该文件或文件夹路径。'
            : '长按 x 键打开一个新 qmd，按之前可选中 Roam 文件或文件夹，以带上该文件或文件夹路径。');
      }
      _tabBarEl.appendChild(btn);
    }

    // inbox 按钮 — 带未读徽章
    if (goods.has('inbox')) {
      _renderInboxButton();
    }

    // ★ 收藏夹按钮 — goods 组尾（core/floor-favs.js 窗口；点开全窗居中悬浮收藏夹）
    _renderFavButton();

    // ★ 我的分享 — ★ 右侧（core/my-shares.js；对话分享 + 页面发布 的统一清单）
    _renderMySharesButton();

    // qqq 按钮（core/qqq-tools.js）— help 左边：hover 下拉 = 老项目侧边按钮组移植
    //   （Savor/Paste/Video Url/export doc/Pure/export Zip；必须在 help 挂载之前调用）
    if (window.qqqToolsMenu && typeof window.qqqToolsMenu.mount === 'function') {
      window.qqqToolsMenu.mount(_tabBarEl);
    }

    // help 按钮 — inbox 右边（core/help-menu.js；hover 三行菜单 contact / video / community）
    if (window.qqqHelpMenu && typeof window.qqqHelpMenu.mount === 'function') {
      window.qqqHelpMenu.mount(_tabBarEl);
    }

    // ★ 菜单行2 收纳机器联动（core/shell-menu-fit.js）：重建后重同步
    //   （已收纳项重新隐藏 + ⋯ 重挂定位于 ★ 前——innerHTML 清空会带走 ⋯ 节点）
    if (window.qqqMenuFit && typeof window.qqqMenuFit.refresh === 'function') window.qqqMenuFit.refresh();
  }

  // ═══════════════════════════════════════════════════════════════
  // ★ A 区 pin 宽度（goods 声明 pinW 时: 切入即 pin 该宽度, 切走还原用户偏好）
  //   偏好存 only.sq3 key `pin.savedW.{id}`; A 宽一切变更经 shell qqqAZone（_shClampAzoneW 闭环）
  //   场景自洽: 崩溃于 pin 会话 → savedW 保留, 重启 restore 活跃 goods 后切走即还原;
  //   崩溃于切入前（aZoneActive 未及持久化）→ 任意后续 show() 惰性 heal 还原
  // ═══════════════════════════════════════════════════════════════
  var _pinGen = 0; // 令牌: 快速切走又切回时, 旧 leave 的异步还原不得覆盖新 pin
  function _pinOf(id) {
    const d = goods.get(id);
    return (d && typeof d.pinW === 'number' && d.pinW > 0) ? d.pinW : 0;
  }
  function _pinKey(id) { return 'pin.savedW.' + id; }
  function _pinDB() {
    const root = window._workspaceRoot || _folderFromUrl();
    if (!root || !window.qgs || typeof window.qgs.project !== 'function') return null;
    try { return window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' }); } catch (_) { return null; }
  }
  // ★ w 必须由调用方在 setW(pinW) 之前同步捕获——异步回调内读 getW() 已被 pin 污染
  //   （实锤: 进入 solar 的异步 db.get resolve 时 A 区已同步变 300 → savedW=300 坏数据 → 切走还原 300, 用户偏好丢失）
  function _pinSavePref(id, w) {
    if (!(w > 0)) return;
    const db = _pinDB(); if (!db) return;
    const pinW = _pinOf(id);
    db.get(_pinKey(id)).then(function (v) {
      // 仅首次记录; 坏数据（误存 pin 宽: 旧版污染或崩溃窗口遗留）→ 以进入前真实宽度覆盖（自愈）
      if (v === null || v === undefined ||
        (typeof v === 'number' && pinW > 0 && Math.round(v) === Math.round(pinW))) {
        db.set(_pinKey(id), Math.round(w)).catch(function () {});
      }
    }).catch(function () {});
  }
  function _pinRestorePref(id, gen) {
    const db = _pinDB(); if (!db) return;
    db.get(_pinKey(id)).then(function (v) {
      if (gen !== _pinGen) return; // 期间又 pin/leave 过 → 让位新操作
      db.set(_pinKey(id), null).catch(function () {}); // 取即删（null=删）
      // v === pinW = 坏数据（曾把 pin 宽误存为偏好）→ 只清不还原: 当前宽即 pin 附近, 还原零意义且会拉回用户已拖出的宽度
      if (typeof v === 'number' && v > 0 && v !== _pinOf(id) && window.qqqAZone) {
        try { window.qqqAZone.setW(v); } catch (_) {}
      }
    }).catch(function () {});
  }
  var _pinSessId = null; // 当前 pin 会话（非空 = A 宽被 goods 锁定: sash 禁拖 + resize 自动回 pin）
  function _pinActive() { return _pinSessId !== null; }
  function _pinEnter(id) {
    if (!_pinOf(id) || !window.qqqAZone) return;
    var w = 0;
    try { w = window.qqqAZone.getW(); } catch (_) {} // ★ pin 前同步捕获（顺序关键: 此后 setW 立即污染 getW）
    _pinSavePref(id, w); // 仅首次 / 坏数据覆盖
    try { window.qqqAZone.setW(_pinOf(id)); } catch (_) {}
    _pinGen++; // 失效一切在途 leave 还原
    _pinSessId = id;
    _pinSyncSash();
    window.addEventListener('resize', _pinOnResize);
  }
  function _pinLeave(id) {
    if (!_pinOf(id)) return;
    var g = ++_pinGen;
    _pinSessId = null;
    _pinSyncSash();
    window.removeEventListener('resize', _pinOnResize);
    _pinRestorePref(id, g);
  }
  // ★ pin 会话期间 A 宽锁定: 窗口缩放后自动回 pin（物理不足被 clamp 让位结构）
  var _pinResizeT = null;
  function _pinOnResize() {
    if (!_pinSessId) return;
    if (_pinResizeT) clearTimeout(_pinResizeT);
    _pinResizeT = setTimeout(function () {
      _pinResizeT = null;
      if (_pinSessId && window.qqqAZone) {
        try { window.qqqAZone.setW(_pinOf(_pinSessId)); } catch (_) {}
      }
    }, 150);
  }
  // 唯一 sash 显隐判定: pin 会话 或 null 折叠 → 藏 A|X sash（A 宽不可拖）
  function _pinSyncSash() {
    var sash = _nullSashEl();
    if (sash) sash.style.display = (_pinActive() || _azoneNull) ? 'none' : '';
  }
  // 惰性 heal: 活跃 goods 无 pinW 但库内残留 pin.savedW.*（崩溃遗留）→ 还原并清理
  function _pinHealLeftover() {
    if (!window.qqqAZone) return;
    const db = _pinDB(); if (!db) return;
    var g = _pinGen;
    goods.forEach(function (def, id) {
      if (!_pinOf(id)) return;
      if (id === _activeId) return; // 活跃 pin 会话中: 由 _pinEnter/_pinLeave 管, 不干预
      db.get(_pinKey(id)).then(function (v) {
        var still = (g === _pinGen); // 期间发生 pin/leave → 只清残留不还原（让位新操作）
        if (still && typeof v === 'number' && v > 0 && v !== _pinOf(id)) {
          // v===pinW = 坏数据（误存 pin 宽）→ 只清不还原
          try { window.qqqAZone.setW(v); } catch (_) {}
        }
        db.set(_pinKey(id), null).catch(function () {});
      }).catch(function () {});
    });
  }

  // ═══════════════════════════════════════════════════════════════
  // ★ A 区 null（qqq 下拉第三成员）: 整区折叠消失 → X/AI 获得空间。
  //   折叠 = 纯视图层（shell-base.css .qqq-collapsed !important 归零宽度）：
  //   不动 _shLayoutState、不打断 goods pin 会话 → 退出/切走天然回到折叠前宽度（零快照结构保证）；
  //   折叠中切走 pin goods（solar）仍走 _pinLeave 还原用户偏好。
  //   状态持久化 only.sq3 `editor.aZoneNull`（崩溃零残留: 纯视图态, 重启 restore 后按标记重建）。
  // ═══════════════════════════════════════════════════════════════
  var _azoneNull = false;

  function _nullAEl() { return document.getElementById('qqq-a-zone'); }
  function _nullSashEl() { return document.querySelector('[data-sash="a-right"]'); }

  function _nullPersist() {
    try {
      var db = _pinDB();
      if (db) db.set('editor.aZoneNull', _azoneNull ? 1 : null).catch(function () {});
    } catch (_) {}
  }

  function _nullSet(collapsed) {
    if (!!_azoneNull === !!collapsed) return;
    _azoneNull = !!collapsed;
    var el = _nullAEl();
    if (el) el.classList.toggle('qqq-collapsed', collapsed);
    _pinSyncSash(); // 唯一 sash 判定: null 折叠 或 pin 会话 → 藏 A|X sash（防拖半折叠/拖破 pin）
    // 退出: 重钳制 + 持久化（折叠期间窗口缩放可能使旧宽越出 [min,max] 结构界, setW 走 _shClampAzoneW 收口）
    if (!collapsed && window.qqqAZone) {
      try { window.qqqAZone.setW(window.qqqAZone.getW()); } catch (_) {}
    }
    _nullPersist();
  }

  function _nullToggle() { _nullSet(!_azoneNull); }

  // ---- Show ----
  function show(id) {
    if (!goods.has(id)) return;
    if (_azoneNull) _nullSet(false); // null 折叠态切任何 goods → 先还原 A 区
    if (!_built) { if (!_pendingShow.includes(id)) _pendingShow.push(id); return; }
    const prevId = _activeId;
    if (prevId !== id && prevId && _pinOf(prevId)) _pinLeave(prevId); // ★ 切走 pin goods → 还原用户偏好

    // Hide current
    if (_activeId && instances.has(_activeId)) {
      const inst = instances.get(_activeId);
      if (inst.iframe) inst.iframe.style.display = 'none';
      if (inst.el) inst.el.style.display = 'none';
    }

    // Create instance if first time
    if (!instances.has(id)) {
      const def = goods.get(id);
      const ctx = makeCtx(id);
      const inst = { services: new Map(), tabs: new Map(), destroy: null };

      // --- panel (A zone) ---
      const panelDef = def.panel || {};
      const panelBuild = panelDef.build || panelDef.render || def.build || def.render;
      const panelUrl = panelDef.url || def.url;

      if (panelUrl) {
        const iframe = document.createElement('iframe');
        iframe.src = panelUrl;
        iframe.style.cssText = 'width:100%; height:100%; border:none; overflow:hidden;';
        iframe.setAttribute('frameborder', '0');
        _contentEl.appendChild(iframe);
        inst.iframe = iframe;
      } else if (typeof panelBuild === 'function') {
        const el = document.createElement('div');
        el.style.cssText = 'width:100%; height:100%; overflow:hidden;';
        _contentEl.appendChild(el);
        inst.el = el;
        inst.destroy = panelBuild(el, ctx) || null;
      }

      // --- services ---
      if (def.services && typeof def.services === 'object') {
        Object.keys(def.services).forEach(svcName => {
          const svc = def.services[svcName];
          if (typeof svc.start === 'function') {
            try { svc.start(ctx); } catch(e) { console.warn('[gaea-host] service start error:', svcName, e); }
          }
          inst.services.set(svcName, svc);
        });
      }

      // --- tabs (X zone gaea group) ---
      if (def.tabs && typeof def.tabs === 'object' && window.qqqTabs) {
        Object.keys(def.tabs).forEach(tabId => {
          const tabDef = def.tabs[tabId];
          if (typeof tabDef.build === 'function') {
            const tab = window.qqqTabs.addGaeaTab(tabId, tabDef.title || tabId, tabDef.build, { closable: tabDef.closable !== false });
            if (tab) inst.tabs.set(tabId, tab);
          }
        });
      }

      // --- commands ---
      if (Array.isArray(def.commands)) {
        def.commands.forEach(cmd => {
          if (typeof def[cmd] === 'function') {
            document.addEventListener('qqq-command', (e) => {
              if (e.detail && e.detail.cmd === cmd) { try { def[cmd](ctx); } catch(ex) { /* ignore */ } }
            });
          }
        });
      }

      // --- provides / uses (reserved, no-op for now) ---
      inst._provides = def.provides || [];
      inst._uses = def.uses || [];

      instances.set(id, inst);
    }

    // Show target
    const inst = instances.get(id);

    // ★ 确保 X 区 gaea tabs 存在（首次注册 / 被关闭后重建 / 竞态修复）
    if (window.qqqTabs) {
      const def2 = goods.get(id);
      if (def2 && def2.tabs && typeof def2.tabs === 'object') {
        const gaeaGrp = window.qqqTabs.getGaeaGroup ? window.qqqTabs.getGaeaGroup() : null;
        Object.keys(def2.tabs).forEach(tabId => {
          const alreadyInDOM = gaeaGrp && gaeaGrp.tabs && gaeaGrp.tabs.some(function(t) { return t.gaeaId === tabId; });
          if (alreadyInDOM) return;
          const tabDef = def2.tabs[tabId];
          if (typeof tabDef.build === 'function') {
            var ct = window.qqqTabs.addGaeaTab(tabId, tabDef.title || tabId, tabDef.build, { closable: tabDef.closable !== false });
            if (ct) inst.tabs.set(tabId, ct);
          }
        });
      }
    }

    if (inst.iframe) inst.iframe.style.display = '';
    if (inst.el) inst.el.style.display = '';

    _activeId = id;
    if (prevId !== id && _pinOf(id)) _pinEnter(id); // ★ 切入 pin goods → 记偏好 + pin
    _pinHealLeftover();
    renderTabBar();
    _renderBrandMenu();
    _persistActive();
  }

  // ---- Open (manifest-driven routing, 2026-07-14) ----
  // 统一入口：根据 goods manifest 自动路由到 panel(A区) 或 tabs(X区)。
  // 消费者只需调 qqqGaea.open(id, opts)，不再硬编码 show()/addGaeaTab()。
  // opts.questId / opts.panelId — 透传给动态 tab 创建（如 conv 每 quest 独立标签）。
  function open(id, opts) {
    opts = opts || {};
    if (!goods.has(id)) return false;
    var def = goods.get(id);

    // ★ opener 路由（2026-08-12, kmd 例外：X 区 file 分组 custom tab，非 gaea 分组）
    //   goods 声明 opener 函数 → 完全接管打开行为，优先于 panel/tabs 路由
    if (typeof def.opener === 'function') {
      // opts 透传给 opener（如 dsecret 的 focusProject：qoast「去处理」带项目名落地）
      try { return def.opener(makeCtx(id), opts); } catch (e) { return false; }
    }

    // ① Panel 路由（A 区）
    if (def.panel && (def.panel.build || def.panel.url || def.panel.render)) {
      show(id);
    }

    // ② Tab 路由（X 区 gaea 分组）— 静态 tabs（manifest 声明）
    if (def.tabs && typeof def.tabs === 'object' && window.qqqTabs) {
      var gaeaGrp = window.qqqTabs.getGaeaGroup ? window.qqqTabs.getGaeaGroup() : null;
      var tabIds = Object.keys(def.tabs);
      var _born = null;   // 本次 open 新建的 tab
      for (var ti = 0; ti < tabIds.length; ti++) {
        var tid = tabIds[ti];
        var tabDef = def.tabs[tid];
        if (typeof tabDef.build !== 'function') continue;
        var already = gaeaGrp && gaeaGrp.tabs && gaeaGrp.tabs.some(function (t) { return t.gaeaId === tid; });
        if (already) {
          // ★ multi 语义：声明 multi 的 tab 抛弃单例——每次 open = 再开一个新实例
          //   （search 与 kmd「一律新建」同语义；旧行为「已存在即无操作」使菜单按钮点击没反应）
          if (tabDef.multi === true) {
            _born = window.qqqTabs.addGaeaTab(tid, tabDef.title || tid, tabDef.build, { closable: tabDef.closable !== false, multi: true });
          }
          continue;
        }
        _born = window.qqqTabs.addGaeaTab(tid, tabDef.title || tid, tabDef.build, { closable: tabDef.closable !== false });
      }
      // 激活兜底（单例语义：已有 tab 被回头激活；multi 新建已由 addGaeaTab 激活——不得再抢）
      if (!_born && tabIds.length > 0 && gaeaGrp) {
        var g2 = window.qqqTabs.getGaeaGroup ? window.qqqTabs.getGaeaGroup() : gaeaGrp;
        var ft = g2 && g2.tabs && g2.tabs.find(function (t) { return t.gaeaId === tabIds[0]; });
        if (ft && g2.activeTabId !== ft.id) {
          window.qqqTabs.activateTab(g2, ft.id);
        }
      }
    }

    // ③ 动态 tab（provides 声明 'tab:xxx'，每 quest 独立标签）
    //    由消费者（如 AI 面板「管理」按钮）自行调用 addGaeaTab，
    //    本函数仅做路由提示。

    return true;
  }

  function _folderFromUrl() {
    var m = window.location.search.match(/[?&]folder=([^&]+)/);
    if (m) {
      try { return decodeURIComponent(m[1]).replace(/\\/g, '/').replace(/\/$/, ''); }
      catch (_) { }
    }
    return null;
  }

  function _persistActive() {
    try {
      var root = window._workspaceRoot || _folderFromUrl();
      if (!root || !_activeId || !window.qgs || typeof window.qgs.project !== 'function') return;
      var db = window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' });
      if (db) db.set('editor.aZoneActive', _activeId).catch(function () { });
    } catch (_) { }
  }

  function _restoreActive() {
    try {
      var root = window._workspaceRoot || _folderFromUrl();
      if (!root || !window.qgs || typeof window.qgs.project !== 'function') return;
      var db = window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' });
      if (!db) return;
      db.get('editor.aZoneNull').then(function (nz) {
        return db.get('editor.aZoneActive').then(function (savedId) {
          return { nz: !!nz, savedId: savedId };
        });
      }).then(function (r) {
        var shown = false;
        // 仅恢复拥有 panel 的 goods（纯 process 类 goods 不进入 A 区）
        if (r.savedId && typeof r.savedId === 'string' && goods.has(r.savedId) && _hasPanel(r.savedId)) {
          show(r.savedId); shown = true;
        } else if (_defaultPanelId && goods.has(_defaultPanelId) && _hasPanel(_defaultPanelId)) {
          show(_defaultPanelId); shown = true; // 回退到默认面板
        }
        // null 折叠标记 → goods show 完成后补折叠（纯视图层, 不打断其 pin 会话）
        if (shown && r.nz) setTimeout(function () { _nullSet(true); }, 0);
      }).catch(function () { });
    } catch (_) { }
  }

  // ★ 判断 goods 是否有 A 区面板能力
  function _hasPanel(id) {
    var def = goods.get(id);
    if (!def) return false;
    return !!(def.panel && (def.panel.url || def.panel.build || def.panel.render));
  }

  // ★ 列出所有有 A 区面板能力的 goods（供切换器使用）
  function listPanelGoods() {
    var result = [];
    goods.forEach(function (def, id) {
      if (_hasPanel(id)) result.push({ id: id, title: def.title || id });
    });
    return result;
  }

  // ═══════════════════════════════════════════════════════════════════
  // inbox — 工具栏按钮 + WS 未读徽章 (gaea-host 直管，独立于 iframe)
  // ═══════════════════════════════════════════════════════════════════

  function _renderInboxButton() {
    if (!_tabBarEl) return;
    // 去重：已存在则仅更新徽章
    if (_inboxBtnEl && _inboxBtnEl.parentNode === _tabBarEl) {
      _updateInboxBadge();
      return;
    }

    var btn = document.createElement('button');
    btn.className = 'gaea-tab-btn qqq-inbox-btn';
    btn.textContent = 'inbox';
    btn.title = 'inbox';
    btn.style.cssText =
      'height:22px; padding:0 10px; margin:0 1px; border:1px solid var(--border-color); border-radius:3px;' +
      'background:transparent; color:var(--text-primary); font-size:12px; cursor:pointer;' +
      'transition: background 0.15s; position:relative;';
    btn.addEventListener('click', function () {
      _inboxUnread = 0;
      _updateInboxBadge();
      open('inbox');
    });

    // Badge element
    var badge = document.createElement('span');
    badge.className = 'qqq-inbox-badge';
    badge.id = 'qqq-inbox-badge';
    badge.textContent = '';
    badge.style.cssText =
      'display:none; position:absolute; top:-7px; right:-9px; min-width:17px; height:17px;' +
      'padding:0 5px; background:#dc322f; color:#fff; font-size:10px; font-weight:700;' +
      'line-height:17px; text-align:center; border-radius:9px; pointer-events:none;' +
      'box-shadow:0 1px 3px rgba(0,0,0,0.2);';
    btn.appendChild(badge);

    _tabBarEl.appendChild(btn);
    _inboxBtnEl = btn;
    _inboxBadgeEl = badge;
    _updateInboxBadge();
  }

  function _updateInboxBadge() {
    if (!_inboxBadgeEl) return;
    if (_inboxUnread > 0) {
      _inboxBadgeEl.style.display = '';
      _inboxBadgeEl.textContent = _inboxUnread > 99 ? '99+' : String(_inboxUnread);
      // Pulse animation
      _inboxBadgeEl.style.animation = 'none';
      void _inboxBadgeEl.offsetWidth;
      _inboxBadgeEl.style.animation = 'qqqInboxPulse 0.3s ease-out';
    } else {
      _inboxBadgeEl.style.display = 'none';
      _inboxBadgeEl.textContent = '';
    }
  }



  // ═══════════════════════════════════════════════════════════════════
  // inbox 多开共享总线：一个窗口恒只有一条 inbox WS（本机），多开实例（中间/右侧）
  // 不再各自建连——推送、未读、缓存抹写全经本总线，徽章单一写者（本机）。
  //   实例 → 宿主: dm:hello / dm:bye / dm:state{convs,active} / dm:read{peer}
  //   宿主 → 实例: dm:push{kind,data} / dm:bus{state} / dm:read{peer} / dm:bg{conversations,groups}
  // 徽章口径 = 各实例未读表的并集（同 key 取 lastTime 新者）− 任一实例正在看的会话
  // ═══════════════════════════════════════════════════════════════════
  function _dmClient(src) {
    for (var i = 0; i < _dmClients.length; i++) { if (_dmClients[i].src === src) return _dmClients[i]; }
    return null;
  }
  function _dmDropClient(src) {
    for (var i = 0; i < _dmClients.length; i++) {
      if (_dmClients[i].src === src) { _dmClients.splice(i, 1); return; }
    }
  }
  function _dmBroadcast(msg) {
    for (var i = _dmClients.length - 1; i >= 0; i--) {
      try { _dmClients[i].src.postMessage(msg, '*'); }
      catch (_) { _dmClients.splice(i, 1); }   // 已销毁的 iframe → 当场除名（防僵尸源堆积）
    }
  }
  function _dmWsState() {
    if (!_inboxWs) return 'closed';
    if (_inboxWs.readyState === WebSocket.OPEN) return 'open';
    if (_inboxWs.readyState === WebSocket.CONNECTING) return 'connecting';
    return 'closed';
  }
  function _dmBadge() {
    if (!_dmClients.length) return;   // 无实例 → 徽章由推送自增（旧口径）
    // 踢尸：实例定期重报真值兼心跳，超 120s 无音讯 = iframe 已被销毁（无 pagehide 的境况）
    var _now = Date.now();
    for (var _di = _dmClients.length - 1; _di >= 0; _di--) {
      var _c0 = _dmClients[_di];
      if (_c0.ts && _now - _c0.ts > 120000) _dmClients.splice(_di, 1);
    }
    if (!_dmClients.length) return;
    var actives = {}, merged = {};
    _dmClients.forEach(function (c) {
      if (c.active) actives[c.active] = 1;
      var map = c.convs || {};
      Object.keys(map).forEach(function (k) {
        var e = map[k] || {}, cur = merged[k];
        if (!cur || String(e.lastTime || '') > String(cur.lastTime || '')) {
          merged[k] = { unread: e.unread || 0, lastTime: e.lastTime || '' };
        }
      });
    });
    var sum = 0;
    Object.keys(merged).forEach(function (k) { if (!actives[k]) sum += (merged[k].unread || 0); });
    _inboxUnread = sum;
    _updateInboxBadge();
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d.type !== 'string' || d.type.indexOf('dm:') !== 0) return;
    if (d.type === 'dm:hello') {
      var hc = _dmClient(e.source);
      if (!hc) { hc = { src: e.source, convs: {}, active: '', ts: 0 }; _dmClients.push(hc); }
      hc.ts = Date.now();
      try { e.source.postMessage({ type: 'dm:bus', state: _dmWsState() }, '*'); } catch (_) { }
      return;
    }
    if (d.type === 'dm:bye') { _dmDropClient(e.source); _dmBadge(); return; }
    var cl = _dmClient(e.source);
    if (!cl) { cl = { src: e.source, convs: {}, active: '', ts: 0 }; _dmClients.push(cl); }
    cl.ts = Date.now();
    if (d.type === 'dm:state') {
      cl.convs = d.convs || {};
      cl.active = d.active || '';
      _dmBadge();
      return;
    }
    if (d.type === 'dm:read') {
      // 一个实例读了 → 立刻从全表抹零（其余实例同刻变白）+ 广播其余实例刷新列表
      _dmClients.forEach(function (c) { if (c.convs && c.convs[d.peer]) c.convs[d.peer].unread = 0; });
      _dmBroadcast({ type: 'dm:read', peer: d.peer });
      _dmBadge();
    }
  });

  // ★ 节能：主窗口不可见 → 断 WS 长连接，60s REST 轮询只求和未读数（零长连接驻留）
  function _inboxIsHidden() {
    try { if (document.hidden) return true; } catch (_) {}
    return false;
  }
  function _inboxEnterBg() {
    if (_inboxHidden) return;
    _inboxHidden = true;
    if (_inboxReconnectTimer) { clearTimeout(_inboxReconnectTimer); _inboxReconnectTimer = null; }
    // ★ 安全关闭（2026-09-14）：CONNECTING 直接 close 会打 Chrome 噪音 → 只置废弃标记（onopen 自关）；仅 OPEN 才立即 close
    if (_inboxWs) {
      var _w = _inboxWs; _inboxWs = null;
      try { _w.onclose = null; } catch (_) {}
      try { _w._qqqDead = true; } catch (_) {}
      try { if (_w.readyState === WebSocket.OPEN) _w.close(); } catch (_) {}
    }
    _inboxStartBgPoll();
  }
  function _inboxExitBg() {
    if (!_inboxHidden) return;
    _inboxHidden = false;
    _inboxStopBgPoll();
    _initInboxWS();
  }
  function _inboxStartBgPoll() {
    _inboxStopBgPoll();
    _inboxBgPoll();
    // ★ 2026-10-02 请求治理：后台轮询 60s→120s（未读徽章 2 分钟精度足够；多后台窗口请求量减半）
    _inboxBgPollTimer = setInterval(_inboxBgPoll, 120000);
  }
  function _inboxStopBgPoll() {
    if (_inboxBgPollTimer) { clearInterval(_inboxBgPollTimer); _inboxBgPollTimer = null; }
  }
  function _inboxBgPoll() {
    var token = '';
    try { if (window.qqqLogin && window.qqqLogin.getAuthToken) token = window.qqqLogin.getAuthToken(); } catch (_) {}
    if (!token) return;
    // ★ 2026-10-02 请求治理：私聊+群未读聚合为一发（/api/dm/inbox）；服务端未升级（404）自动回退老两发
    fetch('https://cnk.gh555.com/api/dm/inbox', { headers: { 'Authorization': 'Bearer ' + token } })
      .then(function (r) {
        if (r.status === 404) throw new Error('legacy');
        return r.json();
      })
      .then(function (d) {
        if (!d) return;
        var sum = 0;
        if (d.conversations) d.conversations.forEach(function (cv) { sum += (cv.unread_count || 0); });
        if (d.groups) d.groups.forEach(function (g) { sum += (g.unread_count || 0); });
        _inboxUnread = sum;
        _updateInboxBadge();
        // 实例免自轮询：本机节能期只发一发，结果广播给全部 inbox 实例
        if (_dmClients.length) _dmBroadcast({ type: 'dm:bg', conversations: d.conversations || [], groups: d.groups || [] });
      })
      .catch(function (e) {
        if (e && e.message === 'legacy') _inboxBgPollLegacy(token);
      });
  }
  // 旧服务端回退路径（/api/dm/inbox 未上线时）：私聊、群各一发
  function _inboxBgPollLegacy(token) {
    fetch('https://cnk.gh555.com/api/dm/conversations', { headers: { 'Authorization': 'Bearer ' + token } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d.conversations) return;
        var sum = 0;
        d.conversations.forEach(function (cv) { sum += (cv.unread_count || 0); });
        _inboxUnread = sum;
        _updateInboxBadge();
        if (_dmClients.length) _dmBroadcast({ type: 'dm:bg', conversations: d.conversations });
      })
      .catch(function () {});
    // 群未读（q150 F16）：与私聊同通道求和
    fetch('https://cnk.gh555.com/api/group/list', { headers: { 'Authorization': 'Bearer ' + token } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d.groups) return;
        var sum = 0;
        d.groups.forEach(function (g) { sum += (g.unread_count || 0); });
        _inboxUnread = sum;
        _updateInboxBadge();
        if (_dmClients.length) _dmBroadcast({ type: 'dm:bg', groups: d.groups });
      })
      .catch(function () {});
  }

  function _initInboxWS() {
    if (!goods.has('inbox')) return;
    if (!_inboxVisBound) {
      _inboxVisBound = true;
      document.addEventListener('visibilitychange', function () {
        if (_inboxIsHidden()) _inboxEnterBg(); else _inboxExitBg();
      });
      if (_inboxIsHidden()) { _inboxEnterBg(); return; }  // 启动即最小化 → 直接节能
    }
    if (_inboxWs && _inboxWs.readyState === WebSocket.OPEN) return;

    function tryConnect() {
      var token = '';
      try {
        if (window.qqqLogin && window.qqqLogin.getAuthToken) {
          token = window.qqqLogin.getAuthToken();
        }
      } catch (_) {}
      if (!token) {
        // Not logged in yet — retry in 5s
        _inboxReconnectTimer = setTimeout(tryConnect, 5000);
        return;
      }

      // Parse doerID from JWT
      var did = '';
      try {
        var parts = token.split('.');
        if (parts.length === 3) {
          var payload = JSON.parse(atob(parts[1]));
          did = (payload.uid || payload.doer_id || '').replace(/^\+/,'');
        }
      } catch (_) {}
      if (!did) { _inboxReconnectTimer = setTimeout(tryConnect, 5000); return; }
      _inboxDoerID = did;

      var wsUrl = 'wss://cnk.gh555.com/ws?token=' + encodeURIComponent(token);
      var ws = _inboxWs = new WebSocket(wsUrl);

      ws.onopen = function () {
        // ★ 节能握手窗口废弃（2026-09-14）：CONNECTING 期间不 close（Chrome 噪音）→ 置标记，连上瞬间自关
        if (ws._qqqDead) { try { ws.close(); } catch (_) {} return; }
        _inboxReconnectDelay = 0;
        ws.send(JSON.stringify({ type: 'sub', ch: 'inbox:' + _inboxDoerID }));
        // 投放面推送：同一条长连接上多订一个只读频道（活动区换脸几秒内生效；轮询仍作兜底）
        ws.send(JSON.stringify({ type: 'sub', ch: 'act:global' }));
        _dmBroadcast({ type: 'dm:bus', state: 'open' });   // 实例据此把状态行改「已连接」
      };

      _inboxWs.onmessage = function (e) {
        try {
          var msg = JSON.parse(e.data);
          if (msg.type === 'dm_msg' && msg.data) {
            var dm = msg.data;
            _dmBroadcast({ type: 'dm:push', kind: 'dm', data: dm });
            // 有实例在场 → 徽章由实例真值（_dmBadge）单一写者；无实例（未开 inbox）才自增
            if (!_dmClients.length && dm.sender_id !== _inboxDoerID) {
              _inboxUnread++;
              _updateInboxBadge();
            }
          } else if (msg.type === 'act' && msg.ch === 'act:global') {
            try { document.dispatchEvent(new CustomEvent('qqq-act-push', { detail: msg.data || {} })); } catch (_) {}
          } else if (msg.type === 'group_msg' && msg.data) {
            _dmBroadcast({ type: 'dm:push', kind: 'group', data: msg.data });
            if (!_dmClients.length && msg.data.sender_id !== _inboxDoerID) {
              _inboxUnread++;
              _updateInboxBadge();
            }
          }
        } catch (_) {}
      };

      _inboxWs.onclose = function () {
        _inboxWs = null;
        _dmBroadcast({ type: 'dm:bus', state: 'closed' });
        if (_inboxHidden) return;  // 节能模式不重连（REST 轮询接管未读数）
        _inboxReconnectDelay = Math.min((_inboxReconnectDelay || 0) + 5000, 30000);
        _inboxReconnectTimer = setTimeout(tryConnect, _inboxReconnectDelay);
      };

      _inboxWs.onerror = function () { /* onclose follows */ };
    }

    tryConnect();
  }

  // ★ 菜单行2 "qqq" hover 下拉 — 现代化 A 区货物切换
  var _brandMenuEl = null;
  var _brandMenuHideTimer = null;
  var _brandMenuReady = false;

  function _renderBrandMenu() {
    if (_brandMenuReady) return;
    var brand = document.querySelector('.qqq-toolbar-brand');
    if (!brand) return;
    // ★ 零指示符、零延迟 — 像隐藏功能，hover 即弹出
    brand.addEventListener('mouseenter', function () {
      clearTimeout(_brandMenuHideTimer);
      _showBrandDropdown();
    });
    brand.addEventListener('mouseleave', function () {
      _brandMenuHideTimer = setTimeout(_hideBrandDropdown, 250);
    });
    _brandMenuReady = true;
  }

  function _showBrandDropdown() {
    // 防重入：已显示则跳过
    if (_brandMenuEl && _brandMenuEl.parentNode) return;
    if (_brandMenuEl) { _brandMenuEl.remove(); _brandMenuEl = null; }

    var brand = document.querySelector('.qqq-toolbar-brand');
    if (!brand) return;

    var panelGoods = listPanelGoods();
    var readyIds = ['kope-a', 'solar-house'];
    panelGoods = panelGoods.filter(function (g) { return readyIds.indexOf(g.id) !== -1; });
    if (panelGoods.length === 0) return;

    var dd = document.createElement('div');
    dd.className = 'qqq-brand-dropdown';

    for (var i = 0; i < panelGoods.length; i++) {
      var g = panelGoods[i];
      var row = document.createElement('div');
      row.className = 'qqq-brand-dd-item';
      row.textContent = g.title;
      row.dataset.gaeaId = g.id;
      if (!_azoneNull && g.id === _activeId) row.classList.add('active');
      row.addEventListener('click', function (e) {
        e.stopPropagation();
        show(this.dataset.gaeaId);
        _hideBrandDropdown();
      });
      dd.appendChild(row);
    }

    // ★ null —— A 区整区折叠（纯视图层, 宽度零改动 → 还原即回到折叠前偏好; 点击切换折叠/还原）
    var nrow = document.createElement('div');
    nrow.className = 'qqq-brand-dd-item qqq-brand-dd-null';
    nrow.textContent = 'null';
    nrow.title = (window._i ? window._i('shell.aZone.nullTip', '收起 A 区 / 点击还原') : '收起 A 区 / 点击还原');
    if (_azoneNull) nrow.classList.add('active');
    nrow.addEventListener('click', function (e) {
      e.stopPropagation();
      _nullToggle();
      _hideBrandDropdown();
    });
    dd.appendChild(nrow);

    dd.addEventListener('mouseenter', function () { clearTimeout(_brandMenuHideTimer); });
    dd.addEventListener('mouseleave', function () { _brandMenuHideTimer = setTimeout(_hideBrandDropdown, 200); });

    var brandRect = brand.getBoundingClientRect();
    var toolbar = document.getElementById('qqq-toolbar');
    if (toolbar) {
      var toolbarRect = toolbar.getBoundingClientRect();
      dd.style.position = 'fixed';
      dd.style.top = toolbarRect.bottom + 'px';
      dd.style.left = brandRect.left + 'px';
    }

    document.body.appendChild(dd);
    _brandMenuEl = dd;

    requestAnimationFrame(function () {
      if (_brandMenuEl) _brandMenuEl.classList.add('open');
    });

    setTimeout(function () {
      document.addEventListener('click', _onDocClickForBrand, { once: true });
    }, 50);
  }

  function _hideBrandDropdown() {
    if (_brandMenuEl) {
      _brandMenuEl.classList.remove('open');
      var el = _brandMenuEl;
      _brandMenuEl = null;
      setTimeout(function () { if (el.parentNode) el.remove(); }, 180);
    }
  }

  function _onDocClickForBrand(e) {
    if (_brandMenuEl && !_brandMenuEl.contains(e.target)) {
      var brand = document.querySelector('.qqq-toolbar-brand');
      if (brand && !brand.contains(e.target)) {
        _hideBrandDropdown();
      }
    }
  }

  // 监听 A 区活性恢复事件（tab-manager 完成 restore 后触发）
  document.addEventListener('qqq-a-zone-restore', function () {
    setTimeout(_restoreActive, 500);
  });

  // ---- Register ----
  function register(def) {
    if (!def || !def.id) { console.warn('[gaea-host] register missing id'); return; }
    const id = def.id;

    // Normalize legacy format: {url} or {build} or {render} → panel
    if (!def.panel && (def.url || def.build || def.render)) {
      def.panel = {};
      if (def.url) def.panel.url = def.url;
      if (def.build) def.panel.build = def.build;
      if (def.render) def.panel.render = def.render;
    }

    // ---- Version compatibility check ----
    var protoVer = def.protoVer || 1; // default v1 if not declared
    if (protoVer > 2) {
      console.warn('[gaea-host] goods "' + id + '" requires proto v' + protoVer + ', host is v2. Skipping.');
      return;
    }

    goods.set(id, def);

    if (window.qqqAudio && def.audio) { window.qqqAudio.register(id, def); }

    // ★ 第一个注册的 panel goods → 自动展示。若默认面板后到 → 切换。
    if (!_activeId && !_pendingShow.length) {
      if (_hasPanel(id)) show(id);
    } else if (_defaultPanelId === id && _hasPanel(id) && _activeId !== id) {
      // 默认面板到达，且当前激活的不是默认面板 → 切换
      show(id);
    }
    if (_built) { renderTabBar(); _renderBrandMenu(); }
    // inbox goods → 启动 badge WS（无论 _built 与否）
    if (id === 'inbox') { _initInboxWS(); }
  }

  // ---- Remove (full teardown) ----
  function remove(id) {
    if (_pinOf(id)) _pinLeave(id);
    if (instances.has(id)) {
      const inst = instances.get(id);

      // Stop services
      inst.services.forEach((svc, name) => {
        if (typeof svc.stop === 'function') {
          try { svc.stop(); } catch(e) { console.warn('[gaea-host] service stop error:', name, e); }
        }
      });

      // Remove X-zone tabs
      if (window.qqqTabs) {
        inst.tabs.forEach((tab, tabId) => {
          try { window.qqqTabs.closeTab(0, tab.id); } catch(e) { /* ignore */ }
        });
      }

      // Tear down panel
      if (typeof inst.destroy === 'function') { try { inst.destroy(); } catch(e) { /* ignore */ } }
      if (inst.iframe && inst.iframe.parentNode) inst.iframe.parentNode.removeChild(inst.iframe);
      if (inst.el && inst.el.parentNode) inst.el.parentNode.removeChild(inst.el);

      instances.delete(id);
    }
    if (window.qqqAudio) { window.qqqAudio.unregister(id); }
    if (_activeId === id) {
      _activeId = null;
      const first = goods.keys().next().value;
      if (first) show(first);
    }

    renderTabBar();
    _renderBrandMenu();
  }

  // ---- Query ----}

  // ---- Query ----
  function list() { return Array.from(goods.values()); }
  function active() { return _activeId; }
  function get(id) { return instances.get(id) || null; }

  function next() {
    const ids = Array.from(goods.keys());
    if (ids.length < 2) return;
    const idx = ids.indexOf(_activeId);
    show(ids[(idx + 1) % ids.length]);
  }

  function prev() {
    const ids = Array.from(goods.keys());
    if (ids.length < 2) return;
    const idx = ids.indexOf(_activeId);
    show(ids[(idx - 1 + ids.length) % ids.length]);
  }

  // ---- Theme ----
  function syncTheme(dark) {
    instances.forEach((inst) => {
      if (inst.iframe && inst.iframe.contentWindow) {
        inst.iframe.contentWindow.postMessage({ type: 'qqqide-theme-change', dark }, '*');
      }
    });
  }
  if (window.qqqideTheme && window.qqqideTheme.onChange) {
    window.qqqideTheme.onChange(dark => syncTheme(dark));
  }

  // ---- Command routing (captain cards → cross-zone actions) ----
  document.addEventListener('qqq-command', (e) => {
    const cmd = e.detail && e.detail.cmd;
    if (!cmd) return;

    // qqq.q2 → activate roam tab in X zone
    if (cmd === 'qqq.q2' && window.qqqTabs) {
      const gaeaGrp = window.qqqTabs.getGaeaGroup();
      if (gaeaGrp) {
        const roamTab = gaeaGrp.tabs.find(t => t.gaeaId === 'roam');
        if (roamTab) {
          gaeaGrp.tabs.forEach(t => {
            if (t.btnEl) t.btnEl.classList.toggle('active', t === roamTab);
            if (t.paneEl) t.paneEl.classList.toggle('active', t === roamTab);
          });
          gaeaGrp.activeTabId = roamTab.id;
        }
      }
    }
  });

  // ---- Expose ----
  window.qqqGaea = {
    build, register, remove, show, open, list, active, get, next, prev, syncTheme,
    listPanelGoods: listPanelGoods,
    // ★ inbox 共享总线能力声明（dm-ui 据此决定「用本机唯一连接」还是自建 WS 兜底）
    dmBus: { version: 1 }
  };
})();
