// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// qqqide-theme.js — 唯一真理配色机器 · 皮肤工厂 qgo（无涂装 = 经典 Solarized / 涂装「暮雅」）
//   无涂装（skin=''）：经典 Solarized 亮 / 暗（一楼之前的原版黑白主题）
//   涂装「暮雅」（skin='muya'）：亮 = 晨光（暖奶白 + 玫瑰金） / 暗 = 暮色（深梅紫 + 鎏金）
//
// 铁律：
//   1. 整个 IDE 的一切配色，必须经由此机器。任何组件不得私自定义颜色。
//   2. 两档主题：亮 / 暗（--base03…--base3 等变量名沿用历史命名，色值随皮肤切换）。
//   3. 装饰性涂装走 core/qqqide-livery.css，只读本机注入的 --dusk-* / 语义变量。
//   4. forced-color-adjust:none 破系统高对比度。
//   5. 性能至上：零依赖，同步注入，单次 CSS 变量批量设置；同源 iframe 就地注入（免各页抄色盘）。
//   6. Monaco 主题 id 恒 'solarized-light'|'solarized-dark'（editor.js / diff 窗多处引用，禁改名）。
//
// API:
//   window.qqqideTheme.PALETTE          — 当前调色板（只读）
//   window.qqqideTheme.isDark()         — 当前是否暗色
//   window.qqqideTheme.apply(dark)      — 切换主题（唯一入口）
//   window.qqqideTheme.onChange(fn)     — 订阅主题变更
//   window.qqqideTheme.getMonacoTheme() — 返回 'solarized-light'|'solarized-dark'
//   window.qqqideTheme.defineMonacoThemes(monaco) — 向 Monaco 注册两个主题
//   window.qqqideTheme.injectTo(iframeDoc) — 向同源 iframe 注入涂装变量 + 涂装样式
// ============================================================================

(function () {
  'use strict';
  if (window.qqqideTheme) return; // 幂等：已初始化则跳过

  // ==========================================================================
  // §1 配色盘 — 涂装「暮金」两档
  // ==========================================================================
  const LIVERY_LIGHT = Object.freeze({
    base03: '#3a2a33', base02: '#4d3941', base01: '#6f5a64', base00: '#7d6670',
    base0: '#7d6670', base1: '#b8a3a9', base2: '#f7e4d8', base3: '#fdf3ec',
    yellow: '#a97a0c', orange: '#c96a26', red: '#c93b4e', magenta: '#bd4a7c',
    violet: '#7f63a8', blue: '#c68a1f', cyan: '#2b8f80', green: '#6f8f25',
  });

  const LIVERY_DARK = Object.freeze({
    base03: '#f6ece4', base02: '#dccacb', base01: '#9c8a93', base00: '#c9b8bb',
    base0: '#b7a5ab', base1: '#7b6673', base2: '#281c2b', base3: '#1a1220',
    yellow: '#f4c566', orange: '#ff9f66', red: '#ff5f70', magenta: '#ff86b8',
    violet: '#b793e0', blue: '#f2b34e', cyan: '#7fe0d0', green: '#a6d46e',
  });

  // 经典 Solarized（无涂装 = qgo 未装配任何皮肤）——涂装一楼之前的原版色盘，逐值保留
  const SOLARIZED_LIGHT = Object.freeze({
    base03: '#002d20', base02: '#07362e', base01: '#777777', base00: '#7a7874',
    base0: '#7a7874', base1: '#a8a6a2', base2: '#eee8d5', base3: '#fdf6e3',
    yellow: '#b58900', orange: '#cb4b16', red: '#dc322f', magenta: '#c83070',
    violet: '#7e6c8e', blue: '#e8a030', cyan: '#2a9a78', green: '#859900',
  });

  const SOLARIZED_DARK = Object.freeze({
    base03: '#fdf6e3', base02: '#eee8d5', base01: '#97978a', base00: '#c8c4b8',
    base0: '#a8a49c', base1: '#6a6660', base2: '#2a2a2a', base3: '#1e1e1e',
    yellow: '#d4a017', orange: '#e07020', red: '#ff4444', magenta: '#b85872',
    violet: '#a08060', blue: '#d4a017', cyan: '#5ab890', green: '#8fbc5a',
  });

  // ==========================================================================
  // §1b 布局常量单源（2026-09-04 定案）— 分栏宽度引擎唯一参数源
  //   PANEL_MIN  123 — 分区通用底线（X 区/文件组/output 共用）
  //   GAEA_MIN   180 — gaea 常驻分组底线（roam/git/search 内容密集，防被拖成细条）
  //   A_ZONE_MAX 480 — A 区产品上限（拖拽/缩放/启动恢复/程序化写入一律钳制）
  //   SASH_W       6 — 拖拽条宽
  //   消费方: sash.js / tab-manager.js / shell.js；CSS 变量同源派生（见 §2 布局块）
  // ==========================================================================
  const LAYOUT_CONST = Object.freeze({
    PANEL_MIN: 123,
    GAEA_MIN: 180,
    A_ZONE_MAX: 480,
    SASH_W: 6,
  });
  window.__LAYOUT_CONST = LAYOUT_CONST;

  // ==========================================================================
  // §2 语义变量推导 — 照抄 q2.html 的角色映射
  // ==========================================================================
  function buildSemanticVars(p, dark) {
    return {
      // 基础色盘（组件可直接引用）
      '--base03': p.base03, '--base02': p.base02, '--base01': p.base01,
      '--base00': p.base00, '--base0': p.base0, '--base1': p.base1,
      '--base2': p.base2, '--base3': p.base3,
      '--yellow': p.yellow, '--orange': p.orange, '--red': p.red,
      '--magenta': p.magenta, '--violet': p.violet, '--blue': p.blue,
      '--cyan': p.cyan, '--green': p.green,
      // CPU 统计主题色（比 --orange 偏黄，与 MEM green 区分）
      '--cpu': dark ? '#f2a84e' : '#a8710a',

      // 语义角色（一切组件只应引用这些）
      '--background-color': p.base3,
      '--card-bg': p.base2,
      '--quest-tofu-bg': dark ? '#241a27' : '#f9e6db',
      '--quest-tofu-hover': dark ? '#34263a' : '#f2dccf',
      '--text-primary': dark ? '#f5ebe3' : '#3b2a31',
      '--mem-icon': dark ? '#e8ded6' : '#4b3b42',
      '--hover-bg': dark ? 'rgba(255,214,170,0.08)' : 'rgba(255,255,255,0.55)',
      '--text-secondary': dark ? p.base0 : p.base01,
      '--text-dim': p.base1,
      '--border-color': dark ? '#3a2b3d' : '#e5ccbe',
      '--border-strong': dark ? '#5c4762' : '#c2a8a0',
      '--primary-color': p.yellow,

      // 选择
      '--selection-bg': dark ? '#5e3752' : '#f0b7ac',
      '--selection-text': dark ? '#fff2e8' : '#1c1116',

      // 按钮
      '--button-primary': p.blue,
      '--button-text': dark ? '#1a1220' : p.base3,

      // Sash 拖拽条
      '--sash-bg': dark ? '#2c2031' : '#e5ccbe',
      '--sash-bg-hover': dark ? '#7c5a83' : p.base1,
      '--sash-bg-active': dark ? '#ff86b8' : p.base01,
      '--sash-saturated': p.red,

      // 图标
      '--icon-subtle': dark ? '#6c5872' : '#c2adaf',

      // WYSIWYG 相框棋盘格双色 + A4 体积网格双色（iframe 本地同名变量由 injectTo 覆盖）
      '--frame-checker-a': dark ? '#1a1220' : '#fdf3ec',
      '--frame-checker-b': dark ? '#281c2b' : '#f0e0d5',
      '--a4-cell': dark ? '#3d3040' : '#fff7ef',
      '--a4-seam': dark ? '#1a1220' : '#e6d3c6',

      // 金饰
      '--gold-accent': dark ? '#66512e' : '#e3c78f',
      '--gold-accent-hover': dark ? '#7a6238' : '#d9b879',
      '--gold-accent-bg': dark ? '#4d3c22' : '#eddcb6',
      '--gold-hover-bg': dark ? '#3d3220' : '#e6d5b0',
      '--pin-hover-bg': dark ? '#3a2c3e' : '#d8cfc4',

      // tooltip
      '--tooltip-bg': dark ? '#2a1f2c' : 'rgb(40,30,30)',
      '--tooltip-text': dark ? '#f5ebe3' : p.base2,

      // 破坏性动作按钮（淡玫红底；守护 = 该钮接收回车）
      '--btn-danger-bg': dark ? 'rgba(255,95,112,0.20)' : 'rgba(201,59,78,0.12)',
      '--btn-danger-bg-hover': dark ? 'rgba(255,95,112,0.30)' : 'rgba(201,59,78,0.20)',
      '--btn-danger-border': dark ? 'rgba(255,95,112,0.55)' : 'rgba(201,59,78,0.45)',
      '--btn-danger-text': dark ? '#ff9aa6' : '#a02a3c',

      // 涂装「暮雅」装饰令牌（唯一消费方 = core/qqqide-livery.css）
      '--dusk-rose': dark ? '#ff86b8' : '#c95a8b',
      '--dusk-amber': dark ? '#ff9f66' : '#d27a34',
      '--dusk-gold': dark ? '#f4c566' : '#b08319',
      '--dusk-glow-a': dark ? 'rgba(255,134,184,0.16)' : 'rgba(201,90,139,0.12)',
      '--dusk-glow-b': dark ? 'rgba(244,197,102,0.15)' : 'rgba(176,131,25,0.12)',
      '--dusk-line': dark
        ? 'linear-gradient(90deg, rgba(255,134,184,0.72) 0%, rgba(255,159,102,0.62) 42%, rgba(244,197,102,0.85) 72%, rgba(244,197,102,0) 100%)'
        : 'linear-gradient(90deg, rgba(201,90,139,0.5) 0%, rgba(210,122,52,0.45) 42%, rgba(176,131,25,0.68) 72%, rgba(176,131,25,0) 100%)',
      '--dusk-ring': 'linear-gradient(135deg, var(--dusk-rose), transparent 38%, var(--dusk-gold))',
      '--dusk-line-h': 'linear-gradient(90deg, transparent, var(--dusk-rose), transparent)',
      '--dusk-veil': dark ? 'rgba(26,18,32,0.62)' : 'rgba(253,243,236,0.84)',
      '--dusk-scrim': dark ? 'rgba(26,18,32,0.34)' : 'rgba(253,243,236,0.30)',
      '--dusk-hero-fade': dark ? '0.82' : '0.70',
      '--dusk-hero-op': dark ? '0.62' : '0.5',
      '--dusk-added-bg': dark ? 'rgba(166,212,110,0.10)' : 'rgba(111,143,37,0.08)',
      '--dusk-deleted-bg': dark ? 'rgba(255,95,112,0.10)' : 'rgba(201,59,78,0.08)',
      '--dusk-user-bg': dark ? '#3c2433' : '#f7dcd4',
      '--dusk-user-text': dark ? '#f6e6e0' : '#3b2a31',
      '--dusk-shimmer': dark ? 'rgba(255,236,214,0.10)' : 'rgba(255,255,255,0.70)',
      '--dusk-on-accent': dark ? '#1a1220' : '#fff8f0',



      // 布局（JS 可变；数值唯一源 = __LAYOUT_CONST §1b，2026-09-04 定案）
      '--a-zone-w': LAYOUT_CONST.PANEL_MIN + 'px',
      '--ai-zone-w': '389px',
      '--output-h': '200px',
      '--menu-row-h': '30px',
      '--status-row-h': '24px',
      '--panel-min': LAYOUT_CONST.PANEL_MIN + 'px',
      '--a-zone-max': LAYOUT_CONST.A_ZONE_MAX + 'px',
      '--sash-w': LAYOUT_CONST.SASH_W + 'px',
      '--tab-bar-h': '24px',
    };
  }

  // 经典 Solarized（无涂装）语义变量 —— 与涂装一楼之前的原版逐值一致。
  // 另外补上涂装后新增、但已被 AI 面板 / iframe 别名无条件消费的 --dusk-* 令牌（取涂装前原值）。
  function buildClassicVars(p, dark) {
    return {
      '--base03': p.base03, '--base02': p.base02, '--base01': p.base01,
      '--base00': p.base00, '--base0': p.base0, '--base1': p.base1,
      '--base2': p.base2, '--base3': p.base3,
      '--yellow': p.yellow, '--orange': p.orange, '--red': p.red,
      '--magenta': p.magenta, '--violet': p.violet, '--blue': p.blue,
      '--cyan': p.cyan, '--green': p.green,
      '--cpu': dark ? '#d9a020' : '#bd7d0a',

      '--background-color': dark ? '#1e1e1e' : p.base3,
      '--card-bg': dark ? '#2a2a2a' : p.base2,
      '--quest-tofu-bg': dark ? '#211f1c' : '#ebe3ca',
      '--quest-tofu-hover': dark ? '#3f3830' : '#ebe3ca',
      '--text-primary': dark ? '#dcd8d0' : '#656360',
      '--mem-icon': dark ? '#e2ded6' : '#4b4a46',
      '--hover-bg': dark ? 'rgba(238,232,213,0.09)' : 'rgba(255,255,255,0.55)',
      '--text-secondary': dark ? '#a8a49c' : p.base01,
      '--text-dim': dark ? '#6a6660' : p.base1,
      '--border-color': dark ? '#333333' : '#d3c6aa',
      '--border-strong': dark ? '#555555' : p.base1,
      '--primary-color': p.yellow,

      '--selection-bg': dark ? '#5a3a2a' : '#e8a090',
      '--selection-text': dark ? '#f0e8d8' : '#000000',

      '--button-primary': p.blue,
      '--button-text': dark ? '#1e1e1e' : p.base3,

      '--sash-bg': dark ? '#333333' : '#d3c6aa',
      '--sash-bg-hover': dark ? '#6a6660' : p.base1,
      '--sash-bg-active': dark ? '#93a1a1' : p.base01,
      '--sash-saturated': p.red,

      '--icon-subtle': dark ? '#5a5650' : '#c0bab0',

      '--frame-checker-a': dark ? '#1e1e1e' : '#fdf6e3',
      '--frame-checker-b': dark ? '#2a2a2a' : '#e6e1cf',
      '--a4-cell': dark ? '#413b30' : '#ffffff',
      '--a4-seam': dark ? '#17160f' : '#cfc3a2',

      '--gold-accent': dark ? '#5a4d2a' : '#DEC987',
      '--gold-accent-hover': dark ? '#6a5a30' : '#d4c079',
      '--gold-accent-bg': dark ? '#4a3d20' : 'rgb(223,202,136)',
      '--gold-hover-bg': dark ? '#3a3520' : '#ddca88',
      '--pin-hover-bg': dark ? '#3a3a3a' : '#d3d1c4',

      '--tooltip-bg': dark ? '#2a2520' : 'rgb(35,30,0)',
      '--tooltip-text': dark ? '#dcd8d0' : p.base2,

      '--btn-danger-bg': dark ? 'rgba(184,88,114,0.22)' : 'rgba(200,48,112,0.13)',
      '--btn-danger-bg-hover': dark ? 'rgba(184,88,114,0.32)' : 'rgba(200,48,112,0.22)',
      '--btn-danger-border': dark ? 'rgba(184,88,114,0.55)' : 'rgba(200,48,112,0.45)',
      '--btn-danger-text': dark ? '#e08b9f' : '#9d2255',

      // AI 面板 / iframe 别名无条件消费的令牌（经典档 = 涂装前原值；livery.css 由 data-skin 门控不生效）
      '--dusk-gold': '#e8a030',
      '--dusk-user-bg': dark ? '#4a2d30' : '#f8e0e0',
      '--dusk-user-text': dark ? '#e8d0d0' : '#656360',
      '--dusk-added-bg': dark ? 'rgba(166,212,110,0.10)' : 'rgba(111,143,37,0.08)',
      '--dusk-deleted-bg': dark ? 'rgba(255,95,112,0.10)' : 'rgba(201,59,78,0.08)',
      '--dusk-shimmer': dark ? 'rgba(255,236,214,0.10)' : 'rgba(255,255,255,0.70)',

      '--a-zone-w': LAYOUT_CONST.PANEL_MIN + 'px',
      '--ai-zone-w': '389px',
      '--output-h': '200px',
      '--menu-row-h': '30px',
      '--status-row-h': '24px',
      '--panel-min': LAYOUT_CONST.PANEL_MIN + 'px',
      '--a-zone-max': LAYOUT_CONST.A_ZONE_MAX + 'px',
      '--sash-w': LAYOUT_CONST.SASH_W + 'px',
      '--tab-bar-h': '24px',
    };
  }

  // ==========================================================================
  // §3 Monaco Editor 主题定义 — 唯一真理渲染中心机器
  //
  // ★ 体系：inherit=true（继承 base 主题全部 token 规则）→ 仅为需 Solarized
  //   配色的 token 设覆盖规则。★ Monaco base 主题（vs/vs-dark）不含 markup
  //   token 规则 → 我们的 markup 规则需自备 foreground + fontStyle。
  //
  // ★ 铁律：所有 Monaco token 渲染规则在此一处定义，禁止散落。
  //   新增语言 token 规则也必须加在这里。
  // ==========================================================================
  const MONACO_LIGHT_RULES = [
    { token: '', foreground: '3b2a31', background: 'FDF3EC' },
    { token: 'comment', foreground: '9a8a90', fontStyle: 'italic' },
    { token: 'string', foreground: '2f8a76' },
    { token: 'string.regexp', foreground: 'C93B4E' },
    { token: 'number', foreground: 'B5447A' },
    { token: 'variable', foreground: 'a0651a' },
    { token: 'keyword', foreground: '6f8f25' },
    { token: 'storage', foreground: '5a3d4a', fontStyle: 'bold' },
    { token: 'type', foreground: 'C2551C' },
    { token: 'namespace', foreground: 'C2551C' },
    { token: 'function', foreground: 'a56a12' },
    { token: 'variable.predefined', foreground: 'A97A0C' },
    { token: 'constant', foreground: 'C2551C' },
    { token: 'tag', foreground: 'C2551C' },
    { token: 'attribute.name', foreground: '9a8a90' },
    { token: 'support.function', foreground: 'a56a12' },
    { token: 'support.type', foreground: '6f8f25' },
    { token: 'support', foreground: '7d6670' },
    { token: 'invalid', foreground: 'C93B4E' },
    { token: 'markup.italic', foreground: '3b2a31', fontStyle: 'italic' },
    { token: 'markup.bold', foreground: '3b2a31', fontStyle: 'bold' },
    { token: 'markup.heading', foreground: '5a3d4a', fontStyle: 'bold' },
    { token: 'markup.quote', foreground: '8a757c', fontStyle: 'italic' },
    { token: 'markup.raw', foreground: 'B5447A' },
    { token: 'markup.underline', foreground: 'a0651a', fontStyle: 'underline' },
    { token: 'markup.list', foreground: '3b2a31' },
    { token: 'markup.changed', foreground: 'A97A0C' },
    { token: 'markup.inserted', foreground: '6f8f25' },
    { token: 'markup.deleted', foreground: 'C93B4E' },
    { token: 'diff.header', foreground: '5a3d4a' },
    { token: 'diff.range', foreground: 'C2551C' },
    { token: 'metatag', foreground: '5a3d4a' },
    { token: 'attribute.value', foreground: '2f8a76' },
    { token: 'delimiter', foreground: '7d6670' },
  ];

  const MONACO_DARK_RULES = [
    { token: '', foreground: 'f5ebe3', background: '1a1220' },
    { token: 'comment', foreground: '8a7586', fontStyle: 'italic' },
    { token: 'string', foreground: 'a6d46e' },
    { token: 'string.regexp', foreground: 'ff5f70' },
    { token: 'number', foreground: 'ff86b8' },
    { token: 'variable', foreground: 'f4c566' },
    { token: 'keyword', foreground: 'ff86b8' },
    { token: 'storage', foreground: 'ecd9cf', fontStyle: 'bold' },
    { token: 'type', foreground: 'ff9f66' },
    { token: 'namespace', foreground: 'ff9f66' },
    { token: 'function', foreground: 'f4c566' },
    { token: 'variable.predefined', foreground: 'f4c566' },
    { token: 'constant', foreground: 'ff9f66' },
    { token: 'tag', foreground: 'ff9f66' },
    { token: 'attribute.name', foreground: 'ecd9cf' },
    { token: 'support.function', foreground: 'f4c566' },
    { token: 'support.type', foreground: 'a6d46e' },
    { token: 'support', foreground: 'b7a5ab' },
    { token: 'invalid', foreground: 'ff5f70' },
    { token: 'markup.italic', foreground: 'f5ebe3', fontStyle: 'italic' },
    { token: 'markup.bold', foreground: 'f5ebe3', fontStyle: 'bold' },
    { token: 'markup.heading', foreground: 'fbe6cf', fontStyle: 'bold' },
    { token: 'markup.quote', foreground: 'a795a0', fontStyle: 'italic' },
    { token: 'markup.raw', foreground: 'ff86b8' },
    { token: 'markup.underline', foreground: 'f4c566', fontStyle: 'underline' },
    { token: 'markup.list', foreground: 'f5ebe3' },
    { token: 'markup.changed', foreground: 'f4c566' },
    { token: 'markup.inserted', foreground: 'a6d46e' },
    { token: 'markup.deleted', foreground: 'ff5f70' },
    { token: 'diff.header', foreground: 'ecd9cf' },
    { token: 'diff.range', foreground: 'ff9f66' },
    { token: 'metatag', foreground: 'ecd9cf' },
    { token: 'attribute.value', foreground: 'a6d46e' },
    { token: 'delimiter', foreground: 'b7a5ab' },
  ];

  // ==========================================================================
  // §4 状态
  // ==========================================================================
  const ROOT = document.documentElement;
  let _dark = false;
  const _listeners = [];

  // ★ 镜像写权 = 主窗专属。独立窗口（时间线 diff）页面在加载本文件前立 window.__qqqThemeLocalOnly = true：
  //   它按 URL theme= 参数着色，不读不写 localStorage / 全局 qqq.theme/mode，也不外播 theme-change。
  //   （2026-12-26 实锤：diff 窗关窗回收预热种子 ?theme=dark → apply(true) → 全局 mode 被写成 dark，
  //     实际主窗是 light → wq-ping 上报 ui_theme=dark → 监控面板主题圆反色。）
  var _mirrorOff = (function () { try { return window.__qqqThemeLocalOnly === true; } catch (_) { return false; } })();

  // ★ 皮肤（qgo 皮肤工厂）：'' = 无涂装（经典 Solarized 黑白主题）；'muya' = 涂装「暮雅」。
  //   localStorage 同步镜像（首帧零闪烁）；qgs 全局库仅作异步备份。
  var LS_SKIN_KEY = 'qqq.skin.v1';
  function _lsSkinGet() { try { var v = window.localStorage.getItem(LS_SKIN_KEY); return v === 'muya' ? 'muya' : ''; } catch (e) { return ''; } }
  var _skin = _lsSkinGet();
  const _skinListeners = [];

  // ★ 主题持久化 → only.sq3（项目资产，唯一真理源）
  function _themeFolderFromUrl() {
    var m = window.location.search.match(/[?&]folder=([^&]+)/);
    if (m) {
      try { return decodeURIComponent(m[1]).replace(/\\/g, '/').replace(/\/$/, ''); }
      catch (_) { }
    }
    return null;
  }

  function _onlyDb() {
    var root = window._workspaceRoot || _themeFolderFromUrl();
    if (!root || !window.qgs || typeof window.qgs.project !== 'function') return null;
    return window.qgs.project(root + '/_qqq/alphal/only.sq3', 'qqq.only', { v: 1, form: 'doc' });
  }

  function _persist() {
    if (_mirrorOff) return;
    var db = _onlyDb();
    if (db) db.set('theme', _dark ? 'dark' : 'light').catch(function () { });
    // ★ 全局镜像同步（2026-09-22）：qqq.theme/mode 随每次 apply 刷新（恒 = 当前实际主题）
    //   首启掷骰已写；此后手动切换也要跟上——wq-ping 遥测 ui_theme 直读此值（铁律 §4.1）
    var gh = _themeGlobalDb();
    if (gh && gh.set) {
      try {
        var gp = gh.set('mode', _dark ? 'dark' : 'light');
        if (gp && typeof gp.catch === 'function') gp.catch(function () { });
      } catch (e) { }
    }
  }

  // ★ 从 only.sq3 同步主题（项目切换/首次绑定主文件夹时调用）
  function syncFromProject() {
    var db = _onlyDb();
    if (!db) return;
    db.get('theme').then(function (v) {
      if (v === 'dark' || v === 'light') {
        var target = v === 'dark';
        if (target !== _dark) apply(target);
        // 值没变也要把镜像刷一遍：清掉被其它窗口写歪的全局 mode / localStorage（否则遥测一直报错主题）
        else { _persist(); _lsThemeSet(); }
      }
    }).catch(function () { });
  }

  // ★ 监听 _workspaceRoot 出现，自动同步项目主题
  var _themeWatchTimer = null;
  var _themeRootSynced = false;
  function _watchRoot() {
    if (_mirrorOff || _themeRootSynced) return;
    if (typeof window._workspaceRoot === 'string' && window._workspaceRoot) {
      _themeRootSynced = true;
      if (_themeWatchTimer) { clearInterval(_themeWatchTimer); _themeWatchTimer = null; }
      syncFromProject();
      return;
    }
    if (!_themeWatchTimer) {
      _themeWatchTimer = setInterval(function () {
        if (typeof window._workspaceRoot === 'string' && window._workspaceRoot) {
          clearInterval(_themeWatchTimer);
          _themeWatchTimer = null;
          _themeRootSynced = true;
          syncFromProject();
        }
      }, 300);
    }
  }
  // 启动监听
  _watchRoot();

  // ==========================================================================
  // §4b 涂装资产地址 + 样式地址（core/qqqide-livery.css 与 goods/皮肤/暮雅/assets/*）
  // ==========================================================================
  var _scriptSrc = (function () { try { return (document.currentScript && document.currentScript.src) || ''; } catch (e) { return ''; } })();

  function _relUrl(rel, fallbackRel) {
    try { if (_scriptSrc) return new URL(rel, _scriptSrc).href; } catch (e) { }
    try { return new URL(fallbackRel, location.href).href; } catch (e) { return ''; }
  }

  var _skinDir = 'goods/皮肤/暮雅/assets/';
  var _liveryBase = _relUrl('../' + _skinDir, _skinDir);
  var _liveryCssHref = _relUrl('../core/qqqide-livery.css', 'core/qqqide-livery.css');

  function _liveryUrl(name) {
    return _liveryBase ? 'url("' + _liveryBase + encodeURIComponent(name) + '")' : 'none';
  }

  function _withLiveryAssets(v) {
    v['--livery-hero'] = _liveryUrl('AI 面板空白区底图.png');
    v['--livery-eyes'] = _liveryUrl('双眼辉光层.png');
    v['--livery-eyes-flow'] = _liveryUrl('双眼流光层.png');
    v['--livery-banner'] = _liveryUrl('AI 面板顶栏横幅.png');
    v['--livery-horizon'] = _liveryUrl('状态栏地平线.png');
    return v;
  }

  // ==========================================================================
  // §5 CSS 变量批量注入（一次性 innerHTML，零回流）
  // ==========================================================================
  let _styleEl = null;

  function _ensureStyleEl() {
    if (_styleEl) return _styleEl;
    // 防止重复加载
    _styleEl = document.getElementById('qqqide-theme-vars');
    if (_styleEl) return _styleEl;
    _styleEl = document.createElement('style');
    _styleEl.id = 'qqqide-theme-vars';
    document.head.appendChild(_styleEl);
    return _styleEl;
  }

  function _skinOn() { return _skin === 'muya'; }

  // 当前皮肤 + 主题对应的一整套语义变量（唯一取用点：_injectCSS / injectTo）
  function _varsFor(dark) {
    if (_skinOn()) return _withLiveryAssets(buildSemanticVars(dark ? LIVERY_DARK : LIVERY_LIGHT, dark));
    return buildClassicVars(dark ? SOLARIZED_DARK : SOLARIZED_LIGHT, dark);
  }

  // Inject :root + [data-theme="dark"] + forced-color-adjust:none
  function _injectCSS() {
    const el = _ensureStyleEl();
    const L = _varsFor(false);
    const D = _varsFor(true);

    const lightVars = Object.entries(L).map(([k, v]) => `${k}:${v};`).join('');
    const darkVars = Object.entries(D).map(([k, v]) => `${k}:${v};`).join('');

    el.textContent = [
      '/* qqqide-theme — 唯一真理配色机器 */',
      'html{forced-color-adjust:none!important}',
      '@media (forced-colors:active){html,body,*{forced-color-adjust:none!important}}',
      `:root{${lightVars}}`,
      `[data-theme="dark"]{${darkVars}}`,
    ].join('\n');
  }

  // ==========================================================================
  // §6 核心 API
  // ==========================================================================

  function isDark() { return _dark; }

  function getCurrentPalette() {
    if (_skinOn()) return _dark ? LIVERY_DARK : LIVERY_LIGHT;
    return _dark ? SOLARIZED_DARK : SOLARIZED_LIGHT;
  }

  function apply(dark) {
    const wasDark = _dark;
    _dark = !!dark;
    if (_dark) {
      ROOT.setAttribute('data-theme', 'dark');
    } else {
      ROOT.removeAttribute('data-theme');
    }
    if (!_mirrorOff) {              // 独立窗口只在本页着色：镜像 / localStorage / 外播一律不碰
      _persist();
      _lsThemeSet();   // localStorage 同步镜像（下次启动秒读防闪烁；2026-09-21）
      // 通知 diff 窗口（timeline 等独立 BrowserWindow）
      if (typeof window !== 'undefined' && window.qqqideBridge && window.qqqideBridge.sync) {
        try { window.qqqideBridge.sync.broadcast('theme-change', { dark: _dark }); } catch (_) { }
      }
    }

    // 同源 iframe 就地注入
    _syncIframes();

    // 通知订阅者
    if (wasDark !== _dark) _fireThemeChange();
  }

  function _fireThemeChange() {
    for (const fn of _listeners) {
      try { fn(_dark); } catch (e) { /* 吞掉，不影响主流程 */ }
    }
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return;
    _listeners.push(fn);
    // 返回取消订阅函数
    return () => {
      const i = _listeners.indexOf(fn);
      if (i >= 0) _listeners.splice(i, 1);
    };
  }

  // ── 皮肤 API（qgo 皮肤工厂唯一入口；禁组件自己改 data-skin）─────────────────
  function getSkin() { return _skin; }

  function _applySkinAttr(root) {
    if (_skin) root.setAttribute('data-skin', _skin);
    else root.removeAttribute('data-skin');
  }

  // 涂装样式表门控：装 = 挂上（立刻加载）；未装 = 整条摘掉（经典档不解析不绘制）。
  // ★ 禁写 link.disabled：JS 新建后立刻 disabled 的 <link>，Chromium 里再 enabled 不加载
  //   （实测 styleSheets 里消失、规则一条不生效 ⇒「装配后 AI 面板没底图 / 豆腐块没横幅」）。
  function _liveryLinkMake(doc) {
    const link = doc.createElement('link');
    link.id = 'qqqide-livery-css';
    link.rel = 'stylesheet';
    link.href = _liveryCssHref;
    (doc.head || doc.documentElement).appendChild(link);
    return link;
  }

  function _liveryLinkState(doc) {
    try {
      const link = doc.getElementById('qqqide-livery-css') || doc.querySelector('link[href*="qqqide-livery.css"]');
      if (_skinOn()) {
        if (!link && _liveryCssHref) _liveryLinkMake(doc);
      } else if (link) {
        link.remove();
      }
    } catch (_) { }
  }

  function _skinPersist() {
    try { window.localStorage.setItem(LS_SKIN_KEY, _skin); } catch (e) { }
    try {
      if (window.qgs && window.qgs.simple) {
        const h = window.qgs.simple('qqq.skin', { cloud: false });
        if (h && h.set) { const p = h.set('id', _skin); if (p && p.catch) p.catch(function () { }); }
      }
    } catch (e) { }
  }

  function setSkin(id) {
    const next = (id === 'muya') ? 'muya' : '';
    if (next === _skin) return;
    _skin = next;
    _applySkinAttr(ROOT);
    _injectCSS();
    _liveryLinkState(document);
    if (!_mirrorOff) _skinPersist();
    _syncIframes();
    _fireThemeChange();   // Monaco / 面板重绘（同一批订阅者）
    for (const fn of _skinListeners) {
      try { fn(_skin); } catch (e) { /* 吞掉 */ }
    }
  }

  function onSkinChange(fn) {
    if (typeof fn !== 'function') return;
    _skinListeners.push(fn);
    return () => {
      const i = _skinListeners.indexOf(fn);
      if (i >= 0) _skinListeners.splice(i, 1);
    };
  }

  function getMonacoTheme() {
    return _dark ? 'solarized-dark' : 'solarized-light';
  }

  // ── Monaco 主题色：涂装档（暮雅）vs 经典档（无涂装 = 涂装前原版 Solarized）──
  const MONACO_COLORS_LIVERY_LIGHT = {
    'editor.background': '#FDF3EC',
    'editor.foreground': '#3b2a31',
    'editor.lineHighlightBackground': '#F6E2D6',
    'editorLineNumber.foreground': '#a58d99',
    'editorCursor.foreground': '#b08319',
    'editor.selectionBackground': '#F0B7AC',
    'editor.inactiveSelectionBackground': '#F5CDC2',
    'editorOverviewRuler.border': '#00000000',
    'focusBorder': '#b08319',
    'editorWidget.background': '#F7E4D8',
    'editorWidget.foreground': '#3b2a31',
    'editorWidget.border': '#E5CCBE',
    'input.background': '#FDF3EC',
    'input.foreground': '#3b2a31',
    'input.border': '#E5CCBE',
    'inputOption.activeBorder': '#b08319',
    'inputOption.activeBackground': '#F7E4D8',
    'editor.findMatchBackground': '#e0a010cc',
    'editor.findMatchBorder': '#8a6a00dd',
    'editor.findMatchHighlightBackground': '#e0a01066',
    'editor.findMatchHighlightBorder': '#b08300aa',
    'editor.findRangeHighlightBackground': '#e0a01025',
    'editor.selectionHighlightBackground': '#f5b81a73',
    'editor.selectionHighlightBorder': '#b8860bdd',
    'menu.background': '#F7E4D8',
    'menu.foreground': '#3b2a31',
    'menu.selectionBackground': '#FDF3EC',
    'menu.selectionForeground': '#2a1a1f',
    'menu.separatorBackground': '#E5CCBE',
    'menu.border': '#E5CCBE',
  };

  const MONACO_COLORS_LIVERY_DARK = {
    'editor.background': '#1a1220',
    'editor.foreground': '#f5ebe3',
    'editor.lineHighlightBackground': '#241a27',
    'editorLineNumber.foreground': '#9c8a93',
    'editorCursor.foreground': '#f4c566',
    'editor.selectionBackground': '#5e3752',
    'editor.inactiveSelectionBackground': '#4a2d43',
    'editorOverviewRuler.border': '#00000000',
    'focusBorder': '#f4c566',
    'editorWidget.background': '#281c2b',
    'editorWidget.foreground': '#f5ebe3',
    'editorWidget.border': '#3d2d42',
    'input.background': '#1a1220',
    'input.foreground': '#f5ebe3',
    'input.border': '#5c4762',
    'inputOption.activeBorder': '#f4c566',
    'inputOption.activeBackground': '#3d3220',
    'editor.findMatchBackground': '#f53400f2',
    'editor.findMatchBorder': '#ffd24a',
    'editor.findMatchHighlightBackground': '#ff5a1473',
    'editor.findMatchHighlightBorder': '#ff8a3db3',
    'editor.findRangeHighlightBackground': '#ff330026',
    'editorOverviewRuler.findMatchForeground': '#ff6a1acc',
    'editor.selectionHighlightBackground': '#e0a82080',
    'editor.selectionHighlightBorder': '#f0c050cc',
    'menu.background': '#281c2b',
    'menu.foreground': '#f5ebe3',
    'menu.selectionBackground': '#f4c566',
    'menu.selectionForeground': '#1a1220',
    'menu.separatorBackground': '#3a2b3d',
    'menu.border': '#3a2b3d',
  };

  const MONACO_COLORS_CLASSIC_LIGHT = {
    'editor.background': '#FDF6E3',
    'editor.foreground': '#5c7060',
    'editor.lineHighlightBackground': '#EEE8D5',
    'editorLineNumber.foreground': '#777777',
    'editorCursor.foreground': '#58685e',
    'editor.selectionBackground': '#E8A090',
    'editor.inactiveSelectionBackground': '#E8C8B8',
    'editorOverviewRuler.border': '#00000000',
    'focusBorder': '#b58900',
    'editorWidget.background': '#eee8d5',
    'editorWidget.foreground': '#5c7060',
    'editorWidget.border': '#d3c6aa',
    'input.background': '#fdf6e3',
    'input.foreground': '#5c7060',
    'input.border': '#d3c6aa',
    'inputOption.activeBorder': '#b58900',
    'inputOption.activeBackground': '#eee8d5',
    'editor.findMatchBackground': '#e0a010cc',
    'editor.findMatchBorder': '#8a6a00dd',
    'editor.findMatchHighlightBackground': '#e0a01066',
    'editor.findMatchHighlightBorder': '#b08300aa',
    'editor.findRangeHighlightBackground': '#e0a01025',
    'editor.selectionHighlightBackground': '#f5b81a73',
    'editor.selectionHighlightBorder': '#b8860bdd',
    'menu.background': '#eee8d5',
    'menu.foreground': '#656360',
    'menu.selectionBackground': '#fdf6e3',
    'menu.selectionForeground': '#000000',
    'menu.separatorBackground': '#d3c6aa',
    'menu.border': '#d3c6aa',
  };

  const MONACO_COLORS_CLASSIC_DARK = {
    'editor.background': '#1e1e1e',
    'editor.foreground': '#dcd8d0',
    'editor.lineHighlightBackground': '#2a2a2a',
    'editorLineNumber.foreground': '#97978a',
    'editorCursor.foreground': '#c8c4b8',
    'editor.selectionBackground': '#5a3a2a',
    'editor.inactiveSelectionBackground': '#4a3020',
    'editorOverviewRuler.border': '#00000000',
    'focusBorder': '#d4a017',
    'editorWidget.background': '#2a2a2a',
    'editorWidget.foreground': '#dcd8d0',
    'editorWidget.border': '#333333',
    'input.background': '#1e1e1e',
    'input.foreground': '#dcd8d0',
    'input.border': '#555555',
    'inputOption.activeBorder': '#d4a017',
    'inputOption.activeBackground': '#3a3520',
    'editor.findMatchBackground': '#f53400f2',
    'editor.findMatchBorder': '#ffd24a',
    'editor.findMatchHighlightBackground': '#ff5a1473',
    'editor.findMatchHighlightBorder': '#ff8a3db3',
    'editor.findRangeHighlightBackground': '#ff330026',
    'editorOverviewRuler.findMatchForeground': '#ff6a1acc',
    'editor.selectionHighlightBackground': '#e0a82080',
    'editor.selectionHighlightBorder': '#f0c050cc',
    'menu.background': '#2a2a2a',
    'menu.foreground': '#dcd8d0',
    'menu.selectionBackground': '#b58900',
    'menu.selectionForeground': '#002b36',
    'menu.separatorBackground': '#333333',
    'menu.border': '#333333',
  };

  const MONACO_LIGHT_RULES_CLASSIC = [
    { token: '', foreground: '5c7060', background: 'FDF6E3' },
    { token: 'comment', foreground: '95958a', fontStyle: 'italic' },
    { token: 'string', foreground: '2a9a78' },
    { token: 'string.regexp', foreground: 'DC322F' },
    { token: 'number', foreground: 'c83070' },
    { token: 'variable', foreground: '4078a0' },
    { token: 'keyword', foreground: '859900' },
    { token: 'storage', foreground: '58685e', fontStyle: 'bold' },
    { token: 'type', foreground: 'CB4B16' },
    { token: 'namespace', foreground: 'CB4B16' },
    { token: 'function', foreground: '4078a0' },
    { token: 'variable.predefined', foreground: 'B58900' },
    { token: 'constant', foreground: 'CB4B16' },
    { token: 'tag', foreground: '4078a0' },
    { token: 'attribute.name', foreground: '95958a' },
    { token: 'support.function', foreground: '4078a0' },
    { token: 'support.type', foreground: '859900' },
    { token: 'support', foreground: '839080' },
    { token: 'invalid', foreground: 'DC322F' },
    { token: 'markup.italic', foreground: '5c7060', fontStyle: 'italic' },
    { token: 'markup.bold', foreground: '5c7060', fontStyle: 'bold' },
    { token: 'markup.heading', foreground: '3a5040', fontStyle: 'bold' },
    { token: 'markup.quote', foreground: '7a8070', fontStyle: 'italic' },
    { token: 'markup.raw', foreground: 'c83070' },
    { token: 'markup.underline', foreground: '4078a0', fontStyle: 'underline' },
    { token: 'markup.list', foreground: '5c7060' },
    { token: 'markup.changed', foreground: 'B58900' },
    { token: 'markup.inserted', foreground: '859900' },
    { token: 'markup.deleted', foreground: 'DC322F' },
    { token: 'diff.header', foreground: '58685e' },
    { token: 'diff.range', foreground: 'CB4B16' },
    { token: 'metatag', foreground: '58685e' },
    { token: 'attribute.value', foreground: '2a9a78' },
    { token: 'delimiter', foreground: '839080' },
  ];

  const MONACO_DARK_RULES_CLASSIC = [
    { token: '', foreground: 'dcd8d0', background: '1e1e1e' },
    { token: 'comment', foreground: '6a6660', fontStyle: 'italic' },
    { token: 'string', foreground: '8fbc5a' },
    { token: 'string.regexp', foreground: 'ff4444' },
    { token: 'number', foreground: 'b85872' },
    { token: 'variable', foreground: 'd4a017' },
    { token: 'keyword', foreground: '8fbc5a' },
    { token: 'storage', foreground: 'c8c4b8', fontStyle: 'bold' },
    { token: 'type', foreground: 'e07020' },
    { token: 'namespace', foreground: 'e07020' },
    { token: 'function', foreground: 'd4a017' },
    { token: 'variable.predefined', foreground: 'd4a017' },
    { token: 'constant', foreground: 'e07020' },
    { token: 'tag', foreground: 'e07020' },
    { token: 'attribute.name', foreground: 'c8c4b8' },
    { token: 'support.function', foreground: 'd4a017' },
    { token: 'support.type', foreground: '8fbc5a' },
    { token: 'support', foreground: 'a8a49c' },
    { token: 'invalid', foreground: 'ff4444' },
    { token: 'markup.italic', foreground: 'dcd8d0', fontStyle: 'italic' },
    { token: 'markup.bold', foreground: 'dcd8d0', fontStyle: 'bold' },
    { token: 'markup.heading', foreground: 'e8e4d8', fontStyle: 'bold' },
    { token: 'markup.quote', foreground: '98948c', fontStyle: 'italic' },
    { token: 'markup.raw', foreground: 'b85872' },
    { token: 'markup.underline', foreground: 'd4a017', fontStyle: 'underline' },
    { token: 'markup.list', foreground: 'dcd8d0' },
    { token: 'markup.changed', foreground: 'd4a017' },
    { token: 'markup.inserted', foreground: '8fbc5a' },
    { token: 'markup.deleted', foreground: 'ff4444' },
    { token: 'diff.header', foreground: 'c8c4b8' },
    { token: 'diff.range', foreground: 'e07020' },
    { token: 'metatag', foreground: 'c8c4b8' },
    { token: 'attribute.value', foreground: '8fbc5a' },
    { token: 'delimiter', foreground: 'a8a49c' },
  ];

  // 向 Monaco 注册两个主题（仅在 monaco 可用时调用；颜色随当前皮肤选档）
  function defineMonacoThemes(monaco) {
    if (!monaco || !monaco.editor) return;
    try {
      const livery = _skinOn();
      monaco.editor.defineTheme('solarized-light', {
        base: 'vs',
        inherit: true,
        colors: livery ? MONACO_COLORS_LIVERY_LIGHT : MONACO_COLORS_CLASSIC_LIGHT,
        rules: livery ? MONACO_LIGHT_RULES : MONACO_LIGHT_RULES_CLASSIC,
      });
      monaco.editor.defineTheme('solarized-dark', {
        base: 'vs-dark',
        inherit: true,
        colors: livery ? MONACO_COLORS_LIVERY_DARK : MONACO_COLORS_CLASSIC_DARK,
        rules: livery ? MONACO_DARK_RULES : MONACO_DARK_RULES_CLASSIC,
      });
    } catch (e) {
      console.warn('[qqqide-theme] defineMonacoThemes failed:', e && e.message);
    }
  }

  // iframe 本地旧变量名 → 语义变量别名（各 goods 面板的历史命名，统一到唯一色盘）
  const IFRAME_ALIAS = {
    '--bg': 'var(--background-color)',
    '--bg-color': 'var(--background-color)',
    '--bg-sidebar': 'var(--card-bg)',
    '--bg-chat': 'var(--background-color)',
    '--bg-input': 'var(--background-color)',
    '--bg2': 'var(--card-bg)',
    '--bg-highlight': 'var(--hover-bg)',
    '--card': 'var(--card-bg)',
    '--card-focus': 'var(--background-color)',
    '--text': 'var(--text-primary)',
    '--text-bright': 'var(--text-primary)',
    '--fg': 'var(--text-primary)',
    '--fg2': 'var(--text-secondary)',
    '--tx': 'var(--text-primary)',
    '--tx2': 'var(--text-secondary)',
    '--tx3': 'var(--text-dim)',
    '--dim': 'var(--text-dim)',
    '--border': 'var(--border-color)',
    '--border-light': 'var(--border-color)',
    '--bd': 'var(--border-color)',
    '--bd2': 'var(--border-strong)',
    '--accent': 'var(--primary-color)',
    '--accent-soft': 'var(--gold-accent-bg)',
    '--accent-glow': 'var(--hover-bg)',
    '--yel': 'var(--yellow)',
    '--ora': 'var(--orange)',
    '--grn': 'var(--green)',
    '--blu': 'var(--blue)',
    '--err': 'var(--red)',
    '--inp-bg': 'var(--background-color)',
    '--inp-bd': 'var(--border-color)',
    '--prompt': 'var(--cyan)',
    '--ph': 'var(--primary-color)',
    '--icon': 'var(--icon-subtle)',
    '--gold': 'var(--primary-color)',
    '--gold-deep': 'var(--orange)',
    '--scrollbar': 'var(--border-strong)',
    '--scrollbar-hov': 'var(--text-dim)',
    '--avatar-self': 'var(--primary-color)',
    '--avatar-other': 'var(--green)',
    '--bubble-self': 'var(--card-bg)',
    '--bubble-other': 'var(--background-color)',
    '--added': 'var(--dusk-added-bg)',
    '--deleted': 'var(--dusk-deleted-bg)',
    '--sel-bg': 'var(--hover-bg)',
    '--shimmer': 'var(--dusk-shimmer)',
  };

  // 向同源 iframe 注入：主题属性 + 皮肤属性 + 语义变量（含历史别名）+ 涂装样式表（按皮肤门控）
  function injectTo(iframeDoc) {
    if (!iframeDoc || !iframeDoc.documentElement) return;
    const root = iframeDoc.documentElement;
    if (_dark) root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');
    _applySkinAttr(root);
    root.style.setProperty('forced-color-adjust', 'none');
    const vars = _varsFor(_dark);
    for (const k in vars) root.style.setProperty(k, vars[k]);
    for (const k in IFRAME_ALIAS) root.style.setProperty(k, IFRAME_ALIAS[k]);
    if (_liveryCssHref) {
      if (_skinOn()) {
        if (!iframeDoc.getElementById('qqqide-livery-css')) {
          const link = iframeDoc.createElement('link');
          link.id = 'qqqide-livery-css';
          link.rel = 'stylesheet';
          link.href = _liveryCssHref;
          (iframeDoc.head || root).appendChild(link);
        }
      } else {
        const link = iframeDoc.getElementById('qqqide-livery-css');
        if (link) link.remove();
      }
    }
  }

  // 同源 iframe 就地注入 + 标准主题广播（跨源仅广播）
  function _syncIframes() {
    const frames = document.querySelectorAll('iframe');
    for (const f of frames) {
      try {
        const d = f.contentDocument;
        if (d && d.documentElement) injectTo(d);
      } catch (_) { }
      try {
        f.contentWindow && f.contentWindow.postMessage({
          type: 'qqqide-theme-change',
          dark: _dark,
        }, '*');
      } catch (_) { }
    }
  }

  // iframe 加载（含后插入 / 切页）即注入——load 不冒泡，只在 document 捕获阶段能收到
  document.addEventListener('load', function (e) {
    const t = e.target;
    if (!t || t.tagName !== 'IFRAME') return;
    try { if (t.contentDocument && t.contentDocument.documentElement) injectTo(t.contentDocument); } catch (_) { }
  }, true);

  // 监听来自 iframe 的请求（iframe onload 时请求初始主题）
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'qqqide-theme-request') {
      // iframe 请求初始主题，回复当前状态
      const src = e.source;
      if (src && src.postMessage) {
        src.postMessage({ type: 'qqqide-theme-change', dark: _dark }, '*');
      }
    }
  });

  // ==========================================================================
  // §7 初始化 + 首次主题决议（2026-09-21；详铁律 §4.1）
  //   决议链（唯一入口）：localStorage 同步镜像（秒读，首帧无闪烁）
  //     → 全局 qqq.theme 库（异步）→ 双通道皆空 = 首启 → 掷骰子（2/3 深色 / 1/3 亮色），掷出即记录。
  //   项目 only.sq3 的 theme 值仍优先覆盖（syncFromProject 既有语义不变）。
  // ==========================================================================
  var LS_THEME_KEY = 'qqq.theme.v1';

  function _lsThemeGet() {
    try {
      var v = window.localStorage.getItem(LS_THEME_KEY);
      return (v === 'dark' || v === 'light') ? v : null;
    } catch (e) { return null; }
  }

  function _lsThemeSet() {
    try { window.localStorage.setItem(LS_THEME_KEY, _dark ? 'dark' : 'light'); } catch (e) { }
  }

  function _waitQgs(maxMs) {
    if (window.qgs && window.qgs.simple) return Promise.resolve(true);
    return new Promise(function (res) {
      var t0 = Date.now();
      var iv = setInterval(function () {
        if (window.qgs && window.qgs.simple) { clearInterval(iv); res(true); }
        else if (Date.now() - t0 > maxMs) { clearInterval(iv); res(false); }
      }, 25);
    });
  }

  function _themeGlobalDb() {
    try {
      if (window.qgs && window.qgs.simple) return window.qgs.simple('qqq.theme', { cloud: false });
    } catch (e) { }
    return null;
  }

  function _initThemePreference() {
    // ① localStorage 同步镜像（跨刷新/跨启动秒读）
    var ls = _lsThemeGet();
    if (ls) {
      var t0 = (ls === 'dark');
      if (t0 !== _dark) apply(t0);
      return;
    }
    // ② 全局库（异步；句柄未就绪等待 ≤800ms）→ ③ 双通道皆空 = 首启 → 掷骰子
    _waitQgs(800).then(function (ok) {
      if (!ok) return;   // qgs 不可用 → 保持出厂默认，不掷（防不可持久化的随机）
      var h = _themeGlobalDb();
      if (!h) return;
      h.get('mode').then(function (v) {
        if (v === 'dark' || v === 'light') {
          var t = (v === 'dark');
          if (t !== _dark) apply(t);
          return;
        }
        _rollFirstTheme(h);
      }).catch(function () { /* 读失败不掷——宁缺勿闪，下次启动重试 */ });
    });
  }

  function _rollFirstTheme(h) {
    var target = Math.random() < (2 / 3);   // 2/3 深色 / 1/3 亮色
    apply(target);
    if (h && h.set) {
      try {
        var p = h.set('mode', target ? 'dark' : 'light');
        if (p && typeof p.catch === 'function') p.catch(function () { });
      } catch (e) { }
    }
  }

  // 皮肤偏好：localStorage 未命中时，异步从 qgs 全局库补读（与主题决议同源节奏）
  function _initSkinPreference() {
    if (_lsSkinGet()) return;
    _waitQgs(800).then(function (ok) {
      if (!ok) return;
      try {
        const h = window.qgs.simple('qqq.skin', { cloud: false });
        if (!h || !h.get) return;
        h.get('id').then(function (v) { if (v === 'muya' && !_skin) setSkin('muya'); }).catch(function () { });
      } catch (e) { }
    });
  }

  function init() {
    _applySkinAttr(ROOT);
    _injectCSS();
    _liveryLinkState(document);
    if (_mirrorOff) return;   // 独立窗口：主题由页面按 URL theme= 参数 apply，不走首启决议
    // 默认亮色；_workspaceRoot 就绪后 _watchRoot 自动读取 only.sq3 覆盖
    _initThemePreference();
    _initSkinPreference();
  }

  init();

  // ==========================================================================
  // §8 公开 API
  // ==========================================================================
  window.qqqideTheme = Object.freeze({
    get PALETTE() { return getCurrentPalette(); },
    isDark,
    apply,
    syncFromProject,
    onChange,
    getMonacoTheme,
    defineMonacoThemes,
    injectTo,
    getSkin,
    setSkin,
    onSkinChange,
  });

})();
