// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tab-manager.js - QQQ Shell v2 tab group manager
//
// Up to 3 tab groups in X-upper area:
//   Group 0 (gaea): always visible, hosts roam / git / search tabs
//   Group 1 (file): appears when a file is opened, disappears when empty
//   Group 2 (file): appears on split-right, disappears when empty
//
// API: window.qqqTabs —— 完整导出清单见文件尾 window.qqqTabs 块；常用:
//   init(hostEl) · addGaeaTab(id,title,renderFn,opts) · openFile(filePath,opts)
//   openFileInRightGroup / openFileInLeftGroup / openFileCustomTab(id,title,build,opts)
//   splitRight() · closeTab(groupIdx,tabId) · activateTab(grp,tabId) · getGroups() · getGaeaGroup()
// ============================================================================
(function () {
  'use strict';

  // ★ 2026-09-04：宽度底线唯一源 = window.__LAYOUT_CONST（qqqide-theme.js §1b 注入），此处兜底
  const _LC = function () { return window.__LAYOUT_CONST || {}; };
  const MIN_W = _LC().PANEL_MIN || 123;    // 文件分组底线
  const MIN_GAEA = _LC().GAEA_MIN || 180;  // gaea 常驻分组底线（roam/git/search 内容密集，独立加宽）
  const MAX_GROUPS = 3;

  // ── ★ 文本编码徽标（2026-09-05 编码闭环 UI）：per-path 证据主进程 file-encoding.ts 持有，
  //    渲染层仅缓存 {enc,bom,pinned} 展示；徽标点击（tab 徽标 / 面包屑恒显徽标）→ 重解码/另存弹层
  //    ★ 2026-09-20（q318）：tab 右键「编码方案…」行删除——面包屑恒显徽标为唯一恒定入口（自带状态显示）
  const _ENC_UI = [
    { enc: 'utf8', label: 'UTF-8' },
    { enc: 'gbk', label: 'GBK' },
    { enc: 'gb18030', label: 'GB18030' },
    { enc: 'big5', label: 'Big5' },
    { enc: 'shiftjis', label: 'Shift-JIS' },
    { enc: 'windows1252', label: 'Windows-1252' },
    { enc: 'utf16le', label: 'UTF-16 LE' },
    { enc: 'utf16be', label: 'UTF-16 BE' },
  ];
  const _ENC_SAVEAS = ['utf8', 'gb18030', 'gbk', 'utf16le'];
  const _pathEnc = {};      // filePath → {enc,bom,pinned}
  let _encPopup = null;
  let _encStyleInjected = false;

  let hostEl = null;          // #qqq-x-upper
  const groups = [];          // [{ idx, type, el, barEl, contentEl, tabs[], activeTabId }]
  let _nextTabId = 1;
  let _activeTabMenu = null; // track open right-click context menu
  let _groupRatios = null;    // null=flex equal; {ratios:[0.3,0.7]} for proportional restore on resize
  let _resizeTimer = null;
  var _pinnedPaths = {};    // ★ 文档级 pin 真理（2026-08-16）：filePath → true = 已编辑过 → 正体（全分组一致）；未编辑 → 斜体预览
  var _deletedPaths = {};    // ★ 文件已删除缓存（2026-08-17）：filePath → true = 磁盘文件已删除，tab 显示灰色+删除线

  // ★ 2026-09-26 路径归一（唯一口径 = 正斜杠）：同一文件在系统里混用 \\ 与 / 两种写法
  //   （Roam 历史目录 / 加号下拉 / AI 面板链接 / timeline 回跳 / md 预览链接各有各的写法），
  //   旧实现 tab.filePath 直接拿原样字符串做严格相等 → 同一文件能开出两个 tab；
  //   _pinnedPaths/_deletedPaths/_pathEnc 也各存两份 → 星号/斜体/删除线状态分裂（同步不一致）。
  //   入口一次归一，全链路（对比/簿记/事件/持久化）同键。timeline / dirty 主进程存储 / 加号下拉早已此口径。
  function _fp(p) { return String(p == null ? '' : p).replace(/\\/g, '/'); }

  // ---- DOM builders ----
  function createGroupEl(type) {
    const g = document.createElement('div');
    g.className = 'qqq-tab-group';
    g.style.flex = '1 1 0';
    const minW = (type === 'gaea') ? MIN_GAEA : MIN_W;
    g.style.minWidth = minW + 'px';

    const bar = document.createElement('div');
    bar.className = 'qqq-tab-bar';

    const content = document.createElement('div');
    content.className = 'qqq-tab-content';

    g.appendChild(bar);
    g.appendChild(content);

    // Mouse wheel on tab bar -> switch tabs (★ throttled 100ms to prevent rapid-fire layout)
    var _wheelLast = 0;
    bar.addEventListener('wheel', e => {
      e.preventDefault();
      var now = Date.now();
      if (now - _wheelLast < 100) return;
      _wheelLast = now;
      const grp = groups.find(gr => gr.barEl === bar);
      if (!grp || grp.tabs.length < 2) return;
      const curIdx = grp.tabs.findIndex(t => t.id === grp.activeTabId);
      if (curIdx < 0) return;
      var next = e.deltaY > 0 ? curIdx + 1 : curIdx - 1;
      if (next < 0 || next >= grp.tabs.length) return;
      activateTab(grp, grp.tabs[next].id);
    }, { passive: false });

    return { el: g, barEl: bar, contentEl: content };
  }

  function createSashBetweenGroups() {
    const s = document.createElement('div');
    s.className = 'qqq-sash qqq-sash-v';
    s.setAttribute('data-sash', 'tab-group');
    return s;
  }

  // ---- Tab button ----
  // ★ 2026-10-03（q359 用户定案）：goods 标签图标映射（唯一表）——标签（gaeaId/customId）→ 手绘 SVG 图标名
  //   search/git/dsecret/inbox 四个 goods 标签前置小图标（去 emoji 后的可见图标；跨系统一致）
  //   inbox = 'mail-r'（12 网格像素台阶信封——12px 盒 @1:1 纯色实线零模糊；2026-10-04 f51 定案，旧 'mail' 16 网格细线版 12px 下全半透明）
  var TAB_ICON_MAP = { search: 'search', git: 'git', dsecret: 'shield', inbox: 'mail-r' };

  function createTabBtn(tab, grp) {
    const btn = document.createElement('button');
    btn.className = 'qqq-tab-btn';
    btn.dataset.tabId = tab.id;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'qqq-tab-name';
    nameSpan.textContent = tab.title;
    nameSpan.style.fontStyle = tab.preview ? 'italic' : 'normal';
    // ★ goods 标签图标：tab.icon 显式优先，否则按 TAB_ICON_MAP 自动解析（gaeaId/customId）
    var _tabIcon = tab.icon || TAB_ICON_MAP[tab.customId || tab.gaeaId];
    if (_tabIcon && window.qqqIcons && window.qqqIcons.has(_tabIcon)) {
      const ico = document.createElement('span');
      ico.className = 'qqq-tab-ico ' + window.qqqIcons.cls(_tabIcon);
      btn.appendChild(ico);
    }
    btn.appendChild(nameSpan);

    // ★ 编码徽标（2026-09-05）：点击 → 编码方案弹层（重新解码 / 另存转换）
    //   ★ 2026-09-20 修复：只为「文件 tab」建徽标——gaea/custom tab（Roam/search/git/kmd/mdview…）
    //     无编码语义，且曾因作者样式 display 覆盖 UA [hidden]{display:none} → 空徽标裸奔成
    //     「关闭按钮左边一个小空横框」，一旦开过编码弹层（样式注入）即全 tab 传染。
    if (tab.filePath && !tab.custom) {
      const encChip = document.createElement('span');
      encChip.className = 'qqq-enc-chip';
      encChip.hidden = true;
      encChip.addEventListener('click', e => {
        e.stopPropagation();
        openEncPopup(encChip, grp, tab);
      });
      btn.appendChild(encChip);
    }


    // close button (not on gaea-fixed tabs unless explicitly closable)
    if (tab.closable !== false) {
      const closeBtn = document.createElement('button');
      closeBtn.className = 'qqq-tab-close';
      closeBtn.textContent = '\u00D7';
      // ★ 2026-09-26: 硬编码英文 → i18n（data-i18n-title 保证切语言时同步刷新）
      closeBtn.setAttribute('data-i18n-title', 'editor.tabs.close');
      closeBtn.title = window._i ? window._i('editor.tabs.close', '关闭标签') : '关闭标签';
      closeBtn.addEventListener('click', e => {
        e.stopPropagation();
        closeTabById(grp, tab.id);
      });
      btn.appendChild(closeBtn);
    }

    btn.addEventListener('click', () => {
      activateTab(grp, tab.id);
    });

    // Right-click context menu: only for file groups (not gaea)
    // ★ 2026-08-18: custom tab（kmd 等）同样挂载——菜单支持在右/左组重开 + 关闭其他/关闭所有
    if (tab.filePath || tab.custom) {
      btn.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        showTabContextMenu(e, grp, tab);
      });
    }

    return btn;
  }

  // ---- Tab pane ----
  function createTabPane(tab) {
    const pane = document.createElement('div');
    pane.className = 'qqq-tab-pane';
    pane.dataset.tabId = tab.id;
    return pane;
  }

  // ---- Tab deleted state (file removed from disk) ----
  function _setTabDeleted(filePath, deleted) {
    filePath = _fp(filePath);   // ★ 路径归一（2026-09-26）
    var d = !!deleted;
    // ★ 快路径：状态未变，零 DOM 写（外部修改轮询每 5s 无条件调一次本函数——旧实现每次都重写 tab 标题 textContent）
    if (_deletedPaths[filePath] === d) {
      var same = true;
      for (const grp of groups) {
        if (grp.type !== 'file') continue;
        for (const t of grp.tabs) {
          if (t.filePath === filePath && !!t.deleted !== d) { same = false; break; }
        }
        if (!same) break;
      }
      if (same) return;
    }
    _deletedPaths[filePath] = d;
    // Update all tabs with this filePath
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) {
        if (t.filePath !== filePath) continue;
        t.deleted = !!deleted;
      }
    }
    // Refresh all matching tab buttons
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) {
        if (t.filePath !== filePath) continue;
        updateTabBtnTitle(t);
      }
    }
  }

  async function _checkFileDeleted(filePath) {
    // ★ 2026-09-26 纠错：桥全局名从未存在（preload 只暴露 qqqideBridge）——window.bridge 恒 undefined
    //   → 本检查自引入起一直早退 = 激活时「已删除」检测静默失效（editor.js 聚焦路径独撑）
    filePath = _fp(filePath);   // ★ 路径归一
    var _b = window.qqqideBridge;
    if (!filePath || !_b || !_b.fs || !_b.fs.stat) return;
    try {
      var st = await _b.fs.stat(filePath);
      var exists = !!(st && st.isFile);
      // Read current deleted state from any tab with this filePath
      var currentDeleted = false;
      for (const grp of groups) {
        if (grp.type !== 'file') continue;
        const t = grp.tabs.find(function(t2) { return t2.filePath === filePath; });
        if (t) { currentDeleted = !!t.deleted; break; }
      }
      if (!exists !== !currentDeleted) {
        _setTabDeleted(filePath, !exists);
      }
    } catch (_) { /* stat error (network issue) — don't change state */ }
  }

  // ★ 2026-09-26：文档级真理释放（pin/deleted/enc）——「最后一个同路径 tab 消失」唯一入口。
  //   两条消失路径必须同语义：①关闭（closeTabById）②预览位换文件（replaceFileInTab / 左/右组预览复用）。
  //   漏释放的后果：全部关干净后重开同一文件仍显示正体（pin 残留）/ 编码证据与删除标记张冠李戴。
  function _releaseDocStateIfLast(filePath) {
    filePath = _fp(filePath);   // ★ 路径归一
    if (!filePath) return;
    for (var _g of groups) {
      if (_g.type !== 'file') continue;
      if (_g.tabs.some(function (t) { return t.filePath === filePath; })) return;
    }
    delete _pinnedPaths[filePath];
    delete _deletedPaths[filePath];
    delete _pathEnc[filePath];
  }

  // ---- Activate tab ----
  function activateTab(grp, tabId) {
    // ★ 暂停旧活跃编辑器 layout（避免 display:none 时 Monaco 做无意义 layout）
    var oldTab = grp.tabs.find(function (t) { return t.id === grp.activeTabId; });
    if (oldTab && oldTab.filePath && window.qqqEditor && window.qqqEditor.suspendPaneLayout) {
      window.qqqEditor.suspendPaneLayout(oldTab.filePath, oldTab.paneEl);
    }

    grp.activeTabId = tabId;
    // update bar
    grp.barEl.querySelectorAll('.qqq-tab-btn').forEach(b => {
      b.classList.toggle('qqq-tab-active', b.dataset.tabId === String(tabId));
    });
    // update panes
    grp.contentEl.querySelectorAll('.qqq-tab-pane').forEach(p => {
      p.classList.toggle('qqq-tab-pane-active', p.dataset.tabId === String(tabId));
    });

    // ★ 恢复新活跃编辑器 layout（等下一帧 DOM 尺寸稳定后再 layout）
    var newTab = grp.tabs.find(function (t) { return t.id === tabId; });
    if (newTab && newTab.filePath && window.qqqEditor && window.qqqEditor.resumePaneLayout) {
      var _fp = newTab.filePath;
      var _pe = newTab.paneEl;
      requestAnimationFrame(function () {
        window.qqqEditor.resumePaneLayout(_fp, _pe);
      });
    }

    // ★ 懒建补建（opts.lazy）：首次激活构建内容——pane 可见性只由本函数翻转，此处是唯一时机
    if (newTab && newTab._lazyRender) {
      var _lazyFn = newTab._lazyRender;
      newTab._lazyRender = null;
      var _lazyPane = grp.contentEl.querySelector('.qqq-tab-pane[data-tab-id="' + tabId + '"]');
      try { _lazyFn(_lazyPane, newTab); }
      catch (e) { if (_lazyPane) _lazyPane.textContent = 'render error: ' + (e && e.message); }
    }

    // ★ 2026-08-25: custom tab 可见性事件驱动通知（kmd here 指示牌/焦点态零轮询）——
    //   tab 切走/切回唯一中心路径（点击/滚轮/右键重开/单例激活/恢复全收敛于此）；
    //   active 标志供 renderFn/kmd:init 初始态兜底（快速切走窗口期消息丢失时 kmd:init 读真实值）
    if (newTab && newTab !== oldTab) {
      // 同 tab 重复激活（单例复用路径）→ 零派发零翻转，状态不变
      if (oldTab && oldTab._onVisible) oldTab._onVisible(false);
      if (oldTab) oldTab.active = false;
      if (newTab._onVisible) newTab._onVisible(true);
      newTab.active = true;
    }

    // fire callback
    if (newTab && newTab.onActivate) newTab.onActivate(newTab);

    // ★ 2026-08-17: 激活后异步检查文件是否存在
    if (newTab && newTab.filePath) {
      _checkFileDeleted(newTab.filePath);
    }
  }

  // ---- Close tab ----
  function closeTabById(grp, tabId, _gatePassed) {
    const idx = grp.tabs.findIndex(t => t.id === tabId);
    if (idx < 0) return;
    const tab = grp.tabs[idx];

    // ★ 外部修改机器 v2：关闭守卫 —— 脏/冲突/在飞保存 → 提示（保存[覆盖]/不保存/取消）
    //   弹框裁决后由回调重入（_gatePassed=true）放行；干净路径零打扰直通
    if (!_gatePassed && tab.filePath && window.qqqEditor && window.qqqEditor.beforeTabClose) {
      var _gate = window.qqqEditor.beforeTabClose(tab.filePath, function () {
        try { closeTabById(grp, tabId, true); } catch (_) { }
      });
      if (_gate === 'hold') return;
    }

    // ★ 关闭前暂停旧编辑器 layout（避免 pane.remove 触发 0×0 尺寸的昂贵 layout）
    if (tab.filePath && window.qqqEditor && window.qqqEditor.suspendPaneLayout) {
      window.qqqEditor.suspendPaneLayout(tab.filePath, tab.paneEl);
    }

    // remove tab button（轻量，无 DOM 依赖问题）
    const btn = grp.barEl.querySelector(`[data-tab-id="${tabId}"]`);
    if (btn) btn.remove();

    // ★ 同步销毁编辑器 + 移除 pane DOM（2026-08-15 改同步——根治 not-a-child 崩溃）：
    //   ① MUST 先 dispose 编辑器再移除 pane：Monaco 内部 _detachModel 需要 DOM 父子关系完整
    //   ② 旧 setTimeout(0) 异步方案有竞态——关最后一个文件 tab 时 removeGroup 同步删整个 group DOM，
    //      宏任务再跑 dispose → 编辑器在已脱离文档的树上销毁 → Monaco view 内部 unguarded removeChild 抛
    //      "The node to be removed is not a child of this node"（2026-08-15 客户日志实锤）
    const pane = grp.contentEl.querySelector(`.qqq-tab-pane[data-tab-id="${tabId}"]`);
    if (tab.filePath && window.qqqEditor && window.qqqEditor.disposePaneEditor) {
      window.qqqEditor.disposePaneEditor(tab.filePath, pane);
    }
    if (pane && pane.parentNode) pane.remove();

    // fire cleanup（★ 2026-09-26 守卫：onClose 抛错会中断其后的 splice → DOM 已删/账本残留的幽灵 tab）
    if (tab.onClose) { try { tab.onClose(tab); } catch (_) { } }

    grp.tabs.splice(idx, 1);

    // ★ 2026-08-21: 关闭最后一个同路径 tab → 释放文档级真理（pin/dirty/deleted）
    //   否则全部关闭后重开同一文件仍显示正体（_pinnedPaths 残留）——预期是斜体预览
    if (tab.filePath) _releaseDocStateIfLast(tab.filePath);

    if (grp.tabs.length === 0 && grp.type === 'file') {
      // remove entire file group
      removeGroup(grp);
    } else if (grp.activeTabId === tabId && grp.tabs.length > 0) {
      // activate neighbor
      const newIdx = Math.min(idx, grp.tabs.length - 1);
      activateTab(grp, grp.tabs[newIdx].id);
    }
  }

  // ---- Close others / close all ----
  function closeOthersInGroup(grp, keepTabId) {
    const tabsToClose = grp.tabs.filter(t => t.id !== keepTabId);
    for (const t of tabsToClose) {
      if (grp.tabs.find(x => x.id === t.id)) closeTabById(grp, t.id);
    }
  }

  function closeAllInGroup(grp) {
    const tabsToClose = [...grp.tabs];
    for (const t of tabsToClose) {
      if (grp.tabs.find(x => x.id === t.id)) closeTabById(grp, t.id);
    }
  }

  // ---- Tab dirty state (asterisk) ----
  function updateTabBtnTitle(tab) {
    // find all tab buttons for this tab across all groups (same filePath)
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) {
        if (t.filePath !== tab.filePath) continue;
        const btn = grp.barEl.querySelector(`[data-tab-id="${t.id}"]`);
        if (!btn) continue;
        const nameSpan = btn.querySelector('.qqq-tab-name');
        if (!nameSpan) continue;
        const baseName = t.filePath.split(/[/\\]/).pop() || t.title;
        nameSpan.textContent = t.dirty ? '* ' + baseName : baseName;
        nameSpan.style.fontStyle = t.preview ? 'italic' : 'normal';
        // ★ 2026-08-17: 文件已删除状态——灰色+删除线（CSS class，.qqq-tab-deleted）
        btn.classList.toggle('qqq-tab-deleted', !!t.deleted);
      }
    }
  }

  // ★ 唯一真理中心机器：一切 tab dirty/preview 状态变更必须走此函数。
  //   patch 可含 {dirty, preview}，只更新传入的字段。
  //   穷举一切路径：setTabDirty / replaceFileInTab / openFileIn{Left,Right}Group 预览复用。
  //   ★ 2026-08-16 定案：dirty 与 preview/pin 同为文档级真理（路径级）——
  //     一个文档无论在哪个分组，斜体(预览)/正体(已编辑)/星号(脏) 必须 100% 一致（用户明确要求）。
  function _setTabState(filePath, patch) {
    filePath = _fp(filePath);   // ★ 路径归一
    // 更新 tab 对象（全量广播所有分组同文件 tab）
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) {
        if (t.filePath !== filePath) continue;
        if ('dirty' in patch) t.dirty = patch.dirty;
        if ('preview' in patch) t.preview = patch.preview;
      }
    }
    // 刷新所有匹配 tab 的按钮标题（同一文件可跨分组打开）
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) {
        if (t.filePath !== filePath) continue;
        updateTabBtnTitle(t);
      }
    }
  }

  function setTabDirty(filePath, dirty) {
    filePath = _fp(filePath);   // ★ 路径归一
    var patch = { dirty: dirty };
    // 首次编辑 → 文档级 pin（全部分组同文件 tab 一并正体；保存后不复位斜体，VS Code 同款）
    if (dirty) { _pinnedPaths[filePath] = true; patch.preview = false; }
    _setTabState(filePath, patch);
  }

  // ---- Context menu for file tabs ----
  function closeTabMenu() {
    if (_activeTabMenu) { try { _activeTabMenu.remove(); } catch (_) { } _activeTabMenu = null; }
  }

  function showTabContextMenu(e, grp, tab) {
    closeTabMenu();
    const fileGroups = groups.filter(g => g.type === 'file');
    const isFirstFileGroup = fileGroups.length > 0 && grp === fileGroups[0];
    const isSecondFileGroup = fileGroups.length > 1 && grp === fileGroups[fileGroups.length - 1];

    const pop = document.createElement('div');
    pop.className = 'qqq-tab-context-menu';
    pop.style.cssText =
      'position:fixed; z-index:99999; ' +
      'left:' + e.clientX + 'px; top:' + e.clientY + 'px; ' +
      'min-width:140px; background:var(--card-bg); ' +
      'border:1px solid var(--border-color); border-radius:3px; ' +
      'box-shadow:0 4px 16px rgba(0,0,0,.18); padding:4px 0;';

    function addRow(label, onClick) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex; align-items:center; padding:5px 14px; ' +
        'cursor:pointer; font-size:12px; color:var(--text-primary); ' +
        'white-space:nowrap; user-select:none;';
      row.textContent = label;
      row.addEventListener('mouseenter', () => { row.style.background = 'var(--background-color)'; });
      row.addEventListener('mouseleave', () => { row.style.background = ''; });
      row.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeTabMenu();
        onClick();
      });
      pop.appendChild(row);
    }

    // Row 1: open in adjacent group
    // ★ 2026-08-18: custom tab（kmd）走 onReopen（goods 自管新会话/标题序号）或通用复刻
    if (tab.custom) {
      if (isFirstFileGroup) {
        addRow(window._i('shell.tab.openRight', '在右侧再开'), () => { _reopenCustomInGroup(tab, 'right'); });
      } else if (isSecondFileGroup) {
        addRow(window._i('shell.tab.openLeft', '在左侧再开'), () => { _reopenCustomInGroup(tab, 'left'); });
      }
    } else if (tab.filePath) {
      if (isFirstFileGroup) {
        addRow(window._i('shell.tab.openRight', '在右侧再开'), () => { openFileInRightGroup(tab.filePath); });
      } else if (isSecondFileGroup) {
        addRow(window._i('shell.tab.openLeft', '在左侧再开'), () => { openFileInLeftGroup(tab.filePath); });
      }
    }

    // ★ 2026-09-20（q318）：本菜单不再设「编码方案…」行——编码入口唯一在面包屑恒显徽标（点击弹层，自带状态显示）

    // ★ 2026-09-20：本菜单不再设「预览 Markdown」行——唯一可见入口 = 编辑器右下角悬浮 👁（后台标签先点亮即得入口；防无锚预览困惑）

    // Row 2: close others
    if (grp.tabs.length > 1) {
      addRow(window._i('editor.tabs.closeOthers', '关闭其他'), () => { closeOthersInGroup(grp, tab.id); });
    }

    // Row 3: close all
    if (grp.tabs.length > 0) {
      addRow(window._i('editor.tabs.closeAll', '全部关闭'), () => { closeAllInGroup(grp); });
    }

    document.body.appendChild(pop);
    // ★ 2026-09-26: 视口钳制——右下缘右键菜单不再被窗口裁切
    try {
      var _mw = pop.offsetWidth || 150, _mh = pop.offsetHeight || 96;
      if (e.clientX + _mw > window.innerWidth - 4) pop.style.left = Math.max(4, window.innerWidth - _mw - 4) + 'px';
      if (e.clientY + _mh > window.innerHeight - 4) pop.style.top = Math.max(4, window.innerHeight - _mh - 4) + 'px';
    } catch (_) { }
    _activeTabMenu = pop;

    // global click to close
    setTimeout(() => {
      document.addEventListener('mousedown', _onDocMouseDownForTabMenu, { once: true });
    }, 0);
  }

  function _onDocMouseDownForTabMenu(e) {
    if (!_activeTabMenu) return;
    if (_activeTabMenu.contains(e.target)) {
      // re-register for next click
      setTimeout(() => {
        document.addEventListener('mousedown', _onDocMouseDownForTabMenu, { once: true });
      }, 0);
      return;
    }
    closeTabMenu();
  }

  // ============================================================================
  // ★ 文本编码方案弹层（2026-09-05，详 do/消除乱码）：
  //   A 区「按编码重新打开」= 固定 pin → 主进程重读解码（需文件干净，脏则提示先保存）
  //   B 区「另存为」= 当前编辑器内容强制按所选编码写盘（转换文件编码，清固定）
  // ============================================================================
  function _encLabel(enc) {
    for (let i = 0; i < _ENC_UI.length; i++) if (_ENC_UI[i].enc === enc) return _ENC_UI[i].label;
    return String(enc == null ? '?' : enc);
  }

  // i18n 助手：翻译 + 中文回退 + {x} 参数（i18n 未就绪/缺失时回退原样）
  function _miT(k, fb, p) {
    var v = null;
    try { if (window.i18n && window.i18n.t) { var r = window.i18n.t(k, p); if (r && r !== k) v = r; } } catch (e) { }
    if (v === null) { v = fb; if (p) { for (var x in p) v = v.split('{' + x + '}').join(String(p[x])); } }
    return v;
  }

  // ★ 2026-09-27：保存失败错误解析（IPC 前缀剥离 + 编码拒绝标记识别）——
  //   壳层 file-encoding 在编码拒绝错误尾部追加 [ENC_REJECT]（确定性机器标记，不靠本地化文案猜）；
  //   渲染层据此挂动作按钮（另存为 UTF-8 / 编码菜单），上屏前剥掉标记 + Electron IPC 包装前缀。
  function encErrInfo(err) {
    var raw = String((err && err.message) || err || '');
    raw = raw.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '');
    var encReject = raw.indexOf('[ENC_REJECT]') !== -1;
    if (encReject) raw = raw.replace(/\s*\[ENC_REJECT\]\s*$/, '');
    return { msg: raw, encReject: encReject };
  }

  function _encInjectStyle() {
    if (_encStyleInjected) return;
    _encStyleInjected = true;
    const s = document.createElement('style');
    s.textContent =
      '.qqq-enc-chip{display:inline-block;max-width:88px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle;margin:0 2px 0 6px;padding:0 5px;border:1px solid var(--border-color,#93a1a1);border-radius:3px;font-size:9px;line-height:13px;color:var(--text-secondary,#657b83);user-select:none;flex-shrink:0;background:var(--background-color,#fdf6e3)}' +
      // ★ 2026-09-20：作者样式 display 覆盖 UA [hidden]（origin 优先级）——必须显式兜住，
      //   否则 hidden=true 的空徽标照样渲染成小空框（关闭按钮左边的幽灵横线）
      '.qqq-enc-chip[hidden]{display:none!important}' +
      '.qqq-enc-chip.qqq-enc-pinned{color:#b58900;border-color:#b58900;font-weight:700}' +
      '[data-theme="dark"] .qqq-enc-chip.qqq-enc-pinned{color:#d9a020;border-color:#d9a020}' +
      // ★ 2026-09-20：面包屑恒显档基础态（tab 徽标不受影响；面包屑侧外观由 shell-main.css 作用域覆盖为恒醒）
      '.qqq-enc-chip.qqq-enc-auto{opacity:.7;color:var(--text-secondary,#657b83);border-color:transparent;background:transparent;font-weight:400}' +
      '.qqq-enc-chip.qqq-enc-auto:hover{opacity:1;border-color:var(--border-color,#93a1a1)}' +
      '.qqq-enc-pop{position:fixed;z-index:99999;min-width:200px;max-height:78vh;overflow-y:auto;background:var(--card-bg,#fffdf5);border:1px solid var(--border-color,#93a1a1);border-radius:3px;box-shadow:0 4px 16px rgba(0,0,0,.18);padding:4px 0;user-select:none}' +
      '.qqq-enc-pop .enc-cap{display:flex;align-items:center;padding:5px 14px 3px;font-size:10.5px;color:var(--text-secondary,#657b83);letter-spacing:.5px}' +
      '.qqq-enc-pop .enc-row{display:flex;align-items:center;gap:8px;padding:4px 14px;font-size:12px;color:var(--text-primary,#073642);white-space:nowrap}' +
      '.qqq-enc-pop .enc-row.enc-cur{color:#b58900}' +
      '.qqq-enc-pop .enc-row.enc-dis{opacity:.45}' +
      '[data-theme="dark"] .qqq-enc-pop .enc-row{color:#eee8d5}' +
      '.qqq-enc-pop .enc-row .enc-tick{font-size:11px;margin-left:auto}' +
      '.qqq-enc-pop .enc-sep{height:1px;margin:3px 6px;background:var(--border-color,#93a1a1);opacity:.5}';
    document.head.appendChild(s);
  }

  // 统一徽标渲染（tab 徽标 + 面包屑徽标共用同一语义源，禁两套 label/title 逻辑）
  //   showDefault=false（tab 徽标）：utf8 自动态零噪音隐藏
  //   showDefault=true （面包屑徽标）：恒显（证据未到 → 默认态占位；证据到达即校正真值）
  function _applyEncChip(chip, filePath, info, showDefault) {
    if (!chip) return;
    // ★ 语言切换重取用：路径 + 展示模式落在 DOM 上（弹层/长命徽标 title 均为 _miT 现取）
    try { chip.setAttribute('data-qqq-enc-path', filePath); chip.setAttribute('data-qqq-enc-def', showDefault ? '1' : '0'); } catch (_) { }
    // ★ 恒显档（面包屑）证据未到 → 默认态占位（utf8 自动）——芯片恒在、绝不空缺；
    //   真实证据到达（setFileEnc → _renderEncChipsFor）即覆盖校正（GBK/固定/BOM 真值）
    if (!info && showDefault) info = { enc: 'utf8', bom: false, pinned: null };
    const isDefault = !!(info && info.enc === 'utf8' && !info.pinned && !info.bom);
    if (!info || !info.enc || (isDefault && !showDefault)) {
      chip.hidden = true; chip.textContent = ''; chip.removeAttribute('title');
      chip.classList.remove('qqq-enc-auto'); chip.classList.remove('qqq-enc-pinned');
      return;
    }
    const label = (info.bom && info.enc === 'utf8') ? 'UTF-8 BOM' : _encLabel(info.enc);
    chip.textContent = info.pinned ? label + ' *' : label;
    // ★ 2026-09-27：title 带判定来源（BOM 声明 / 严格 UTF-8 / GBK 回退推测）——把「GBK 是猜的、乱码点我」教给用户
    var _src = info.bom
      ? _miT('editor.tabs.encSrcBom', '依据 BOM 声明')
      : (info.enc === 'utf8'
        ? _miT('editor.tabs.encSrcUtf8', '严格 UTF-8 解码通过')
        : _miT('editor.tabs.encSrcGbk', 'GBK 回退推测（乱码请点此改）'));
    chip.title = info.pinned
      ? _miT('editor.tabs.encFixedAt', '编码已固定为 {v}（逃生舱）— 点击修改 / 恢复自动', { v: label })
      : _miT('editor.tabs.encAutoAt', '编码：{v} — {src}；点击可手动指定', { v: label, src: _src });
    chip.classList.toggle('qqq-enc-pinned', !!info.pinned);
    chip.classList.toggle('qqq-enc-auto', isDefault);
    chip.hidden = false;
  }

  // 按路径刷新所有同文件 tab 徽标 + 面包屑徽标（主进程证据 → 展示）
  function _renderEncChipsFor(filePath) {
    filePath = _fp(filePath);   // ★ 路径归一
    if (!filePath) return;
    const info = _pathEnc[filePath];
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) {
        if (t.filePath !== filePath) continue;
        const btn = grp.barEl.querySelector('[data-tab-id="' + t.id + '"]');
        if (!btn) continue;
        _applyEncChip(btn.querySelector('.qqq-enc-chip'), filePath, info, false);
      }
    }
    // ★ 面包屑徽标（2026-09-20）：恒显档——DOM 扫描 data-enc-path 同文件同步刷新
    let nodes = null;
    try { nodes = document.querySelectorAll('[data-qqq-breadcrumb-enc]'); } catch (_) { nodes = null; }
    if (nodes) {
      for (let i = 0; i < nodes.length; i++) {
        if (_fp(nodes[i].getAttribute('data-enc-path')) === filePath) _applyEncChip(nodes[i], filePath, info, true);
      }
    }
  }

  // ★ 语言切换：编码徽标 title 重取（本窗全体 tab 徽标 + 面包屑徽标统一重走 _applyEncChip；旧语言快照零残留）
  try { window.addEventListener('qqq-lang-change', function () {
    try {
      var _chips = document.querySelectorAll('.qqq-enc-chip[data-qqq-enc-path]');
      for (var _ci = 0; _ci < _chips.length; _ci++) {
        var _ch = _chips[_ci];
        var _cp = _ch.getAttribute('data-qqq-enc-path');
        if (!_cp) continue;
        try { _applyEncChip(_ch, _cp, _pathEnc[_cp], _ch.getAttribute('data-qqq-enc-def') === '1'); } catch (_) { }
      }
    } catch (_) { }
  }); } catch (_) { }

  // 渲染层证据入口：文件 read 成功后调用（数据来自主进程 qqqide:fs:encoding）
  function setFileEnc(filePath, info) {
    filePath = _fp(filePath);   // ★ 路径归一
    if (!filePath) return;
    if (info && info.enc) _pathEnc[filePath] = { enc: info.enc, bom: !!info.bom, pinned: info.pinned || null };
    else delete _pathEnc[filePath];
    const ks = Object.keys(_pathEnc);
    if (ks.length > 600) { for (let i = 0; i < ks.length - 300; i++) delete _pathEnc[ks[i]]; }
    _renderEncChipsFor(filePath);
  }

  // 主动向主进程拉一次最新证据（文件外部重载后调用）
  // ★ 2026-09-27 双变体查询（q368 实锤：无论打开啥文档都显 UTF-8）——主进程证据/固定按「读取时原始路径
  //   字符串」记账（_key 仅小写归一，不归一分隔符），本函数此前先把路径转正斜杠再查 → roam 等反斜杠来源
  //   恒 miss（主进程返 null → 徽标恒显默认 UTF-8 占位，真 GBK 文件全被遮蔽）。
  //   查询顺序：原始入参变体 → 归一变体 → 反斜杠变体（调用方可能已归一——第三查兜底读取源为反斜杠的记账）；
  //   前两查未中才发第三查（miss 路径 = 本就是坏态，零常态开销）。
  async function refreshEncForPath(filePath) {
    var _rawPath = String(filePath == null ? '' : filePath);   // 原始变体（读取记账大概率同源）
    filePath = _fp(filePath);   // ★ 路径归一（渲染层缓存键）
    if (!filePath || !window.qqqideBridge || !window.qqqideBridge.fs || !window.qqqideBridge.fs.encoding) return;
    if (!_rawPath) _rawPath = filePath;
    try {
      var inf = await window.qqqideBridge.fs.encoding(_rawPath);
      if (!inf && _rawPath !== filePath) inf = await window.qqqideBridge.fs.encoding(filePath);
      if (!inf) {
        var _bsPath = filePath.replace(/\//g, '\\');   // win32 反斜杠变体（读取源反斜杠 + 调用方已归一 的兜底）
        if (_bsPath !== _rawPath && _bsPath !== filePath) inf = await window.qqqideBridge.fs.encoding(_bsPath);
      }
      setFileEnc(filePath, inf);
    } catch (_) { }
  }

  // ★ 面包屑恒显徽标：初次渲染入口（后续由 setFileEnc → _renderEncChipsFor 全量刷新覆盖）
  function renderEncIndicator(el, filePath) {
    var _rawPath = String(filePath == null ? '' : filePath);   // ★ 原始变体留给证据查询（先归一就丢变体）
    filePath = _fp(filePath);   // ★ 路径归一
    if (!el || !filePath) return;
    _applyEncChip(el, filePath, _pathEnc[filePath], true);
    // ★ 2026-09-27：创建即主动拉一次证据——不依赖各打开路径顺手上报（漏报/晚到即空窗无按钮）
    refreshEncForPath(_rawPath || filePath);
  }

  // ★ 面包屑徽标点击入口：按路径打开编码弹层（弹层内部只依赖 filePath；tab 找不到时用合成 tab 兜底）
  function openEncPopupForPath(anchorEl, filePath) {
    filePath = _fp(filePath);   // ★ 路径归一
    if (!filePath) return;   // ★ 2026-09-27：允许无锚点（保存失败弹窗动作调用 → 默认位置弹层）
    let hit = null;
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      for (const t of grp.tabs) { if (t.filePath === filePath) { hit = { grp: grp, tab: t }; break; } }
      if (hit) break;
    }
    openEncPopup(anchorEl || {}, hit ? hit.grp : null, hit ? hit.tab : { filePath: filePath });
  }

  // A：重新按编码打开（pin → 主进程重读解码）
  // ★ 2026-09-27 双变体固定/重读：主进程 pin 按路径字符串记账 —— roam 反斜杠源与归一正斜杠源是两个键，
  //   只固定一处 → 另一变体后续打开时固定静默失效（回落自动检测）。两处同设/同清 + 用原始变体重读。
  async function applyReopenEnc(filePath, encOrNull) {
    var _rawPath = String(filePath == null ? '' : filePath);   // 原始变体（与日常打开读取同源）
    filePath = _fp(filePath);   // ★ 路径归一
    const b = window.qqqideBridge;
    if (!b || !b.fs) return;
    if (!_rawPath) _rawPath = filePath;
    try {
      await b.fs.setFileEncoding(_rawPath, encOrNull); // null = 恢复自动检测（清固定）
      if (_rawPath !== filePath) { try { await b.fs.setFileEncoding(filePath, encOrNull); } catch (_) { } }
      const content = await b.fs.read(_rawPath);
      if (content == null) { if (window.qqqideQoast) window.qqqideQoast.show(window._i('editor.tabs.readFail', '读取失败：文件不存在或不可读'), { duration: 4000, type: 'warn' }); return; }
      if (window.qqqEditor && window.qqqEditor.refreshLiveContent) window.qqqEditor.refreshLiveContent(filePath, content);
      if (window.qqqideQoast) window.qqqideQoast.show(_miT('editor.tabs.redecoded', '已按 {v} 重新解码', { v: (encOrNull ? _encLabel(encOrNull) : window._i('editor.tabs.encAuto', '自动检测')) }), { duration: 3500 });
      refreshEncForPath(filePath);
    } catch (err) {
      if (window.qqqideQoast) window.qqqideQoast.show(window._i('editor.tabs.switchFail', '切换解码失败：') + encErrInfo(err).msg, { duration: 6000, type: 'warn' });
    }
  }

  // B：另存为（当前编辑器内容按所选编码写盘 = 转换；主进程清固定）
  async function applySaveAsEnc(filePath, enc) {
    var _rawPath = String(filePath == null ? '' : filePath);   // ★ 原始变体（写盘与读取/固定记账同源）
    filePath = _fp(filePath);   // ★ 路径归一
    const b = window.qqqideBridge;
    if (!b || !b.fs) return;
    if (!_rawPath) _rawPath = filePath;
    let ed = null;
    if (window.qqqEditor && window.qqqEditor.getEditorForFile) ed = window.qqqEditor.getEditorForFile(filePath);
    if (!ed || !ed.getValue) { if (window.qqqideQoast) window.qqqideQoast.show(window._i('editor.tabs.noEditor', '未找到该文件的编辑器内容'), { duration: 4000, type: 'warn' }); return; }
    try {
      await b.fs.write(_rawPath, ed.getValue(), enc);
      // ★ 双变体清固定（另存 = 新真理）：pin 按路径字符串记账，只清一个变体 → 另一变体残留旧固定
      try { await b.fs.setFileEncoding(_rawPath, null); } catch (_) { }
      if (_rawPath !== filePath) { try { await b.fs.setFileEncoding(filePath, null); } catch (_) { } }
      if (window.qqqEditor && window.qqqEditor.noteSaved) window.qqqEditor.noteSaved(filePath);
      _setTabDeleted(filePath, false);
      if (window.qqqideQoast) window.qqqideQoast.show(_miT('editor.tabs.savedAs', '已另存为 {v}', { v: _encLabel(enc) }), { duration: 3500 });
      refreshEncForPath(filePath);
    } catch (err) {
      if (window.qqqideQoast) window.qqqideQoast.show(window._i('editor.tabs.saveAsFail', '另存失败：') + encErrInfo(err).msg, { duration: 9000, type: 'warn' });
    }
  }

  function closeEncPopup() {
    if (_encPopup) { try { _encPopup.remove(); } catch (_) { } _encPopup = null; }
  }

  function openEncPopup(anchorEl, grp, tab) {
    closeTabMenu();
    closeEncPopup();
    if (!tab || !tab.filePath) return;
    _encInjectStyle();
    const fp = tab.filePath;
    const info = _pathEnc[fp] || null;
    const dirty = !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(fp));
    const pop = document.createElement('div');
    pop.className = 'qqq-enc-pop';
    document.body.appendChild(pop);

    function cap(txt) { const c = document.createElement('div'); c.className = 'enc-cap'; c.textContent = txt; pop.appendChild(c); }
    function sep() { const x = document.createElement('div'); x.className = 'enc-sep'; pop.appendChild(x); }
    function row(txt, onClick, isCur, dis) {
      const r = document.createElement('div');
      r.className = 'enc-row' + (isCur ? ' enc-cur' : '') + (dis ? ' enc-dis' : '');
      const t = document.createElement('span');
      t.textContent = txt;
      t.style.flex = '1';
      r.appendChild(t);
      if (isCur && !dis) { const m = document.createElement('span'); m.className = 'enc-tick'; m.textContent = '✓'; r.appendChild(m); }
      r.addEventListener('mouseenter', () => { if (!dis) r.style.background = 'var(--background-color,#fdf6e3)'; });
      r.addEventListener('mouseleave', () => { r.style.background = ''; });
      r.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (dis) {
          if (window.qqqideQoast) window.qqqideQoast.show(window._i('editor.tabs.dirtyFirst', '文件有未保存修改 — 请先 Ctrl+S 保存，再切换解码（会重读磁盘）'), { duration: 5000, type: 'warn' });
          return;
        }
        closeEncPopup();
        if (onClick) onClick();
      });
      pop.appendChild(r);
      return r;
    }

    const _i18n = (k, fb) => (window._i ? window._i(k, fb) : fb);
    const curEnc = info ? info.enc : 'utf8';
    const curPin = info ? info.pinned : null;

    cap(_i18n('editor.tabs.encReopen', '按编码重新打开（重读磁盘）'));
    const autoLabel = curPin
      ? _i18n('editor.tabs.encAutoReset', '自动检测（清除固定）')
      : _i18n('editor.tabs.encAutoCur', '自动检测') + ' · ' + _encLabel(curEnc);
    row(autoLabel, () => { applyReopenEnc(fp, null); }, !curPin, dirty);
    for (let i = 0; i < _ENC_UI.length; i++) {
      const item = _ENC_UI[i];
      row(item.label, () => { applyReopenEnc(fp, item.enc); }, curPin === item.enc, dirty);
    }
    sep();
    cap(_i18n('editor.tabs.encSaveAs', '将内容另存为（转换编码）'));
    for (let j = 0; j < _ENC_SAVEAS.length; j++) {
      const enc2 = _ENC_SAVEAS[j];
      row(_encLabel(enc2), () => { applySaveAsEnc(fp, enc2); }, false, false);
    }

    // 定位：徽标/菜单锚点下弹，越界翻转（视口内恒可见）
    const rect = anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { left: 8, top: 8, width: 0, height: 0 };
    const w = pop.offsetWidth || 210, h = pop.offsetHeight || 240;
    let left = Math.min(Math.max(rect.left, 6), window.innerWidth - w - 6);
    let top = rect.top + (rect.height || 14) + 4;
    if (top + h > window.innerHeight - 6) top = Math.max(6, rect.top - h - 4);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    _encPopup = pop;
    setTimeout(() => { document.addEventListener('mousedown', _onDocMouseDownForEnc, { once: true }); }, 0);
  }

  function _onDocMouseDownForEnc(e) {
    if (!_encPopup) return;
    if (_encPopup.contains(e.target)) {
      setTimeout(() => { document.addEventListener('mousedown', _onDocMouseDownForEnc, { once: true }); }, 0);
      return;
    }
    closeEncPopup();
  }

  // ---- Add/remove groups ----
  function addGroup(type) {
    if (groups.length >= MAX_GROUPS) return null;
    // ★ 文件分组硬上限 2（中间+右侧）——gaea 常驻组不计；任何路径不得创建第 3 个文件分组
    if (type === 'file' && groups.filter(g => g.type === 'file').length >= 2) return null;

    const dom = createGroupEl(type);
    const grp = {
      idx: groups.length,
      type: type,
      minW: (type === 'gaea') ? MIN_GAEA : MIN_W,
      el: dom.el,
      barEl: dom.barEl,
      contentEl: dom.contentEl,
      tabs: [],
      activeTabId: null,
    };

    // insert sash before new group (if not first)
    if (groups.length > 0) {
      const sash = createSashBetweenGroups();
      hostEl.appendChild(sash);
      grp._sashEl = sash;
    }

    hostEl.appendChild(grp.el);
    groups.push(grp);
    reindexGroups();
    // ★ 2026-09-04：组增减后统一按实测宽度水密舱重分配（消除 px/flex 混合态与空缝）
    // ★ 2026-09-20：新增组宽度语义 = 取自紧邻左组（gaea 让出者自留 35% / 其余对半，详 _ratiosForNewGroup）。
    //   旧实现直接 _saveGroupRatios() 实测快照：新组此刻 flex '1 1 0'、在已占满容器的
    //   旧组（0 0 px）之间无处可长，被 min-width 夹在 ~123px → 快照把新组写成 ~8%，
    //   _onGroupResize 随即忠实执行 →「中间 90% / 右侧预览 10%」事故（q316 实锤）。
    if (groups.length >= 2) { _ratiosForNewGroup(groups.length - 1); _onGroupResize(); }
    rebindAllSashes();
    return grp;
  }

  // ★ 2026-09-20：新增组的 ratio 意图快照——取自紧邻左组。gaea 常驻组让出时自留 35%、新组得 65%
  //   （导航面窄 / 内容面宽——角色不对称则分法不对称）；其余让出者对半（VS Code split 同款）。
  //   基线优先既有 ratio 意图（长度 = 已有组数）；缺失/不符 → 已有组实测宽归一；
  //   全不可得 → _groupRatios = null（_onGroupResize 回落均分 flex）。新组恒不参与测量。
  function _ratiosForNewGroup(newIdx) {
    let base = null;
    if (_groupRatios && _groupRatios.ratios && _groupRatios.ratios.length === newIdx) {
      base = _groupRatios.ratios.slice();
    } else {
      const ws = []; let total = 0;
      for (let i = 0; i < newIdx; i++) {
        const w = groups[i].el.offsetWidth || 0;
        ws.push(w); total += w;
      }
      if (total > 0) base = ws.map(w => w / total);
    }
    if (!base) { _groupRatios = null; return; }
    const nb = newIdx - 1;              // 紧邻左组 = 让出空间者
    // gaea 常驻组让出：自留 35%（导航窄）；其余让出者：对半（内容面平分）
    const keep = (groups[nb] && groups[nb].type === 'gaea') ? 0.35 : 0.5;
    const share = base[nb];
    base[nb] = share * keep;
    base.push(share * (1 - keep));      // 新组（恒为最右）
    _groupRatios = { ratios: base };
  }

  function removeGroup(grp) {
    const idx = groups.indexOf(grp);
    if (idx < 0) return;

    // ★ 2026-09-26：释放 sash 宽度（_absorbRemovedShare px 稳定化用）——必须先于 DOM 移除测量
    const freedSashW = grp._sashEl ? grp._sashEl.offsetWidth : 0;

    // remove sash
    if (grp._sashEl) { grp._sashEl.remove(); grp._sashEl = null; }
    grp.el.remove();
    groups.splice(idx, 1);
    reindexGroups();

    // ★ 2026-09-04：剩余组按实测宽度水密舱重分配（单组回弹 flex 填满；多组等比吃回释放空间，零空缝零跳变）
    // ★ 2026-09-26：关闭组份额并入右邻（右邻=新中间组向左扩张；其左全部分组与 q 分割线零位移）；
    //   无右邻（最右组关闭）→ 并入左邻（= 其创建来源，开/关互逆）；ratio 缺失 → 回落等比吃回。
    if (groups.length <= 1) {
      _groupRatios = null;
      groups.forEach(g => { g.el.style.flex = '1 1 0'; });
    } else if (_absorbRemovedShare(idx, freedSashW)) {
      _onGroupResize();
    } else {
      _saveGroupRatios();
      _onGroupResize();
    }
    rebindAllSashes();
  }

  // ★ 2026-09-26 重定义：关闭组份额并入右邻（原 idx+1，splice 后位于 idx）——右邻成为新中间组、
  //   向左扩张吸收腾出的中区；其左的一切分组 px 零位移（q = 左分组右缘恒不动）。
  //   无右邻（最右组关闭）→ 并入左邻（= 其创建来源，开/关严格互逆）。返回 false = ratio 缺失走等比吃回。
  //   ★ px 稳定化：释放 sash 使 availW 变大，若按原 ratio 重算非吸收组，整体随 availW 膨胀位移
  //   （q 线 +~2px「轻微移动」）；非吸收组 ratio×f（f = 移除前/后可用宽比）→ _onGroupResize 的 px 目标
  //   与移除前恒等；吸收组取补集（吸收移除宽 + 释放 sash）。测量退化 → 原样并入 moved。
  function _absorbRemovedShare(idx, freedSashW) {
    const r = (_groupRatios && _groupRatios.ratios) || null;
    if (!r || r.length !== groups.length + 1) return false;      // ratio 意图缺失/长度不符
    let next = r.slice();
    const moved = next.splice(idx, 1)[0];
    if (!isFinite(moved)) return false;
    const ai = (idx < groups.length) ? idx : (idx - 1);          // 吸收组：右邻优先，否则左邻
    if (ai < 0 || ai >= next.length) return false;
    let stabilized = false;
    if (hostEl) {
      let sashW2 = 0;
      for (let i = 1; i < groups.length; i++) {
        const s = groups[i]._sashEl;
        if (s) sashW2 += s.offsetWidth;
      }
      const availW2 = hostEl.offsetWidth - sashW2;               // 移除后可用宽
      const availW1 = availW2 - (freedSashW || 0);               // 移除前可用宽
      if (availW1 > 0 && availW2 > 0) {
        const f = availW1 / availW2;
        const scaled = next.slice();
        let sum = 0;
        for (let i = 0; i < scaled.length; i++) {
          if (i === ai) continue;
          scaled[i] = scaled[i] * f;
          sum += scaled[i];
        }
        const absR = 1 - sum;
        if (isFinite(absR) && absR >= 0) { scaled[ai] = absR; next = scaled; stabilized = true; }
      }
    }
    if (!stabilized) next[ai] += moved;
    _groupRatios = { ratios: next };
    return true;
  }

  // Rebind ALL inter-group sashes（★ 2026-09-04 级联废除）：每条 sash 只绑定紧邻两分组——
  // 拖拽重分配仅发生在 G(i-1)⎮G(i) 之间，远端分组（含 gaea G0）数学上不可能被波及。
  function rebindAllSashes() {
    for (let i = 1; i < groups.length; i++) {
      const grp = groups[i];
      const sash = grp._sashEl;
      if (!sash) continue;
      // Replace node to drop previous mousedown listener
      const fresh = sash.cloneNode(false);
      sash.parentNode.replaceChild(fresh, sash);
      grp._sashEl = fresh;
      const left = groups[i - 1];
      const right = groups[i];
      window.qqqideSash.bindV(fresh,
        {
          getW: () => left.el.offsetWidth,
          setW: w => { left.el.style.flex = '0 0 ' + w + 'px'; _saveGroupRatios(); },
          min: left.minW || MIN_W,
        },
        {
          getW: () => right.el.offsetWidth,
          setW: w => { right.el.style.flex = '0 0 ' + w + 'px'; _saveGroupRatios(); },
          min: right.minW || MIN_W,
        }
      );
    }
  }

  // Save group width ratios for proportional restore on window resize
  function _saveGroupRatios() {
    if (groups.length < 2) { _groupRatios = null; return; }
    const totalW = groups.reduce((s, g) => s + g.el.offsetWidth, 0);
    if (totalW <= 0) { _groupRatios = null; return; }
    _groupRatios = { ratios: groups.map(g => g.el.offsetWidth / totalW) };
  }

  // On window resize / group count change: 水密舱重分配（2026-09-04 闭环）
  // 保证（availW ≥ Σ底线 时）: Σ分配 = availW 且每组 ≥ 自身底线；Σ底线 > availW（物理极限）→ 各保底线，溢出由容器裁切。
  function _onGroupResize() {
    if (_resizeTimer) clearTimeout(_resizeTimer);
    _resizeTimer = setTimeout(() => {
      _resizeTimer = null;
      if (!hostEl || groups.length < 2) return;
      if (!_groupRatios || !_groupRatios.ratios || _groupRatios.ratios.length !== groups.length) {
        // No custom ratios → reset to equal flex（各组 min-width 内联兜底）
        groups.forEach(g => { g.el.style.flex = '1 1 0'; });
        return;
      }
      // Calculate available width (host width minus sashes)
      const hostW = hostEl.offsetWidth;
      let sashTotal = 0;
      for (let i = 1; i < groups.length; i++) {
        const sash = groups[i]._sashEl;
        if (sash) sashTotal += sash.offsetWidth;
      }
      const availW = hostW - sashTotal;
      if (availW <= 0) return;
      const n = groups.length;
      const mins = groups.map(g => g.minW || MIN_W);
      const sumMin = mins.reduce((s, m) => s + m, 0);
      // 后缀底线和：hi_idx = availW − usedW − suffixMin[idx+1]
      const suffixMin = new Array(n + 1).fill(0);
      for (let i = n - 1; i >= 0; i--) suffixMin[i] = suffixMin[i + 1] + mins[i];
      if (availW < sumMin) {
        // 物理极限：各保底线，溢出由容器裁切（正确退化，不再互相压缩）
        groups.forEach((g, i) => { g.el.style.flex = '0 0 ' + mins[i] + 'px'; });
        return;
      }
      let usedW = 0;
      for (let idx = 0; idx < n - 1; idx++) {
        const hi = availW - usedW - suffixMin[idx + 1];
        const target = Math.round(_groupRatios.ratios[idx] * availW);
        const w = Math.min(Math.max(target, mins[idx]), Math.max(hi, mins[idx]));
        groups[idx].el.style.flex = '0 0 ' + w + 'px';
        usedW += w;
      }
      groups[n - 1].el.style.flex = '0 0 ' + (availW - usedW) + 'px';
    }, 50);
  }

  function reindexGroups() {
    groups.forEach((g, i) => { g.idx = i; });
  }

  // ---- Public: add gaea tab ----
  function addGaeaTab(id, title, renderFn, opts) {
    let gaeaGrp = groups.find(g => g.type === 'gaea');
    if (!gaeaGrp) {
      gaeaGrp = addGroup('gaea');
    }
    if (!gaeaGrp) return null;

    // check duplicate (skip if multi-instance)
    if (!(opts && opts.multi)) {
      const existing = gaeaGrp.tabs.find(t => t.gaeaId === id);
      if (existing) {
        activateTab(gaeaGrp, existing.id);
        return existing;
      }
    }

    const tabId = _nextTabId++;
    const tab = {
      id: tabId,
      gaeaId: id,
      title: title,
      closable: (opts && opts.closable !== undefined) ? opts.closable : false,
      icon: (opts && opts.icon) || null,
      onActivate: null,
      onClose: null,
    };

    // Non-closable tabs always at front (leftmost)
    var btn = createTabBtn(tab, gaeaGrp);
    if (id === 'roam') {
      btn.classList.add('qqq-tab-roam');
      // ★ roam 标签召回提示（2026-08-09）: hover 瞬间弹出大字号 tooltip
      var _roamTip = null;
      function _showRoamTip() {
        if (!_roamTip) {
          _roamTip = document.createElement('div');
          _roamTip.className = 'qqq-roam-tip';
          _roamTip.textContent = window._i('editor.tabs.recallTip', '按 Tab 或 F2 键召回我');
          document.body.appendChild(_roamTip);
        }
        var r = btn.getBoundingClientRect();
        _roamTip.style.display = 'block';
        _roamTip.style.left = Math.max(4, Math.min(r.left, window.innerWidth - _roamTip.offsetWidth - 4)) + 'px';
        var below = r.bottom + 8;
        _roamTip.style.top = (below + _roamTip.offsetHeight > window.innerHeight - 4 && r.top - _roamTip.offsetHeight - 8 > 0)
          ? (r.top - _roamTip.offsetHeight - 8) + 'px'
          : below + 'px';
      }
      function _hideRoamTip() { if (_roamTip) _roamTip.style.display = 'none'; }
      btn.addEventListener('mouseenter', _showRoamTip);
      btn.addEventListener('mouseleave', _hideRoamTip);
    }
    var pane = createTabPane(tab);

    if (tab.closable === false) {
      // Insert at position 0: before any closable tabs
      var firstClosableBtn = null;
      var firstClosablePane = null;
      for (var i = 0; i < gaeaGrp.barEl.children.length; i++) {
        var child = gaeaGrp.barEl.children[i];
        var tid = child.dataset && child.dataset.tabId;
        if (tid) {
          var t = gaeaGrp.tabs.find(function(tab) { return tab.id == tid; });
          if (t && t.closable !== false) { firstClosableBtn = child; break; }
        }
      }
      var paneIdx = firstClosableBtn ? Array.from(gaeaGrp.contentEl.children).indexOf(gaeaGrp.contentEl.querySelector('[data-tab-id="' + firstClosableBtn.dataset.tabId + '"]')) : -1;
      firstClosablePane = paneIdx >= 0 ? gaeaGrp.contentEl.children[paneIdx] : null;

      gaeaGrp.barEl.insertBefore(btn, firstClosableBtn);
      gaeaGrp.contentEl.insertBefore(pane, firstClosablePane);
      gaeaGrp.tabs.unshift(tab);
    } else {
      gaeaGrp.barEl.appendChild(btn);
      gaeaGrp.contentEl.appendChild(pane);
      gaeaGrp.tabs.push(tab);
    }

    // render content
    // ★ lazy（opts.lazy，仅多实例恢复卡）：内容构建推迟到首次激活——启动期零 iframe 解析；
    //   补建唯一触发点 = activateTab（pane 可见性只由它翻转）
    if (renderFn) {
      if (opts && opts.lazy) { tab._lazyRender = renderFn; }
      else {
        try { renderFn(pane, tab); }
        catch (e) { pane.textContent = 'render error: ' + (e && e.message); }
      }
    }

    // ★ activate:false（恢复卡不抢活跃标签）——缺省 true，既有调用零变化
    if (!(opts && opts.activate === false)) activateTab(gaeaGrp, tabId);
    return tab;
  }

  // ---- Public: replace preview tab content (switches file in-place) ----
  function replaceFileInTab(grp, tab, filePath, opts) {
    filePath = _fp(filePath);   // ★ 路径归一（2026-09-26：tab.filePath 全层唯一口径）
    const fileName = filePath.split(/[/\\]/).pop() || filePath;

    // ★ 先销毁旧编辑器再清空 pane——innerHTML='' 直接杀 DOM 会让 Monaco widget 变孤儿
    //   （JS 存活 + DOM 全毁），其 model 稍后被 dispose 时 onWillDispose → setModel(null) →
    //   view 内部 unguarded removeChild → "not a child" 崩溃（2026-08-15 实锤）
    var _oldPath = tab.filePath;
    if (_oldPath && _oldPath !== filePath && tab.paneEl &&
        window.qqqEditor && window.qqqEditor.disposePaneEditor) {
      try { window.qqqEditor.disposePaneEditor(_oldPath, tab.paneEl); } catch (_) {}
    }
    // Clean old pane content
    if (tab.paneEl) { tab.paneEl.innerHTML = ''; }

    // Update tab identity
    tab.filePath = filePath;
    tab.title = fileName;
    // ★ 2026-09-26：预览位换文件必须重置「已删除」标记（旧文件残留 → 新 tab 误显灰+删除线，
    //   且 _checkFileDeleted 比对基准被污染 → 永不纠正）+ 旧路径文档级真理释放（与关闭同语义）
    tab.deleted = !!_deletedPaths[filePath];
    if (_oldPath && _oldPath !== filePath) _releaseDocStateIfLast(_oldPath);
    // ★ dirty 从编辑器真理读：_paneDirtyMap 残留 true（同文件另一格编辑器未保存）时
    //   新预览 tab 必须如实显示星号，不能硬编码 false（旧实现 → 编辑时 _markDirty 不触发 → 星号永不出现）
    tab.dirty = !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(filePath));
    // ★ 文档级真理：已编辑过的文档（_pinnedPaths）新开仍正体；从未编辑 → 斜体预览
    tab.preview = !_pinnedPaths[filePath];

    // ★ 中心机器：统一设置 tab 状态并刷新标题（dirty+preview 全量广播——文档状态跨分组 100% 一致）
    _setTabState(filePath, { dirty: tab.dirty, preview: tab.preview });

    activateTab(grp, tab.id);

    // Re-render content
    if (opts && opts.onRender) {
      try { opts.onRender(tab.paneEl, tab); }
      catch (e) { if (tab.paneEl) tab.paneEl.textContent = 'render error: ' + (e && e.message); }
    } else {
      // ★ 无 onRender → 广播渲染事件（与 openFileInRightGroup 同语义，pane 已清空）
      document.dispatchEvent(new CustomEvent('qqq-file-open-in-pane', { detail: { path: filePath, pane: tab.paneEl } }));
    }

    persistOpenTabs();
    return tab;
  }

  // ---- Public: open file in file group ----
  function openFile(filePath, opts) {
    filePath = _fp(filePath);   // ★ 路径归一
    const fileName = filePath.split(/[/\\]/).pop() || filePath;

    // find existing tab with same path (in any file group)
    for (const grp of groups) {
      if (grp.type !== 'file') continue;
      const existing = grp.tabs.find(t => t.filePath === filePath);
      if (existing) {
        activateTab(grp, existing.id);
        _applyPaneOpts(filePath);
        return existing;
      }
    }

    // find or create file group
    let fileGrp = groups.find(g => g.type === 'file');
    if (!fileGrp) {
      fileGrp = addGroup('file');
    }
    if (!fileGrp) return null; // max groups reached

    // Preview mode: reuse existing preview tab if any (not yet pinned)
    const previewTab = fileGrp.tabs.find(t => t.preview);
    if (previewTab) {
      return replaceFileInTab(fileGrp, previewTab, filePath, opts);
    }

    // No preview tab — create new one (preview mode)
    const tabId = _nextTabId++;
    const tab = {
      id: tabId,
      title: fileName,
      filePath: filePath,
      closable: true,
      onActivate: null,
      onClose: null,
      // ★ 文档级真理：preview = 未编辑过（_pinnedPaths 无记录）；dirty 读编辑器真理
      preview: !_pinnedPaths[filePath],
      dirty: !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(filePath)),
    };

    const btn = createTabBtn(tab, fileGrp);
    fileGrp.barEl.appendChild(btn);

    const pane = createTabPane(tab);
    fileGrp.contentEl.appendChild(pane);
    tab.paneEl = pane;

    fileGrp.tabs.push(tab);
    activateTab(fileGrp, tabId);

    if (opts && opts.onRender) {
      try { opts.onRender(pane, tab); }
      catch (e) { pane.textContent = 'render error: ' + (e && e.message); }
    } else {
      // ★ 无 onRender → 广播渲染事件（shell-rpc 监听 → 读文件 → Monaco 挂载）
      document.dispatchEvent(new CustomEvent('qqq-file-open-in-pane', { detail: { path: filePath, pane: pane } }));
    }

    return tab;
  }

  // ---- Public: split right ----
  function splitRight() {
    const fileGroups = groups.filter(g => g.type === 'file');
    if (fileGroups.length >= 2) return null; // already at max file groups (2)
    return addGroup('file');
  }

  // ---- Public: open file in right-most (3rd) group ----
  function openFileInRightGroup(filePath) {
    filePath = _fp(filePath);   // ★ 路径归一
    const fileName = filePath.split(/[/\\]/).pop() || filePath;
    const fileGroups = groups.filter(g => g.type === 'file');

    // Find or create the right-most file group
    let targetGrp;
    if (fileGroups.length >= 2) {
      targetGrp = fileGroups[fileGroups.length - 1]; // use the last file group
    } else {
      targetGrp = addGroup('file');
    }
    if (!targetGrp) return null;

    // Check if already open in this group
    const existing = targetGrp.tabs.find(t => t.filePath === filePath);
    if (existing) {
      activateTab(targetGrp, existing.id);
      _applyPaneOpts(filePath);
      // ★ 文件已打开：直接触发 editor 搜索（如果有 _nextSearch）
      if (window._nextSearch) {
        var s = window._nextSearch; window._nextSearch = null;
        setTimeout(function () { _triggerEditorFind(s); }, 150);
      }
      return existing;
    }

    // Preview mode: reuse existing preview tab
    const previewTab = targetGrp.tabs.find(t => t.preview);
    if (previewTab) {
      // ★ 先销毁旧编辑器再清空 pane（防孤儿 widget → not-a-child，同 replaceFileInTab）
      var _oldPathR = previewTab.filePath;
      if (_oldPathR && _oldPathR !== filePath && previewTab.paneEl &&
          window.qqqEditor && window.qqqEditor.disposePaneEditor) {
        try { window.qqqEditor.disposePaneEditor(_oldPathR, previewTab.paneEl); } catch (_) {}
      }
      if (previewTab.paneEl) previewTab.paneEl.innerHTML = '';
      previewTab.filePath = filePath;
      previewTab.title = fileName;
      // ★ 2026-09-26: 换文件重置 deleted + 旧路径文档级真理释放（同 replaceFileInTab）
      previewTab.deleted = !!_deletedPaths[filePath];
      if (_oldPathR && _oldPathR !== filePath) _releaseDocStateIfLast(_oldPathR);
      // ★ dirty 从编辑器真理读（同 replaceFileInTab）
      previewTab.dirty = !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(filePath));
      // ★ 文档级真理：已编辑过 → 正体（全组一致）；从未编辑 → 斜体预览
      previewTab.preview = !_pinnedPaths[filePath];
      _setTabState(filePath, { dirty: previewTab.dirty, preview: previewTab.preview });
      activateTab(targetGrp, previewTab.id);
      document.dispatchEvent(new CustomEvent('qqq-file-open-in-pane', { detail: { path: filePath, pane: previewTab.paneEl } }));
      persistOpenTabs();
      return previewTab;
    }

    const tabId = _nextTabId++;
    const tab = { id: tabId, title: fileName, filePath: filePath, closable: true, onActivate: null, onClose: null, preview: !_pinnedPaths[filePath], dirty: !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(filePath)) };
    const btn = createTabBtn(tab, targetGrp);
    targetGrp.barEl.appendChild(btn);
    const pane = createTabPane(tab);
    targetGrp.contentEl.appendChild(pane);
    tab.paneEl = pane;
    targetGrp.tabs.push(tab);
    activateTab(targetGrp, tabId);
    document.dispatchEvent(new CustomEvent('qqq-file-open-in-pane', { detail: { path: filePath, pane: pane } }));
    persistOpenTabs();
    return tab;
  }

  // ★ 在活跃 editor 中触发查找（活跃 = 最后聚焦/最近激活的 pane 实例，editor.js 维护）
  //   控件机器唯一入口 = qqqEditor.openFindWidget（本文件旧内联实现已删）
  //   '__FIND__' = 「无词开空控件」sentinel（AI 面板三级搜索用）
  function _triggerEditorFind(searchText) {
    if (!searchText) return;
    var ed = window.qqqEditor && window.qqqEditor.getEditorInstance();
    if (!ed) return;
    var realSearch = (searchText === '__FIND__') ? '' : searchText;
    if (window.qqqEditor && window.qqqEditor.openFindWidget) {
      window.qqqEditor.openFindWidget(ed, { search: realSearch, allowEmpty: true });
    }
  }

  // ★ 应用 _nextPaneOpts 的跳行 + 行闪 + 查找控件预填（已有文件点击搜索列表时使用）
  //   高亮唯一机器 = qqqEditor.applySearchJump（旧本文件自绘 + 查找控件双份实现已删）
  function _applyPaneOpts(filePath) {
    var _paneOpts = window._nextPaneOpts || {};
    window._nextPaneOpts = null;
    // ★ 只读自愈：命中已开 tab 时按本次意图重置只读（dsecret 只读预览 → 普通打开即恢复可编辑）
    if (window.qqqEditor && window.qqqEditor.setPathReadOnly) {
      try { window.qqqEditor.setPathReadOnly(filePath, !!_paneOpts.readOnly); } catch (_) { }
    }
    if (!_paneOpts.line) return;
    setTimeout(function () {
      // ★ 取目标文件对应的编辑器（pane 编辑器优先——split view 每格独立实例）
      var ed = window.qqqEditor && window.qqqEditor.getEditorForFile(filePath);
      if (!ed) return;
      if (window.qqqEditor.applySearchJump) window.qqqEditor.applySearchJump(ed, _paneOpts);
    }, 400);
  }

  // ---- Public: open file in left (first) file group ----
  function openFileInLeftGroup(filePath) {
    filePath = _fp(filePath);   // ★ 路径归一
    const fileName = filePath.split(/[/\\]/).pop() || filePath;
    const fileGroups = groups.filter(g => g.type === 'file');
    if (fileGroups.length === 0) return openFile(filePath);
    const targetGrp = fileGroups[0];
    const existing = targetGrp.tabs.find(t => t.filePath === filePath);
    if (existing) { activateTab(targetGrp, existing.id); return existing; }

    // Preview mode: reuse existing preview tab
    const previewTab = targetGrp.tabs.find(t => t.preview);
    if (previewTab) {
      // ★ 先销毁旧编辑器再清空 pane（防孤儿 widget → not-a-child，同 replaceFileInTab）
      var _oldPathL = previewTab.filePath;
      if (_oldPathL && _oldPathL !== filePath && previewTab.paneEl &&
          window.qqqEditor && window.qqqEditor.disposePaneEditor) {
        try { window.qqqEditor.disposePaneEditor(_oldPathL, previewTab.paneEl); } catch (_) {}
      }
      if (previewTab.paneEl) previewTab.paneEl.innerHTML = '';
      previewTab.filePath = filePath;
      previewTab.title = fileName;
      // ★ 2026-09-26: 换文件重置 deleted + 旧路径文档级真理释放（同 replaceFileInTab）
      previewTab.deleted = !!_deletedPaths[filePath];
      if (_oldPathL && _oldPathL !== filePath) _releaseDocStateIfLast(_oldPathL);
      // ★ dirty 从编辑器真理读（同 replaceFileInTab）
      previewTab.dirty = !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(filePath));
      // ★ 文档级真理：已编辑过 → 正体（全组一致）；从未编辑 → 斜体预览
      previewTab.preview = !_pinnedPaths[filePath];
      _setTabState(filePath, { dirty: previewTab.dirty, preview: previewTab.preview });
      activateTab(targetGrp, previewTab.id);
      document.dispatchEvent(new CustomEvent('qqq-file-open-in-pane', { detail: { path: filePath, pane: previewTab.paneEl } }));
      persistOpenTabs();
      return previewTab;
    }

    const tabId = _nextTabId++;
    const tab = { id: tabId, title: fileName, filePath: filePath, closable: true, onActivate: null, onClose: null, preview: !_pinnedPaths[filePath], dirty: !!(window.qqqEditor && window.qqqEditor.isPathDirty && window.qqqEditor.isPathDirty(filePath)) };
    const btn = createTabBtn(tab, targetGrp);
    targetGrp.barEl.appendChild(btn);
    const pane = createTabPane(tab);
    targetGrp.contentEl.appendChild(pane);
    tab.paneEl = pane;
    targetGrp.tabs.push(tab);
    activateTab(targetGrp, tabId);
    document.dispatchEvent(new CustomEvent('qqq-file-open-in-pane', { detail: { path: filePath, pane: pane } }));
    persistOpenTabs();
    return tab;
  }

  // ---- Public: open custom tab in file group (kmd terminal etc.) ----
  // ★ 2026-08-12: kmd 例外——X 区中间/右侧 editor 分组（非 gaea 分组）。
  //   单例语义（customId 已打开 → 激活返回，opts.allowMulti=true 跳过——kmd 多开 2026-08-18）；
  //   内容由 renderFn 渲染（iframe/任意 DOM）；无 filePath → 不触发 Monaco 挂载、
  //   不进 editor.tabs 持久化（_collectAllTabs 只收 filePath）；
  //   ★ 2026-08-18: 右键菜单支持（custom tab 在右/左组重开——onReopen 回调优先，
  //   否则 tab-manager 通用复刻 renderFn）；opts.group = 'right' | 'left' | 组对象 指定目标分组；
  //   tab 关闭走常规 closeTabById（pane.remove + onClose）。
  function openFileCustomTab(customId, title, renderFn, opts) {
    opts = opts || {};
    // 单例：任何 file 分组已打开同 customId → 激活（allowMulti=true 时跳过，每次新建）
    if (!opts.allowMulti) {
      for (const grp of groups) {
        if (grp.type !== 'file') continue;
        const existing = grp.tabs.find(t => t.customId === customId);
        if (existing) {
          activateTab(grp, existing.id);
          return existing;
        }
      }
    }
    // 目标分组：opts.group 指定（'right'/'left'/组对象）→ 默认第一个 file 分组
    let fileGrp = null;
    if (opts.group === 'right') {
      const fgs = groups.filter(g => g.type === 'file');
      fileGrp = fgs.length >= 2 ? fgs[fgs.length - 1] : addGroup('file');
    } else if (opts.group === 'left') {
      const fgs = groups.filter(g => g.type === 'file');
      fileGrp = fgs.length >= 1 ? fgs[0] : addGroup('file');
    } else if (opts.group && typeof opts.group === 'object') {
      fileGrp = opts.group;
    } else if (typeof opts.groupIdx === 'number') {
      // ★ 恢复路径：回原组（绝对组序号）；组已不存在 → 回落默认分组
      for (var _cgi = 0; _cgi < groups.length; _cgi++) {
        if (groups[_cgi].idx === opts.groupIdx && groups[_cgi].type === 'file') { fileGrp = groups[_cgi]; break; }
      }
    }
    if (!fileGrp) {
      fileGrp = groups.find(g => g.type === 'file');
      if (!fileGrp) fileGrp = addGroup('file');
    }
    if (!fileGrp) return null;

    const tabId = _nextTabId++;
    const tab = { id: tabId, customId: customId, title: title, closable: true, icon: opts.icon || null, onActivate: null, onClose: null, custom: true, preview: false, dirty: false };
    // ★ 2026-08-18: 保存渲染闭包供右键「重开」通用复刻（goods 注册 onReopen 则优先）
    tab._custom = { renderFn: renderFn, opts: opts };
    const btn = createTabBtn(tab, fileGrp);
    fileGrp.barEl.appendChild(btn);
    const pane = createTabPane(tab);
    fileGrp.contentEl.appendChild(pane);
    tab.paneEl = pane;
    fileGrp.tabs.push(tab);
    activateTab(fileGrp, tabId);

    if (renderFn) {
      try { renderFn(pane, tab); }
      catch (e) { pane.textContent = 'render error: ' + (e && e.message); }
    }
    return tab;
  }

  // ★ 2026-08-18: 右键「在右/左组再开」custom tab（kmd 等）
  //   优先 tab.onReopen（goods 自管：新会话/标题序号/内部注册表）；未注册 → 通用复刻 renderFn。
  function _reopenCustomInGroup(tab, side) {
    // goods 自管重开（kmd.js: openKmdTab(side)）——内部会话注册/标题序号由 goods 闭包掌控
    if (typeof tab.onReopen === 'function') {
      try { return tab.onReopen(side); } catch (_) { return null; }
    }
    // 通用复刻：同 renderFn/opts 新建 tab
    var c = tab._custom;
    if (!c) return null;
    const fgs = groups.filter(g => g.type === 'file');
    let targetGrp = null;
    if (side === 'right') {
      targetGrp = fgs.length >= 2 ? fgs[fgs.length - 1] : addGroup('file');
    } else {
      targetGrp = fgs.length >= 1 ? fgs[0] : addGroup('file');
    }
    if (!targetGrp) return null;
    if (!c.opts.allowMulti) {
      const existing = targetGrp.tabs.find(t => t.customId === tab.customId);
      if (existing) { activateTab(targetGrp, existing.id); return existing; }
    }
    const tabId = _nextTabId++;
    const nt = { id: tabId, customId: tab.customId, title: tab.title, closable: true, icon: tab.icon, onActivate: null, onClose: null, custom: true, preview: false, dirty: false, onReopen: tab.onReopen };
    nt._custom = c;
    const btn = createTabBtn(nt, targetGrp);
    targetGrp.barEl.appendChild(btn);
    const pane = createTabPane(nt);
    targetGrp.contentEl.appendChild(pane);
    nt.paneEl = pane;
    targetGrp.tabs.push(nt);
    activateTab(targetGrp, tabId);
    if (c.renderFn) {
      try { c.renderFn(pane, nt); }
      catch (e) { pane.textContent = 'render error: ' + (e && e.message); }
    }
    return nt;
  }

  // ---- Public: close tab ----
  function closeTab(groupIdx, tabId) {
    const grp = groups[groupIdx];
    if (!grp) return;
    closeTabById(grp, tabId);
  }

  // ---- Persistence: editor tabs + gaea tabs + cursor positions → only.sq3 (项目资产) ----
  var _restored = false;
  var _hadTabs = false;   // ★ 2026-09-26: 本会话是否开过文件 tab（空列表写盘守卫——防 fresh/空窗误清既有持久化）
  var _hadCustom = false; // 同语义：本会话是否开过可恢复 custom tab
  // ★ 2026-09-21: 恢复同步派发窗口标志——Markdown 自动预览此窗口内静默（防 Ctrl+R 恢复风暴）
  var _restoring = false;
  var _persistTimer = null;
  var _restoreRetryTimer = null;

  function _folderFromUrl() {
    var m = window.location.search.match(/[?&]folder=([^&]+)/);
    if (m) {
      try { return decodeURIComponent(m[1]).replace(/\\/g, '/').replace(/\/$/, ''); }
      catch (_) { }
    }
    return null;
  }

  function _onlyDb() {
    var root = window._workspaceRoot || _folderFromUrl();
    if (!root || !window.qgs || typeof window.qgs.project !== 'function') return null;
    return window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' });
  }

  // ★ custom tab（多开实例：inbox 等）持久化——只收「已注册恢复器」的 customId：
  //   未注册恢复器 = 无重建通道，收进来只会恢复一个空壳 → 一律跳过。
  //   恢复器由 goods 自己注册（dm.js → registerCustomTabRestorer('inbox', …)）。
  var _customRestorers = {};
  function registerCustomTabRestorer(customId, fn) {
    if (customId && typeof fn === 'function') _customRestorers[customId] = fn;
  }
  function _collectCustomTabs() {
    var out = [];
    for (var gi = 0; gi < groups.length; gi++) {
      var grp = groups[gi];
      if (grp.type !== 'file') continue;
      for (var ti = 0; ti < grp.tabs.length; ti++) {
        var t = grp.tabs[ti];
        if (!t.customId || !_customRestorers[t.customId]) continue;
        var st = null;
        try { st = (typeof t.getState === 'function') ? t.getState() : null; } catch (_) { st = null; }
        out.push({ customId: t.customId, groupIdx: grp.idx, title: t.title, active: t.id === grp.activeTabId, state: st });
      }
    }
    return out;
  }

  // ★ 收集 file tabs + gaea 活跃 tab ID + A 区活跃 good ID
  function _collectAllTabs() {
    var all = [];
    for (var gi = 0; gi < groups.length; gi++) {
      var grp = groups[gi];
      if (grp.type !== 'file') continue;
      for (var ti = 0; ti < grp.tabs.length; ti++) {
        var t = grp.tabs[ti];
        if (t.filePath) {
          all.push({ path: t.filePath, groupIdx: grp.idx, active: t.id === grp.activeTabId, preview: !!t.preview });
        }
      }
    }
    return all;
  }

  function persistOpenTabs() {
    if (!_restored) return;
    if (_persistTimer) clearTimeout(_persistTimer);
    _persistTimer = setTimeout(_doPersist, 250);
  }

  function _doPersist() {
    _persistTimer = null;
    var db = _onlyDb();
    if (!db) return;
    var all = _collectAllTabs();
    if (window.qqqEditor && window.qqqEditor.getAllEditorPositions) {
      var pos = window.qqqEditor.getAllEditorPositions();
      db.set('editor.positions', Object.keys(pos).length > 0 ? pos : null).catch(function () { });
    }
    // ★ 2026-09-26: 空列表也写——「全部关闭」是显式意图；旧实现只在非空时写 → 关完标签后磁盘残留
    //   旧列表 → 重启把用户已关掉的标签全量复活。空写仅限本会话开过文件（_hadTabs）。
    if (all.length > 0) _hadTabs = true;
    if (all.length > 0 || _hadTabs) {
      db.set('editor.tabs', all).catch(function () { });
    }
    // ★ 多开 custom tab（inbox）持久化：同「空列表也写」语义（关完 = 显式意图）
    var custom = _collectCustomTabs();
    if (custom.length > 0) _hadCustom = true;
    if (custom.length > 0 || _hadCustom) {
      db.set('editor.customTabs', custom).catch(function () { });
    }
    // ★ gaea 分组活跃 tab
    var gaeaGrp = getGaeaGroup();
    if (gaeaGrp && gaeaGrp.activeTabId) {
      var gaeaActive = null;
      for (var gi = 0; gi < gaeaGrp.tabs.length; gi++) {
        var t = gaeaGrp.tabs[gi];
        if (t.id === gaeaGrp.activeTabId) {
          gaeaActive = { gaeaId: t.gaeaId || t.id, title: t.title };
          break;
        }
      }
      if (gaeaActive) db.set('editor.gaeaActiveTab', gaeaActive).catch(function () { });
    }
  }

  // ★ 重试恢复：等 _workspaceRoot 就绪
  function _scheduleRestoreRetry() {
    if (_restoreRetryTimer) return;
    _restoreRetryTimer = setInterval(function () {
      if (_restored) { clearInterval(_restoreRetryTimer); _restoreRetryTimer = null; return; }
      if (_onlyDb()) {
        clearInterval(_restoreRetryTimer);
        _restoreRetryTimer = null;
        _doRestore();
      }
    }, 300);
  }

  async function _doRestore() {
    var db = _onlyDb();
    if (!db) { _scheduleRestoreRetry(); return; }
    try {
      // ★ 恢复 file tabs
      var all = await db.get('editor.tabs');
      if (Array.isArray(all) && all.length > 0) {
        var pos = await db.get('editor.positions').catch(function () { return null; });
        if (pos && typeof pos === 'object') { window.qqqPendingEditorPositions = pos; }
        // ★ 恢复同步派发窗口静默 Markdown 自动预览（恢复性打开≠用户动作——防恢复风暴开一堆预览）
        _restoring = true;
        try {
          for (var i = 0; i < all.length; i++) {
            var item = all[i];
            if (item.path) {
              var _rp = _fp(item.path);   // ★ 路径归一（旧版本可能持久化过反斜杠写法）
              // ★ 重建文档级 pin 真理（持久化 preview=false = 已编辑过 → 正体，跨分组一致）
              if (!item.preview) _pinnedPaths[_rp] = true;
              document.dispatchEvent(new CustomEvent('qqq-file-open', { detail: { path: _rp, groupIdx: item.groupIdx } }));
              // ★ 2026-08-17: 恢复后检查文件是否存在（已删除的文件显示灰色+删除线）
              setTimeout(function(fp) { _checkFileDeleted(fp); }, 500, _rp);
            }
          }
        } finally { _restoring = false; }
        setTimeout(function () { window.qqqPendingEditorPositions = null; }, 4000);
      }
    } catch (e) { /* ignore */ }
    _restored = true;

    // ★ 延迟恢复 gaea 分组活跃 tab（等 goods 注册完毕）
    db.get('editor.gaeaActiveTab').then(function (gaeaTab) {
      if (!gaeaTab || !gaeaTab.gaeaId) return;
      setTimeout(function () {
        var grp = getGaeaGroup();
        if (!grp) return;
        // ★ 多实例 goods：同 gaeaId 多张卡按 title 精确回认（标题 = 卡片上下文唯一可辨身份），
        //   无 title 命中才回落首张——单实例 goods 恒单候选，行为零变化
        var cands = grp.tabs.filter(function (t) { return t.gaeaId === gaeaTab.gaeaId || t.id === gaeaTab.gaeaId; });
        if (cands.length === 0 || !window.qqqTabs) return;
        var pick = cands[0];
        for (var i = 0; i < cands.length; i++) {
          if (cands[i].title === gaeaTab.title) { pick = cands[i]; break; }
        }
        window.qqqTabs.activateTab(grp, pick.id);
      }, 800);
    }).catch(function () { });

    // ★ custom tab（inbox 多开）恢复：等文件 tab 落位后按原组重建
    db.get('editor.customTabs').then(function (customs) {
      if (!Array.isArray(customs) || !customs.length) return;
      setTimeout(function () {
        customs.forEach(function (c) {
          var fn = c && _customRestorers[c.customId];
          if (!fn) return;
          try { fn({ groupIdx: c.groupIdx, title: c.title, state: c.state }); } catch (_) { }
        });
      }, 600);
    }).catch(function () { });

    // ★ 触发 A 区活性恢复
    document.dispatchEvent(new CustomEvent('qqq-a-zone-restore'));
  }

  function restoreOpenTabs() {
    // ★ fresh=1 永不恢复
    if (window.location.search.indexOf('fresh=1') !== -1) { _restored = true; return; }
    _doRestore();
  }

  // ★ 自定义漫游名字（2026-09-29 · 用户定案）：roam 常驻标签标题 = qqqPrefs 'roamName'
  //   （老 q3 语义 100%：漫游名 = 面板/标签标题；默认「Roam」，编辑框占位范例「的梦gaea」）。正版门在数据层
  //   （qqq-prefs premium：未激活 get 恒「Roam」 + set 拒绝）——本处只管读 + 显示净化。
  //   上限 _ROAM_NAME_MAX 与 qqq-prefs 注册表 roamName.maxlen 同值（两处同改）。
  var _ROAM_NAME_MAX = 12;
  var _ROAM_NAME_FB = 'Roam';
  function _sanitizeRoamName(s) {
    var t = String(s == null ? '' : s);
    t = t.replace(/[\r\n]+/g, ' ');
    t = t.replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '');
    t = t.replace(/<[^>]*>/g, '');
    t = t.replace(/\s+/g, ' ').trim();
    var cps = Array.from(t);
    if (cps.length > _ROAM_NAME_MAX) { t = cps.slice(0, _ROAM_NAME_MAX).join(''); }
    return t;
  }
  function roamTitle() {
    var v = '';
    try { if (window.qqqPrefs && window.qqqPrefs.get) { v = window.qqqPrefs.get('roamName'); } } catch (e) { /* */ }
    return _sanitizeRoamName(v) || _ROAM_NAME_FB;
  }
  var _roamNameSub = false;
  function _applyRoamTitle() {
    try {
      var grp = getGaeaGroup();
      if (!grp) { return; }
      var t = grp.tabs.find(function (x) { return x.gaeaId === 'roam'; });
      if (!t) { return; }
      var nt = roamTitle();
      if (t.title !== nt) { renameGaeaTab(t.id, nt); }
    } catch (e) { /* */ }
  }

  // ★ roam 硬创建函数：零依赖 goods/gaea-host，零异步
  function _createRoamTabHard() {
    addGaeaTab('roam', roamTitle(), function (pane) {
      pane.style.cssText = 'position:relative; width:100%; height:100%; overflow:hidden;';
      var iframe = document.createElement('iframe');
      iframe.src = '/qqqide/goods/file-explorer/q2-roam.html';
      iframe.style.cssText = 'width:100%; height:100%; border:none;';
      iframe.setAttribute('frameborder', '0');
      pane.appendChild(iframe);
    }, { closable: false });
  }

  function ensureRoamTab() {
    var gaeaGrp = getGaeaGroup();
    if (!gaeaGrp) return;
    var hasRoam = gaeaGrp.tabs.some(function(t) { return t.gaeaId === 'roam'; });
    if (hasRoam) return;
    _createRoamTabHard();
  }

  function init(host) {
    _encInjectStyle();   // ★ 编码徽标样式必须早于任何 tab 创建就位（曾懒注入于弹层 → 首次右键前徽标裸文本/空框两种错态）
    hostEl = host;
    hostEl.innerHTML = '';

    if (window.ResizeObserver) {
      new ResizeObserver(function() {
        _onGroupResize();
        ensureRoamTab();
      }).observe(hostEl);
    }
    window.addEventListener('resize', _onGroupResize);
    addGroup('gaea');
    // ★ roam 永远是 gaea 分组的第一个标签，在所有持久化/异步逻辑之前同步创建
    _createRoamTabHard();
    // ★ 漫游名实时同步（2026-09-29）：设置中心修改 / 云端拉取 / 恢复默认 / 激活态变化 → 标签标题即刻跟随
    if (!_roamNameSub && window.qqqPrefs && window.qqqPrefs.onChange) {
      _roamNameSub = true;
      try { window.qqqPrefs.onChange(function (key) { if (key === 'roamName' || key === null) { _applyRoamTitle(); } }); } catch (e) { /* */ }
    }
    setTimeout(function () { restoreOpenTabs(); }, 100);
  }

  // ---- closeTabById override: re-create roam if closed + persist ----
  var _closeTabByIdHook = closeTabById;
  closeTabById = function (grp, tabId) {
    _closeTabByIdHook(grp, tabId);
    if (grp && grp.type === 'gaea') {
      setTimeout(function() { ensureRoamTab(); }, 50);
    }
    persistOpenTabs();
  };

  // ★ Markdown 自动预览通知（2026-09-21 v4；设置 mdview.auto，出厂默认开）——
  //   唯一挂载点 = 三个打开函数统一包装（穷举一切打开路径：树/Roam/navigator/AI 链接/右键分组/预览内链接）；
  //   语义 = 任何成功「打开」一个 .md → 确保其预览存在（已有则零动作；不管关闭/不接标签切换）；
  //   _restoring 窗口静默（恢复风暴），其余一切路径均视为用户动作零静默。
  function _notifyMdOpened(filePath, result) {
    filePath = _fp(filePath);   // ★ 路径归一（md 预览内部另有 _norm，双保险）
    if (!filePath || !result || _restoring) return;
    try {
      var mp = window.qqqMdPreview;
      if (mp && typeof mp.onFileOpened === 'function') mp.onFileOpened(filePath);
    } catch (_) { }
  }

  // Hook: save after every tab change
  var _origOpenFile = openFile;
  openFile = function (filePath, opts) {
    const result = _origOpenFile(filePath, opts);
    persistOpenTabs();
    _notifyMdOpened(filePath, result);
    return result;
  };
  var _origOpenFileR = openFileInRightGroup;
  openFileInRightGroup = function (filePath, opts) {
    var result = _origOpenFileR(filePath, opts);
    _notifyMdOpened(filePath, result);
    return result;
  };
  var _origOpenFileL = openFileInLeftGroup;
  openFileInLeftGroup = function (filePath, opts) {
    var result = _origOpenFileL(filePath, opts);
    _notifyMdOpened(filePath, result);
    return result;
  };

  var _origActivateTab = activateTab;
  activateTab = function (grp, tabId) {
    _origActivateTab(grp, tabId);
    persistOpenTabs();
  };

  // ---- Public: getters ----
  function getGroups() { return groups.slice(); }
  function getGaeaGroup() { return groups.find(g => g.type === 'gaea') || null; }

  // ---- Rename custom/file tab（kmd 命名：实时同步 + 边界守卫） ----
  // 守卫：空标题忽略（保留原标题）；按 code point 计数（emoji/中文按字符）超 40 截断；
  //       textContent 更新（防 HTML 注入）。
  function setCustomTabTitle(tabId, title) {
    var t = String(title == null ? '' : title).trim();
    if (!t) return null;
    var cps = Array.from(t);
    if (cps.length > 40) { t = cps.slice(0, 40).join(''); }
    for (const grp of groups) {
      const tab = grp.tabs.find(x => x.id === tabId);
      if (!tab) continue;
      tab.title = t;
      const btn = grp.barEl.querySelector('[data-tab-id="' + tabId + '"]');
      if (btn) {
        const nameSpan = btn.querySelector('.qqq-tab-name');
        if (nameSpan) nameSpan.textContent = t;
      }
      return tab;
    }
    return null;
  }

  // ---- Rename a gaea tab (update title in tab object + button DOM) ----
  function renameGaeaTab(tabId, newTitle) {
    var grp = getGaeaGroup();
    if (!grp) return;
    var tab = grp.tabs.find(function (t) { return t.id === tabId; });
    if (!tab) return;
    tab.title = newTitle;
    var btn = grp.barEl.querySelector('[data-tab-id="' + tabId + '"]');
    if (btn) {
      var nameSpan = btn.querySelector('.qqq-tab-name');
      if (nameSpan) nameSpan.textContent = newTitle;
    }
  }

  // ---- Listen for tab dirty events from editor ----
  document.addEventListener('qqq-tab-dirty', e => {
    const path = e.detail && e.detail.path;
    const dirty = e.detail && e.detail.dirty;
    if (!path) return;
    // ★ 2026-08-16 定案：dirty/preview 全量广播——文档状态跨分组 100% 一致
    setTabDirty(path, dirty);
  });

  window.qqqTabs = {
    init,
    addGaeaTab,
    openFile,
    openFileInRightGroup,
    openFileInLeftGroup,
    openFileCustomTab,
    setCustomTabTitle,
    splitRight,
    closeTab,
    activateTab,
    getGroups,
    getGaeaGroup,
    renameGaeaTab,
    roamTitle,
    setTabDirty,
    setTabDeleted: _setTabDeleted,
    // ★ custom tab 持久化恢复器注册（goods 自管重建；未注册 = 不持久化）
    registerCustomTabRestorer,
    // ★ 编码徽标外部刷新入口（shell-rpc / editor 外部重载后调用）
    refreshEncForPath,
    // ★ 2026-09-20 面包屑编码徽标（恒显读占位；语义/渲染与 tab 徽标同源）
    renderEncIndicator,
    openEncPopupForPath,
    // ★ 2026-09-27：保存失败弹窗动作直通（另存为指定编码 / 错误解析）
    applySaveAsEnc,
    encErrInfo,
    // 退出落盘专用：清在飞防抖并立即落盘（实现恒走 _doPersist——历史上曾调用未定义函数打断资产落盘）
    flushOpenTabs: function () { if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; _doPersist(); } },
  };
})();