// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ★ 出厂默认值唯一真理源 — 改任何默认值只改此文件
//   其他所有地方通过 qqqSettings.get(key) 或 QQQ_DEFAULTS[key] 读取
//   SETTINGS_DEF 在 settings.js 里自动引用这里的值
window.qqqideDefaults = {
    'ai.defaultTier': 3,
    'ai.compressLevel': 'full',     // 上下文背包自动压缩三档（off/medium/full，唯一档位设置）；绿色包出厂默认 = 全托管（2026-09-23 q326 定案）
    'ai.floorCap': '16',            // AI 面板单 quest 最多显示已封顶楼层数（16/32/64，32/64=激活用户功能；64 档 2026-09-06）
    'ai.runBudgetSec': '120',       // 单条命令交还控制权的上限（秒；0 = 不限，仍受 2h 机器上限）——命令卡实时条同源
    'editor.undoMode': 'char',
    'timeline.trackRunCommand': false,
    'desktop.shortcut': true,
    'audio.volume': '25',
    'mdview.auto': true             // Markdown 自动预览：打开 md 文件自动开侧栏预览（单行设置，2026-09-21 v4 出厂默认开）
};
