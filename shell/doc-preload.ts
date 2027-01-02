// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// doc-preload.ts — SD 文档窗（独立沙箱窗，可执行脚本）的最小桥
//
// 文档窗里跑的是验签过的签名文档（qqqide-doc://run/<sha>）。它拿不到文件系统、
// 网络、主窗全桥、登录态；这三条通道就是它与主进程的全部接触面：
//   info()       → {winId, id, sha, kind}（sid 只在主窗 / 壳层，不进文档窗）
//   cap(op,args) → 通用能力桥（api / pick / host / clip.* / notify / url / store.* / win.* / close）
//   close()      → 关窗（等价 cap('close')）
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('qqqideDoc', {
    info: () => ipcRenderer.invoke('qqqide:doc:info'),
    cap: (op: string, args?: any) => ipcRenderer.invoke('qqqide:doc:cap', String(op || ''), args === undefined ? {} : args),
    close: () => ipcRenderer.invoke('qqqide:doc:cap', 'close', {}),
});
