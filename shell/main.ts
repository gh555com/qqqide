// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// 禁掉 Electron 开发模式安全警告（webSecurity/allowRunningInsecureContent/CSP unsafe-eval）
// 这些配置为项目必需（访问多源 HTTP/HTTPS、Monaco 动态执行），打包后不会显示
process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';

// ============================================================================
// main.ts - Electron main process entry
// 导航 → 子模块职责一览（详细见 do/拓扑/架构 §目录结构）：
//   boot.ts            启动配置 / 健康检查 / 壳层热更 / 启动序列
//   window-manager.ts  窗口创建 / 缩放 / 边界持久化 / 全局快捷键
//   asset-protocol.ts  qqqide-asset:// 协议 / 资产根 / 磁盘空闲
//   ipc-state.ts       共享状态（qwr机器 _sn/_qe / Python路径 / 跳过列表）
//   ipc-boot.ts        启动信息 / 重试 / 探测 IPC
//   ipc-fs.ts          文件系统 IPC
//   ipc-ai-tools.ts    AI工具 IPC（search_text / find_files / list_files）
//   ipc-search.ts      高性能搜索引擎 IPC
//   ipc-edit.ts        编辑工具 IPC + qwr 保护
//   ipc-timeline.ts    Timeline 版本时间线 + Diff 窗口 IPC
//   ipc-misc.ts        窗口 / 对话框 / 资产根 / 磁盘 IPC
//   shutdown.ts        安全加固 / 退出处理器 / 崩溃兜底
// ============================================================================

import { applyPortablePaths, getAppRoot, getDataDir, getBrowserProfilesRoot } from './portable-paths';
// ★ 播放器宿主域（--qqqide-play）：独立 userData（Data/player-host）→ 独立 SingletonLock，
//   与 IDE 域互不夺锁（双击媒体/IDE 转发均可直启；详 shell/player-host.ts）
const _playHostMode = process.argv.some((a: string) => a === '--qqqide-play' || a.indexOf('--qqqide-play=') === 0);
// ★ 受控浏览器域（--qqqide-browser）：独立 userData（{交换域外根}/profiles/browser-host）→ 独立
//   SingletonLock——单例受控浏览器（CDP 调试口 + 登录态持久；详 shell/browser-host.ts）。三域同一二进制、
//   互不夺锁；档案根在交换域之外，故窗口开着也永远不会挡住升级换装。
const _browserHostMode = process.argv.some((a: string) => a === '--qqqide-browser' || a.indexOf('--qqqide-browser=') === 0);
// ★ 档案槽（--qqqide-browser-profile=<档案根下相对路径>）：受控浏览器域的「身份」维度——
//   每槽一套独立 userData（独立 SingletonLock + 独立 CDP 口 + 独立档案），多身份并行互不夺锁。
//   ★ 档案根 = getBrowserProfilesRoot()（交换域外，跨升级/交换存活）——2026-12-11 前在 Data 下：
//   内核把 Cache/Local Storage/Crashpad 全压在 --user-data-dir 里，窗口只要还开着就长期持柄
//   → 交换第一步 Data→Data.backup rename 恒 err=5，升级无限推迟。
//   路径由工具链（kit/qdbrowser.py）算好传入，契约形状恒两种（禁第三种）：
//     browser-host                  ← 默认槽 + 内置内核（历史名，登录态原地保留）
//     <槽>/(builtin|external)       ← 具名槽 / 默认槽外部内核
const _browserProfileRel = ((): string | null => {
    const pfx = '--qqqide-browser-profile=';
    for (const a of (process.argv as string[])) {
        if (a.indexOf(pfx) !== 0) { continue; }
        return a.slice(pfx.length).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    }
    return null;
})();
const _browserProfileShapeOk = (_browserProfileRel === null) || (_browserProfileRel === 'browser-host')
    || /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}\/(builtin|external)$/.test(_browserProfileRel);
const _browserProfilesRoot = getBrowserProfilesRoot();
const _browserProfileDir = _browserProfileShapeOk
    ? path.join(_browserProfilesRoot, _browserProfileRel || 'browser-host')
    : _browserProfilesRoot;   // 形状非法：占位路径（下面必然报错退出，绝不把这份 userData 当档案用）
const _browserProfileErr = _browserProfileShapeOk ? null
    : ('受控浏览器档案路径契约非法：' + _browserProfileRel
        + '（只接受 browser-host 或 <槽>/(builtin|external)；工具链与壳层版本不一致时重启 qd 让运行副本同步）');
//   受控浏览器域额外禁用 CalculateNativeWinOcclusion（遮挡判定误报会停渲染帧——截图依赖帧）
const portable = applyPortablePaths(_playHostMode ? { sessionDir: 'player-host' } : (_browserHostMode ? { userDataDir: _browserProfileDir, sessionScopedCache: true, extraDisableFeatures: 'CalculateNativeWinOcclusion' } : undefined));

// ★ 外部打开入口（--qqqide-open，2026-10-07 文件关联）：双击文本/代码文件 → 编辑器域。
//   解析唯一实现 = player-host.parseMarkerFiles（禁用第二套 argv 解析）。
const _openArgvFiles = parseMarkerFiles(process.argv as string[], '--qqqide-open');

import { app, BrowserWindow, dialog, protocol, nativeTheme, safeStorage, ipcMain, shell } from 'electron';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';

// ── 子模块 ──
import { loadBootConfig, extractFlags, bootSequence, getWebappBaseUrl, ensureLocalWebapp, onUiReady, scheduleOldSlotCleanup, BootMode, BootConfig } from './boot';
import { initMainI18n, refreshMainI18nLang, mi } from './main-i18n';
import { APP_VERSION, checkForcedUpdate } from './version';
import { editorFontSize, setEditorFontSize, createWindow, _windowProjectMap, _projectWindowMap, recordWindowOpen, setPackRoot, packWsKey, quitAllApp, bypassCloseConfirm, promptCloseConfirm } from './window-manager';
import { claimProject, registerProjectLockIpc } from './project-lock';
import { initAssetProtocol, hydrateAssetRootsFromState } from './asset-protocol';
import { registerFsIpc } from './ipc-fs';
import { registerBootIpc } from './ipc-boot';
import { registerAiToolsIpc } from './ipc-ai-tools';
import { registerSearchIpc } from './ipc-search';
import { registerEditIpc } from './ipc-edit';
import { registerMiscIpc } from './ipc-misc';
import { initNetOrigin, startNetOrigin, allowPinnedIpUrl } from './net-link';
import { registerMediaIpc } from './ipc-media';
import { registerStorageIpc } from './storage-report';
import { registerPlayerIpc, kickPlayerHostForRestore, noteHostAllWindowsClosed } from './ipc-player';
import { parsePlayFiles, parseMarkerFiles, ingestExternalFiles, injectHostRuntimePath, registerHostShellIpc, startIdeKeepalive, filesToItems, queuePlayerRequest, ensureIdeInstance, spawnIdeOpen, startIdeRevealWatch } from './player-host';
import { browserHostPreReady, browserHostRun, browserHostReportFailure, browserHostSecondInstance } from './browser-host';
import { registerFileAssocIpc } from './ipc-fileassoc';
import { registerEditorFileAssocIpc, startEditorAssocHeal, classifyExternalFiles } from './fa-editor';
import { routeExternalOpen } from './fa-open';
import { registerExportIpc } from './ipc-export';
import { registerPasteFetchIpc } from './paste-fetch';
import { registerTimelineIpc } from './ipc-timeline';
import { registerGitDiffIpc } from './ipc-git-diff';
import { registerSmartSearchIpc, IndexService } from './ipc-smart-search';
import { registerStateHandlersIpc } from './ipc-state-handlers';
import { hardenSession, registerExitHandlers, hardenWebContents } from './shutdown';
import { startSystemProxyGuard } from './net-proxy';
import { crashNetInit, crashNetNoteQuitSource } from './crash-net';
import { isSmokeMode, runSmoke, smokeFailFast } from './smoke';
import { memMeterInit } from './mem-meter';
import { checkRank0Components } from './component-checker';
import { startPyBroker, stopPyBroker, setPyBrokerEventHandler } from './py-broker';
import { startGaeaProcess, stopGaeaProcess, isGaeaProcessRunning, getGaeaProcessPid, cleanupAllGaeaProcesses, startGaeaWatchdog, stopGaeaWatchdog, onGaeaProcessStatusChange, setGaeaUserDataPath, registerGoodsMeta, GaeaLifecycle, syncOsGaeaAutoStart, getOsGaeaAutoStart, getOsGaeaFullState, getGoodsSetting, setGoodsSetting, getAllGoodsSettings, startOsStateWatch } from './gaea-process';
import { registerKopeIpc, kopeWarmup } from './ipc-kope';
import { registerVigIpc } from './ipc-vig';
import { vigFlush, vigSquadSummon, vigStartFloorsSeed } from './vig';
import { registerPlayerVigIpc, playerVigFlush } from './player-vig';
import { registerTmpMachineIpc, startTmpMachine } from './tmp-machine';
import { registerTaskOpsIpc } from './task-ops';
import { registerAdIpc, AD_SCHEME, DOC_SCHEME } from './ad-host';
import { registerSdIpc } from './sd-host';
import { registerDesktopShortcutIpc, reconcileQdShortcut, readShortcutLedger } from './desktop-shortcut';
import { registerRoamIpc } from './ipc-roam';
import { registerAiStateIpc } from './ipc-ai-state';
import { registerWsStateIpc, wsStateGetKey } from './ipc-ws-state';
import { registerSearchStateIpc } from './ipc-search-state';
import { registerKmdIpc } from './ipc-kmd';
import { registerQmdIpc } from './ipc-qmd';
import { registerSysPyIpc } from './ipc-syspy';
import { initUiZoom, registerUiZoomIpc } from './ui-zoom';
import { initTray, revealMostRecentWindow, revealAllWindows, revealWindow, isWindowHiddenInTray, hasVisibleMainWindow } from './tray';

import { setAuthPhone, setAuthToken } from './auth-state';
import { startWqPing, stopWqPing, notifyAuthReady, setCurrentlyPlaying, triggerPlayingPing, setWqPingStateStore } from './wq-ping';
import { initAuthBrain, registerAuthBrainIpc, getAuthBrain, setPendingUiHook } from './auth-brain';
import { startAutoUpdater } from './auto-updater';
import { registerUpdateHealthIpc } from './update-health';
import { startMacUpdater, registerMacUpdateIpc, maybeAutoApplyOnQuit } from './mac-updater';

// ── 服务 ──

import { AudioEngine } from './audio-engine';
import { registerAudioIpc, playSfxFile } from './ipc-audio';
import { TtsService, registerTtsIpc } from './tts';
import { registerSquadIpc } from './ipc-squads';
import { focusWindowBySlot } from './squad-manager';
import { registerSecureIpc } from './ipc-secure';
import { applyMenuSchema, MenuSchema } from './menu-builder';
import { MonacoHost } from './monaco-host';
import { QzSpawn, registerQzSpawnIpc, startCapProbe } from './qz-spawn';
import { registerScheduleIpc, startScheduleMachine } from './schedule';
import { CacheStore } from './cache-store';
import { HashService } from './hash-service';
import { MediaService } from './media-service';
import { ExportService } from './export-service';
import { StateStore } from './state-sqlite';
import { StateCloud } from './state-cloud';
import { registerUserDataIpc } from './user-data-sync';
import { Qgf } from './qgf';
import { DownloadService } from './download-service';



// ── Chromium flags (必须在 app.whenReady() 前) ──
// ★ 原 disableHardwareAcceleration() 注释于 2026-06-25
//   最初加它只为了省 ~40MB 内存（2026-06-06 快照），但代价是强制
//   SwiftShader CPU 软件合成 → GPU 进程纯 CPU 渲染 → 长期 ~55% 单核
//   空闲占用（PID 2160 累计 1878s CPU / 57min 窗口）。现在回到默认，
//   让 Chromium 自动裁决硬件/软件渲染，进入观察期。
// app.disableHardwareAcceleration(); // [COMMENTED OUT 2026-06-25]
app.commandLine.appendSwitch('forced-colors', 'none');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
// ★ disable-features 唯一入口 = portable-paths.ts（applyPortablePaths 单一清单，2026-10-02 F61）——
//   实测同一 switch 重复 append 仅末值生效（前清单整份静默丢弃），此处禁再追加；ForcedColors/
//   AutoDarkMode/WinUseBrowserSpellChecker 等已并入那边唯一清单。
// ★ Windows 显示缩放无关（恒 100%）：强制 device scale factor = 1 —— 无视系统「显示缩放」百分比，
//   1 DIP = 1 物理像素 → 逻辑空间 = 物理分辨率（小逻辑屏下三面板可开 + 同屏行数最大化）。
//   必须在 app.whenReady() 前；仅 win32（mac Retina 缩放语义不同，不适用）。
if (process.platform === 'win32') {
    app.commandLine.appendSwitch('force-device-scale-factor', '1');
}
// ★ CDP devtools capture: 克隆 DevTools 另存为 100% 输出（Log.entryAdded）
//   多实例/快速重启并存时 8315 易被占（含死进程幽灵套接字——句柄继承致监听残留）——
//   后启动实例调试口静默失效（bind 失败不报错）。
//   IDE（含打包）从 8315 起探首个空闲口；宿主从 8316 起（8315 恒保留 IDE）。
//   实际端口 = global.__qqqCdpPort（单点——_setupCdpConsoleCapture 消费，禁再硬编码）。
// ★ 监听口快照（跨平台，2026-10-02 F53 mac 移植）：Windows = netstat -ano（":PORT" 格式）；
//   mac/linux = lsof（BSD netstat 的端口格式为 ".PORT"，与原正则不通用——恒探测失败 → 宿主/多实例右移失效）；
//   探测失败一律返回空串（视作全空闲 → 保持默认 8315，与旧行为一致）。
const _listenSnapshot = (): string => {
    try {
        const cp = require('child_process');
        if (process.platform === 'win32') {
            return cp.execSync('netstat -ano', { encoding: 'utf8', timeout: 3000, windowsHide: true });
        }
        try {
            return cp.execSync('lsof -nP -iTCP -sTCP:LISTEN', { encoding: 'utf8', timeout: 4000 });
        } catch (e: any) { return (e && e.stdout) ? String(e.stdout) : ''; }   // lsof 无监听 = exit 1 零输出
    } catch { return ''; }
};
// ★ 调试端口（CDP）：打包版默认关闭 —— 127.0.0.1 上的 CDP 对本机任意进程开放，连上就能驱动
//   渲染层执行全量 bridge 命令（见 SECURITY.md「Debug port」）。
//   · 未打包（开发态）：自动开 —— IDE 8315 段 / 播放器宿主 8316 段，各探首个空闲口。
//   · 打包版：默认不开；只有显式 QQQIDE_CDP=1 才开（IDE 域），端口交系统分配（0）、只监听回环，
//     实际端口由 Chromium 写进 userData/DevToolsActivePort，whenReady 读回并落 Data/alphal/cdp-port。
//   · 受控浏览器域（--qqqide-browser）的调试口是设计内的（webtools 的 qdbrowser 连它）——不受此限。
//   实际端口 = global.__qqqCdpPort（单点——_setupCdpConsoleCapture 消费）；空串 = 无调试口，禁回落 8315。
const _cdpOptIn = /^(1|true|yes|on)$/i.test(String(process.env.QQQIDE_CDP || '').trim());
let _cdpPort = '';
if (_browserHostMode) {
    // ★ 受控浏览器域：独立调试口段（8335 起探首个空闲）——IDE 的 8315 段、宿主的 8316 段互不争
    _cdpPort = '8335';
    const _ns = _listenSnapshot();
    for (let _p = 8335; _p <= 8345; _p++) {
        if (!new RegExp(':' + _p + '(\\s|$)').test(_ns)) { _cdpPort = String(_p); break; }
    }
    browserHostPreReady();
} else if (!app.isPackaged) {
    // 开发态：IDE 8315 段 / 播放器宿主 8316 段（8315 恒保留给 IDE）——各探首个空闲口
    const _ns = _listenSnapshot();
    for (let _p = _playHostMode ? 8316 : 8315; _p <= 8324; _p++) {
        if (!new RegExp(':' + _p + '(\\s|$)').test(_ns)) { _cdpPort = String(_p); break; }
    }
} else if (_cdpOptIn && !_playHostMode) {
    // 打包 IDE + 显式开关：端口由系统分配（0），只监听回环
    _cdpPort = '0';
    app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}
(global as any).__qqqCdpPort = _cdpPort;
if (_cdpPort) { app.commandLine.appendSwitch('remote-debugging-port', _cdpPort); }

// 系统分配的调试口（QQQIDE_CDP=1）：Chromium 把实际端口写在 userData/DevToolsActivePort 第一行
async function _resolveAssignedCdpPort(userDataDir: string): Promise<string> {
    const f = path.join(userDataDir, 'DevToolsActivePort');
    for (let i = 0; i < 60; i++) {
        try {
            const n = parseInt(fs.readFileSync(f, 'utf8').split(/\r?\n/)[0].trim(), 10);
            if (n > 0 && n < 65536) return String(n);
        } catch { /* 尚未写出 → 等下一轮 */ }
        await new Promise((r) => setTimeout(r, 100));
    }
    return '';
}

// ── 自定义协议 qqqide:// — 浏览器登录成功后 push token 回 IDE（2026-06-29） ──
// dev 模式必须传 app path（否则 Electron 启动默认 app→把 URL 当模块路径→炸）
// prod 打包后 qqqide.exe 自带 app path，不需要
// ★ 播放器宿主域跳过（2026-10-02 v17 补）：协议关联 = IDE/登录域职责——宿主无 authBrain（open-url/second-instance
//   在宿主域零登录处理）；且 dev 宿主会把 qqqide:// 关联重写为 dev electron.exe → 跨包污染绿色包用户的登录回调。
if (_playHostMode || _browserHostMode) {
    console.log('[protocol] host domain: skip setAsDefaultProtocolClient (login-domain only)');
} else if (app.isPackaged) {
    const ok = app.setAsDefaultProtocolClient('qqqide');
    console.log('[protocol] setAsDefaultProtocolClient (packaged) → ' + (ok ? 'OK' : 'FAILED'));
} else if (process.argv.includes('--smoke')) {
    // ★ 冒烟测试: 零注册表写入（CI 完整性；常规 dev 分支不变）
    console.log('[protocol] smoke: skip setAsDefaultProtocolClient');
} else if (!process.argv.includes('--register-protocol')) {
    // ★ 协议关联 = Windows 全局独占资源（HKCU\Software\Classes\qqqide 只有一份），
    //   而身份是每实例独立的。dev 写入 = 把绿色包的登录回调劫到 electron.exe
    //   （浏览器按钮变成「打开 Electron」+ 从源码新开一个窗，且会抢同一把项目锁）。
    //   dev 默认绝不写注册表；确需在开发版上测协议（分享继问 / 文件打开）时显式加 --register-protocol。
    console.log('[protocol] dev: skip setAsDefaultProtocolClient (pass --register-protocol to opt in)');
} else {
    const ok = app.setAsDefaultProtocolClient('qqqide', process.execPath, [app.getAppPath()]);
    console.log('[protocol] setAsDefaultProtocolClient (dev opt-in, execPath=' + process.execPath + ') → ' + (ok ? 'OK' : 'FAILED'));
}
const gotTheLock = app.requestSingleInstanceLock();
let _shouldQuitEarly = false;
if (!gotTheLock) {
    _shouldQuitEarly = true;
    // ★ macOS 真机实锤：锁败者实例的 ready 永不触发（Win/Linux 会触发）——whenReady 里的
    //   退出路径在 mac 上全是死代码 → 僵尸进程常驻（占 ~200MB + 吃掉一个 CDP 端口，实测复现）。
    //   argv 转交已在 requestSingleInstanceLock 内同步完成（持锁实例已收妥）→ 就地退出是安全的。
    //   更新自检助手（--update-probe）同样到不了 whenReady → 就地落「ok busy」结果（与旧语义一致）。
    //   运行期其余路径不变（Windows/Linux 继续走 whenReady 退出；--smoke 保留原语义）。
    if (process.platform === 'darwin' && !process.argv.includes('--smoke')) {
        try {
            const _pi = process.argv.indexOf('--update-probe');
            if (_pi > 0) {
                const _out = process.argv[_pi + 1] || '';
                if (_out) { fs.writeFileSync(_out, 'ok busy ' + APP_VERSION, 'utf8'); }
            }
        } catch { /* ignore */ }
        try { app.exit(0); } catch { try { process.exit(0); } catch { /* ignore */ } }
    }
}

// ── 证书闸门：只按主机名精确匹配（判据写在 SECURITY.md「TLS trust」） ──
//   放行两类，此外一律 callback(false)：
//     ① 自有域名 gh555.com / qqqide.com 及其点边界子域 —— 自建 Nginx / 开发代理用自签证书；
//     ② 线路判定机已自证并钉死指纹的窄例外（经 net-link，条件全由判定机给出）。
//   旧写法按「证书 issuer 子串 / URL 子串」放行 —— 已移除，不再回潮：
//   子串匹配会把自签 issuer DN 当信任根，也会把它们从未拥有过的域名（notgh555.com 之类）放进来。
function _isOwnHost(url: string): boolean {
    try {
        const h = new URL(url).hostname.toLowerCase();
        return h === 'gh555.com' || h.endsWith('.gh555.com') || h === 'qqqide.com' || h.endsWith('.qqqide.com');
    } catch { return false; }
}
app.on('certificate-error', (event, _webContents, _url, _error, certificate, callback) => {
    if (_isOwnHost(_url)) {
        event.preventDefault();
        callback(true);
    } else if (allowPinnedIpUrl(_url, certificate)) {
        // ★ 网络基址（net-link）：线路判定机已自证的主机 → 放行。
        //   放行条件全部由判定机给出，本处只做转交；判定机缺席时它恒返回 false，
        //   本分支永不进入 → 其余一切照旧拒绝（不是对主机会一律放行）。
        event.preventDefault();
        callback(true);
    } else {
        callback(false);
    }
});

// ── 自定义协议 qqqide:// — 外部浏览器登录回调（2026-07-31 T6 主通道） ──
app.on('second-instance', (_event, argv) => {
    // ★ 受控浏览器域：第二实例 = 又一次「打开受控浏览器」请求（复用同域实例；可携带 --url/--report）
    if (_browserHostMode) {
        try { browserHostSecondInstance((argv || []) as string[]); } catch { /* ignore */ }
        return;
    }
    // ★ 播放器宿主域：第二实例 = 又一次「用 qd 播放」请求（双击/关联多选）→ 收文件开新窗；
    //   其余第二实例语义（登录回调/拾回焦点）只在 IDE 域处理。
    if (_playHostMode) {
        try {
            const files = parsePlayFiles((argv || []) as string[]);
            console.log('[player-host] second-instance, argv=' + (argv || []).length + ' files=' + files.length);
            if (files.length) { ingestExternalFiles(files); }
        } catch (e: any) {
            console.log('[player-host] second-instance handler error: ' + ((e && e.message) || e));
        }
        return;
    }
    console.log('[protocol] second-instance fired, argv count=' + argv.length);
    const url = argv.find((a: string) => a.startsWith('qqqide://'));
    console.log('[protocol] second-instance url=' + _redactAuthUrl(url || 'NONE'));
    if (url) handleLegacyAuthProtocolUrl(url);
    // ★ 外部打开（--qqqide-open）：双击文本/代码文件（文件关联）→ 按扩展分流投递
    //   投递目标在现场捕获（用户当时正在操作滴主窗）——此处禁再抢焦点到 mainWindow：
    //   抢了就等于把「开后门回第一个窗」写进时序（多窗下投错窗的根因）。
    const _openFiles = parseMarkerFiles((argv || []) as string[], '--qqqide-open');
    if (_openFiles.length) {
        try { routeExternalOpen(_openFiles); } catch (e: any) { console.warn('[fa-open] second-instance err: ' + ((e && e.message) || e)); }
    } else {
        // ★ 唤回（可能全部在托盘）：优先最近窗；主窗已关则走「任一存活主窗」
        try {
            if (mainWindow && !mainWindow.isDestroyed()) {
                // ★ 已收进托盘的窗一律走 revealWindow：只 restore 不撤 skipTaskbar 会得到
                //   「窗口回来了、任务栏没按钮、托盘还挂着」的分裂状态
                if (isWindowHiddenInTray(mainWindow)) { revealWindow(mainWindow); }
                else if (!mainWindow.isVisible()) { revealMostRecentWindow(); }
                else { if (mainWindow.isMinimized()) { mainWindow.restore(); } mainWindow.focus(); }
            } else { revealMostRecentWindow(); }
        } catch { /* ignore */ }
    }
});

app.on('open-url', (event, url) => {
    event.preventDefault();
    if (_playHostMode || _browserHostMode) { return; }   // 宿主域无登录/无 authBrain——qqqide:// 回调只归 IDE 域
    console.log('[protocol] open-url fired, url=' + url);
    handleLegacyAuthProtocolUrl(url);
});

// ── mac：Finder 双击媒体（系统默认播放器）→ 播放器域 ──────────────────────────
//   open-file 必须在 ready 前注册（launch 文档事件可先于 ready 到达）。
//   语义三分（2026-10-03）：
//     ① 宿主域 = 直开（external 批聚合——多选双击收敛一窗列表）
//     ② IDE 已启动完成 = 转发请求队列（宿主不活自动拉起；同 external 聚合语义）
//     ③ IDE 冷启且本进程即由文档打开触发（首个事件落在启动早期 1.5s 内）→ 交棒
//        宿主成功后本进程退场（对齐 Windows「双击媒体只开播放器」；失败/迟到
//        一律回退常规转发——文件绝不吞丢）。
let _macDocFiles: string[] = [];
let _macDocTimer: any = null;
let _macDocHandoff = false;
let _macBootDone = false;
let _macDocEarly = false;
const _macModT0 = Date.now();
// 诊断日志（GUI 启动的 stdout 入黑洞——open-file 链唯一现场；≤64KB 轮转）
function _macDocLog(msg: string): void {
    try {
        const dir = path.join(portable.userData, 'Logs');
        fs.mkdirSync(dir, { recursive: true });
        const f = path.join(dir, 'open-file.log');
        try { if (fs.statSync(f).size > 65536) { fs.writeFileSync(f, ''); } } catch { /* 无文件 */ }
        fs.appendFileSync(f, new Date().toISOString() + ' ' + msg + '\n');
    } catch { /* ignore */ }
}
function _macDocForward(files: string[]): void {
    try { queuePlayerRequest('open', { list: filesToItems(files), index: 0, play: true, external: true }, 0); }
    catch (e: any) { console.warn('[open-file] forward err: ' + ((e && e.message) || e)); }
}
function _macDocRoute(): void {
    _macDocTimer = null;
    if (!_macDocFiles.length) { return; }
    const files = _macDocFiles;
    _macDocFiles = [];
    try {
        // ★ 编辑器域补全（2026-10-07 文件关联）：先按扩展分流——文本/代码 → 编辑器域
        //   （IDE 窗投递 / 宿主域拉 IDE），媒体 → 播放器域（既有链）。
        const split = classifyExternalFiles(files);
        const text = split.text, media = split.media;
        if (_playHostMode) {                                          // ① 宿主域
            _macDocLog('route host files=' + files.length + ' media=' + media.length + ' text=' + text.length);
            if (media.length) { ingestExternalFiles(media); }
            if (text.length) { spawnIdeOpen(text); }
            return;
        }
        if (!_macBootDone && _macDocEarly && !_macDocHandoff && media.length > 0 && text.length === 0) {   // ③ 冷启纯媒体文档打开：交棒 + 退场
            _macDocHandoff = true;
            _macDocLog('route cold-handoff files=' + media.length + ' bootDone=' + _macBootDone + ' early=' + _macDocEarly);
            queuePlayerRequest('open', { list: filesToItems(media), index: 0, play: true, external: true }, 8000).then((r: any) => {
                _macDocLog('handoff result ok=' + (r && r.ok));
                if (r && r.ok) { app.exit(0); }
                else { _macDocForward(media); }
            }).catch((e: any) => {
                _macDocLog('handoff err ' + ((e && e.message) || e));
                _macDocForward(media);
            });
            return;
        }
        _macDocLog('route forward files=' + files.length + ' media=' + media.length + ' text=' + text.length + ' bootDone=' + _macBootDone + ' early=' + _macDocEarly);
        if (media.length) { _macDocForward(media); }                  // ② 热态（或混批）：媒体 → 播放器域
        if (text.length) { routeExternalOpen(text); }                 //    文本/代码 → 编辑器窗
    } catch (e: any) { console.warn('[open-file] route err: ' + ((e && e.message) || e)); }
}
if (process.platform === 'darwin') {
    app.on('open-file', (event, p) => {
        try { event.preventDefault(); } catch { /* ignore */ }
        if (!p || typeof p !== 'string') { return; }
        if (_browserHostMode) { return; }   // 受控浏览器域不参与文件打开链
        const early = _macDocFiles.length === 0 && (Date.now() - _macModT0) < 1500;
        if (early) { _macDocEarly = true; }
        _macDocLog('recv +' + (Date.now() - _macModT0) + 'ms ' + p);
        _macDocFiles.push(p);
        if (_macDocTimer) { clearTimeout(_macDocTimer); }
        _macDocTimer = setTimeout(_macDocRoute, 250);
    });
}

// ★ 日志脱敏：深链里的 token 只保留前 8 字符（与下方 parsed 日志的 slice 纪律一致）
function _redactAuthUrl(u: string): string {
    try {
        return String(u || '').replace(/([?&]token=)([^&\s]+)/g, (_m, p, t) => p + String(t).slice(0, 8) + '...');
    } catch { return ''; }
}

function handleLegacyAuthProtocolUrl(url: string): void {
    console.log('[protocol] handleLegacyAuthProtocolUrl: ' + _redactAuthUrl(url));
    // ★ 登录回调 / 一键继问可能落在隐藏窗口：先亮窗（否则结果看不见）
    try { if (!hasVisibleMainWindow()) { revealMostRecentWindow(); } } catch { /* ignore */ }
    try {
        const parsed = new URL(url);
        if (parsed.hostname === 'auth') {
            const token = parsed.searchParams.get('token') || '';
            const phone = parsed.searchParams.get('phone') || '';
            const countryISO2 = parsed.searchParams.get('country_iso2') || '';
            const purchased = parsed.searchParams.get('purchased') === '1';
            const session = parsed.searchParams.get('session') || '';
            console.log('[protocol] auth callback: token=' + (token ? token.slice(0, 8) + '...' : 'MISSING') + ' session=' + (session ? session.slice(0, 8) : 'MISSING'));
            // ★ 身份链 B+：协议不再是登录主通道——只当本次发起的冗余传输，
            //   且与轮询同一条管线（提为待确认，绝不直接落盘）；session 对不上就丢弃。
            const accepted = authBrain.offerFromProtocol(token, phone, countryISO2, purchased, session);
            console.log('[protocol] auth callback ' + (accepted ? 'offered for confirmation' : 'IGNORED'));
        } else if (parsed.hostname === 'share') {
            // 分享一键继问：qqqide://share/{id} → 所有窗口广播 share-open（AI 三面板各自认领，只一个落地）
            const shareId = ((parsed.pathname || '').replace(/^\/+/, '') || parsed.searchParams.get('id') || '').toLowerCase();
            console.log('[protocol] share deep link, id=' + (shareId || 'MISSING'));
            if (/^[a-z0-9]{12}$/.test(shareId)) {
                try { if (!hasVisibleMainWindow()) { revealMostRecentWindow(); } } catch { /* ignore */ }
                for (const w of BrowserWindow.getAllWindows()) {
                    if (w.isDestroyed() || w.webContents.isDestroyed()) { continue; }
                    try { w.webContents.send('qqqide:sync:message', 'share-open', { id: shareId }); } catch { /* ignore */ }
                }
                try {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        if (isWindowHiddenInTray(mainWindow)) { revealWindow(mainWindow); }
                        else {
                            if (mainWindow.isMinimized()) { mainWindow.restore(); }
                            mainWindow.show();
                            mainWindow.focus();
                        }
                    }
                } catch { /* ignore */ }
            }
        } else {
            console.log('[protocol] hostname is not "auth": ' + parsed.hostname);
        }
    } catch (e) {
        console.warn('[protocol] bad auth url:', e);
    }
}

function checkStartupAuthUrl(): void {
    const url = process.argv.find((a: string) => a.startsWith('qqqide://'));
    console.log('[protocol] checkStartupAuthUrl: ' + _redactAuthUrl(url || 'none'));
    if (url) handleLegacyAuthProtocolUrl(url);
}

// ── 启动配置 + 标志 ──
const bootConfig: BootConfig = loadBootConfig(portable.root);
const { isOffline: isOfflineFlag, isDev: isDevFlag } = extractFlags();
// ★ 冒烟测试机（--smoke，详 shell/smoke.ts）: 数据目录隔离 + 业务子系统门控 + 起→探→退
const isSmokeFlag = isSmokeMode();

// ── 单例服务 ──

const audioEngine = new AudioEngine(portable.root);
// ★ 退出兜底: 最后一个窗口不一定是第一个窗口(mainWindow closed 路径可能永不触发)
//   before-quit 统一兜底停音频引擎 — 幂等(已停则 no-op), 覆盖全部退出路径
//   + mac 更新「退出即换」(v1): 就绪暂存存在时静默换装（助手等本进程退出后作业）
app.on('before-quit', () => { try { audioEngine.stop(); } catch { /* ignore */ } if (!_browserHostMode) { try { maybeAutoApplyOnQuit(); } catch { /* ignore */ } } try { playerVigFlush(); } catch { /* ignore */ } });
const monacoHost = new MonacoHost();
const qzSpawn = new QzSpawn(portable.root);
const cacheStore = new CacheStore(portable.cache);
const hashService = new HashService(cacheStore);
const mediaService = new MediaService(portable.root, qzSpawn, cacheStore, hashService);
const exportService = new ExportService(portable.root, mediaService);
const stateStore = new StateStore(portable.userData);
const stateCloud = new StateCloud(stateStore);
const _qgfInstances = new Map<string, Qgf>();
const _projectStateStores = new Map<string, StateStore>();
const downloadService = new DownloadService(portable.cache);


// ★ 2026-08-20 内存治理：索引根不再默认程序目录 — 由 search_smart IPC 按发起窗口的
//   主文件夹 setRoot（project-lock），启动零索引零内存，用完即焚。
const indexService = new IndexService(null);

// ── 认证中心大脑（2026-07-31 T3）──
const authBrain = initAuthBrain(portable.userData, portable.root, APP_VERSION, isDevFlag);

// ── 主窗口引用 ──
let mainWindow: BrowserWindow | null = null;
// ★ 身份链 B+：待确认账号的任务栏闪烁定时器（自动停，禁无限闪）
let _pendingFlashTimer: ReturnType<typeof setTimeout> | null = null;

// ── 启动模式跟踪 ──
let lastBootMode: BootMode = 'fallback';
function setLastBootMode(m: BootMode) { lastBootMode = m; }
function getLastBootMode(): BootMode { return lastBootMode; }

// ── 注册协议 (必须在 app.ready 前) ──
protocol.registerSchemesAsPrivileged([
    { scheme: 'qqqide-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: 'qqqide-webapp', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: 'qqqide', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    // 投放面（独立广告窗）只读协议：ad.{html,js,css} + 验过的媒体（见 shell/ad-host.ts）
    { scheme: AD_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    // 投放面文档：qqqide-doc://doc/<sha>（主窗 iframe，无脚本）· run/<sha>（独立沙箱窗）
    { scheme: DOC_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } },
]);

// ── Shell state 注册 ──
function registerShellState(): void {
    try {
        stateStore.register('qqqide', {
            v: 1, form: 'doc', cloud: true,
            merger: (local: any, remote: any, ctx) => {
                if (!local) { return remote; }
                if (!remote) { return local; }
                if (typeof local === 'object' && typeof remote === 'object' && !Array.isArray(local) && !Array.isArray(remote)) {
                    return { ...local, ...remote };
                }
                if (Array.isArray(local) && Array.isArray(remote)) {
                    const s = new Set([...local, ...remote]);
                    return Array.from(s);
                }
                return remote;
            },
        });
        stateStore.register('qqqide.timeline', {
            v: 1, form: 'doc', cloud: false,
        });
    } catch (e) {
        console.warn('[state] registerShellState failed:', e);
    }
}

// Forward state changes to renderer
stateStore.on('changed', (msg: any) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        try { mainWindow.webContents.send('qqqide:state:changed', msg); } catch { /* ignore */ }
    }
});

// ── 注册所有 IPC ──
function registerAllIpc(): void {
    // ★ 网络基址机（经 net-link，可选部件）：同步读缓存 + 注册 qqqide:net:origin:get；
    //   首个判定在 UI 就绪后延迟开跑（见 onUiReady），启动关键路径零网络等待。
    try { initNetOrigin({ dataDir: getDataDir() }); } catch (e) { console.warn('[net-link] init fail:', e); }
    registerFsIpc(cacheStore);
    registerAiToolsIpc();
    registerSearchIpc();
    registerEditIpc();
    registerBootIpc(
        portable.root, portable.userData, portable.cache, portable.logs,
        APP_VERSION, bootConfig,
        () => lastBootMode,
        () => mainWindow
    );
    registerMiscIpc(
        portable.root, portable.cache, APP_VERSION, isDevFlag,
        downloadService, stateStore,
        () => mainWindow, bootConfig,
        hashService, cacheStore
    );
    registerTimelineIpc(portable.root, bootConfig);
    registerGitDiffIpc(portable.root, bootConfig);
    registerSmartSearchIpc(indexService);
    registerStateHandlersIpc(stateStore, stateCloud, _projectStateStores, _qgfInstances, () => mainWindow);
    // ★ 到期日程（2026-12-10）：把「等 N 分钟再做」从进程里搬出去 —— 唯一存储 = StateStore
    //   （ns 'qqqide' / key 'schedule'），到期只广播提醒、永不 spawn（详 shell/schedule.ts 铁律）。
    registerScheduleIpc(stateStore);
    startScheduleMachine(stateStore);
    registerUserDataIpc();   // 云同步上传/下载（老 qqq AQ 模式：Pull-Merge-Push 零丢失）
    registerMacUpdateIpc();
    registerUpdateHealthIpc(portable.root);   // 升级健康快照（设置面板「升级健康位」数据源）
    registerAudioIpc(audioEngine, portable.root);
    registerTtsIpc(new TtsService(portable.root, portable.cache, qzSpawn));
    registerWqPlayingIpc();
    registerVigIpc();
    registerPlayerVigIpc(false);   // 播放器履历埋点（IDE 域 → vig.json 'player'；宿主域在启动分支注册）
    registerQzSpawnIpc(qzSpawn);
    registerRoamIpc();
    registerAiStateIpc();
    registerWsStateIpc();
    registerSearchStateIpc();
    registerKopeIpc();
    try { kopeWarmup(); } catch { /* ignore */ }   // VIG：提前预热 kope 库（card.count 首 ping 即可带上）
    registerKmdIpc(portable.root);
    registerQmdIpc(portable.root);
    registerGaeaProcessIpc();
    registerMediaIpc(mediaService);
    // ★ 存储体检（只读；设置 → 高级 那张卡片的唯一数据源）——复用 mediaService 的预算口径
    registerStorageIpc({
        cacheRoot: portable.cache,
        cacheStats: () => mediaService.cacheStats(),
        lastMaintenanceAt: () => mediaService.lastMaintenanceAt(),
    });
    registerPasteFetchIpc(portable.root);   // 网页粘贴媒体下载（老 q3 dow.js：安全档位 11 开关 + yt-dlp）
    registerPlayerIpc(portable.root, bootConfig.url, APP_VERSION);   // 独立悬浮播放器窗（2026-09-26 q319 v4）
    registerExportIpc(exportService);
    registerAuthBrainIpc(getAuthBrain());
    // ★ 身份链 B+：待确认账号/待确认收紧 → 把窗口亮到人眼前（浏览器把人留在登录页，客户端必须自己回来）
    //   浏览器那边不再跳 qqqide:// 深链（协议关联是全局独占资源，构上就不能承载每实例身份），
    //   所以「回到客户端」这件事必须由壳层自己完成：还原最小化 → 聚焦 → 任务栏闪烁兑底（20s 自动停）。
    setPendingUiHook((pending: boolean) => {
        try {
            if (!mainWindow || mainWindow.isDestroyed()) { return; }
            if (_pendingFlashTimer) { clearTimeout(_pendingFlashTimer); _pendingFlashTimer = null; }
            if (pending) {
                if (isWindowHiddenInTray(mainWindow)) { revealWindow(mainWindow); }
                else {
                    if (mainWindow.isMinimized()) { mainWindow.restore(); }
                    // 亮相只走 boot 通道：窗口未可见时这里不越权 show()
                    if (!mainWindow.isVisible()) { return; }
                    try { mainWindow.focus(); } catch { /* ignore */ }
                }
                try { mainWindow.flashFrame(true); } catch { /* ignore */ }
                _pendingFlashTimer = setTimeout(() => {
                    _pendingFlashTimer = null;
                    try { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.flashFrame(false); } } catch { /* ignore */ }
                }, 20_000);
            } else {
                try { mainWindow.flashFrame(false); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
    });
    registerDesktopShortcutIpc(portable.root);   // 桌面快捷方式：所有权对账（开关真值 = OS 账本）
    registerFileAssocIpc(portable.root);   // 文件关联（播放器域 apply/settings——设置行 partial 兜底按钮复用同链）
    registerEditorFileAssocIpc();          // 文件关联（编辑器域〔设为默认〕，2026-10-07）
    registerSysPyIpc(portable.root);
    registerSquadIpc();
    registerSecureIpc();
    registerProjectLockIpc();
    registerUiZoomIpc();
    registerTmpMachineIpc(stateStore);   // _qqq/tmp 轮转机器（手动 sweep + 状态快照）
    registerTaskOpsIpc(portable.root, portable.userData);   // 一键任务（空白面板默认任务卡的动作端）
    registerAdIpc(portable.root, portable.cache);   // 投放面（独立广告窗：验签 → 校验 → 下载缓存 → 独立窗）
    registerSdIpc(portable.root, portable.cache);   // SD 系统（独立沙箱窗：多窗 + 通用能力桥 + 会话回执）
}

// ── wq 偿还 IPC — Savor 播放状态 → ping playing=true（2026-09-19） ──
function registerWqPlayingIpc(): void {
    ipcMain.handle('qqqide:wq:playing', (_e, on: boolean) => {
        try {
            setCurrentlyPlaying(!!on);
            if (on) { triggerPlayingPing(); }
            return { ok: true };
        } catch {
            return { ok: false };
        }
    });
}



// ── Gaea Process IPC — 通用 gaea process-type goods 进程管理 ──
/** 出厂默认自动启动映射（首次安装时生效，用户勾选后持久化覆盖） */
const _PROCESS_GOODS_AUTOSTART_DEFAULTS: Record<string, boolean> = {
    'kope-a': false,       // 出厂关闭（2026-08-12: 与 window-there 对齐，全部默认关闭）
    'window-there': false, // 出厂关闭
};

function registerGaeaProcessIpc(): void {
    // ★ 初始化跨窗口状态检测基础
    setGaeaUserDataPath(portable.userData);
    registerGoodsMeta('kope-a', false);
    registerGoodsMeta('window-there', false);
    // ★ OS 级状态文件监听：跨 IDE 实例启停 → 外观秒同步（2026-08-06）
    startOsStateWatch('kope-a');
    startOsStateWatch('window-there');

    ipcMain.handle('qqqide:gaea-process:start', async (_e, goodsId: string, scriptPath: string, runtime?: string, lifecycle?: string, allowMultiple?: boolean) => {
        return startGaeaProcess(portable.root, goodsId, scriptPath, runtime || 'python', (lifecycle as GaeaLifecycle) || 'attached', allowMultiple !== false);
    });

    ipcMain.handle('qqqide:gaea-process:stop', async (_e, goodsId: string) => {
        return stopGaeaProcess(goodsId);
    });

    ipcMain.handle('qqqide:gaea-process:status', async (_e, goodsId: string) => {
        return { running: isGaeaProcessRunning(goodsId), pid: getGaeaProcessPid(goodsId) };
    });

    ipcMain.handle('qqqide:gaea-process:get-auto-start', async (_e, goodsId: string) => {
        try {
            // ★ OS 级状态为唯一真理（跨绿色包/跨窗口同步），本地 DB 仅作降级
            const osVal = getOsGaeaAutoStart(goodsId);
            if (osVal !== null) return osVal;
            const val = await stateStore.get('qqqide', goodsId + '.autoStart');
            if (val !== undefined && val !== null) return !!val;
            // 都未设置 → 出厂默认值
            const def = _PROCESS_GOODS_AUTOSTART_DEFAULTS[goodsId];
            return def ?? false;
        } catch (e) { return false; }
    });

    ipcMain.handle('qqqide:gaea-process:set-auto-start', async (_e, goodsId: string, v: boolean, meta?: { scriptPath?: string; runtime?: string; lifecycle?: string; allowMultiple?: boolean }) => {
        try {
            // ★ 最终意图写入顺序（F118）: OS 级状态文件（同步 fs，永不失败）先写，
            //   本地 DB 仅降级兜底（DB 失败绝不阻断意图落盘）
            syncOsGaeaAutoStart(goodsId, v);
            try { await stateStore.setNow('qqqide', goodsId + '.autoStart', v); } catch (e) { /* 降级可用 */ }
            if (v && meta && meta.scriptPath) {
                // ★ check ON + not running → start immediately + watchdog
                const runtime = meta.runtime || 'python';
                const lifecycle = (meta.lifecycle as GaeaLifecycle) || 'attached';
                const allowMultiple = meta.allowMultiple !== false;
                const result = startGaeaProcess(portable.root, goodsId, meta.scriptPath, runtime, lifecycle, allowMultiple);
                if (result.ok) {
                    console.log('[' + goodsId + '] auto-start (via checkbox) pid=' + result.pid + (result.alreadyRunning ? ' (already running)' : ''));
                }
                if (!allowMultiple) {
                    startGaeaWatchdog(portable.root, goodsId, meta.scriptPath, runtime, lifecycle);
                }
            } else if (!v) {
                // ★ check OFF → stop watchdog (leave process running, user controls manually)
                stopGaeaWatchdog(goodsId);
            }
            return true;
        } catch (e) { return false; }
    });

    // ★ Goods 设置（OS 级持久化，跨绿色包）
    ipcMain.handle('qqqide:gaea-process:get-settings', async (_e, goodsId: string) => {
        return getAllGoodsSettings(goodsId);
    });

    ipcMain.handle('qqqide:gaea-process:set-setting', async (_e, goodsId: string, key: string, value: any) => {
        setGoodsSetting(goodsId, key, value);
        return true;
    });
}

// ── App 就绪 ── 就绪 ──
app.whenReady().then(async () => {
    // ★ mac 更新健康探针（v1 退出即换专用）: --update-probe <outFile>
    //   助手在 quiet 换装后直接调用本二进制 → 验证「新包能启动」→ 写结果后立即退出。
    //   不进入正常启动（零窗口零服务）；自检失败或崩溃 = 无结果文件 → 助手自动回滚。
    if (process.platform === 'darwin' && process.argv.includes('--update-probe')) {
        let probeOk = true, probeNote = 'ok';
        const outIdx = process.argv.indexOf('--update-probe') + 1;
        const probeOut = (outIdx > 0 && outIdx < process.argv.length) ? process.argv[outIdx] : '';
        if (!gotTheLock) { probeNote = 'busy'; }   // 另一实例在跑（旧实例退出中/用户刚重开）——不判失败
        try { require('sql.js'); } catch (e: any) { probeOk = false; probeNote = 'dep:' + ((e && e.message) || String(e)); }
        try { (app as any).dock?.hide?.(); } catch { /* ignore */ }
        try {
            if (probeOut) fs.writeFileSync(probeOut, (probeOk ? 'ok ' : 'fail ') + probeNote + ' ' + APP_VERSION, 'utf8');
        } catch { /* ignore */ }
        app.exit(probeOk ? 0 : 1);
        return;
    }

    // ═══ 播放器宿主域（--qqqide-play；2026-10-02 v17 单宿主域）════════════════════════
    //   极简启动链：便携域 → 安全加固 → 资产协议 → 播放器/编队/媒体/文件系统 IPC →
    //   py-broker（编队热键独立——无 IDE 也能召回）→ 播放器运行时（恢复/argv/队列/零窗自退）。
    //   跳过面（刻意）：强制更新弹窗 / 组件自检 / gaea goods / wq-ping / 遥测 / 自动更新器
    //   （更新是 IDE/启动器职责）。第二实例（锁败者）：argv 已被持锁宿主 second-instance 接管 → 静默退。
    if (_playHostMode) {
        if (!gotTheLock) { app.quit(); return; }
        // ★ 退出语义（2026-10-02 v18 秒开修复 + v19 常温）：最后窗关闭 → 温水滞留（期内新窗即取消；到期 IDE 心跳存活即续期；空启立即退）
        //   ——滞留/退出唯一裁决 = ipc-player.noteHostAllWindowsClosed（末窗 closed 与 window-all-closed 双挂点，
        //   初启空窗 900ms 兜底自退）；双平台一致（mac 默认不退会致宿主零窗常驻）；
        //   py-broker 收尾与心跳清理在 ipc-player 的 before-quit 里。
        app.on('window-all-closed', () => {
            try { noteHostAllWindowsClosed(); } catch { /* ignore */ }
        });
        // ★ mac 激活语义（2026-10-03）：宿主在跑时「open app / 点 Dock」只会 activate（mac 单实例
        //   特性）——若无 IDE 实例在跑 → 拉起 IDE（对齐「图标=IDE」；否则「双击媒体→播放器」状态
        //   下用户回不去 IDE）。IDE 在跑时本处 no-op（activate 归 IDE 域自己处理）。
        if (process.platform === 'darwin') {
            app.on('activate', () => { try { ensureIdeInstance(); } catch { /* ignore */ } });
        }
        // ★ 冷启打点（2026-10-02）：分段落盘玩家日志（player-host.log）——测速与回归审计现场
        const _phT0 = Date.now();
        const _phMark = (m: string): void => { try { console.log('[player-host] boot +' + (Date.now() - _phT0) + 'ms ' + m); } catch { /* ignore */ } };
        try {
            injectHostRuntimePath(portable.root);
            hardenSession();
            hardenWebContents(bootConfig);
            initAssetProtocol(portable.root, portable.cache, portable.userData);
            if (!isDevFlag) { try { await ensureLocalWebapp(portable.root); } catch { /* 失败不阻塞 */ } }
            registerFsIpc(cacheStore);
            registerMediaIpc(mediaService);
            registerHostShellIpc();
            registerFileAssocIpc(portable.root);
            registerSquadIpc();
            registerPlayerVigIpc(true);   // 播放器履历埋点（宿主域 → Data/alphal/player-vig.host.json，唯一写者）
            _phMark('ipc ready');
            registerPlayerIpc(portable.root, bootConfig.url, APP_VERSION);   // 宿主域内部启动运行时（窗口先行）
            _phMark('runtime started');
            // ★ 冷启重排（2026-10-02）：py-broker（Python 冷启 + 磁盘）后置到窗口创建之后——
            //   首帧不再与 Python 冷启动争主线程/磁盘；热键就绪延后 ~1s 对首发体验无感。
            setImmediate(() => {
                if (!isSmokeFlag) { startPyBroker(portable.root); }
                setPyBrokerEventHandler((ev: any) => {
                if (!ev || ev.event !== 'summon' || !ev.ok) { return; }
                // ★ mac 兜底：NSRunningApplication 激活无法还原最小化窗口 → 本实例直接 restore/focus
                //   （Windows 不走此路径——py-broker SetForegroundWindow 已覆盖；宿主不发召回音效/不上报履历）
                if (process.platform === 'darwin') { try { focusWindowBySlot(String(ev.squad || '')); } catch { /* ignore */ } }
                });
                _phMark('py-broker scheduled');
            });
            // ★ 转码硬编预热（2026-10-02）：后台探测定硬编码器（-encoders 预筛 + 640x360 实编 ≈0.3~1s）——
            //   首次转码（渐进流首帧）零探测等待；失败 = 纯软编零回归（详 media-service.ensureHwEncoder / transcode-hw）
            setTimeout(() => { try { mediaService.ensureHwEncoder(); } catch { /* ignore */ } }, 4000);
        } catch (e: any) {
            try { console.warn('[player-host] boot failed:', (e && e.message) || e); } catch { /* ignore */ }
            try { app.quit(); } catch { /* ignore */ }
        }
        return;
    }

    // ═══ 受控浏览器域（--qqqide-browser；详 shell/browser-host.ts）════════════════════
    //   极简启动链：便携域 → 单例 → 浏览器窗 + CDP 调试口（8335 段）+ 报告文件；
    //   跳过面（刻意）：更新/组件自检/gaea/wq-ping/遥测/自动更新器/IDE 全部 IPC。
    if (_browserHostMode) {
        if (!gotTheLock) { app.quit(); return; }       // 第二实例：argv 已归持锁实例处理 → 静默退
        app.on('window-all-closed', () => { try { app.quit(); } catch { /* ignore */ } });
        try {
            if (_browserProfileErr) { throw new Error(_browserProfileErr); }
            // ★ 旧位置残留（2026-12-11 前档案在 Data）：目标不存在而旧目录在 = 迁移没跑（工具链落后）
            //   → 响亮失败。绝不静默新建空档案——那是登录态丢失最坏的错法（身份看着“好好的”，其实是新的）。
            const _legacyProfileDir = path.join(getDataDir(), _browserProfileRel || 'browser-host');
            if (!fs.existsSync(_browserProfileDir) && fs.existsSync(_legacyProfileDir)) {
                throw new Error('受控浏览器档案仍在旧位置（' + _legacyProfileDir + '）：工具链（webtools/kit）落后于壳层，'
                    + '请重启 qd 让运行副本同步后再试（档案迁移由 kit/qdbrowser.py 一次性完成）');
            }
            browserHostRun({ root: portable.root, userData: portable.userData, cdpPort: _cdpPort, profile: _browserProfileRel || 'browser-host' });
        } catch (e: any) {
            try { console.warn('[browser-host] boot failed:', (e && e.message) || e); } catch { /* ignore */ }
            try { browserHostReportFailure(e); } catch { /* ignore */ }
            try { app.quit(); } catch { /* ignore */ }
        }
        return;
    }

    // ★ 打包版 opt-in 调试口：把系统分配的端口读回来（DevToolsActivePort 第一行）
    if (_cdpPort === '0') {
        const _real = await _resolveAssignedCdpPort(portable.userData);
        _cdpPort = _real;
        (global as any).__qqqCdpPort = _real;
        if (_real) {
            try {
                const _d = path.join(portable.userData, 'alphal');
                fs.mkdirSync(_d, { recursive: true });
                fs.writeFileSync(path.join(_d, 'cdp-port'), _real + '\n', 'utf8');
                console.log('[cdp] QQQIDE_CDP=1 → 127.0.0.1:' + _real);
            } catch { /* ignore */ }
        } else {
            console.warn('[cdp] QQQIDE_CDP=1 但读不到 DevToolsActivePort —— 调试口不可达');
        }
    } else if (!_cdpPort) {
        // 打包版默认关闭：清掉上次 opt-in 留下的端口文件（不让人连一个不存在的口）
        try { fs.rmSync(path.join(portable.userData, 'alphal', 'cdp-port'), { force: true }); } catch { /* ignore */ }
    }

    // ★ 天罗地网: 必须在任何窗口/服务之前初始化 — 崩溃记录网络 (2026-08-08 F14)
    try { crashNetInit(portable.userData); } catch (e) { try { console.warn('[crash-net] init failed:', e); } catch (_) { } }

    // ★ 启动包内存真理机器: getAppMetrics 聚合 → 广播所有窗口 (2026-08-29; v3 传 userData 持久化 24h 曲线)
    try { memMeterInit(portable.userData); } catch (e) { try { console.warn('[mem-meter] init failed:', e); } catch (_) { } }

    // ★ 主进程 i18n（强制更新对话框/原生串）— 早于渲染层，先按 OS 语言初始化；
    //   state 就绪后下方 refreshMainI18nLang 再按用户历史选择刷新（boot 面板在此之后）
    try { await initMainI18n(portable.root); } catch { /* ignore */ }

    // ★ If another instance already holds the lock, quit immediately — don't create windows
    if (_shouldQuitEarly) {
        // ★ 冒烟测试: 单例锁被占 = 明确失败（exitCode=2，报告照写）——绝不静默退出码 0
        if (isSmokeFlag) { smokeFailFast(portable.userData, 'single-instance-lock-held', 2); return; }
        try { crashNetNoteQuitSource('second-instance'); } catch (_) { }
        app.quit();
        return;
    }

    // ★ 强制更新检查 — 版本过低时弹窗要求重新下载绿色包（2026-07-23）
    const forced = checkForcedUpdate();
    if (forced.required) {
        // 下载直链 = CDN 分发（/qd 已交还网站营销 301，不再指向 webapp）
        // ★ 2026-11-25 去 apex（apex 二次被境内涉诈名单处置）
        const DOWNLOAD_URL = 'https://www.gh555.com/dl/qqqide';
        const result = dialog.showMessageBoxSync({
            type: 'warning',
            title: 'qd (qqqide) — ' + mi('main.update.title'),
            message: mi('main.update.message'),
            detail: [
                mi('main.update.current', { v: forced.currentVersion }),
                mi('main.update.min', { v: forced.minVersion }),
                '',
                mi('main.update.why'),
                mi('main.update.get'),
                '',
                mi('main.update.installTitle'),
                mi('main.update.s1'),
                mi('main.update.s2'),
                mi('main.update.s3'),
                '',
                mi('main.update.prefsTitle'),
                mi('main.update.prefs1'),
                mi('main.update.prefs2'),
                mi('main.update.prefs3'),
                mi('main.update.prefs4'),
                '',
                mi('main.update.cleanTitle'),
                mi('main.update.clean1'),
            ].join('\n'),
            buttons: [mi('main.update.download'), mi('main.update.exit')],
            defaultId: 0,
            cancelId: 1,
        });
        if (result === 0) {
            shell.openExternal(DOWNLOAD_URL);
        }
        try { crashNetNoteQuitSource('forced-update'); } catch (_) { }
        app.quit();
        return;
    }



    // Force light theme
    nativeTheme.themeSource = 'light';

    // Init asset protocol + roots
    initAssetProtocol(portable.root, portable.cache, portable.userData);

    // Register shell state (must be before hydrateAssetRootsFromState — needs qqqide ns)
    registerShellState();

    await hydrateAssetRootsFromState(stateStore);

    // ★ 主进程 i18n 语言刷新（state 就绪 → 用户历史选择优先于 OS 语言；boot 面板出现于此之后）
    try { await refreshMainI18nLang(() => stateStore.get('qqq.i18n', 'lang')); } catch { /* ignore */ }

    // ★ 界面缩放机器（应用级 UI scale）：读 qqq.prefs/values.uiZoom → 窗口加载后应用（详 ui-zoom.ts）
    try { initUiZoom(stateStore); } catch { /* ignore */ }

    // ★ 编辑器字号启动恢复：global.sq3 qqqide/editorFontSize（写路径 = ipc-misc qqqide:zoom:set / ± 按钮 mouseup；
    //   漏掉本段 = 重启永远回 13——在此窗口创建前完成，渲染层启动即拿到恢复值）
    try {
        const fv: any = await stateStore.get('qqqide', 'editorFontSize');
        const fsz = Math.round(Number(fv && typeof fv === 'object' ? fv.size : fv));
        if (isFinite(fsz) && fsz >= 1 && fsz <= 128) { setEditorFontSize(fsz); }
    } catch { /* ignore */ }

    // ★ 系统代理自救：回环代理（本机隧道类）死了但系统开关还在时，强制本会话直连
    //   —— 否则远程页面与接口全打向死端口，用户看到「所有网站打不开」（详 net-proxy.ts）
    try { startSystemProxyGuard(); } catch (e: any) { console.warn('[net-proxy] init fail:', e && e.message); }

    // Security hardening
    hardenSession();

    // ★ 组件自检（2026-09-24 启动减负）: 缺了 rank0 组件自动后台下载。原实现直接跑在
    //   启动关键路径上（python smoke/self_heal 同步 spawn + git 全树遍历与新用户首交互
    //   抢主线程）→ 挪到「UI 就绪」（渲染层可交互，正常 3~10s / 兜底 45s）后 1.5s 开跑；
    //   内部已缓存化+异步化（_dirSizeMB 24h TTL / _cmdOkAsync）→ 常规会话近零成本。
    onUiReady(() => {
        // ★ 冒烟测试: 组件自检（后台下载）与旧槽清理（扫描包根父目录）在 CI 无意义 → 跳过
        if (isSmokeFlag) { return; }
        // ★ 网络基址判定（经 net-link，可选部件）：就绪后开跑，之后按判定机自己的节拍刷新
        try { startNetOrigin(); } catch (e) { console.warn('[net-link] start fail:', e); }
        setTimeout(() => { try { checkRank0Components(portable.root); } catch { /* ignore */ } }, 1500);
        // 旧槽异步清理: 交换后 gh555.com-old* 由启动器交换期同步删改为壳层就绪后台删
        scheduleOldSlotCleanup(portable.root);
        // ★ tmp 轮转机器（2026-10-05）：_qqq/tmp 唯一守夜人——就绪后 60s 首扫 + 每 6h（详 shell/tmp-machine.ts）
        try { startTmpMachine(stateStore); } catch { /* ignore */ }
        // ★ 媒体缓存收尾（唯一入口 mediaService.idleMaintenance）：play 双池水位 + h/ 桶对账 + hash 库上限。
        //   旧实现只在「有新产物落定」时扫 play —— 只播不转的机器永不回收；这里就绪后 45s 跑一次
        //   （内部 6h 节流 + 全程 await 异步，不占启动关键路径、不挂常驻定时器）。
        setTimeout(() => { mediaService.idleMaintenance().catch(() => { /* 收尾失败不影响任何播放 */ }); }, 45000);
        // ★ 文本/代码文件关联启动自愈（2026-10-07）：后台静默重注册（状态键未变 → 纯读快路径）
        try { startEditorAssocHeal(); } catch { /* ignore */ }
        // ★ 本机能力探活（就绪后 1.2s，并行 ≤3s）：哪些解释器/工具在这台机器上真能跑。
        //   结论落盘并注入 AI 环境画像 —— 模型会失忆，执行层不能失忆。
        setTimeout(() => {
            startCapProbe(qzSpawn, { dataDir: getDataDir(), appVersion: APP_VERSION })
                .catch(() => { /* 探活失败 = 无证据，一切照常执行 */ });
        }, 1200);
        // ★ 桌面快捷方式对账（唯一一次）：开关真值在 OS 账本里；账本还没写过就交给渲染层首启迁移写入
        setTimeout(() => {
            try {
                const led = readShortcutLedger();
                if (led.enabled === null) { return; }
                reconcileQdShortcut({ root: portable.root, enabled: led.enabled, reason: 'boot' });
            } catch (e) { console.warn('[shortcut] boot reconcile fail:', e); }
        }, 3000);
    });

    // ★ 时序修复（2026-09-16）：webapp 运行副本先就位，再 spawn 任何 stdio 组件与 process goods——
    //   原时序 goods 自启早于副本刷新（升级首启 +28s 实锤）→ goods 跑旧代码（旧 OS 目录/旧锁路径）；
    //   且副本拷贝阻塞主线程数十秒 → py-broker ready 握手被误判超时（假超时重启实锤）。
    //   ensureLocalWebapp 幂等（戳一致零拷贝）；dev 模式跳过（懒拷贝走 dev server）。
    if (!isDevFlag) {
        // ★ 2026-09-24: ensureLocalWebapp 改 async 增量同步（戳不匹配时逐文件比对），
        //   await 保持「副本先就位再 spawn 组件」时序契约（goods 跑旧代码事故），
        //   但不再阻塞主进程事件循环。
        try { await ensureLocalWebapp(portable.root); } catch { /* 失败不阻塞启动 */ }
    }

    // ★ Python broker: 仅当已安装时启动（未安装则下次启动自动下载后再启）
    //   ★ 冒烟测试: 不启动（进程隔离；不与已运行实例争编队热键互斥量）
    if (!isSmokeFlag) { startPyBroker(portable.root); }

    // ★ 编队热键事件（py-broker 常驻 pynput 监听 Space+key）→ 召回成功播放 kj3 音效
    setPyBrokerEventHandler((ev: any) => {
        if (!ev || ev.event !== 'summon') { return; }
        try { console.log('[squad] summon', ev.squad, ev.ok ? 'OK' : 'miss', ev.hidden ? 'tray-hidden' : '', ev.folder || ''); } catch { /* ignore */ }
        if (ev.ok) {
            // ★ 编队履历: 召回成功记一次（槽位独立计数 → vig.json → wq-ping 搭便车上报）
            try { vigSquadSummon(String(ev.squad || '')); } catch { /* ignore */ }
            try { playSfxFile(audioEngine, portable.root, 'yz:kj3.mp3'); } catch (e) {}
            // ★ 进程内唤醒环节（幂等，winId+pid 双条件，他实例不碰）：
            //   mac = NSRunningApplication 激活还原不了最小化窗；Windows = 托盘隐藏窗（ev.hidden）
            //   ——后者 broker 侧只报案不动手（外部 ShowWindow 会让窗口能看不能点），
            //   一律由 focusWindowBySlot 转 revealWindow 完成真唤醒。
            try { focusWindowBySlot(String(ev.squad || '')); } catch { /* ignore */ }
        }
    });

    // ★ Gaea process auto-start: 遍历所有注册的 process-type goods
    //   ★ 冒烟测试: 跳过（不得拉起 python goods 子进程；CI 保持零业务进程）
    if (!isSmokeFlag) (async () => {
        try {
            const processGoods = [
                { id: 'kope-a', script: 'goods/kope-a/q3.py', runtime: 'python', lifecycle: 'independent' as GaeaLifecycle, allowMultiple: false, defaultAutoStart: false },
                { id: 'window-there', script: 'goods/window-there/q3.py', runtime: 'python', lifecycle: 'attached' as GaeaLifecycle, allowMultiple: false, defaultAutoStart: false },
            ];
            for (const g of processGoods) {
                try {
                    // ★ 启动决策同 get-auto-start 优先级：OS 级状态 → 本地 DB → 出厂默认
                    const osVal = getOsGaeaAutoStart(g.id);
                    let autoStart: boolean | null = null;
                    if (osVal !== null) autoStart = osVal;
                    else autoStart = await stateStore.get('qqqide', g.id + '.autoStart');
                    // ★ 最终意图 = autoStart（OS 级，任一窗口最后一次人工操作）
                    const intent = autoStart ?? g.defaultAutoStart;
                    // ★ 会话恢复（2026-08-09）: 上次退出时该 goods 正在运行（attached）→ 本次启动恢复运行
                    const osFull = getOsGaeaFullState(g.id);
                    const runningAtExit = !!(osFull && osFull.runningAtExit);
                    if (intent || runningAtExit) {
                        const result = startGaeaProcess(portable.root, g.id, g.script, g.runtime, g.lifecycle, g.allowMultiple);
                        if (result.ok) {
                            console.log('[' + g.id + '] auto-started pid=' + result.pid + (result.alreadyRunning ? ' (already running)' : ''));
                        } else {
                            console.log('[' + g.id + '] auto-start failed:', result.error);
                        }
                        // ★ 看门狗只服从最终意图(autoStart=true)（F118）:
                        //   runningAtExit 会话恢复不武装看门狗 → 否则 toggle 灰 + ● 停止后仍被拉起
                        if (!g.allowMultiple && intent) {
                            startGaeaWatchdog(portable.root, g.id, g.script, g.runtime, g.lifecycle);
                        }
                    }
                } catch (e) { /* skip this goods */ }
            }
        } catch (e) { /* ignore */ }
    })();

    // ★ 窗口拦截加固必须先于任何窗口创建：否则主窗口 webContents 无 setWindowOpenHandler，
    //   target=_blank 链接点击会弹裸窗口（2026-08-21 事故：overlay 链接双开浏览器+空窗口）
    hardenWebContents(bootConfig);

    // ★ 托盘域（收进托盘 / 唤回 / 真退出）——必须在任何窗口可关之前就位：
    //   无配置项、无持久状态、无 tooltip：托盘图标只在真有窗口被收进去时出现（按需在场）。
    try {
        await initTray({
            root: portable.root,
            getMainWindow: () => mainWindow,
            onNewWindow: () => {
                try {
                    const w = createWindow(portable.root, portable.cache, APP_VERSION, downloadService, stateStore);
                    const baseUrl = getWebappBaseUrl(portable.root, bootConfig, isDevFlag);
                    w.loadURL(baseUrl + '?fresh=1&_v=' + encodeURIComponent(APP_VERSION)).then(() => {
                        if (!w.isDestroyed()) { w.show(); }
                    }).catch((err: any) => { console.warn('[tray] new window loadURL failed: ' + ((err && err.message) || err)); });
                } catch (e: any) { console.warn('[tray] new window failed: ' + ((e && e.message) || e)); }
            },
            onQuitAll: () => { quitAllApp(stateStore); },
            // 托盘列表行尾 ×：窗口已亮出 → 走与标题栏 ✕ 完全相同的那条关闭确认链
            onRequestClose: (w) => { promptCloseConfirm(w); },
        });
    } catch (e: any) { console.warn('[tray] init failed: ' + ((e && e.message) || e)); }

    // Create main windowdow
    mainWindow = createWindow(
        portable.root, portable.cache, APP_VERSION,
        downloadService, stateStore
    );

    // ★ Gaea process 状态变更 → 推送给渲染层（事件驱动，非轮询）
    onGaeaProcessStatusChange((goodsId, running, pid) => {
        BrowserWindow.getAllWindows().forEach(w => {
            if (!w.isDestroyed()) {
                w.webContents.send('qqqide:gaea-process:status-changed', { goodsId, running, pid });
            }
        });
    });

    // ★ 检查是否由 qqqide:// 协议启动（登录推送用）
    checkStartupAuthUrl();

    // ★ 外部打开（--qqqide-open）：本进程由双击文本/代码文件触发 → 就绪后投编辑器窗
    if (_openArgvFiles.length) {
        try { routeExternalOpen(_openArgvFiles); } catch (e: any) { console.warn('[fa-open] startup err: ' + ((e && e.message) || e)); }
    }

    // ★ 主窗口关闭：不再连带销毁其他项目窗口（多窗口相互独立，2026-08-08 修复全窗关闭事故）
    //   音频/gaea/ping 清理仅在最后一个窗口关闭时执行（window-all-closed → quit 同刻）
    mainWindow.on('closed', () => {
        mainWindow = null;
        const alive = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
        if (alive.length === 0) {
            try { audioEngine.stop(); } catch { /* ignore */ }
            try { cleanupAllGaeaProcesses(); } catch { /* ignore */ }
            try { stopWqPing(); } catch { /* ignore */ }
        try { vigFlush(); } catch { /* ignore */ }
        }
    });

    // Register IPC (after window exists)
    registerAllIpc();

    // ★ 音频桥懒启动（2026-10-02 定案·极限低资源）：不再启动即 ensure——首个真实播放请求
    //   （qqqide:audio:play / play_music，engine.invoke 内部按需拉起）才拉起；整会话零声音 →
    //   零音频进程（-37MB）。首响代价 = 一次性拉起耗时（仅首个声音，此后全程热）。
    //   （历史「启动预启动消灭首响延迟」已删；冒烟同旧规：零业务进程。）

    // Register exit handlers
    registerExitHandlers(portable.root, portable.logs, stateStore, bootConfig, _qgfInstances);

    // Boot
    // ★ 多窗口还原 — 第一步：确保主窗口加载正确的项目文件夹
    //   恢复链: 绿色包级 global.sq3 → OS 级 ws.sq3（2026-08-09 删包/换包后 OS 兜底）
    //   ★ 2026-08-29 多实例修复: ws.sq3 窗口记忆按启动目录分槽 (openWindows.{root}),
    //     各启动目录只读自己的槽 → 不同实例窗口列表零互踩; 旧版整列表 key 兜底兼容
    // ★ 组还原两两间隔 (2026-08-16): 菜单退出整组还原时窗口错峰打开, 防竞争态
    const RESTORE_WINDOW_GAP_MS = 500;
    setPackRoot(portable.root);
    const readOpenWindows = async (): Promise<any[]> => {
        try {
            let v: any = await stateStore.get('qqqide', 'open_windows');
            if (!v) { try { v = await wsStateGetKey(packWsKey('openWindows')); } catch { /* ignore */ } }
            if (!v) { try { v = await wsStateGetKey('openWindows'); } catch { /* ignore */ } } // ★ 旧版遗留整列表 key 兜底 (分槽前数据)
            return (v && Array.isArray(v)) ? v : [];
        } catch { return []; }
    };
    // ★ 主窗口实际恢复到的文件夹 (2026-08-16): claim 失败时保持 null,
    //   后续多窗口还原据此判断是否预注册 open_windows[0]（claim 失败 → 交给还原循环尝试额外窗口）
    let _mainRestoreFolder: string | null = null;
    try {
        const openWindows = await readOpenWindows();
        if (openWindows && openWindows.length > 0) {
            const w0 = openWindows[0];
            if (w0 && w0.mainFolder) {
                const n0 = w0.mainFolder.replace(/\\/g, '/').replace(/\/$/, '');
                if (n0) {
                    // ★ 项目锁仲裁（2026-08-10 冠军架构）：恢复前 claim，被其他实例占用 →
                    //   不注入 folder（空白窗口），绝不复现 dev+绿色包双开同一项目
                    const claimRes = claimProject(mainWindow.id, n0);
                    if (claimRes.ok) {
                        // ★ 注入主窗口 URL — 必须在 loadURL 之前
                        const sep = bootConfig.url.includes('?') ? '&' : '?';
                        bootConfig.url = bootConfig.url + sep + 'restore=1&folder=' + encodeURIComponent(n0);
                        // ★ 预注册，防止 restore 阶段重复创建
                        _windowProjectMap.set(mainWindow.id, n0);
                        _projectWindowMap.set(n0, mainWindow.id);
                        // ★ 打开序记录 (2026-08-16): 主窗口恢复即入打开序日志 + 刷新存活快照
                        _mainRestoreFolder = n0;
                        recordWindowOpen(mainWindow.id, n0, stateStore);
                    } else {
                        console.warn('[restore] main project locked by another instance, opening blank window:', n0, 'reason=' + claimRes.reason);
                    }
                }
            }
        }
    } catch (_) { }
    await bootSequence(
        mainWindow, bootConfig, portable.root, portable.cache,
        isDevFlag, isOfflineFlag, setLastBootMode, getLastBootMode
    );
    _macBootDone = true;   // mac open-file 冷启判定分界（此前到达的文档事件 = 本进程由文档打开触发）

    // ★ 冒烟测试机（--smoke）: 等渲染层就绪 → 经 preload 桥真实 IPC 探活 → 报告 + 退出码
    if (isSmokeFlag) {
        runSmoke({
            root: portable.root,
            userData: portable.userData,
            appVersion: APP_VERSION,
            getWindow: () => mainWindow,
            getBootMode: () => getLastBootMode(),
            // app.exit 跳过 before-quit → 音频引擎显式收尾（子进程 stdin EOF 双保险）
            onBeforeExit: () => { try { audioEngine.stop(); } catch { /* ignore */ } },
        });
    }

    // ★ 多窗口还原：读取上次退出保存的窗口列表，还原额外窗口
    (async () => {
        try {
            const openWindows = await readOpenWindows();
            if (openWindows && openWindows.length > 1) {
                // ★ 最后关闭窗口 (2026-08-25): openWindows 条目 lastClosed 标记 = 上次退出最后关闭的窗口。
                //   boot.ts 主窗口晚 show+focus 会抢焦点（“卡到 a”根因）→ 启动后焦点必须还给最后关闭的窗口
                let lastClosedFolder: string | null = null;
                const lastClosedEntry = openWindows.find((w: any) => !!(w && w.lastClosed));
                if (lastClosedEntry && lastClosedEntry.mainFolder) {
                    lastClosedFolder = lastClosedEntry.mainFolder.replace(/\\/g, '/').replace(/\/$/, '') || null;
                }
                if (lastClosedFolder && lastClosedFolder !== _mainRestoreFolder) {
                    // ★ 主窗口任何时刻 show（boot.ts 晚 show+focus 抢焦点）→ 焦点夺回给最后关闭窗口
                    mainWindow.on('show', () => {
                        const wid = _projectWindowMap.get(lastClosedFolder!);
                        const w = wid !== undefined ? BrowserWindow.fromId(wid) : null;
                        if (w && !w.isDestroyed()) { try { w.focus(); } catch (_) { } }
                    });
                }
                // ★ 预注册主窗口项目（open_windows[0]），防后续还原重复创建；
                //   仅当主窗口真的拿到了该文件夹（_mainRestoreFolder 非空）才预注册 —
                //   否则让还原循环尝试在额外窗口恢复（2026-08-16: 旧代码无条件注册 →
                //   claim 失败时该文件夹被 map 占据 → 永失恢复）
                const w0 = openWindows[0];
                if (w0 && w0.mainFolder) {
                    var n0 = w0.mainFolder.replace(/\\/g, '/').replace(/\/$/, '');
                    if (n0 && _mainRestoreFolder === n0) {
                        _windowProjectMap.set(mainWindow.id, n0);
                        _projectWindowMap.set(n0, mainWindow.id);
                    }
                }
                let restored = 0;
                // 跳过第一个窗口（主窗口已创建）
                for (let i = 1; i < openWindows.length; i++) {
                    const w = openWindows[i];
                    if (!w.mainFolder) continue;
                    const normalized = w.mainFolder.replace(/\\/g, '/').replace(/\/$/, '');
                    if (!normalized) continue;
                    // ★ 路径不存在 → 跳过（项目可能已被删除或移动）
                    if (!fs.existsSync(normalized)) { console.warn('[restore] skip missing project:', normalized); continue; }
                    // 已在其他窗口打开 → 跳过
                    if (_projectWindowMap.has(normalized)) continue;

                    const newWin = createWindow(portable.root, portable.cache, APP_VERSION, downloadService, stateStore);
                    // ★ 项目锁仲裁：被其他实例占用 → 不还原该窗口（destroy 未加载窗口，零副作用）
                    const claimRes = claimProject(newWin.id, normalized);
                    if (!claimRes.ok) {
                        console.warn('[restore] skip window, project locked by another instance:', normalized, 'reason=' + claimRes.reason);
                        try { newWin.destroy(); } catch (_) { }
                        continue;
                    }
                    // ★ 每窗口翼状态覆盖值 → restoreWindowBounds 优先采纳（多窗口各自还原自己的翼）
                    (newWin as any).__qqqRestoreWings = w.wings || null;
                    _windowProjectMap.set(newWin.id, normalized);
                    _projectWindowMap.set(normalized, newWin.id);
                    // ★ 打开序记录 (2026-08-16)
                    recordWindowOpen(newWin.id, normalized, stateStore);
                    // ★ 最后关闭窗口可见即置前 (2026-08-25)
                    if (lastClosedFolder && normalized === lastClosedFolder) {
                        newWin.on('show', () => { try { if (!newWin.isDestroyed()) newWin.focus(); } catch (_) { } });
                    }

                    const baseUrl = getWebappBaseUrl(portable.root, bootConfig, isDevFlag);
                    const url = baseUrl + '?restore=1&folder=' + encodeURIComponent(normalized);
                    newWin.loadURL(url).then(() => {
                        if (!newWin.isDestroyed()) {
                            try {
                                if (w.bounds && typeof w.bounds.w === 'number') {
                                    if (w.bounds.maximized) { newWin.maximize(); }
                                    else { newWin.setBounds({ x: w.bounds.x || 0, y: w.bounds.y || 0, width: w.bounds.w, height: w.bounds.h }); }
                                }
                            } catch (_) { }
                            newWin.show();
                        }
                    }).catch((err: any) => {
                        console.warn('[restore] window loadURL failed:', err && err.message);
                        // ★ 清理地图条目，否则陈旧条目会阻止合法的后续还原
                        _windowProjectMap.delete(newWin.id);
                        _projectWindowMap.delete(normalized);
                        // ★ 真关（不走托盘收盘）：还原失败的空窗不得变成一只看不见的托盘幽灵
                        try { bypassCloseConfirm(newWin); } catch (_) { }
                        try { newWin.close(); } catch (_) { }
                    });
                    restored++;
                    // ★ 组还原两两间隔 (2026-08-16 定案 500ms): 给前一个窗口的 kope-a/goods 进程
                    //   足够启动时间 + 项目锁/阵营绑定错峰, 防多窗同时初始化竞争态
                    await new Promise(r => setTimeout(r, RESTORE_WINDOW_GAP_MS));
                }
                if (restored > 0) console.log('[restore] ' + restored + ' additional window(s) restored');
                // ★ 焦点仲裁轮询 (2026-08-25): 主窗口 boot.ts 晚 show+focus 抢焦点 → 轮询直到
                //   最后关闭窗口可见置前（任何时序的最终赢家 = lastClosed）
                if (lastClosedFolder && lastClosedFolder !== _mainRestoreFolder) {
                    let tries = 0;
                    const iv = setInterval(() => {
                        tries++;
                        const wid = _projectWindowMap.get(lastClosedFolder!);
                        const w = wid !== undefined ? BrowserWindow.fromId(wid) : null;
                        if (w && !w.isDestroyed() && w.isVisible()) {
                            try { w.focus(); } catch (_) { }
                            clearInterval(iv);
                        } else if (tries >= 10) {
                            clearInterval(iv); // 5s 兑底放弃 (窗口可能被锁跳过/路径不存在)
                        }
                    }, 500);
                }
            }
        } catch (e) {
            console.warn('[restore] multi-window restore failed:', e);
        }
    })();

    // ★ 播放器会话恢复（2026-10-02 v17 单宿主域）：有未关窗 → 拉起宿主（宿主自恢复，暂停态；按包分槽）
    try { kickPlayerHostForRestore(); } catch { /* ignore */ }

    // ★ IDE 存活心跳（2026-10-02 v19 常温）：60s 续写 ide-alive.json——宿主温水期据此续期（IDE 存活期恒温秒开）
    try { startIdeKeepalive(); } catch { /* ignore */ }

    // ★ 「Roam 定位」跨进程接收（2026-10-03）：宿主 reveals 队列 → 「正在操作滴」主窗强制召回 + 投递（详 player-host.ts）
    try { startIdeRevealWatch(); } catch { /* ignore */ }

    // ★ 认证中心大脑恢复登录态（2026-07-31 T3）
    // auth-brain.restore() 内建 safeStorage + phone.txt 双路径兜底
    authBrain.restore().then((restored: boolean) => {
        if (restored) {
            // 同步到旧 auth-state（wq-ping 兼容）
            setAuthPhone(authBrain.phone);
            setAuthToken(authBrain.token);
            notifyAuthReady();
        }
    });

    // ★ ping reporter (non-blocking, first ping with 30-120s random delay)
    try {
        const bootLogPath = path.join(portable.userData, 'alphal', 'wq-ping.log');
        fs.mkdirSync(path.dirname(bootLogPath), { recursive: true });
        fs.appendFileSync(bootLogPath, new Date().toISOString() + ' [main.ts] calling startWqPing userData=' + portable.userData + '\n');
    } catch (_) { }
    try { setWqPingStateStore(stateStore); } catch { /* ignore */ }
    // ★ 冒烟测试: 不上报（CI 设备不得写入生产遥测）
    if (!isSmokeFlag) { startWqPing(portable.userData); }
    // ★ 楼层履历离线播种（2026-09-22）：启动 60s 后扫最近项目 _qqq/quests/*/f* 一次性回填「总楼层」
    try { vigStartFloorsSeed(stateStore); } catch { /* ignore */ }

    // ★ 壳层后台更新器（2026-08-31 架构）: 下载/验签/解压 100% 在 IDE 正常运行期间执行
    //   ——C 启动器不再持有下载线程（启动/退出/第二实例零等待，点击必弹窗）
    try { startAutoUpdater(portable.root); } catch (e) { try { console.warn('[auto-updater] start failed:', e); } catch (_) { } }

    // ★ mac 应用内更新机制 v0（2026-09-18）: Windows 无此机制（C 启动器托管），
    //   仅 darwin + .app bundle 布局生效；其余平台函数内部直接 return。
    try { startMacUpdater(); } catch (e) { try { console.warn('[mac-updater] start failed:', e); } catch (_) { } }

    // ★ 2026-08-20 语义索引改为完全按需（懒加载 + 用完即焚，ghrun 同款语义）：
    //   启动零索引零内存；首次 search_smart 才按窗口主文件夹构建/读盘。此处不再 init()。

    // macOS: re-activate → recreate window / 亮回全部隐藏窗
    app.on('activate', () => {
        try {
            const alive = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
            if (alive.length > 0 && !alive.some((w) => w.isVisible() && !w.isMinimized())) { revealAllWindows(); }
        } catch { /* ignore */ }
        if (BrowserWindow.getAllWindows().length === 0) {
            mainWindow = createWindow(
                portable.root, portable.cache, APP_VERSION,
                downloadService, stateStore
            );
            bootSequence(
                mainWindow, bootConfig, portable.root, portable.cache,
                isDevFlag, isOfflineFlag, setLastBootMode, getLastBootMode
            );
        }
    });
});
