// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shutdown.ts — 安全加固 / 会话锁定 / 退出处理器
// ============================================================================

import { app, BrowserWindow, session, shell as electronShell } from 'electron';
import { openUrl } from './browser-launcher';
import * as path from 'path';
import * as fs from 'fs';
import { URL } from 'url';
import { BootConfig } from './boot';
import { getDataDir } from './portable-paths';
import { StateStore } from './state-sqlite';
import { Qgf } from './qgf';
import { _timelineDbs, _tlFlushNow } from './timeline-store';
import { _windowProjectMap, snapshotOpenWindows, packWsKey } from './window-manager';
import { releaseAllProjectLocks } from './project-lock';
import { wsStateSetKey } from './ipc-ws-state';
import { crashNetMarkCleanQuit, crashNetNoteQuitSource } from './crash-net';
import { shutdownTray } from './tray';

// ── 自动版本递增 ──────────────────────────────────────────────────────────
const AUTO_VERSION_TOGGLE_OFF = 'auto-version-off';

function autoIncrementVersion(portableRoot: string): void {
    try {
        // ── 开关: Data/auto-version-off 存在 → 跳过 ──
        const toggleOff = path.join(getDataDir(), AUTO_VERSION_TOGGLE_OFF);
        if (fs.existsSync(toggleOff)) {
            console.log('[auto-version] OFF (toggle file exists), skip');
            return;
        }

        // ── 读取当前版本: 优先 version.ts 源码，否则读 main.js ──
        const versionTs = path.join(portableRoot, 'shell', 'version.ts');
        const mainJs = path.join(portableRoot, 'shell-out', 'main.js');
        const pkgJson = path.join(portableRoot, 'package.json');

        let oldVer = '';
        const tsExists = fs.existsSync(versionTs);

        if (tsExists) {
            const ts = fs.readFileSync(versionTs, 'utf8');
            const m = ts.match(/export const APP_VERSION\s*=\s*'(\d+)\.(\d+)\.(\d+)'/);
            if (m) oldVer = `${m[1]}.${m[2]}.${m[3]}`;
        }

        if (!oldVer && fs.existsSync(mainJs)) {
            const js = fs.readFileSync(mainJs, 'utf8');
            const m = js.match(/var APP_VERSION\s*=\s*"(\d+)\.(\d+)\.(\d+)"/);
            if (m) oldVer = `${m[1]}.${m[2]}.${m[3]}`;
        }

        if (!oldVer) {
            console.log('[auto-version] cannot read current version, skip');
            return;
        }

        const parts = oldVer.split('.');
        const newPatch = parseInt(parts[2], 10) + 1;
        const newVer = `${parts[0]}.${parts[1]}.${newPatch}`;

        console.log('[auto-version] ' + oldVer + ' → ' + newVer);

        // ── 更新 shell/version.ts ──
        if (tsExists) {
            let ts = fs.readFileSync(versionTs, 'utf8');
            ts = ts.replace(
                /export const APP_VERSION\s*=\s*'\d+\.\d+\.\d+'/,
                `export const APP_VERSION = '${newVer}'`,
            );
            fs.writeFileSync(versionTs, ts, 'utf8');
            console.log('[auto-version] version.ts updated');
        }

        // ── 更新 shell-out/main.js ──
        if (fs.existsSync(mainJs)) {
            let js = fs.readFileSync(mainJs, 'utf8');
            js = js.replace(
                /var APP_VERSION\s*=\s*"\d+\.\d+\.\d+"/,
                `var APP_VERSION = "${newVer}"`,
            );
            fs.writeFileSync(mainJs, js, 'utf8');
            console.log('[auto-version] main.js updated');
        }

        // ── 更新 package.json ──
        if (fs.existsSync(pkgJson)) {
            let pkg = fs.readFileSync(pkgJson, 'utf8');
            pkg = pkg.replace(
                /"version"\s*:\s*"\d+\.\d+\.\d+"/,
                `"version": "${newVer}"`,
            );
            fs.writeFileSync(pkgJson, pkg, 'utf8');
            console.log('[auto-version] package.json updated');
        }

        // ★ 2026-08-10 重构: Data/shell-version / webapp-version 已废弃
        //   （版本唯一权威 = gh555.com/versions.json，由 pack.js 生成）

        console.log('[auto-version] done: ' + oldVer + ' → ' + newVer);
    } catch (err: any) {
        console.warn('[auto-version] error:', err.message || err);
    }
}

// ── 保存所有打开窗口（退出前调用，供下次启动多窗口还原）──
// ★ 2026-08-09 修复: X 关闭路径下窗口已全部销毁 → 本函数空转, open_windows 永不保存。
//   现语义: 仅菜单退出等窗口仍存活路径在此保存; X 关闭路径由 window-manager 的
//   _saveOpenWindowsNow（close 事件内捕获）负责。双写 global.sq3 + OS 级 ws.sq3。
export function saveAllOpenWindows(stateStore: StateStore, winProjectMap: Map<number, string>): void {
    try {
        void winProjectMap; // 快照实现已收敛到 window-manager (2026-08-16)
        const live = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
        if (live.length === 0) {
            // X 关闭路径: 已在各窗口 close 事件里保存过, 这里保持旧值即可
            return;
        }
        // ★ 打开序快照 (与 close 路径同源实现, 半销毁窗口零污染, 2026-08-16)
        const windows = snapshotOpenWindows();
        if (windows.length > 0) {
            stateStore.setNow('qqqide', 'open_windows', windows);
            // ★ OS 级兜底（删包/换包后回写）— 按启动目录分槽, 多实例零互踩 (2026-08-29)
            try { wsStateSetKey(packWsKey('openWindows'), windows); } catch { /* ignore */ }
            console.log('[shutdown] saved ' + windows.length + ' open window(s) for next-startup restore');
        }
    } catch (e) {
        console.warn('[shutdown] saveAllOpenWindows failed:', e);
    }
}

// ---- Security hardening ----
// 权限白名单唯一源：仅「用户手势驱动 + 自有 UI 必需」三项（改这里必须同步铁律 §12.1 + 重新矩阵实测）
const _PERM_ALLOW = new Set<string>(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);

// ★ 2026-12-25 修：Electron 的 responseHeaders 键保留服务端原始大小写，直接写小写键会与
//   已有的 Access-Control-Allow-Origin 并存 → 响应带两条 ACAO（'*, *'）→ 浏览器按 CORS
//   失败拒收（cdn.gh555.com 的 tasks.json 等就死在这）。统一「大小写无关先删干净，再写一份」。
function _setCorsHeader(headers: Record<string, string[]>, name: string, value: string[]): void {
    for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === name) delete headers[k];
    }
    headers[name] = value;
}

function _isOwnGh555Url(u: string): boolean {
    try {
        const h = new URL(u).hostname.toLowerCase();
        // 2026-12-26：第二备案域 qqqide.com 同属自有域名（备用域下也要注入 CORS 头）
        return h === 'gh555.com' || h.endsWith('.gh555.com') || h === 'qqqide.com' || h.endsWith('.qqqide.com');
    } catch { return false; }
}

export function hardenSession(): void {
    const ses = session.defaultSession;
    // ★ 权限总闸（双处理器 · 白名单制）：仅放行三项用户手势驱动的自有 UI 权限——clipboard-read /
    //   clipboard-sanitized-write（编辑框粘贴·复制原生通道）/ fullscreen（播放器全屏）；其余一切
    //   （摄像头/麦克风/定位/通知/指针锁/录屏…）恒拒。不装处理器 = Electron 默认全部自动放行且零提示；
    //   全拒则 fullscreen promise 悬空（按钮静默死）——白名单为四阶段矩阵实测后的定案（详铁律 §12.1）。
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(_PERM_ALLOW.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => _PERM_ALLOW.has(permission));

    // ★ 拼写检查总闸（长跑内存治理）：Windows SpellcheckService 在每次页面/Frame 初始化时枚举
    //   HKCU\SOFTWARE\Microsoft\Spelling\Dictionaries 且不释放句柄——实测每次页面加载 +9~18 个
    //   Key 句柄（长跑实测主进程句柄 84% 为该注册表键残柄，内存随之膨胀）。webPreferences
    //   spellcheck:false 只关渲染侧请求、挡不住该枚举；session 级关闭是唯一总闸
    //   （运行时实测：关闭后同条件 reload 句柄零增长）。qd 全功能不依赖拼写检查，零能力影响。
    try { ses.setSpellCheckerEnabled(false); } catch { /* 旧内核无此 API */ }

    ses.webRequest.onHeadersReceived((details, cb) => {
        const headers = details.responseHeaders || {};
        delete headers['x-frame-options'];
        delete headers['X-Frame-Options'];
        if (_isOwnGh555Url(details.url)) {
            _setCorsHeader(headers, 'access-control-allow-origin', ['*']);
            _setCorsHeader(headers, 'access-control-allow-headers', ['Content-Type, Authorization']);
            _setCorsHeader(headers, 'access-control-allow-methods', ['GET, POST, PUT, DELETE, OPTIONS']);
            if (details.method === 'OPTIONS') {
                cb({ responseHeaders: headers, statusLine: 'HTTP/1.1 200 OK' });
                return;
            }
        }
        cb({ responseHeaders: headers });
    });
}

// ---- Exit handlers ----
export function registerExitHandlers(
    portableRoot: string,
    portableLogs: string,
    stateStore: StateStore,
    bootConfig: BootConfig,
    qgfInstances: Map<string, Qgf>,
): void {
    // Sync flush helper — SQLite
    function _flushStateSync(label: string): void {
        try {
            stateStore.flushSync();
        } catch (err) {
            try { console.warn('[state] ' + label + ' flush failed:', err); } catch (_) { }
        }
    }

    // Sync flush helper — qgf FS instances
    function _flushQgfSync(label: string): void {
        for (const [rootDir, qf] of qgfInstances) {
            try {
                qf.flushSync();
            } catch (err) {
                try { console.warn('[qgf] ' + label + ' flush failed for', rootDir, err); } catch (_) { }
            }
        }
    }

    // ── 退出链状态机（2026-12-10 修「版本号不再递增」的真实根因）──────────────────────
    //   事故形态：退出发起者有**两个**——托盘 _afterLastMainClosed()（最后一个主窗 closed 时）
    //   与 window-all-closed（Electron 自己）。旧代码用 `_flushedOnce` 让第二次 before-quit
    //   直接 return（**不** preventDefault）→ 进程在链中某个 await 上被当场杀掉，
    //   于是「④ 打开序快照 / ⑤ 项目锁 / ⑥ 版本递增 / ⑦ 兜底 flush」全部没跑。
    //   证据（Data/Logs/main.log，同一台机）：
    //     · 12-09 14:54 及更早（由 quitAllApp 发起、无第二发起者）：`[shutdown] saved N open window(s)`
    //       + `[auto-version] x → y` 都在，crash-net 记 cleanFrom=before-quit；
    //     · 12-09 15:57 起（✕ 关最后一窗 → 托盘先发起）：只有 `[window-all-closed] FIRED`，
    //       上面两行**一次都没出现过**，crash-net 改记 cleanFrom=will-quit。
    //   现语义：链在跑 → 一律 preventDefault（结构上不可能被任何第二个发起者截断）；链已完成 → 才放行。
    let _chainState: 'idle' | 'running' | 'done' = 'idle';
    let _chainStep = 'idle';
    let _chainAt = 0;
    const CHAIN_TIMEOUT_MS = 8000;   // 链挂住也必须退：到点强退 + 如实记日志（禁静默卡死）

    // before-quit: graceful cleanup
    app.on('before-quit', async (event) => {
        if (_chainState === 'done') { return; }        // 已完成 → 放行（收尾由 app.exit 做）
        event.preventDefault();
        if (_chainState === 'running') { return; }     // 进行中 → 拦住，绝不截断清理链
        _chainState = 'running';
        _chainAt = Date.now();

        const _wd = setTimeout(() => {
            console.warn('[shutdown] graceful chain TIMEOUT at step ' + _chainStep +
                ' → force exit (其余清理未完成，禁当正常路径)');
            try { app.exit(0); } catch { /* ignore */ }
        }, CHAIN_TIMEOUT_MS);
        try { (_wd as any).unref?.(); } catch { /* ignore */ }

        // ⓪ 版本递增必须是第一件事：它自身零依赖（3 个小文件同步写），
        //    排在任何 await 之后时，链一旦被打断用户就再也看不到版本变化（本次事故正是如此）。
        _chainStep = '0:auto-version';
        try { autoIncrementVersion(portableRoot); } catch { /* ignore */ }

        _chainStep = '1:tray';
        // ★ 托盘域：真退出开闸（此后任何 close 一律放行，不再弹确认框）+ 销毁图标
        try { shutdownTray(); } catch { /* ignore */ }

        // ① stop python broker
        try {
            const { stopPyBroker } = require('./py-broker');
            stopPyBroker();
        } catch { /* ignore */ }

        // ①b cleanup gaea processes
        try {
            const { cleanupAllGaeaProcesses } = require('./gaea-process');
            cleanupAllGaeaProcesses();
        } catch { /* ignore */ }

        // ①c cleanup kmd terminal sessions（杀全部会话进程树，防孤儿）
        try {
            const { killAllKmdSessions } = require('./ipc-kmd');
            killAllKmdSessions();
            const { killAllQmdSessions } = require('./ipc-qmd');
            killAllQmdSessions();
        } catch { /* ignore */ }


        // ①d 收口后台命令作业（park 的前提是宿主还在：退出后没人能查/杀/执行 2h 上限）
        _chainStep = '2:subprocess';
        try {
            const { killAllRunJobs } = require('./qz-spawn');
            const r = await killAllRunJobs('quit');
            if (r.total) {
                console.log('[qz] quit 收口 ' + r.killed + '/' + r.total +
                    (r.survivors.length ? ' 未杀干净: ' + r.survivors.join(',') : ''));
            }
        } catch { /* ignore */ }

        // ② flush state (SQLite + qgf FS)
        _chainStep = '3:flush-sync';
        try { _flushStateSync('before-quit'); } catch { /* ignore */ }
        try { _flushQgfSync('before-quit'); } catch { /* ignore */ }

        // ③ async flush
        _chainStep = '4:flush-async';
        try {
            await stateStore.flush();
        } catch (err) {
            try { console.warn('[state] async flush before-quit failed:', err); } catch (_) { }
        }
        _flushStateSync('before-quit');

        _timelineDbs.forEach((db, dbPath) => {
            try {
                const projectRoot = path.dirname(path.dirname(path.dirname(dbPath)));
                _tlFlushNow(db, dbPath, projectRoot);
            } catch (_) { }
        });

        // ④ save open windows for next-startup multi-window restore
        _chainStep = '5:snapshot';
        try { saveAllOpenWindows(stateStore, _windowProjectMap); } catch { /* ignore */ }

        // ⑤ clean project lock files — 校验 instanceId+winId 释放（绝不误删他人实例的锁）
        //   ★ 2026-08-13 幽灵锁事故：map 遍历会漏掉 _windowProjectMap 未注册的残留条目
        //   → 改遍历 _held 全量释放（closed 漏跑场景退出时兜底清干净）
        _chainStep = '6:locks';
        try { releaseAllProjectLocks(); } catch (_) { }

        // ⑥ 版本递增：已前移到 ⓪（链首）。原因是它排在 await 之后时会被截断丢掉——2026-12-10 事故。
        //   禁在此处再调一次：一个退出只递增一次，双调会让版本一次跳两级。

        // ⑦ 最后一枪：兜底 sync flush（防 async flush→exit 之间写入的数据丢失）
        //    will-quit 不适用于此（app.exit 会跳过 will-quit），改用双写锁保险。
        _chainStep = '7:final-flush';
        try { _flushStateSync('exit'); } catch { /* ignore */ }
        try { _flushQgfSync('exit'); } catch { /* ignore */ }

        // ★ 天罗地网: 正常退出标记 — app.exit 跳过 will-quit, 必须在此处显式标记
        try { crashNetMarkCleanQuit('before-quit'); } catch { /* ignore */ }

        _chainStep = 'done';
        clearTimeout(_wd);
        _chainState = 'done';
        console.log('[shutdown] graceful chain complete in ' + (Date.now() - _chainAt) + 'ms');

        app.exit(0);
        setTimeout(() => { process.exit(0); }, 500);
    });

    // ★ 绊线：能走到 will-quit 就说明退出链没跑完（正常路径走 app.exit，不经过这里）。
    //   以前这一断路是「静默」的——版本号不涨却查不到任何痕迹，花了半天靠日志考古才定位。
    app.on('will-quit', () => {
        if (_chainState !== 'done') {
            console.warn('[shutdown] will-quit with chain=' + _chainState + ' step=' + _chainStep +
                ' — 清理链未跑完（版本递增已在 ⓪，但④⑤⑦ 可能缺；这是 bug，不是正常路径）');
        }
    });

    // SIGINT/SIGTERM
    process.on('SIGINT', () => { try { crashNetNoteQuitSource('signal-sigint'); } catch { /* ignore */ } _flushStateSync('SIGINT'); _flushQgfSync('SIGINT'); try { app.quit(); } catch { process.exit(0); } });
    process.on('SIGTERM', () => { try { crashNetNoteQuitSource('signal-sigterm'); } catch { /* ignore */ } _flushStateSync('SIGTERM'); _flushQgfSync('SIGTERM'); try { app.quit(); } catch { process.exit(0); } });

    // Global uncaught exception handler
    let _ueInHandler = false;
    let _ueLastLogTs = 0;
    process.on('uncaughtException', (err) => {
        // EPIPE/ECONNRESET: stdout broken (no console window). Suppress silently.
        const _msg = (err && (err as any).message) || '';
        if (_msg.indexOf('EPIPE') >= 0 || _msg.indexOf('broken pipe') >= 0 || _msg.indexOf('ECONNRESET') >= 0) {
            return;
        }
        if (_ueInHandler) return;
        _ueInHandler = true;
        try {
            if (err && err.message === 'Object has been destroyed') {
                try { console.warn('[main] uncaughtException (Object destroyed) suppressed'); } catch (_) { }
                return;
            }
            try { console.error('[uncaughtException]', err); } catch (_) { }
            _flushStateSync('uncaughtException');
            _flushQgfSync('uncaughtException');
            if (_msg.indexOf('Object has been destroyed') < 0) {
                const now = Date.now();
                if (now - _ueLastLogTs > 5000) {
                    _ueLastLogTs = now;
                    try {
                        const f = path.join(portableLogs, 'crash-' + now + '.log');
                        fs.writeFileSync(f, String(err && (err as any).stack || err));
                    } catch (_) { }
                }
            }
        } finally {
            _ueInHandler = false;
        }
    });

    process.on('unhandledRejection', (reason) => {
        try { console.warn('[unhandledRejection]', reason); } catch (_) { }
    });

    // All windows closed → quit
    //   ★ 保持不动：它现在是「第二个发起者」，已由上面的状态机挡住（preventDefault，不截断链）。
    //     禁把这里删成唯一发起者——最后一个窗口关闭时托盘 _afterLastMainClosed 会先发起，
    //     两者必须都能发起，靠状态机统一收口，而不是靠「谁先谁赢」。
    app.on('window-all-closed', () => {
        console.log('[window-all-closed] FIRED — all windows closed, quitting');
        if (process.platform !== 'darwin') { try { crashNetNoteQuitSource('window-all-closed'); } catch { /* ignore */ } app.quit(); }
    });
}

// ---- Window-open hardening（2026-08-21 从 registerExitHandlers 提前，任何窗口创建前必须注册）----
// ★ 事故根因：原注册在 registerExitHandlers（主窗口创建之后才调用）→ 主窗口 webContents 没有
//   setWindowOpenHandler → 点击 target=_blank 链接 → Electron 默认创建裸 BrowserWindow → 新窗口
//   will-navigate 拦截 + openUrl（用户看到「外部浏览器 + 空窗口」双开）。
//   调用时机：main.ts 在 createWindow 之前调用 hardenWebContents(bootConfig)。
// 外部移交白名单（window.open / 主帧导航的唯一放行面）：仅四种协议交系统浏览器/邮件客户端；
// file:/data:/自定义协议一律静默拦下——远程内容（iframe 页面）可借 window.open 触发本机协议
// 处理器（实测 window.open('file:///…') 可达），白名单是唯一边界；应用自身打开本地文件的通道
// 不经此处（bridge.shell.openExternal → ipc-misc，独立路径，不受影响）。
function isExternalSchemeAllowed(url: string): boolean {
    try {
        const p = new URL(url).protocol;
        return p === 'http:' || p === 'https:' || p === 'mailto:' || p === 'tel:';
    } catch { return false; }
}

export function hardenWebContents(bootConfig: BootConfig): void {
    app.on('web-contents-created', (_e, contents) => {
        contents.setWindowOpenHandler(({ url }) => {
            if (isExternalSchemeAllowed(url)) { openUrl(url); }
            return { action: 'deny' };
        });
        contents.on('will-navigate', (e, url) => {
            try {
                const target = new URL(url);
                const allowed = new URL(bootConfig.url);
                if (target.origin !== allowed.origin) {
                    // 同一 URL 的重载（离线兜底页的「重试」= location.reload）放行；
                    // 其余 file:// 一律拦——放行等于让任意本地文件在主帧拿到全量 bridge
                    let _sameUrl = false;
                    try { _sameUrl = String(contents.getURL()) === url; } catch { /* ignore */ }
                    if (_sameUrl) { return; }
                    e.preventDefault();
                    if (isExternalSchemeAllowed(url)) { openUrl(url); }
                }
            } catch { e.preventDefault(); }
        });
    });
}
