// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// recent-folders.js — 「最近文件夹」唯一真源（数据 + 行渲染）
//
// 两个消费面（禁各自再造一套）：
//   ① AI 视口「+」块 hover 下拉           core/ai-viewport.js  _renderRecentDropdown
//   ② qd 菜单 → 开新窗口 → hover 列表     core/shell-menu.js   _paintMenuRecent
//
// 数据 = 同一条记忆的两处存储，读写恒双写（并集合并，跨实例/跨启动目录不丢）：
//   local  global.sq3  ns='qqqide'  key='recent_folders'
//   OS     ws.sq3                   key='recentFolders'
// 口径：路径归一（反斜杠→正斜杠、去尾斜杠）→ 去重 → atime 降序 → cap 100。
//   垃圾路径拒绝：quest 楼层目录 / 粘贴目录（路径含 /_qqq、/_qqqvault）不入历史。
//
// 删除（用户点行尾 ×）——本文件最要紧的一条：
//   删除写墓碑（local 'recent_folders_removed' + OS 'recentFoldersRemoved'），
//   一切并集合并恒过滤墓碑。没有墓碑时「删除」必然被复活：本域的兜底语义就是
//   local ∪ OS，删掉的那条会从另一侧并集回来；别的窗口内存里也还留着它，
//   它们任何一次整表写回都会把它带回来。墓碑是唯一能同时挡住这两条路的机制。
//   重新添加同一路径（bump）= 清除该路径的墓碑（显式添加即撤销删除），天然自愈。
//
// 写盘：local 走 bridge.state.setNow（立即落盘）；OS 走 wsState.set（tmp+rename 原子）。
//   全部写操作在模块内串行（_chain），且写前重读两侧 + 墓碑再合并 → 不覆盖并发写入
//   （旧实现各自读-改-写，两窗口同时写会互相抹掉对方的条目）。
//
// 跨窗口：订阅两侧 onChange → 60ms 去抖 → refresh → 列表真变化才通知订阅者
//   （onChange(cb) / window 事件 'qqq-recent-folders-changed'）——开着下拉的窗口即时跟随。
//
// 行渲染：buildRow = 唯一实现（图标 + 名字 + 路径 + 行尾 ×）。位置契约：× 恒在右；
//   左侧位属于 search 记忆下拉（另一个域，独立类 .hx，不共用本类）。
// ============================================================================

(function () {
  'use strict';

  var NS = 'qqqide';
  var LOCAL_KEY = 'recent_folders';
  var LOCAL_TOMB_KEY = 'recent_folders_removed';
  var OS_KEY = 'recentFolders';
  var OS_TOMB_KEY = 'recentFoldersRemoved';
  var MAX = 100;
  var MAX_TOMB = 500;
  var SYNC_DEBOUNCE_MS = 60;

  var _list = [];                        // 合并后的视图（atime 降序）
  var _tomb = Object.create(null);       // path → at（墓碑；合并恒过滤）
  var _loaded = false;
  var _ready = null;                     // 首次 load 的 Promise（幂等）
  var _chain = Promise.resolve();        // 写读串行队列（防并发互相覆盖）
  var _subs = [];
  var _watchBound = false;
  var _syncTimer = null;

  // ---- bridge -------------------------------------------------------------
  function _bridge() {
    var b = (typeof window !== 'undefined') ? window.qqqideBridge : null;
    return (b && b.state && typeof b.state.get === 'function') ? b : null;
  }
  function _ws() {
    var b = (typeof window !== 'undefined') ? window.qqqideBridge : null;
    return (b && b.wsState && typeof b.wsState.get === 'function') ? b.wsState : null;
  }
  function _ns() {
    try {
      if (window.qgs && typeof window.qgs.ns === 'function') return window.qgs.ns(NS, { v: 1, form: 'doc' });
    } catch (_) { }
    return null;
  }

  // ---- path ---------------------------------------------------------------
  function normPath(p) {
    var s = String(p == null ? '' : p).replace(/\\/g, '/');
    while (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.slice(0, -1);
    return s;
  }
  function baseName(p) {
    var parts = normPath(p).split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : normPath(p);
  }
  function isValidPath(p) {
    var s = normPath(p);
    if (!s) return false;
    var low = s.toLowerCase();
    if (low.indexOf('/_qqq') !== -1 || low.indexOf('/_qqqvault') !== -1) return false;
    return true;
  }

  // ---- 读（直读桥，绕 state-sdk 5s 渲染缓存：多窗口/跨 frame 写入必须即时可见）----
  function _asList(v) { return Array.isArray(v) ? v : null; }

  function _readLocal() {
    var b = _bridge();
    if (b) {
      return Promise.resolve(b.state.get(NS, LOCAL_KEY)).then(_asList).catch(function () { return null; });
    }
    var s = _ns();
    if (s) return Promise.resolve(s.get(LOCAL_KEY)).then(_asList).catch(function () { return null; });
    return Promise.resolve(null);
  }
  function _readLocalTomb() {
    var b = _bridge();
    if (b) {
      return Promise.resolve(b.state.get(NS, LOCAL_TOMB_KEY)).then(_asList).catch(function () { return null; });
    }
    var s = _ns();
    if (s) return Promise.resolve(s.get(LOCAL_TOMB_KEY)).then(_asList).catch(function () { return null; });
    return Promise.resolve(null);
  }
  function _readOs() {
    var w = _ws();
    if (!w) return Promise.resolve(null);
    return Promise.resolve(w.get(OS_KEY)).then(_asList).catch(function () { return null; });
  }
  function _readOsTomb() {
    var w = _ws();
    if (!w) return Promise.resolve(null);
    return Promise.resolve(w.get(OS_TOMB_KEY)).then(_asList).catch(function () { return null; });
  }

  // ---- 写 ----
  function _writeLocal(key, value) {
    var b = _bridge();
    if (b) {
      var f = b.state.setNow || b.state.set;
      try { return Promise.resolve(f.call(b.state, NS, key, value)).catch(function () { return false; }); } catch (_) { return Promise.resolve(false); }
    }
    var s = _ns();
    if (s) {
      var g = s.setNow || s.set;
      try { return Promise.resolve(g.call(s, key, value)).catch(function () { return false; }); } catch (_) { }
    }
    return Promise.resolve(false);
  }
  function _writeOs(key, value) {
    var w = _ws();
    if (!w || typeof w.set !== 'function') return Promise.resolve(false);
    try { return Promise.resolve(w.set(key, value)).catch(function () { return false; }); } catch (_) { return Promise.resolve(false); }
  }

  // ---- 合并（唯一算法）：去无效 / 去重 / 滤墓碑 / atime 降序 / cap ----
  function _merge() {
    var map = Object.create(null);
    function put(f) {
      if (!f || !f.path) return;
      var p = normPath(f.path);
      if (!isValidPath(p)) return;
      if (_tomb[p]) return;                       // ★ 墓碑恒过滤（删除不复活）
      var at = f.atime || 0;
      var ex = map[p];
      if (!ex) { map[p] = { path: p, name: f.name || baseName(p) || '', atime: at }; }
      else if (at >= ex.atime) { ex.atime = at; if (f.name) ex.name = f.name; }
      else if (!ex.name && f.name) { ex.name = f.name; }
    }
    for (var i = 0; i < arguments.length; i++) {
      var l = arguments[i];
      if (!Array.isArray(l)) continue;
      for (var j = 0; j < l.length; j++) put(l[j]);
    }
    var out = [];
    for (var k in map) { if (Object.prototype.hasOwnProperty.call(map, k)) out.push(map[k]); }
    out.sort(function (a, b) { return (b.atime || 0) - (a.atime || 0); });
    if (out.length > MAX) out.length = MAX;
    return out;
  }

  function _differs(a, b) {
    if (!a || !b) return true;
    if (a.length !== b.length) return true;
    for (var i = 0; i < a.length; i++) {
      if (a[i].path !== b[i].path) return true;
      if ((a[i].atime || 0) !== (b[i].atime || 0)) return true;
      if ((a[i].name || '') !== (b[i].name || '')) return true;
    }
    return false;
  }

  function _tombArray(tomb) {
    var arr = [];
    for (var k in tomb) { if (Object.prototype.hasOwnProperty.call(tomb, k)) arr.push({ path: k, at: tomb[k] || 0 }); }
    arr.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    if (arr.length > MAX_TOMB) arr.length = MAX_TOMB;   // 上限：留最近的（再老的删除记录让位，不会造成大规模复活）
    return arr;
  }

  function _readTombs() {
    return Promise.all([_readLocalTomb(), _readOsTomb()]).then(function (rs) {
      var map = Object.create(null);
      function put(arr) {
        if (!Array.isArray(arr)) return;
        for (var i = 0; i < arr.length; i++) {
          var t = arr[i];
          if (!t || !t.path) continue;
          var p = normPath(t.path);
          if (!p) continue;
          var at = t.at || 0;
          if (!map[p] || at > map[p]) map[p] = at;
        }
      }
      put(rs[0]);
      put(rs[1]);
      var arr = _tombArray(map);   // 统一 cap 口径
      var capped = Object.create(null);
      for (var i = 0; i < arr.length; i++) capped[arr[i].path] = arr[i].at;
      return capped;
    }).catch(function () { return Object.create(null); });
  }

  function _load() {
    return Promise.all([_readLocal(), (_ws() ? _readOs() : Promise.resolve(null)), _readTombs()]).then(function (rs) {
      var local = rs[0], os = rs[1];
      _tomb = rs[2] || Object.create(null);
      var merged = _merge(local, os, _list);
      var changed = _differs(_list, merged);
      _list = merged;
      _loaded = true;
      // 迁移/兜底：一侧为空而另一侧有货 → 双写建立两侧真理（老数据搬迁）。
      //   读失败（null）不写：拿不准就不动盘，绝不拿空表覆盖。
      if (merged.length > 0) {
        if (Array.isArray(local) && local.length === 0) _writeLocal(LOCAL_KEY, merged);
        if (Array.isArray(os) && os.length === 0) _writeOs(OS_KEY, merged);
      }
      return { list: merged, changed: changed };
    }).catch(function () {
      _loaded = true;
      return { list: _list.slice(), changed: false };
    });
  }

  // 写前重读 + 再合并（不覆盖并发写入）；tombAdd/tombClear = 本次墓碑增删
  function _persist(opts) {
    opts = opts || {};
    return Promise.all([_readLocal(), (_ws() ? _readOs() : Promise.resolve(null)), _readTombs()]).then(function (rs) {
      var tomb = Object.create(null);
      var fresh = rs[2] || Object.create(null);
      for (var k in fresh) { if (Object.prototype.hasOwnProperty.call(fresh, k)) tomb[k] = fresh[k]; }
      if (opts.tombClear) {
        for (var i = 0; i < opts.tombClear.length; i++) delete tomb[opts.tombClear[i]];
      }
      if (opts.tombAdd) {
        for (var j = 0; j < opts.tombAdd.length; j++) tomb[opts.tombAdd[j]] = Date.now();
      }
      _tomb = tomb;
      var merged = _merge(rs[0], rs[1], _list);
      _list = merged;
      _loaded = true;
      var writes = [_writeLocal(LOCAL_KEY, merged)];
      if (_ws()) writes.push(_writeOs(OS_KEY, merged));
      if (opts.tombAdd || opts.tombClear) {
        var arr = _tombArray(tomb);
        writes.push(_writeLocal(LOCAL_TOMB_KEY, arr));
        if (_ws()) writes.push(_writeOs(OS_TOMB_KEY, arr));
      }
      return Promise.all(writes).then(function (rs) {
        // 主真理 = 本地写（第一项）；false = 没真正落盘 → 调用方必须如实上屏
        return { list: merged, ok: rs[0] !== false };
      });
    });
  }

  function _enqueue(fn) {
    var p = _chain.then(fn, fn);
    _chain = p.then(function () { }, function () { });
    return p;
  }

  // ---- 订阅 / 广播 ----
  function _emit() {
    var snapshot = _list.slice();
    for (var i = 0; i < _subs.length; i++) {
      try { _subs[i](snapshot); } catch (e) { console.warn('[recent-folders] subscriber error', e); }
    }
    try { window.dispatchEvent(new CustomEvent('qqq-recent-folders-changed', { detail: { list: snapshot } })); } catch (_) { }
  }
  function onChange(cb) {
    if (typeof cb !== 'function') return function () { };
    _subs.push(cb);
    return function () {
      var i = _subs.indexOf(cb);
      if (i >= 0) _subs.splice(i, 1);
    };
  }

  function _scheduleSync() {
    if (_syncTimer) return;
    _syncTimer = setTimeout(function () {
      _syncTimer = null;
      refresh().catch(function () { });
    }, SYNC_DEBOUNCE_MS);
  }

  function _bindWatch() {
    if (_watchBound) return;
    _watchBound = true;
    try {
      var b = _bridge();
      if (b && typeof b.onChange === 'function') {
        b.onChange(function (msg) {
          if (!msg || msg.ns !== NS) return;
          if (msg.key !== LOCAL_KEY && msg.key !== LOCAL_TOMB_KEY) return;
          _scheduleSync();
        });
      }
    } catch (_) { }
    try {
      var w = _ws();
      if (w && typeof w.onChanged === 'function') {
        w.onChanged(function (msg) {
          if (!msg || (msg.key !== OS_KEY && msg.key !== OS_TOMB_KEY)) return;
          _scheduleSync();
        });
      }
    } catch (_) { }
  }

  // ---- 对外 API ----
  function ensure() {
    if (_ready) return _ready;
    _bindWatch();
    _ready = _enqueue(function () {
      return _load().then(function (r) { if (r.changed) _emit(); return _list.slice(); });
    }).catch(function () {
      _ready = null;                 // 失败可重试（读桥暂时不可用）
      return _list.slice();
    });
    return _ready;
  }

  function refresh() {
    return _enqueue(function () {
      return _load().then(function (r) { if (r.changed) _emit(); return _list.slice(); });
    });
  }

  function list() { return _list.slice(); }

  function bump(folderPath) {
    var p = normPath(folderPath);
    if (!isValidPath(p)) return Promise.resolve(false);
    return _enqueue(function () {
      return _load().then(function () {
        var next = [{ path: p, name: baseName(p), atime: Date.now() }];
        for (var i = 0; i < _list.length; i++) { if (_list[i].path !== p) next.push(_list[i]); }
        if (next.length > MAX) next.length = MAX;
        var prev = _list;
        _list = next;
        return _persist({ tombClear: [p] }).then(function (res) {
          if (!res || res.ok === false) { _list = prev; _emit(); return false; }   // 没落盘 = 回滚内存态
          _emit();
          return true;
        });
      });
    }).catch(function () { return false; });
  }

  function remove(folderPath) {
    var p = normPath(folderPath);
    if (!p) return Promise.resolve(false);
    return _enqueue(function () {
      return _load().then(function () {
        var had = false;
        var next = [];
        for (var i = 0; i < _list.length; i++) {
          if (_list[i].path === p) { had = true; } else { next.push(_list[i]); }
        }
        var prev = _list;
        _list = next;
        return _persist({ tombAdd: [p] }).then(function (res) {
          if (!res || res.ok === false) { _list = prev; _emit(); return { ok: false, had: had }; }
          _emit();
          return { ok: true, had: had };
        });
      });
    }).catch(function () { return { ok: false, had: false }; });
  }

  // 兜底刷盘（beforeunload / 工作空间保存）：只在已加载后生效，永不拿空表覆盖
  function flush() {
    if (!_loaded) return Promise.resolve(false);
    return _enqueue(function () { return _persist({}).then(function () { return true; }); }).catch(function () { return false; });
  }

  // ---- 行渲染（唯一实现）----
  function _trunc(name, max) {
    name = String(name == null ? '' : name);
    max = max || 24;
    return name.length > max ? name.slice(0, max) + '…' : name;
  }

  function buildRow(entry, opts) {
    opts = opts || {};
    entry = entry || {};
    var vPad = (opts.vPad == null) ? 8 : opts.vPad;
    var hPad = (opts.hPad == null) ? 12 : opts.hPad;

    var row = document.createElement('div');
    row.className = 'rf-row' + (opts.className ? ' ' + opts.className : '');
    row.style.cssText =
      'padding:' + vPad + 'px ' + hPad + 'px; cursor:default; display:flex; align-items:center; gap:6px;' +
      'font-size:' + (opts.fontSize || 14) + 'px;' +
      'font-weight:' + (opts.fontWeight == null ? 300 : opts.fontWeight) + ';' +
      (opts.lineHeight ? 'line-height:' + opts.lineHeight + ';' : '') +
      (opts.color ? 'color:' + opts.color + ';' : '') +
      'white-space:nowrap;';

    // 文件夹图标（手绘 SVG 唯一源；图标系统缺失就不画，绝不用 emoji 顶替）
    if (opts.icon !== false && window.qqqIcons && typeof window.qqqIcons.el === 'function') {
      row.appendChild(window.qqqIcons.el('folder-r', 'font-size:' + (opts.iconSize || 13) + 'px;'));
    }

    var nameSpan = document.createElement('span');
    nameSpan.style.cssText = 'font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:160px;';
    nameSpan.textContent = _trunc(entry.name || baseName(entry.path), 24);
    row.appendChild(nameSpan);

    var pathSpan = document.createElement('span');
    pathSpan.style.cssText = 'color:var(--text-muted); font-size:10px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1;';
    pathSpan.textContent = entry.path || '';
    pathSpan.title = entry.path || '';
    row.appendChild(pathSpan);

    // 行尾删除钮（× 恒在右；命中矩形 = 18px 宽 × 整行高 = 负 margin 吃掉行上下 padding）
    var del = document.createElement('span');
    del.className = 'rf-del';
    del.style.marginTop = (-vPad) + 'px';
    del.style.marginBottom = (-vPad) + 'px';
    del.setAttribute('role', 'button');
    del.setAttribute('data-i18n-title', 'common.delete');
    del.title = window._i ? window._i('common.delete', '删除') : '删除';
    if (window.qqqIcons && typeof window.qqqIcons.el === 'function') {
      del.appendChild(window.qqqIcons.el('close'));
    } else {
      del.textContent = '\u00d7';   // 图标系统缺失时的降级字形（系统图标永不用 emoji）
    }
    // mousedown 断流：不选中该条、不抢焦点、不触发「打开这一条」
    del.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
    del.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof opts.onRemove === 'function') opts.onRemove(entry, del);
    });
    row.appendChild(del);

    if (opts.hoverBg) {
      row.addEventListener('mouseenter', function () { row.style.background = opts.hoverBg; });
      row.addEventListener('mouseleave', function () { row.style.background = ''; });
    }
    return row;
  }

  window.qqqRecentFolders = {
    MAX: MAX,
    normPath: normPath,
    baseName: baseName,
    isValidPath: isValidPath,
    ensure: ensure,
    refresh: refresh,
    list: list,
    bump: bump,
    remove: remove,
    flush: flush,
    onChange: onChange,
    buildRow: buildRow
  };
})();
