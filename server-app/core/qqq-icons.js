// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// qqq-icons.js — 手绘 SVG 图标唯一真理源（2026-10-02 q359 定案）
//
// 目的：跨系统字形 100% 一致。旧实现用 emoji 字符（📁📄🗎🗀…）——Win7 文字体
//   （Segoe UI Symbol 2009 版）无这些 2010+ 字形 → 全变乱码方框；mac 又是彩色风格。
//   现全部改为手绘 SVG（16×16 手绘路径），任何系统任何主题渲染恒一致。
//
// 技术：mask 方案 —— .qqi = inline-block 方块 + background:currentColor +
//   mask:data:svg。颜色恒随文字色（主题自适应）；DOM 零额外节点（每图标 1 span，
//   与旧 emoji 同构）；实测性能与 emoji 同级（5000 行压测构建/布局/渲染持平等）。
// ★ 2026-10-03（q359）实线化重绘：文件夹/文件/相机/复制/信封 全部改为「实线·直角·加粗」几何；
//   纯直角图标启用 shape-rendering="crispEdges"（像素级锐度 = Win10 参照字形同级；曲线图标禁用）；
//   新增 git（分支）/ shield（盾牌）。文件夹加大 ~1px、文件收小 + 直角边角（用户实测定案）。
// ★ 2026-10-03（q359·再精修，用户定案）：文件夹还原前一版实心剪影（加宽版偏大被否）；
//   文件改 1px 细线极简风（直角折角纸 + 2 条内容线——旧 6 线版过重"脏"被否）；
//   信封上下加高 + 由实心块改细线描边；crispEdges 白名单仅剩 copy/shield/git（曲线/斜线/细线禁入）。
// ★ 2026-10-03（q359·zoom 根治）：Roam 文档 zoom 0.85 整体废除（非整数光栅化=模糊+合成税，压测 p90 帧差 +47%）——
//   全套尺寸 ×0.85 落地 + 新增 folder-r/file-r（13 网格 @1:1，仅 q2-roam 引用）；其它消费方仍用 16 网格形状。
// ★ 2026-10-03 晚（q359）：file-r 还原放大（墨迹 6×8 → 8×10，用户定案）；Roam 图标整体下移 1px + 笔触减淡一档（CSS 侧，q2-roam.html）。
// ★ 2026-10-03 终修（q359 用户定案）：颜色还原全量（撤 .85 减淡）；folder-r 圆角→纯直角剪影；file-r 右上「口」字折角→单斜线对角切口。
// ★ 2026-10-03 晚 f49（q359 用户定案）：file-r 折角「单斜点」→「三阶直角阶梯」（h3+l4 对角 45°，crisp 吸附实测 3 个台阶点 c7/c8/c9 + 右缘自 r5 起）。
// ★ 2026-10-04 f51（q359 用户定案）：copy 重绘——旧版形似挂锁被否，改双页经典版（后页左上 L 形可见 + 前页右下直角框）；
//   clock 放大一档（外环 r6.3→7，面包屑时间线按钮）；新增 mail-r——12 网格像素台阶信封（inbox 标签 12px @1:1 纯色实线零模糊，旧 16 网格细线版 100% 半透明像素被否）。
// ★ 2026-10-04 f52（q359 用户定案）：copy/clock 迁 11 网格 @1:1（面包屑 11px 盒，全整数坐标 = 纯色实线零灰边）——
//   copy 双页重排（宽 9→8、高 9→10）；clock 曲线抗锯齿环（96% 半透明像素）→ 11 网格像素台阶环（1px 实线）；两图标在面包屑内整体下移 1px（shell-main.css·仅图标层）。
// ★ 2026-10-04 f53（q359 用户定案）：copy 上下收窄 1px——高 10→9（顶边不动、底边上提；纵向上下各留 1px 恰居中；全整数坐标零灰边不变）。
//
// Monaco codeLens 槽位：codeLens 标题只认文本，但 Monaco 支持 `$(name)` 语法 →
//   <span class="codicon codicon-qqq-xxx">。本机为每个图标同时注入
//   .codicon-qqq-* 样式 → codelens 里写 '$(qqq-folder)' 即渲染同名手绘 SVG。
//
// 铁律：一切文件/类型图标只准用本模块（禁第二套图标实现、禁 emoji 图标回潮）；
//   新增图标 = 只在本文件 SHAPES 加一条。
// 引用：main index.html / q2-roam.html / timeline diff-window.html / goods 各 UI。
// ============================================================================
(function () {
  'use strict';
  if (window.qqqIcons) return;

  // ── 形状库（16×16 viewBox 手绘；filled=实心剪影 / stroked=线画）──
  var SHAPES = {
    // 文件夹（实心剪影 + 左标签——对齐 Win10 Segoe 渲染观感；2026-10-03 用户定案还原此版）
    'folder': '<path d="M1.5 4a1.1 1.1 0 0 1 1.1-1.1h3.9a1.1 1.1 0 0 1 1.1 1.1v1.4H1.5z"/>' +
      '<path d="M1.5 5.6h12a1.1 1.1 0 0 1 1.1 1.1v4.8a1.5 1.5 0 0 1-1.5 1.5H3a1.5 1.5 0 0 1-1.5-1.5z"/>',
    // ★ Roam 专用·13 网格（2026-10-03「zoom 0.85→1」根治：q2-roam 去文档缩放，图标改 13px 盒 @1:1 光栅化——
    //   视觉 = 旧 16 网格 ×0.85 等效；直边整数坐标 → 纯色零灰边。终修：圆角弧全撤 → 纯直角实心剪影）
    'folder-r': '<path d="M1 2h5v2H1z"/>' +
      '<path d="M1 4h10v6H1z"/>',
    // Roam 专用·文件（同上 13 网格；2026-10-03 晚用户定案：还原「缩 1px」前尺寸——框 7×9 墨迹 8×10；
    //   框线中心落 x.5 → 1px 实线零灰边。★ f49 定案：右上折角「单斜点」→「三阶直角阶梯」——
    //   h3 + l4 4 对角 45°，crisp 吸附实测三台阶点 c7/c8/c9 + 右缘自 r5 起（禁改回单点/口字））
    'file-r': '<path d="M3.5 1.5h3l4 4v5h-7z" fill="none" stroke="#000" stroke-width="1"/>' +
      '<path d="M4.5 6.5h5M4.5 8.5h5" fill="none" stroke="#000" stroke-width="1"/>',
    // 打开的文件夹（前往/定位）
    'folder-open': '<path d="M2.1 6.6V4.3c0-.83.67-1.5 1.5-1.5h3.3c.4 0 .78.16 1.06.44l1.14 1.1h4.4c.83 0 1.5.67 1.5 1.5v.76z"/>' +
      '<path d="M1.5 13.7l1.9-5.5c.15-.44.57-.74 1.04-.74h10.15c.64 0 1.09.61.9 1.22l-1.75 5.5a1.08 1.08 0 0 1-1.04.75H2.45c-.67 0-1.14-.63-.95-1.23z"/>',
    // 通用文件（1px 细线极简风·直角：折角纸 + 2 条内容线——2026-10-03 再定案，旧 6 线版过重被否）
    'file': '<path d="M4 2.2h5.1l3.7 3.7v7.7H4z" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M9.1 2.2v3.7h3.7" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M5.4 8.7h6M5.4 11.1h6" fill="none" stroke="#000" stroke-width="1.1"/>',
    // 图片
    'image': '<rect x="1.9" y="2.9" width="12.2" height="10.2" rx="1.3" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<circle cx="5.5" cy="6.3" r="1.25"/>' +
      '<path d="M3.2 12.6l3.2-3.5 2.1 2.1 3.2-3.4 2.3 2.7v1.2a.9.9 0 0 1-.9.9z"/>',
    // 音频（八分双符杆）
    'audio': '<path d="M5.7 12V4.5l6.7-1.6v7.8" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<ellipse cx="4" cy="12" rx="1.7" ry="1.45"/>' +
      '<ellipse cx="10.7" cy="10.7" rx="1.7" ry="1.45"/>',
    // 视频（画框 + 播放三角）
    'video': '<rect x="2" y="3.2" width="12" height="9.6" rx="1.4" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M6.6 5.9v4.2l3.9-2.1z"/>',
    // 压缩包（盒 + 箱扣）
    'zip': '<rect x="2.3" y="2.5" width="11.4" height="3.3" rx=".9" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M3.4 5.8h9.2v6.5a1.4 1.4 0 0 1-1.4 1.4H4.8a1.4 1.4 0 0 1-1.4-1.4z" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M6.9 5.8h2.2v2.3H6.9z"/>',
    // PDF（纸 + 底部实心签条）
    'pdf': '<path d="M3.3 1.4h5.5l4 4v8.2a1.1 1.1 0 0 1-1.1 1.1H3.3a1.1 1.1 0 0 1-1.1-1.1V2.5a1.1 1.1 0 0 1 1.1-1.1z" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<path d="M8.8 1.4v3a1.1 1.1 0 0 0 1.1 1.1h3" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<rect x="4.4" y="9.9" width="7.2" height="2.7" rx=".6"/>',
    // 文档（纸 + 满宽内容线）
    'doc': '<path d="M3.3 1.4h5.5l4 4v8.2a1.1 1.1 0 0 1-1.1 1.1H3.3a1.1 1.1 0 0 1-1.1-1.1V2.5a1.1 1.1 0 0 1 1.1-1.1z" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<path d="M8.8 1.4v3a1.1 1.1 0 0 0 1.1 1.1h3" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M4.6 8h6.8M4.6 10h6.8M4.6 12h5.2" fill="none" stroke="#000" stroke-width="1.1"/>',
    // 表格（网格）
    'xls': '<rect x="2" y="2.6" width="12" height="10.8" rx="1.2" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M2 6.3h12M2 9.9h12M6.1 6.3v7.1M10 6.3v7.1" fill="none" stroke="#000" stroke-width="1.05"/>',
    // 演示（屏 + 柱状 + 底座）
    'ppt': '<rect x="1.9" y="2.7" width="12.2" height="8.3" rx="1.2" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M5.7 8.9V6.7M8 8.9V5.3M10.3 8.9V7.6" fill="none" stroke="#000" stroke-width="1.15" stroke-linecap="round"/>' +
      '<path d="M8 11v2.3M5.3 13.5h5.4" fill="none" stroke="#000" stroke-width="1.25" stroke-linecap="round"/>',
    // 程序（齿轮）
    'exe': '<path fill-rule="evenodd" d="M6.3 1.6h3.4l.3 2.05 1.75-.85 1.7 1.7-.85 1.75 2.05.3v3.4l-2.05.3.85 1.75-1.7 1.7-1.75-.85-.3 2.05H6.3l-.3-2.05-1.75.85-1.7-1.7.85-1.75-2.05-.3v-3.4l2.05-.3-.85-1.75 1.7-1.7 1.75.85zM8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z"/>',
    // 回收站
    'trash': '<path d="M3 4.5h10" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round"/>' +
      '<path d="M4.5 4.5l.6 8a1.3 1.3 0 0 0 1.3 1.2h3.2a1.3 1.3 0 0 0 1.3-1.2l.6-8" fill="none" stroke="#000" stroke-width="1.3"/>' +
      '<path d="M6.3 4.5V2.9a.9.9 0 0 1 .9-.9h1.6a.9.9 0 0 1 .9.9v1.6" fill="none" stroke="#000" stroke-width="1.3"/>',
    // 房子（记忆库全部）
    'home': '<path d="M2.5 7.5L8 2.9l5.5 4.6" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<path d="M4.1 6.9v5.8a1 1 0 0 0 1 1h5.8a1 1 0 0 0 1-1V6.9" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M6.7 13.7v-3.3h2.6v3.3" fill="none" stroke="#000" stroke-width="1.05"/>',
    // 放大镜（搜索）
    'search': '<circle cx="6.9" cy="6.9" r="4.2" fill="none" stroke="#000" stroke-width="1.4"/>' +
      '<path d="M10 10l3.6 3.6" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round"/>',
    // 复制（双页经典版·11 网格 @1:1 全像素实线——后页左上 L 形可见 + 前页右下直角框；2026-10-04 f52 用户定案：
    //   宽 9→8、高 9→10；全整数坐标 1px 实线；面包屑内整体下移 1px = shell-main.css 侧）
    //   ★ f53：上下收窄 1px（高 10→9——顶边不动、底边上提 1px；纵向上下各留 1px 恰居中）
    'copy': '<path fill-rule="evenodd" d="M3 3h6v7H3z M4 4h4v5H4z"/>' +
      '<path d="M1 1h6v1H2v5H1z"/>',
    // ── 楼层动作组三件套（复制 / 分享 / ☆收藏）——同一画师同一种笔触：16 网格 · 同 stroke 0.9（细线常态）·
    //   全 round 端点 · 墨迹同占 ~1.3~14.2（并列成组时观感严格同尺寸）；消费方 = ai-panel az 行（盒 26px = 16 网格等比放大）。
    //   ★ 加粗档不另画：hover 时用 HOVER_BOLD(=1.8) 派生的第二张 mask（同一份 path，只乘 stroke 系数）——
    //     消费方 CSS 以 var(--qqq-m-bold) 切换；禁在 UI 侧重写 path、禁第二套图标。
    //   ★ 禁用像素硬边路线（26 网格 @1:1 + crispEdges + .5 对齐）：跨倍缩放必然还原成半透明灰边，
    //     且曲线关抗锯齿只剩台阶渣——细线观感的唯一正解是本组的等比细线。
    //   铁律：这三钮只准用本组形状（禁内联第二套 SVG、禁卡片自绘、禁换回 emoji/字符字形）。
    'act-copy': '<rect x="5.6" y="5.6" width="7.9" height="7.9" rx="1.6" fill="none" stroke="#000" stroke-width="0.9"/>' +
      '<path d="M10.4 5.6V3.5A1.5 1.5 0 0 0 8.9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5.6" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>',
    'act-share': '<circle cx="12" cy="4" r="2.1" fill="none" stroke="#000" stroke-width="0.9"/>' +
      '<circle cx="4" cy="8" r="2.1" fill="none" stroke="#000" stroke-width="0.9"/>' +
      '<circle cx="12" cy="12" r="2.1" fill="none" stroke="#000" stroke-width="0.9"/>' +
      '<path d="M5.88 7.06L10.12 4.94M5.88 8.94L10.12 11.06" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>',
    'act-star': '<path d="M8 1.9l1.5 4.24 4.49.11-3.56 2.74 1.27 4.31L8 10.75l-3.7 2.55 1.27-4.31-3.56-2.74 4.49-.11z" fill="none" stroke="#000" stroke-width="0.9" stroke-linejoin="round"/>',
    'act-star-on': '<path d="M8 1.9l1.5 4.24 4.49.11-3.56 2.74 1.27 4.31L8 10.75l-3.7 2.55 1.27-4.31-3.56-2.74 4.49-.11z" fill="#000" stroke="#000" stroke-width="0.9" stroke-linejoin="round"/>',
    // 朗读（同楼层动作组笔触：16 网格 · stroke 0.9 · 圆端点）——空 = 待机，实心 = 正在读
    'act-speak': '<path d="M2.2 6.4h2.3L7.9 3.6v8.8l-3.4-2.8H2.2z" fill="none" stroke="#000" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M10.1 6.2a2.6 2.6 0 0 1 0 3.6" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>' +
      '<path d="M11.9 4.7a4.8 4.8 0 0 1 0 6.6" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>',
    'act-speak-on': '<path d="M2.2 6.4h2.3L7.9 3.6v8.8l-3.4-2.8H2.2z" fill="#000" stroke="#000" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M10.1 6.2a2.6 2.6 0 0 1 0 3.6" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>' +
      '<path d="M11.9 4.7a4.8 4.8 0 0 1 0 6.6" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>',
    // 工具栏「我的分享」专用·实心版（2026-12-18 用户定案：菜单行2 的 ★ 是实心字重，空心三环并排显得轻一档）
    //   与 act-share 同一套 16 网格坐标（圆心/连杆端点一字不改，r 2.1 正好等于连杆端点落在圆上）——只把三个节点填实
    //   禁改回空心、禁另画形状；按钮无文字（只此一枚图形），tooltip 说人话
    'act-share-on': '<circle cx="12" cy="4" r="2.1" fill="#000"/>' +
      '<circle cx="4" cy="8" r="2.1" fill="#000"/>' +
      '<circle cx="12" cy="12" r="2.1" fill="#000"/>' +
      '<path d="M5.88 7.06L10.12 4.94M5.88 8.94L10.12 11.06" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round"/>',
    // 邮件（细线加高版·直角：框 + 折信口——2026-10-03 再定案：上下加高、实心块改细线）
    'mail': '<rect x="2.2" y="2.9" width="11.6" height="10.3" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M2.7 3.4L8 8.2l5.3-4.8" fill="none" stroke="#000" stroke-width="1.2"/>',
    // 邮件（12 网格·像素台阶版——inbox 标签图标专用：12px 盒 @1:1 纯色实线零模糊；2026-10-04 f51 用户定案，
    //   旧 16 网格细线版 12px 下 = 100% 半透明像素（像素实测）；本版 = 1px 框 + 8 枚 1px 台阶点构成的对称 V 形信口）
    'mail-r': '<path fill-rule="evenodd" d="M1 2h10v8H1z M2 3v6h8V3z"/>' +
      '<path d="M2 3h1v1h-1z M3 4h1v1h-1z M4 5h1v1h-1z M5 6h1v1h-1z M6 6h1v1h-1z M7 5h1v1h-1z M8 4h1v1h-1z M9 3h1v1h-1z"/>',
    // git 分支（方块节点 + 干线/支线·全矩形——goods 标签图标）
    'git': '<rect x="3.1" y="2.7" width="2.8" height="2.8"/><rect x="3.1" y="10.5" width="2.8" height="2.8"/>' +
      '<rect x="10.1" y="6.6" width="2.8" height="2.8"/><rect x="3.8" y="4.9" width="1.4" height="6.2"/>' +
      '<rect x="4.5" y="7.3" width="6.3" height="1.4"/>',
    // 盾牌（dsecret goods 标签图标·实心直角多边形）
    'shield': '<path d="M8 1.6l5.2 2.1v4.2L8 14.4 2.8 7.9V3.7z"/>',
    // 时钟（面包屑时间线按钮·11 网格像素台阶环 @1:1——1px 实线边缘零模糊（曲线抗锯齿版 96% 半透明像素废除）；
    //   2026-10-04 f52 用户定案；指针 1px 实线；面包屑内整体下移 1px = shell-main.css 侧）
    'clock': '<path d="M3 0h5v1H3z M2 1h1v1h-1z M8 1h1v1h-1z M1 2h1v2h-1z M9 2h1v2h-1z M0 4h1v3h-1z M10 4h1v3h-1z M1 7h1v2h-1z M9 7h1v2h-1z M2 9h1v1h-1z M8 9h1v1h-1z M3 10h5v1H3z"/>' +
      '<path d="M5 3h1v3h-1z M5 5h3v1H5z"/>',
    // 邮件（开口信封）
    'mail-open': '<path d="M1.9 6.6L8 2.3l6.1 4.3v5.9a1.3 1.3 0 0 1-1.3 1.3H3.2a1.3 1.3 0 0 1-1.3-1.3z" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<path d="M1.9 6.6L8 11.2l6.1-4.6" fill="none" stroke="#000" stroke-width="1.25"/>',
    // 发送（收件盘 + 上行箭头）
    'send': '<path d="M2.4 9.6v2.7a1.4 1.4 0 0 0 1.4 1.4h8.4a1.4 1.4 0 0 0 1.4-1.4V9.6" fill="none" stroke="#000" stroke-width="1.25" stroke-linecap="round"/>' +
      '<path d="M8 10V2.4M4.9 5.5L8 2.4l3.1 3.1" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round"/>',
    // 雪花（AI 面板一键任务 startup-clean；活动区已改用 px-* 像素图标）
    'snow': '<path d="M8 1.7v12.6M2.55 4.85l10.9 6.3M2.55 11.15l10.9-6.3" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round"/>',
    // 礼物（登录面板白嫖榜标题；活动区用 px-gift）
    'gift': '<rect x="2" y="5.6" width="12" height="2.7" rx=".7" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M3.3 8.3h9.4v4.8a1.2 1.2 0 0 1-1.2 1.2H4.5a1.2 1.2 0 0 1-1.2-1.2z" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M8 5v9.3" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M8 4.2c-1-.1-2.4-.7-2.4-1.7 0-.9.9-1.3 2.4 0 1.5-1.3 2.4-.9 2.4 0 0 1-1.4 1.6-2.4 1.7z" fill="none" stroke="#000" stroke-width="1.1"/>',
    // 钻石（设置中心分组图标；活动区用 px-gem）
    'gem': '<path d="M5.2 2.1h5.6l3.3 4.1L8 13.9 1.9 6.2z" fill="none" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M1.9 6.2h12.2M8 6.2L5.5 2.1M8 6.2l2.5-4.1" fill="none" stroke="#000" stroke-width="1"/>',
    // ── 活动区·像素风四件套（2026-12-31 定案：活动区默认绘制风格 = 像素风）——
    //   13 网格 @1:1 · 全整数坐标横向游程（同 clock / theme-half 配方，crispEdges 零灰边）·
    //   四枚与 clock 一样铺满 1em 盒 ⇒ 展开卡片里图标大小恒等（禁改回 16 网格留边线画，那会让各卡图标显小）。
    //   px-leaf = 树叶（清爽/Zephyr）· px-flower = 五瓣花（美丽滴眼睛）· px-gift = 礼物盒（原料与基本权利）· px-gem = 钻石（vibe coding）
    //   px-heart = 空心心形（豆腐块名 L·♥·V·E 里的字母 O · 9 网格 @1:1 行内用，不进 1em 图标位）
    //   ★ SHAPES 的值是完整 SVG 子节点：必须写成 <path d="…"/>（只写路径数据 = 浏览器当文本，图标一片空白，无报错）
    'px-leaf': '<path d="M8 0h4v1h-4z M6 1h7v1h-7z M5 2h8v1h-8z M4 3h5v1h-5z M10 3h3v1h-3z M3 4h5v1h-5z M9 4h4v1h-4z M3 5h4v1h-4z M8 5h4v1h-4z M3 6h3v1h-3z M7 6h5v1h-5z M3 7h2v1h-2z M6 7h5v1h-5z M3 8h1v1h-1z M5 8h5v1h-5z M3 9h6v1h-6z M2 10h1v1h-1z M1 11h1v1h-1z M0 12h1v1h-1z"/>',
    'px-flower': '<path d="M4 0h5v1h-5z M4 1h5v1h-5z M4 2h5v1h-5z M0 3h4v1h-4z M5 3h3v1h-3z M9 3h4v1h-4z M0 4h4v1h-4z M9 4h4v1h-4z M0 5h4v1h-4z M6 5h1v1h-1z M9 5h4v1h-4z M0 6h4v1h-4z M5 6h3v1h-3z M9 6h4v1h-4z M6 7h1v1h-1z M2 8h3v1h-3z M8 8h3v1h-3z M1 9h5v1h-5z M7 9h5v1h-5z M1 10h5v1h-5z M7 10h5v1h-5z M1 11h5v1h-5z M7 11h5v1h-5z M2 12h3v1h-3z M8 12h3v1h-3z"/>',
    'px-gift': '<path d="M2 0h2v1h-2z M9 0h2v1h-2z M1 1h4v1h-4z M6 1h1v1h-1z M8 1h4v1h-4z M2 2h3v1h-3z M6 2h1v1h-1z M8 2h3v1h-3z M6 3h1v1h-1z M0 4h13v1h-13z M0 5h13v1h-13z M1 7h5v1h-5z M7 7h5v1h-5z M1 8h5v1h-5z M7 8h5v1h-5z M1 9h5v1h-5z M7 9h5v1h-5z M1 10h5v1h-5z M7 10h5v1h-5z M1 11h5v1h-5z M7 11h5v1h-5z M1 12h5v1h-5z M7 12h5v1h-5z"/>',
    'px-gem': '<path d="M3 0h7v1h-7z M2 1h1v1h-1z M5 1h1v1h-1z M7 1h1v1h-1z M10 1h1v1h-1z M1 2h1v1h-1z M5 2h1v1h-1z M7 2h1v1h-1z M11 2h1v1h-1z M0 3h1v1h-1z M5 3h1v1h-1z M7 3h1v1h-1z M12 3h1v1h-1z M0 4h1v1h-1z M5 4h1v1h-1z M7 4h1v1h-1z M12 4h1v1h-1z M0 5h13v1h-13z M1 6h1v1h-1z M11 6h1v1h-1z M2 7h1v1h-1z M10 7h1v1h-1z M3 8h1v1h-1z M9 8h1v1h-1z M3 9h1v1h-1z M9 9h1v1h-1z M4 10h1v1h-1z M8 10h1v1h-1z M5 11h1v1h-1z M7 11h1v1h-1z M6 12h1v1h-1z"/>',
    'px-heart': '<path d="M1 0h2v1h-2z M6 0h2v1h-2z M0 1h1v1h-1z M3 1h1v1h-1z M5 1h1v1h-1z M8 1h1v1h-1z M0 2h1v1h-1z M4 2h1v1h-1z M8 2h1v1h-1z M0 3h1v1h-1z M8 3h1v1h-1z M1 4h1v1h-1z M7 4h1v1h-1z M2 5h1v1h-1z M6 5h1v1h-1z M3 6h1v1h-1z M5 6h1v1h-1z M4 7h1v1h-1z"/>',
    // 眼睛（Markdown 预览入口）
    'eye': '<path d="M1.7 8S4.2 3.9 8 3.9 14.3 8 14.3 8 11.8 12.1 8 12.1 1.7 8 1.7 8z" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<circle cx="8" cy="8" r="1.9"/>',
    // 相机（AI 面板快照）——实线加粗版（曲线镜头保留抗锯齿；实测小尺寸清晰度最优）
    'camera': '<path fill-rule="evenodd" d="M2.6 5h2.2l1.1-1.9h4.2L11.2 5h2.2v8H2.6z M4 6.4v5.2h8V6.4z"/>' +
      '<path fill-rule="evenodd" d="M8 6.6a2.7 2.7 0 1 1 0 5.4 2.7 2.7 0 0 1 0-5.4z m0 1.4a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z"/>',
    // 地图（小地图开关）
    'map': '<path d="M1.8 4.5l3.9-1.7 4.6 1.7 3.9-1.7v8.8l-3.9 1.7-4.6-1.7-3.9 1.7z" fill="none" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M5.7 2.8v8.8M10.3 4.5v8.8" fill="none" stroke="#000" stroke-width="1"/>',
    // 左右翻页箭头（悬浮预览层贴边翻页钮——线条 chevron，16 网格 @1:1 观感随字号）
    'chevron-left': '<path d="M10 4L6 8l4 4" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    'chevron-right': '<path d="M6 4l4 4-4 4" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    // 面板位（悬浮预览层顶部「喂面板」三点：左/中/右——同一画框 + 同一个实心内块，只移内块位置；
    //   16 网格 · 笔触语言同 chevron 族；内块走实心（12~19px 盒里描边必然糊成一片，实心才可辨）；
    //   三枚几何完全同源（框 1.9~14.1 / 块 3.4×6 / 边距 0.9 恒定），禁各画各的）
    'panel-l': '<rect x="1.9" y="3.4" width="12.2" height="9.2" rx="1.3" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<rect x="3.4" y="5" width="3.4" height="6" rx="0.6"/>',
    'panel-c': '<rect x="1.9" y="3.4" width="12.2" height="9.2" rx="1.3" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<rect x="6.3" y="5" width="3.4" height="6" rx="0.6"/>',
    'panel-r': '<rect x="1.9" y="3.4" width="12.2" height="9.2" rx="1.3" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<rect x="9.2" y="5" width="3.4" height="6" rx="0.6"/>',
    // 左右箭头（菜单方向标记——空白区「喂给 AI」与文件项菜单共用这一对；2026-12-10 用户定案：箭头取代尖括号）。
    //   同 chevron 笔触族（round 端点 / 45° 折叠头）；因多一根杆，笔触收一档 1.4→1.3，13px 菜单里才不会压过文字。
    //   墨迹恒居中（x≈2.95~13.05 / y≈3.95~12.05，中心 8,8）：右箭头 = 左箭头镜像，禁各画各的。
    'arrow-left': '<path d="M12.4 8H3.6M7 4.6L3.6 8l3.4 3.4" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
    'arrow-right': '<path d="M3.6 8h8.8M9 4.6L12.4 8L9 11.4" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
    // 旋转（悬浮预览层旋转钮——镜像对称对：圆角转弯·路标式＝竖笔 + 圆角转弯 + 侧向箭头；用户定案；stroke 语言同 chevron）
    'rotate-ccw': '<path d="M11.4 13.4L11.4 8M11.4 8A2.8 2.8 0 0 0 8.6 5.2M8.6 5.2L6.4 5.2M5.2 5.2L7.48 6.92M5.2 5.2L7.48 3.48" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    'rotate-cw': '<path d="M4.6 13.4L4.6 8M4.6 8A2.8 2.8 0 0 1 7.4 5.2M7.4 5.2L9.6 5.2M10.8 5.2L8.52 6.92M10.8 5.2L8.52 3.48" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    // 对话气泡（inbox 空态）
    'chat': '<path d="M2 4.3a1.4 1.4 0 0 1 1.4-1.4h9.2A1.4 1.4 0 0 1 14 4.3v5.3a1.4 1.4 0 0 1-1.4 1.4H7.5l-3.3 2.7v-2.7H3.4A1.4 1.4 0 0 1 2 9.6z" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round"/>',
    // 勾选标记——文件关联 1 by 1 选择态专用（斜线族禁 crispEdges：抗锯齿才是解）
    'check': '<path d="M2.8 8.4l3.2 3.2L13.2 4.6" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    // 多人（群聊）
    'users': '<circle cx="5.7" cy="5.6" r="2.1" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M2 13.2c0-2.2 1.6-3.7 3.7-3.7s3.7 1.5 3.7 3.7" fill="none" stroke="#000" stroke-width="1.2" stroke-linecap="round"/>' +
      '<path d="M10.3 4a2.1 2.1 0 0 1 0 4M11.2 9.9c1.6.4 2.6 1.7 2.6 3.3" fill="none" stroke="#000" stroke-width="1.2" stroke-linecap="round"/>',

    // ── 排行 / 通用动作族（榜单列标题、面板分组标题、按钮标签的前置图标）──
    // 奖杯（历史总排行）
    'trophy': '<path d="M4.5 2.3h7v3.6a3.5 3.5 0 0 1-7 0z" fill="none" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M4.5 3.2H2.7v1.2a2.1 2.1 0 0 0 2.1 2.1M11.5 3.2h1.8v1.2a2.1 2.1 0 0 1-2.1 2.1" fill="none" stroke="#000" stroke-width="1.1"/>' +
      '<path d="M8 9.4v2.1M6.6 11.5h2.8M6.2 13.7h3.6" fill="none" stroke="#000" stroke-width="1.2" stroke-linecap="round"/>',
    // 日历（上赛季排行）
    'calendar': '<rect x="2.2" y="3.8" width="11.6" height="10" rx="1.4" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M2.2 6.8h11.6" fill="none" stroke="#000" stroke-width="1.1"/>' +
      '<path d="M5.4 2.2v3M10.6 2.2v3" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round"/>' +
      '<path d="M5.1 9.2h1.3M7.5 9.2h1.3M9.9 9.2h1.3M5.1 11.5h1.3M7.5 11.5h1.3" fill="none" stroke="#000" stroke-width="1.2" stroke-linecap="round"/>',
    // 层级堆叠（本周排行）——三级实心台阶：小尺寸下描边会糊成一片，故用实心块保证 12-13px 可辨
    'tier': '<rect x="2.4" y="10.6" width="11.2" height="3.2" rx="0.9"/>' +
      '<rect x="4.4" y="6.8" width="7.2" height="3.2" rx="0.9"/>' +
      '<rect x="6.4" y="3" width="3.2" height="3.2" rx="0.9"/>',
    // 锁（登录）
    'lock': '<rect x="3.3" y="7.1" width="9.4" height="6.6" rx="1.3" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M5.5 7.1V5.4a2.5 2.5 0 0 1 5 0v1.7" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<circle cx="8" cy="10.4" r="0.95"/>',
    // 地球（全局/大搜索）
    'globe': '<circle cx="8" cy="8" r="6" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M2 8h12" fill="none" stroke="#000" stroke-width="1"/>' +
      '<path d="M8 2c1.7 1.6 2.7 3.7 2.7 6S9.7 12.4 8 14c-1.7-1.6-2.7-3.7-2.7-6S6.3 3.6 8 2z" fill="none" stroke="#000" stroke-width="1"/>',
    // 下载（落盘）——收件盘 + 下行箭头（send 的镜像）
    'download': '<path d="M8 2.6v7.2M4.9 6.7L8 9.8l3.1-3.1" fill="none" stroke="#000" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M2.6 10.4v1.7a1.4 1.4 0 0 0 1.4 1.4h8a1.4 1.4 0 0 0 1.4-1.4v-1.7" fill="none" stroke="#000" stroke-width="1.25" stroke-linecap="round"/>',
    // 软盘（保存）
    'save': '<path d="M2.6 3.9c0-.7.6-1.3 1.3-1.3h6.6l2.9 2.9v6.6c0 .7-.6 1.3-1.3 1.3H3.9c-.7 0-1.3-.6-1.3-1.3z" fill="none" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M5.3 2.6h4.4v3.1H5.3z" fill="none" stroke="#000" stroke-width="1.1"/>' +
      '<path d="M5.1 13.4V9.6h5.8v3.8" fill="none" stroke="#000" stroke-width="1.1"/>',
    // 定位针（差异视图）
    'pin': '<path d="M8 14.2s4.4-4.5 4.4-7.4A4.4 4.4 0 0 0 3.6 6.8c0 2.9 4.4 7.4 4.4 7.4z" fill="none" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<circle cx="8" cy="6.6" r="1.6" fill="none" stroke="#000" stroke-width="1.2"/>',
    // 多行文本（全文视图）
    'lines': '<path d="M2.6 3.6h10.8M2.6 6.6h10.8M2.6 9.6h10.8M2.6 12.6h6.2" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round"/>',
    // 上下翻页箭头（同 chevron-left/right 笔触）
    'chevron-up': '<path d="M4 10l4-4 4 4" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    'chevron-down': '<path d="M4 6l4 4 4-4" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    // 关闭/取消
    'close': '<path d="M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round"/>',
    // 包裹（文档导出）
    'package': '<path d="M8 2.1l5.6 2.8v6.2L8 13.9 2.4 11.1V4.9z" fill="none" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M2.6 5L8 7.8l5.4-2.8M8 7.8v6" fill="none" stroke="#000" stroke-width="1.1"/>',
    // 太阳（核心设置组）
    'sun': '<circle cx="8" cy="8" r="3.1" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M8 1.5v1.7M8 12.8v1.7M1.5 8h1.7M12.8 8h1.7M3.4 3.4l1.2 1.2M11.4 11.4l1.2 1.2M12.6 3.4l-1.2 1.2M4.6 11.4l-1.2 1.2" fill="none" stroke="#000" stroke-width="1.25" stroke-linecap="round"/>',
    // 主题切换（皮肤正方形）：左半实心、右半空心的圆——形态恒定，与亮/暗主题无关（2026-12-27 定案）
    // ★ 像素台阶环（16 网格 @1:1 · crispEdges · 2026-12-27 用户定案「还是有边缘模糊」→ 曲线彻底弃用）：
    //   圆的边缘是弧，落点再整数也要靠抗锯齿上屏（r5.6/描边1.3、r5.5/环宽1 两版实机均发虚）——
    //   与 clock / mail-r 同一配方：左半填满到外径（dist≤6）、右半只留 1px 环（5<dist≤6），
    //   全部整数坐标 + 整数水平游程（外径 2..13 · 12×12 · 72 像素 · 行宽 4/6/7/7/8/8/8/8/7/7/6/4）。
    //   禁改回 <circle>/弧线（一改就回半透明灰边）。
    'theme-half': '<path d="M6 2h4v1h-4z M4 3h4v1h-4z M10 3h2v1h-2z M3 4h5v1h-5z M12 4h1v1h-1z M3 5h5v1h-5z M12 5h1v1h-1z M2 6h6v1h-6z M13 6h1v1h-1z M2 7h6v1h-6z M13 7h1v1h-1z M2 8h6v1h-6z M13 8h1v1h-1z M2 9h6v1h-6z M13 9h1v1h-1z M3 10h5v1h-5z M12 10h1v1h-1z M3 11h5v1h-5z M12 11h1v1h-1z M4 12h4v1h-4z M10 12h2v1h-2z M6 13h4v1h-4z"/>',
    // 尖括号（HTML / 富文本设置组）
    'code': '<path d="M5.6 5.1L2.7 8l2.9 2.9M10.4 5.1L13.3 8l-2.9 2.9" fill="none" stroke="#000" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>',
    // 罗盘（漫游设置组）
    'compass': '<circle cx="8" cy="8" r="6" fill="none" stroke="#000" stroke-width="1.2"/>' +
      '<path d="M10.6 5.4L9.1 9.1 5.4 10.6 6.9 6.9z" fill="none" stroke="#000" stroke-width="1.1" stroke-linejoin="round"/>',
    // 皇冠（qgo 皮肤工厂 · 赞助冠军）
    'crown': '<path d="M2.1 11.6l-1-6.8 3.9 2.6L8 3.1l3 4.3 3.9-2.6-1 6.8z" fill="none" stroke="#000" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<path d="M2.7 13.6h10.6" fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round"/>',
    // 银牌（qgo 皮肤工厂 · 赞助亚军）
    'medal-2': '<circle cx="8" cy="9.7" r="4.2" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M5.5 2.1l2.5 3.3 2.5-3.3" fill="none" stroke="#000" stroke-width="1.15" stroke-linejoin="round"/>' +
      '<path d="M6.6 8.2c.2-.8 1-1 1.6-.7.6.3.7 1 .2 1.6l-1.8 1.9h2.6" fill="none" stroke="#000" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>',
    // 铜牌（qgo 皮肤工厂 · 赞助季军）
    'medal-3': '<circle cx="8" cy="9.7" r="4.2" fill="none" stroke="#000" stroke-width="1.25"/>' +
      '<path d="M5.5 2.1l2.5 3.3 2.5-3.3" fill="none" stroke="#000" stroke-width="1.15" stroke-linejoin="round"/>' +
      '<path d="M6.6 8h2.2l-1.2 1.3c.9 0 1.4.6 1.3 1.2-.1.6-.7 1-1.4.9-.5 0-.9-.2-1.1-.5" fill="none" stroke="#000" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>'
  };

  var NAMES = Object.keys(SHAPES);

  // crispEdges 白名单：纯直线/像素台阶图标才可关抗锯齿（真曲线禁入）；像素吸附让边缘完全实色
  //   folder-r / file-r（全直线；file-r 45° 对角切口 = 三阶直角阶梯，f49 定案）；clock / mail-r 像素台阶（f52/f51）
  //   ★ 本白名单同时是「零抗锯齿」准入：纯直线/像素台阶/多边形才可入（真曲线禁入——关了抗锯齿就是台阶渣）
  var CRISP = { copy: 1, shield: 1, git: 1, 'folder-r': 1, 'file-r': 1, 'mail-r': 1, 'clock': 1, 'theme-half': 1, 'px-leaf': 1, 'px-flower': 1, 'px-gift': 1, 'px-gem': 1, 'px-heart': 1 };
  // 非 16 网格形状的 viewBox 覆盖（Roam 13 网格 / mail-r 12 / copy·clock 11 / 活动区像素四件套 13——详 SHAPES 头注）
  var VB = { 'folder-r': 13, 'file-r': 13, 'mail-r': 12, 'copy': 11, 'clock': 11, 'px-leaf': 13, 'px-flower': 13, 'px-gift': 13, 'px-gem': 13, 'px-heart': 9 };

  // 悬停加粗档（同一份 path 只乘 stroke 系数 → 独立 mask）：消费方 CSS 用 var(--qqq-m-bold) 切换
  var HOVER_BOLD = { 'act-copy': 1.8, 'act-share': 1.8, 'act-star': 1.8, 'act-star-on': 1.8, 'act-share-on': 1.8, 'act-speak': 1.8, 'act-speak-on': 1.8 };

  function _uri(name, k) {
    var vb = VB[name] || 16;
    var body = SHAPES[name];
    if (k && k !== 1) {
      body = body.replace(/stroke-width="([\d.]+)"/g, function (_all, v) {
        return 'stroke-width="' + (parseFloat(v) * k).toFixed(2) + '"';
      });
    }
    return 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + vb + ' ' + vb + '"' +
      (CRISP[name] ? ' shape-rendering="crispEdges"' : '') + '>' + body + '</svg>'
    );
  }

  // ── CSS（唯一注入点）：.qqi 基类 + 每图标 mask + Monaco codicon 桥 ──
  var css = '.qqi{display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;' +
    'background-color:currentColor;background-repeat:no-repeat;background-position:center;background-size:contain;' +
    '-webkit-mask-repeat:no-repeat;-webkit-mask-position:center;-webkit-mask-size:contain;' +
    'mask-repeat:no-repeat;mask-position:center;mask-size:contain}' +
    // 前置图标（标题/按钮/标签的行首图标位）：与后随文字留固定间距，禁各处自写 margin
    '.qqi-lead{margin-right:.36em}';

  NAMES.forEach(function (n) {
    var u = _uri(n);
    var decl = '-webkit-mask-image:url("' + u + '");mask-image:url("' + u + '")';
    // ★ 加粗档只作为同元素上的自定义属性存在（不自动生效）：消费方 :hover 里写 mask-image:var(--qqq-m-bold)
    if (HOVER_BOLD[n]) decl += ';--qqq-m-bold:url("' + _uri(n, HOVER_BOLD[n]) + '")';
    css += '.qqi-' + n + '{' + decl + '}';
  });
  // Monaco codeLens 桥：'$(qqq-folder)' → <span class="codicon codicon-qqq-folder"> → 同款手绘 SVG
  css += '.codicon[class*="codicon-qqq-"]{-webkit-mask-repeat:no-repeat;-webkit-mask-position:center;-webkit-mask-size:contain;' +
    'mask-repeat:no-repeat;mask-position:center;mask-size:contain;background-color:currentColor;width:12px;height:12px;' +
    'vertical-align:-1px;display:inline-block}';
  NAMES.forEach(function (n) {
    var u = _uri(n);
    css += '.codicon-qqq-' + n + '{-webkit-mask-image:url("' + u + '");mask-image:url("' + u + '")}';
  });

  function _inject() {
    if (document.getElementById('qqq-icons-style')) return;
    var st = document.createElement('style');
    st.id = 'qqq-icons-style';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
  if (document.head) _inject();
  else document.addEventListener('DOMContentLoaded', _inject);

  function cls(name) { return 'qqi qqi-' + name; }
  // HTML 串消费者（innerHTML 场景）
  function html(name, style) {
    return '<span class="' + cls(name) + '"' + (style ? ' style="' + style + '"' : '') + '></span>';
  }
  // DOM 消费者（createElement 场景）
  function el(name, style) {
    var s = document.createElement('span');
    s.className = cls(name);
    if (style) s.style.cssText = style;
    return s;
  }

  window.qqqIcons = {
    names: NAMES.slice(),
    has: function (n) { return !!SHAPES[n]; },
    cls: cls,
    html: html,
    el: el
  };
})();
