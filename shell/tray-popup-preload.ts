// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tray-popup-preload.ts — 托盘悬停浮层的唯一桥（三条回执）
//   · pick(i)  行号 → 亮那一窗（主进程按创建浮层时抓的 id 快照映射）
//   · kill(i)  行尾 × → 先亮出来、再走与标题栏 ✕ 同一条关闭确认链
//   · close()  收起浮层（右键 / Esc 等）
// 浮层是主进程就地现造的临时窗口，页面内容由主进程生成，无任何外部资源。
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('qqqTrayPopup', {
    pick: (i: number): void => {
        try { ipcRenderer.send('qqqide:tray-popup:pick', Number(i) || 0); } catch { /* ignore */ }
    },
    kill: (i: number): void => {
        try { ipcRenderer.send('qqqide:tray-popup:kill', Number(i) || 0); } catch { /* ignore */ }
    },
    close: (): void => {
        try { ipcRenderer.send('qqqide:tray-popup:close'); } catch { /* ignore */ }
    },
});
