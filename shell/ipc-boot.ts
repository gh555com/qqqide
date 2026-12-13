// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ipc-boot.ts — 启动信息 IPC handlers
// ============================================================================

import { ipcMain, BrowserWindow } from 'electron';
import { BootConfig, BootMode, healthCheck, loadStaticFallback, loadRemoteWithCacheGuard, isBootCompleted } from './boot';
import { readManifestId } from './version';
import { getComponentBin, installComponent } from './component-checker';
import { nodeFacadePath } from './ipc-syspy';
import { resolveBinary } from './bin-resolve';

export function registerBootIpc(
    portableRoot: string,
    portableUserData: string,
    portableCache: string,
    portableLogs: string,
    appVersion: string,
    bootConfig: BootConfig,
    getLastBootMode: () => BootMode,
    getMainWindow: () => BrowserWindow | null,
): void {
    ipcMain.handle('qqqide:app:root', () => portableRoot);

    ipcMain.handle('qqqide:components:getBin', (_e, name: string) => {
        const n = String(name || '');
        // ★ node 门面（静态资产 engines/node/，非 manifest 组件）——渲染层「运行」等入口同源解析，禁第二套拼路径
        if (n === 'node') {
            try { return nodeFacadePath(portableRoot); } catch { return null; }
        }
        // ★ 运行时二进制只有一份解析阶栋（resolveBinary）：探活、能力闸、git 面板、渲染层 helper
        //   必须指向同一个文件。组件清单只当「阶栋落空」时的兜底（ffmpeg 等带平台子目录的组件不在阶栋内）。
        try { const hit = resolveBinary(n, portableRoot); if (hit) { return hit; } } catch { /* 降级到清单 */ }
        return getComponentBin(portableRoot, n);
    });

    // 按需安装（用户显式触发：渲染层「安装组件」按钮 → 手动下载+验证；绕过冷却、幂等）
    ipcMain.handle('qqqide:components:install', async (_e, name: string) => {
        try { return await installComponent(portableRoot, String(name || '')); }
        catch (e: any) { return { ok: false, error: String((e && e.message) || e) }; }
    });

    ipcMain.handle('qqqide:boot:info', () => ({
        url: bootConfig.url,
        // ★ 2026-08-10: 显示版本 = 清单编号（versions.json id），非 APP_VERSION
        version: readManifestId(portableRoot) || appVersion,
        platform: process.platform,
        arch: process.arch,
        appRoot: portableRoot,
        userData: portableUserData,
        cacheDir: portableCache,
        logsDir: portableLogs,
        cwd: process.cwd(),
        homedir: require('os').homedir(),
        bootMode: getLastBootMode(),
    }));

    ipcMain.handle('qqqide:boot:retry', async () => {
        // ★ 如果已经成功启动，绝不降级到 fallback
        if (isBootCompleted()) {
            console.log('[boot.retry] boot already completed — ignoring retry from stale fallback');
            return true;
        }
        const mw = getMainWindow();
        if (!mw) { return false; }
        const healthy = await healthCheck(bootConfig.url, bootConfig.healthTimeoutMs, false);
        if (healthy) {
            console.log('[boot.retry] server OK -> reload');
            await mw.loadURL(bootConfig.url);
            return true;
        }
        const { ok } = await loadRemoteWithCacheGuard(mw, bootConfig);
        if (!ok) { await loadStaticFallback(mw, bootConfig, portableRoot, 'retry-failed'); return false; }
        return true;
    });

    ipcMain.handle('qqqide:boot:probe', async () => {
        return healthCheck(bootConfig.url, Math.min(bootConfig.healthTimeoutMs, 2000), false);
    });
}
