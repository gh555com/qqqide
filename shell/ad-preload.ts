// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ad-preload.ts — 投放面广告窗的最小桥（五通道，别无其它）
//
// 广告窗里跑的只有本地 ad.html/ad.js（CSP: default-src 'none'）——它拿不到
// 文件系统、网络、主窗全桥；这五个通道就是它与主进程的全部接触面。
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('qqqideAd', {
    info: () => ipcRenderer.invoke('qqqide:ad:info'),
    play: () => ipcRenderer.send('qqqide:ad:ev', { ev: 'play' }),
    ended: () => ipcRenderer.send('qqqide:ad:ev', { ev: 'ended' }),
    close: () => ipcRenderer.send('qqqide:ad:ev', { ev: 'close' }),
    landing: () => ipcRenderer.send('qqqide:ad:ev', { ev: 'landing' }),
});
