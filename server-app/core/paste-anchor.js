// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// paste-anchor.js — 「粘贴一切」锚点协议唯一真理（渲染层 + AI 层共用）
//
// 令牌格式（v2）：
//   📎{sha≤64}:{文件名}                        裸名式
//   📎{sha≤64}:"{含空白或 📎/📁 的文件名}"      引号式（NTFS 禁 " → 包裹零歧义）
//   sha = 文件内容 sha256 前缀（粘贴写前 12 位；历史令牌可为空串或全长）
//
// 解析候选根（按序；与编辑器渲染同一算法）：
//   {文档目录}/_qqqvault → {文档目录} → {工作空间根}/_qqqvault → {工作空间根}
//
// 两个面向：
//   · 渲染层（写/扫）：paste-router 生成令牌 · viewport-machine 扫描+候选根 · qqq-codelens 改名重写
//   · AI 层（读）：projectForAI(text, {sourcePath}) 把文本里的锚点投影成
//     「═══ PASTED MATERIALS ═══」素材清单（解析绝对路径 + 类型/体积 + sha 校验 + 该用哪个工具），
//     只增不改（正文原样保留，AI 看到的每个字节仍与磁盘一致）、幂等（带清单的文本不再追加）。
//     AI 入口 = ContentGateway.gateForAI（工具结果 + 附件统一过此门）。
//
// 暴露: window.QQQPasteAnchor；单测入口: module.exports
// ============================================================================

(function () {
  'use strict';

  var ICON = '\uD83D\uDCCE';        // 📎
  var ICON_DIR = '\uD83D\uDCC1';    // 📁
  var MARK_BEGIN = '═══ PASTED MATERIALS';
  var MARK_END = '═══ END PASTED MATERIALS ═══';
  // 与编辑器扫描同一语法（必须带 u：缺 u 时 \u{...} 退化为字面字符类）
  var REGEX_SRC = '\\u{1F4CE}([a-fA-F0-9]{0,64}):(?:"([^"\\r\\n]+)"|([^\\s\\u{1F4CE}\\u{1F4C1}]+))';

  var MAX_ITEMS = 24;                       // 清单条数上限（防单文档几十个锚点撑爆上下文）
  var VERIFY_MAX_BYTES = 64 * 1024 * 1024;  // sha 校验体积上限（超大视频不为了校验现算全文件哈希）

  // ── 令牌 ──────────────────────────────────────────────────────────────────

  function needsQuote(name) {
    return /[\s"\u{1F4CE}\u{1F4C1}]/u.test(String(name));
  }

  /** 生成令牌（唯一格式出口）。sha 原样写入（调用方决定截断长度）。 */
  function format(sha, name) {
    var s = (sha == null) ? '' : String(sha).toLowerCase();
    var nm = (name == null) ? '' : String(name);
    if (needsQuote(nm)) nm = '"' + nm + '"';
    return ICON + s + ':' + nm;
  }

  /** 新建一个全量扫描用正则（每次新实例——lastIndex 不跨视口/跨调用共享） */
  function regex() {
    return new RegExp(REGEX_SRC, 'gu');
  }

  /** 解析文本里的全部锚点 → [{index, raw, sha, name, quoted}] */
  function parse(text) {
    var out = [];
    if (typeof text !== 'string' || text.indexOf(ICON) === -1) return out;
    var re = regex();
    var m;
    while ((m = re.exec(text)) !== null) {
      out.push({
        index: m.index,
        raw: m[0],
        sha: String(m[1] || '').toLowerCase(),
        name: String(m[2] || m[3] || ''),
        quoted: !!m[2]
      });
    }
    return out;
  }

  // ── 候选根 ────────────────────────────────────────────────────────────────

  function _wsRoot(opts) {
    if (opts && opts.wsRoot) return String(opts.wsRoot);
    try {
      if (typeof window !== 'undefined' && window._workspaceRoot) return String(window._workspaceRoot);
    } catch (e) { /* 无 window 环境（单测） */ }
    return '';
  }

  function _join(dir, name) {
    if (!dir) return name;
    var last = dir.charAt(dir.length - 1);
    if (last === '\\' || last === '/') return dir + name;
    return dir + (dir.indexOf('\\') >= 0 ? '\\' : '/') + name;
  }

  /**
   * 锚点路径候选根（按序）。
   * @param {string} sourcePath 源文档绝对路径；opts.sourceIsDir=true 时视为目录
   */
  function baseDirs(sourcePath, opts) {
    var dirs = [];
    var seen = {};
    function add(d) {
      if (!d) return;
      var s = String(d).replace(/[\\/]+$/, '');
      if (!s) return;
      var key = s.replace(/\\/g, '/').toLowerCase();
      if (seen[key]) return;
      seen[key] = 1;
      dirs.push(s);
    }
    var src = (sourcePath == null) ? '' : String(sourcePath);
    if (src) {
      var isDir = !!(opts && opts.sourceIsDir);
      var sep = src.indexOf('\\') >= 0 ? '\\' : '/';
      var dir = src;
      if (!isDir) {
        var cut = src.lastIndexOf(sep);
        dir = cut > 0 ? src.slice(0, cut) : '';
        // 盘根（E:\x.txt → cut=2）→ 补回盘根分隔符（E:\ + _qqqvault）
        if (cut === 2 && src.charAt(1) === ':') dir = src.slice(0, 3);
      }
      if (dir) {
        add(_join(dir, '_qqqvault'));
        add(dir);
      }
    }
    var ws = _wsRoot(opts);
    if (ws) {
      ws = ws.replace(/\\/g, '/').replace(/\/+$/, '');
      add(ws + '/_qqqvault');
      add(ws);
    }
    return dirs;
  }

  // ── 类型 ──────────────────────────────────────────────────────────────────

  function kindOf(name) {
    try {
      var K = (typeof window !== 'undefined') ? window.qqqMediaKinds : null;
      if (K && typeof K.kindOf === 'function') {
        var k = K.kindOf(name);
        if (k) return k;
      }
    } catch (e) { /* 未载入媒体分类表 → 退回通用文件 */ }
    return 'file';
  }

  // ── 解析 ──────────────────────────────────────────────────────────────────

  function _getBridge() {
    try {
      if (typeof window !== 'undefined' && window.qqqideBridge) return window.qqqideBridge;
    } catch (e) { /* */ }
    try {
      if (typeof parent !== 'undefined' && parent && parent.qqqideBridge) return parent.qqqideBridge;
    } catch (e2) { /* */ }
    return null;
  }

  async function _listDir(bridge, dir) {
    if (!bridge || !bridge.fs || typeof bridge.fs.list !== 'function') return null;
    try {
      var r = await bridge.fs.list(dir);
      return Array.isArray(r) ? r : null;
    } catch (e) { /* 目录不可列 */ }
    return null;
  }

  // 目录项匹配：全等优先；退一步按「唯一前缀」认（旧式裸名令牌被空格截断的补偿）
  function _matchEntry(entries, name) {
    var exact = null;
    var pre = null;
    var preN = 0;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e || !e.name) continue;
      if (e.name === name) { exact = e; break; }
      if (e.name.indexOf(name) === 0) { preN++; pre = e; }
    }
    if (exact) return { entry: exact, name: exact.name, exact: true };
    if (preN === 1) return { entry: pre, name: pre.name, exact: false };
    return null;
  }

  async function _resolveOne(bridge, ref, dirs, cache) {
    for (var i = 0; i < dirs.length; i++) {
      var dir = dirs[i];
      if (cache[dir] === undefined) cache[dir] = await _listDir(bridge, dir);
      var ents = cache[dir];
      if (!ents || !ents.length) continue;
      var hit = _matchEntry(ents, ref.name);
      if (!hit) continue;

      var full = _join(dir, hit.name);
      var info = {
        path: full, name: hit.name, kind: 'file', size: null, isDir: false,
        shaStatus: 'n/a', approx: !hit.exact
      };
      if (bridge && bridge.fs && typeof bridge.fs.stat === 'function') {
        try {
          var st = await bridge.fs.stat(full);
          if (st) {
            info.isDir = !!st.isDir;
            if (typeof st.size === 'number') info.size = st.size;
          }
        } catch (e) { /* 体积未知 → 清单里不写体积 */ }
      }
      info.kind = info.isDir ? 'dir' : kindOf(hit.name);
      if (ref.sha && !info.isDir) {
        if (info.size !== null && info.size > VERIFY_MAX_BYTES) {
          info.shaStatus = 'large';
        } else if (bridge && bridge.hash && typeof bridge.hash.file === 'function') {
          try {
            var h = await bridge.hash.file(full, 'strong');
            var got = (h && h.sha256) ? String(h.sha256).toLowerCase() : '';
            if (!got) info.shaStatus = 'unavailable';
            else info.shaStatus = (got.indexOf(ref.sha) === 0) ? 'ok' : 'mismatch';
          } catch (e2) { info.shaStatus = 'unavailable'; }
        } else {
          info.shaStatus = 'unavailable';
        }
      }
      return info;
    }
    return null;
  }

  // ── 清单 ──────────────────────────────────────────────────────────────────

  function _fmtSize(n) {
    if (n == null || isNaN(n)) return '';
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = 0;
    var v = Number(n);
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? String(v) : v.toFixed(1)) + ' ' + units[i];
  }

  function _hintFor(info) {
    if (info.kind === 'image') return 'image — call analyze_image on this path only if its content matters';
    if (info.kind === 'video') return 'video (run_command + ffmpeg to extract frames if you need to look at it)';
    if (info.kind === 'audio') return 'audio (no image viewer applies)';
    if (info.kind === 'dir') return 'directory (use list_files)';
    return 'use read_file if it is text';
  }

  function _shaTag(ref, info) {
    if (!ref.sha) return '';
    if (info.shaStatus === 'ok') return 'sha256 ✓';
    if (info.shaStatus === 'mismatch') return 'sha256 ✗ MISMATCH';
    if (info.shaStatus === 'large') return 'sha256 unchecked (large file)';
    return 'sha256 unavailable';
  }

  function _buildLegend(uniq, resolved, dirs) {
    var lines = [];
    lines.push(MARK_BEGIN + ' — system-added legend, NOT part of the file text above (never copy it into edits). Every 📎<hash>:<name> token above is a FILE reference stored in the document\'s _qqqvault, not literal text:');
    var shown = 0;
    for (var i = 0; i < uniq.length && shown < MAX_ITEMS; i++, shown++) {
      var r = uniq[i];
      var info = resolved[i];
      if (!info) {
        lines.push('- ' + r.raw + ' → UNRESOLVED (no such file under: ' + (dirs.length ? dirs.join(', ') : '(no candidate dirs)') +
          ') — report the asset missing; if this token came from a search snippet or a chat message, read that document (or find_files "**/_qqqvault/' + r.name + '") for the exact path');
        continue;
      }
      var tag = [info.kind];
      if (info.size != null) tag.push(_fmtSize(info.size));
      var st = _shaTag(r, info);
      if (st) tag.push(st);
      if (info.approx) tag.push('name prefix → ' + info.name);
      lines.push('- ' + r.raw + ' → ' + info.path + ' [' + tag.join(', ') + '] → ' + _hintFor(info));
    }
    if (uniq.length > shown) lines.push('- ... (+' + (uniq.length - shown) + ' more tokens not listed)');
    lines.push(MARK_END);
    return lines.join('\n');
  }

  /**
   * 把文本里的 📎 锚点投影成 AI 可读的素材清单（追加在末尾；原文只增不改）。
   * @param {string} text
   * @param {{sourcePath?:string, sourceIsDir?:boolean, wsRoot?:string, bridge?:object}} opts
   */
  async function projectForAI(text, opts) {
    if (typeof text !== 'string' || text.indexOf(ICON) === -1) return text;
    if (text.indexOf(MARK_BEGIN) !== -1) return text;        // 幂等：已带清单不再追加
    var refs = parse(text);
    if (!refs.length) return text;

    var seen = {};
    var uniq = [];
    for (var i = 0; i < refs.length; i++) {
      var k = refs[i].sha + '|' + refs[i].name;
      if (seen[k]) continue;
      seen[k] = 1;
      uniq.push(refs[i]);
    }

    opts = opts || {};
    var bridge = opts.bridge || _getBridge();
    var dirs = baseDirs(opts.sourcePath, opts);
    var cache = {};
    var resolved = [];
    var n = Math.min(uniq.length, MAX_ITEMS);
    for (var j = 0; j < n; j++) {
      var info = null;
      try { info = await _resolveOne(bridge, uniq[j], dirs, cache); } catch (e) { info = null; }
      resolved.push(info);
    }
    return text + '\n\n' + _buildLegend(uniq, resolved, dirs);
  }

  var api = {
    ICON: ICON,
    ICON_DIR: ICON_DIR,
    MARK_BEGIN: MARK_BEGIN,
    MARK_END: MARK_END,
    MAX_ITEMS: MAX_ITEMS,
    format: format,
    regex: regex,
    parse: parse,
    baseDirs: baseDirs,
    kindOf: kindOf,
    projectForAI: projectForAI
  };

  try { window.QQQPasteAnchor = api; } catch (e) { /* Node 单测环境（无 window） */ }
  try {
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
  } catch (e2) { /* 浏览器里 module 不存在 */ }

})();
