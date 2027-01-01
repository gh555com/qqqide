// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// doc-preload.ts — 投放面文档窗（独立沙箱窗，可执行脚本）的最小桥
//
// 文档窗里跑的是验签过的签名文档（qqqide-doc://run/<sha>）。它拿不到文件系统、
// 网络、主窗全桥；这三个通道就是它与主进程的全部接触面：
//   info()   → {id, sha}
//   act(a)   → 壳层白名单：close / url(https) / slot / notice / copy / login
//   close()  → 关窗
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('qqqideDoc', {
    info: () => ipcRenderer.invoke('qqqide:doc:info'),
    act: (a: any) => ipcRenderer.invoke('qqqide:doc:act', a),
    close: () => ipcRenderer.invoke('qqqide:doc:act', { k: 'close' }),
});
