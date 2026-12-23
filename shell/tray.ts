// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tray.ts — 托盘域（收进托盘 / 唤回 / 真退出）
//
// 语义（唯一真理源）：
//   · 收进托盘 = 标题栏那个 ● 钮（唯一入口 qqqide:window:to-tray）。点击后窗口从屏幕上消失
//     （最小化 + 摘掉任务栏按钮），进程继续跑：窗口 / 项目锁 / 草稿 / 编队槽位 / 打开序快照全保留。
//   · ★ 关闭按钮（✕）永远是「真关闭」：不再接管 close——没有任何设置项，也不存在「忘了关开关」。
//   · ★ 托盘图标「按需在场」：只有托盘里真的躺着窗口（_hidden.size > 0）时才出现在托盘区；
//     最后一个托盘窗被唤回后宽限 PRESENCE_LINGER_MS 撤掉图标。屏幕上的窗口与托盘里的窗口
//     两边各管各的（4 个在任务栏 + 4 个在托盘 = 合法状态）。
//   · 悬停列表 = 托盘窗集合（只列我放进去的那些，一行一个 + 行尾 ×）：
//     点行 = 亮那一窗；点 × = 先亮出来、再走与 ✕ 完全相同的那条关闭确认链（同一函数，禁第二套）。
//   · 真退出只有两条显式入口：托盘菜单「退出」+ 应用内菜单退出（都走 quitAllApp 单一路径）。
//   · 唤回路径全部收敛到 revealWindow（撤 skipTaskbar → restore → 钳屏 → show → 还原最大化/全屏 →
//     抬顶 → 夺焦 → 解节流 → 亮后渲染层自检）；禁第二套 restore+show。
//   · 右键菜单只留通用项（显示全部窗口 / 新建窗口 / 更新就绪 / 退出）；窗口列表归悬停浮层。
//     悬停通道不可用（非 win32 / 取不到图标矩形 / 浮层建不起来）时，菜单自动把窗口列表补回来。
//   · 托盘不挂图标文字提示（tooltip）：Windows 上悬停浮层就是列表本体（系统提示框会压在同一位置
//     盖住列表），其余平台压根不出图标（● 钮不渲染）——所以整条 tooltip 机器不存在，别再建。
//   · 浮层的预热窗口绝不许挡真退出：最后一个主窗关闭时一并销毁，别无主残留。
//
// 铁律：
//   · 收进托盘的顺序：先收起窗口、后建图标。图标解码 + Shell_NotifyIcon 是主线程同步系统调用，
//     挡在收起前面 = 用户按下按钮到窗口消失之间那一下停顿（体感“关不干净”）。
//   · ★ 托盘建不起来 = 绝不允许把窗口留在托盘里（藏了又没出口 = 失联）：全部亮回 + 如实告警，
//     这条没有开关可回滚了——答案只能是「当场不藏」。
//   · ★ Win32 收起托盘不用 hide()，改用 minimize() + setSkipTaskbar(true)。hide 之后的窗一旦被
//     进程外的激活（编队热键 broker 的 SetForegroundWindow/SW_SHOW，任何版本的工具都算）弄成可见，
//     Chromium 的可见性状态机与 OS 就脱节 → 窗口能看不能点（假死）。最小化窗 IsWindowVisible 恒 true，
//     外部只能走 SW_RESTORE——那是 Chromium 天天处理的正常还原路径 → 这类假死窗结构上不再出现。
//   · 外部把「已收起」的窗还原回屏幕（编队热键就是这么干的）→ 本进程立即吸收（_absorb）：撤
//     skipTaskbar、解节流、清隐藏标记、按需撤图标。绝不留「窗口回来了、托盘还挂着」的分裂状态。
//   · 系统关机/注销：session-end 先 markAppQuitting（本模块持有唯一退出意图）→ window-manager 的
//     close 链查 isAppQuitting() 一律放行（不再弹确认框，否则系统卡在这一窗上）。
// ============================================================================

import { app, BrowserWindow, Menu, MenuItemConstructorOptions, Tray, nativeImage, nativeTheme, screen, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { mi } from './main-i18n';
import { getDataDir } from './portable-paths';

// ── 状态 ──
let _deps: TrayDeps | null = null;
let _tray: Tray | null = null;
let _trayOk = false;                   // 托盘图标可用（创建成功）
let _trayErr = '';
const _hidden = new Set<number>();     // 已收进托盘的窗口（插入序 = 收起序）
let _lastMainId: number | null = null; // 主窗焦点历史（唤回「最近一个」的依据）
let _balloonShown = false;             // 首次收起提示（每次会话一次）
let _quitting = false;                 // 真退出/系统会话结束中
let _patrol: NodeJS.Timeout | null = null;

let _presenceTimer: NodeJS.Timeout | null = null;   // 托盘「按需在场」：无托盘窗后的收尾宽限
let _ipcDone = false;

// ── 悬停浮层状态（托盘窗列表的唯一展示面）──
let _popup: BrowserWindow | null = null;
let _popupIds: number[] = [];          // 行序 → 主窗 id 快照（点击回执按它映射）
let _popupSig = '';                    // 内容指纹（同内容不重载 → 反复悬停不闪）
let _popupH = 0;
let _popupPendingShow = false;
let _popupReady = false;               // 浮层页面已加载完（此后只换 DOM，不重新导航）
let _wantShow = false;                 // 当前这次悬停仍想亮（异步换 DOM 回来时校验）
let _filling = false;                  // 正在异步换 DOM（防重入：换完自行熄灭）
let _hoverPoll: NodeJS.Timeout | null = null;
let _absorbPoll: NodeJS.Timeout | null = null;  // 外部还原巡检（1s；与 50ms 光标采样分家）
let _hoverDwell: NodeJS.Timeout | null = null;
let _hoverLeave: NodeJS.Timeout | null = null;
let _menuOpen = false;                 // 原生右键菜单在场 → 悬停不抢戏
let _lastRect: Electron.Rectangle | null = null;  // 点击回填的图标矩形（getBounds 失效时的后备）
let _rectCache: Electron.Rectangle | null = null;
let _rectAt = 0;                       // 矩形缓存时刻（getBounds 是系统调用，不必每拍都问）
let _popupBroken = false;              // 浮层建不起来 → 菜单接管窗口列表
let _themeHooked = false;

export interface TrayDeps {
    root: string;                       // 包根（portable.root）
    getMainWindow: () => BrowserWindow | null;
    onNewWindow: () => void;            // 托盘「新建窗口」（沿用主进程建窗链）
    onQuitAll: () => void;              // 托盘「退出」（= 应用内菜单退出同一条路径）
    onRequestClose: (win: BrowserWindow) => void;   // 行尾 ×：亮出来后走关闭确认链（唯一实现 = window-manager）
}

// ── 日志（托盘域现场；主进程 stdout 有黑洞场景，落 Logs/tray.log）──
function _log(msg: string): void {
    try { console.log('[tray] ' + msg); } catch { /* ignore */ }
    try {
        const dir = path.join(getDataDir(), 'Logs');
        fs.mkdirSync(dir, { recursive: true });
        const f = path.join(dir, 'tray.log');
        try { if (fs.statSync(f).size > 128 * 1024) { fs.writeFileSync(f, ''); } } catch { /* 无文件 */ }
        fs.appendFileSync(f, new Date().toISOString() + ' ' + msg + '\n');
    } catch { /* ignore */ }
}

// ── 窗口集合（主窗 = createWindow 产物；播放器/浏览宿主/diff 窗不参与托盘）──
function _mainWindows(): BrowserWindow[] {
    try {
        return BrowserWindow.getAllWindows().filter((w) => {
            try { return !w.isDestroyed() && !!((w as any).__qqqMainWindow) && !((w as any).__qqqPlayerWin); } catch { return false; }
        });
    } catch { return []; }
}

function _isMainWindow(win: BrowserWindow): boolean {
    try { return !!win && !win.isDestroyed() && !!((win as any).__qqqMainWindow) && !((win as any).__qqqPlayerWin); } catch { return false; }
}

/** 托盘窗（= 被收进托盘的那些），按收起序 */
function _trayWindows(): BrowserWindow[] {
    const out: BrowserWindow[] = [];
    const wins = _mainWindows();
    for (const id of Array.from(_hidden)) {
        const w = wins.find((x) => x.id === id);
        if (w) { out.push(w); }
    }
    return out;
}

// ── 图标（唯一源 = 品牌 exe 图标 shell/icon.ico；按帧取像）──
// ★ 为什么不用载荷 assets/qqqide.png：那张是纯黑线稿（不透明像素 100% 为纯黑（0,0,0）），
//   落到深色任务栏上就是黑底黑图——整块看不见。
// ★ 为什么按帧取像：ico 内 16/24/32/48 是专为小尺寸画过的帧；由 256 帧缩到 16 会把黑边糊成灰边。
function _webappDirs(): string[] {
    const out: string[] = [];
    const root = _deps ? _deps.root : '';
    try { out.push(path.join(getDataDir(), 'webapp')); } catch { /* ignore */ }
    if (root) {
        out.push(path.join(root, 'server-app'));
        out.push(path.join(root, 'resources', 'app', 'webapp'));
    }
    try { out.push(path.join(app.getAppPath(), 'server-app')); } catch { /* ignore */ }
    return out;
}

/** 品牌图标文件（与 exe 图标同源）：dev = {项目根}/shell/icon.ico；打包 = resources/app/shell/icon.ico */
function _icoPath(): string {
    const cands: string[] = [];
    const root = _deps ? _deps.root : '';
    if (root) {
        cands.push(path.join(root, 'shell', 'icon.ico'));
        cands.push(path.join(root, 'resources', 'app', 'shell', 'icon.ico'));
    }
    try { cands.push(path.join(app.getAppPath(), 'shell', 'icon.ico')); } catch { /* ignore */ }
    try { cands.push(path.join(process.resourcesPath, 'app', 'shell', 'icon.ico')); } catch { /* ignore */ }
    for (const p of cands) {
        try { if (fs.existsSync(p)) { return p; } } catch { /* ignore */ }
    }
    return '';
}

type IconFrame = { size: number; buf: Buffer };

/** 读 ico 目录，取各档内嵌 PNG 帧（DIB 帧跳过——本品牌 ico 全档为 PNG） */
function _icoFrames(p: string): IconFrame[] {
    const out: IconFrame[] = [];
    try {
        const d = fs.readFileSync(p);
        if (d.length < 6 || d.readUInt16LE(2) !== 1) { return out; }     // type=1 → ICO
        const n = Math.min(d.readUInt16LE(4), 64);
        for (let i = 0; i < n; i++) {
            const off = 6 + 16 * i;
            if (off + 16 > d.length) { break; }
            const sz = d[off] || 256;                                     // 0 表示 256
            const bytes = d.readUInt32LE(off + 8);
            const ofs = d.readUInt32LE(off + 12);
            if (!bytes || ofs + bytes > d.length) { continue; }
            const buf = Buffer.from(d.subarray(ofs, ofs + bytes));
            if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) { out.push({ size: sz, buf: buf }); }
        }
    } catch { /* ignore */ }
    return out;
}

/** 托盘多倍表示（帧尺寸 → 缩放档）：1.0/1.5/2.0/3.0 覆盖 100%/150%/200%/300% 任务栏缩放 */
const ICON_REPS: Array<[number, number]> = [[16, 1], [24, 1.5], [32, 2], [48, 3]];

/** PNG 兜底（ico 缺失时） */
function _iconPath(): string {
    for (const d of _webappDirs()) {
        const p = path.join(d, 'assets', 'qqqide.png');
        try { if (fs.existsSync(p)) { return p; } } catch { /* ignore */ }
    }
    return '';
}

let _iconImg: Electron.NativeImage | null = null;   // 图标图像缓存（构建一次，全程复用）

/** 图标图像（唯一构建点）：品牌 ico 逐帧装配只做一次（无 ico 时回落 PNG 重采样）。 */
function _iconImage(): Electron.NativeImage | null {
    if (_iconImg && !_iconImg.isEmpty()) { return _iconImg; }
    _iconImg = _buildIconImage();
    return _iconImg;
}

function _buildIconImage(): Electron.NativeImage | null {
    // ① 品牌 ico：逐帧装配（零重采样）
    const ico = _icoPath();
    const frames = ico ? _icoFrames(ico) : [];
    if (frames.length) {
        const img = nativeImage.createEmpty();
        let added = 0;
        for (const [sz, sf] of ICON_REPS) {
            const f = frames.find((x) => x.size === sz);
            if (!f) { continue; }
            try {
                img.addRepresentation({ scaleFactor: sf, width: sz, height: sz, buffer: f.buf });
                added++;
            } catch { /* 该档跳过 */ }
        }
        if (added) { return img; }
        // 帧不成套 → 用最大帧建图（交系统缩放），仍比 PNG 线稿强
        try {
            const biggest = frames.slice().sort((a, b) => b.size - a.size)[0];
            const one = nativeImage.createFromBuffer(biggest.buf);
            if (!one.isEmpty()) { return one; }
        } catch { /* ignore */ }
    }
    // ② 兜底：载荷 PNG（重采样）
    const p = _iconPath();
    if (!p) { return null; }
    try {
        const base = nativeImage.createFromPath(p);
        if (base.isEmpty()) { return null; }
        const out = nativeImage.createEmpty();
        let added = 0;
        for (const [sz, sf] of [[16, 1], [32, 2], [48, 3]] as Array<[number, number]>) {
            try {
                const r = base.resize({ width: sz, height: sz, quality: 'best' });
                out.addRepresentation({ scaleFactor: sf, width: sz, height: sz, buffer: r.toPNG() });
                added++;
            } catch { /* 该倍档跳过 */ }
        }
        if (!added) { return base.resize({ width: 16, height: 16, quality: 'best' }); }
        return out;
    } catch { return null; }
}

// ── 文案 ──
function _label(key: string, fb: string, params?: Record<string, any>): string {
    try {
        const v = mi(key, params);
        return (v && v !== key) ? v : fb;
    } catch { return fb; }
}

function _winLabel(win: BrowserWindow): string {
    try {
        const t = win.getTitle();
        if (t && t.trim()) { return t.trim(); }
    } catch { /* ignore */ }
    return 'qqqide';
}


// ── 唤醒（唯一入口：一切唤回路径都过这里）──
function _clampToVisible(win: BrowserWindow): void {
    try {
        if (win.isMaximized() || win.isFullScreen()) { return; }
        const b = win.getBounds();
        const displays = screen.getAllDisplays();
        const overlap = displays.some((d) => {
            const db = d.bounds;
            return b.x < db.x + db.width && b.x + b.width > db.x && b.y < db.y + db.height && b.y + b.height > db.y;
        });
        if (overlap) { return; }
        const wa = screen.getPrimaryDisplay().workArea;
        const w = Math.min(b.width, wa.width);
        const h = Math.min(b.height, wa.height);
        win.setBounds({
            x: wa.x + Math.round((wa.width - w) / 2),
            y: wa.y + Math.round((wa.height - h) / 2),
            width: w,
            height: h,
        });
    } catch { /* ignore */ }
}

/** 亮窗后的渲染层自检（唯一判据 = document.visibilityState）。
 *  假死态 = OS 与 Electron 都认为可见，而渲染层仍 hidden（Chromium 不给它派输入/重绘 → 能看不能点）。
 *  真机探针实测：正常态单发 show() 即 visible；异常态下再 show() 是空操作 → 只能错开时间重做
 *  minimize→restore（同一拍 hide+show 反而会造出假死，所以恒留 ≥300ms 间隔）。
 *  误判防线：只在「刚从托盘唤回 + 当前是前台窗」时采信——前台窗不可能被遮挡，
 *  visibilityState 不会因遮挡而假报 hidden。 */
function _verifyRevealed(win: BrowserWindow): void {
    if (process.platform !== 'win32') { return; }
    const id = win.id;
    const t = setTimeout(() => {
        try {
            if (win.isDestroyed() || !win.isVisible() || !win.isFocused()) { return; }
            win.webContents.executeJavaScript('document.visibilityState', true).then((v: any) => {
                if (v !== 'hidden') { return; }
                try {
                    if (win.isDestroyed() || !win.isVisible()) { return; }
                    _log('reveal-verify: renderer still hidden (ghost) win=' + id + ' → spaced re-show');
                    win.minimize();
                    const t2 = setTimeout(() => {
                        try {
                            if (win.isDestroyed()) { return; }
                            win.restore();
                            win.show();
                            win.focus();
                            _hidden.delete(win.id);
                            _syncPresence();
                            _log('reveal-verify: re-show done win=' + id);
                        } catch { /* ignore */ }
                    }, 300);
                    try { (t2 as any).unref?.(); } catch { /* ignore */ }
                } catch { /* ignore */ }
            }, () => { /* 查不到就不动手（绝不凭空扰窗） */ });
        } catch { /* ignore */ }
    }, 150);
    try { (t as any).unref?.(); } catch { /* ignore */ }
}

/** 唤醒单窗：钳回可视区 → 还原最大化/全屏 → show → 抬顶 → 夺焦 → 恢复后台节流 */
export function revealWindow(win: BrowserWindow | null): boolean {
    if (!win || win.isDestroyed()) { return false; }
    _hidePopup();
    try {
        const wasMax = !!(win as any).__qqqTrayWasMax;
        const wasFs = !!(win as any).__qqqTrayWasFs;
        const wasHidden = _hidden.has(win.id);
        // ★ 与收起同拍会造出假死态（实测）：离刚收起不足 220ms → 错开再亮
        const hidAt = Number((win as any).__qqqTrayHidAt || 0);
        if (hidAt && Date.now() - hidAt < 220) {
            (win as any).__qqqTrayHidAt = 0;
            const wait = 220 - (Date.now() - hidAt);
            const t = setTimeout(() => { try { revealWindow(win); } catch { /* ignore */ } }, wait);
            try { (t as any).unref?.(); } catch { /* ignore */ }
            return true;
        }
        // ★ 顺序：先摘任务栏隐藏标记、再还原最小化、最后钳屏
        //   （最小化态 getBounds 是 -32000 伪矩形，先钳会把窗口算到屏幕外）
        try { win.setSkipTaskbar(false); } catch { /* ignore */ }
        try { if (win.isMinimized()) { win.restore(); } } catch { /* ignore */ }
        _clampToVisible(win);
        // ★ 禁同一拍 hide()+show()：实测（真机探针）会造出「OS 可见 + Electron 可见 + 渲染层仍 hidden」
        //   的假死态（Chromium 的 show 路径会被紧跟的 hide 吃掉可见性通知）——那正是能看不能点。
        //   本函数以外的任何地方也不许这么写（唯一唤醒 = 这里，单发 show 就已足够）。
        try { win.show(); } catch { /* ignore */ }
        if (wasMax) { try { win.maximize(); } catch { /* ignore */ } }
        if (wasFs) { try { win.setFullScreen(true); } catch { /* ignore */ } }
        (win as any).__qqqTrayWasMax = false;
        (win as any).__qqqTrayWasFs = false;
        try { if (typeof (win as any).moveTop === 'function') { (win as any).moveTop(); } } catch { /* ignore */ }
        try { win.focus(); } catch { /* ignore */ }
        try { win.webContents.setBackgroundThrottling(true); } catch { /* ignore */ }
        _hidden.delete(win.id);
        if (wasHidden) { _verifyRevealed(win); }
        _log('reveal win=' + win.id + ' tray=' + _hidden.size);
    } catch { /* ignore */ }
    _syncPresence();
    return true;
}

/** 唤回「最近一个」：托盘窗（收起序末位）→ 焦点历史 → 主窗 → 任一主窗。
 *  ★ 图标在场 ⇔ 托盘里有窗，所以正常情况下第一档必中；后三档只防「图标与集合短暂不同步」。 */
export function revealMostRecentWindow(): boolean {
    const wins = _mainWindows();
    if (!wins.length) { return false; }
    let target: BrowserWindow | null = null;
    const hid = Array.from(_hidden);
    for (let i = hid.length - 1; i >= 0 && !target; i--) {
        const w = wins.find((x) => x.id === hid[i]);
        if (w) { target = w; }
    }
    if (!target && _lastMainId != null) {
        const w = wins.find((x) => x.id === _lastMainId);
        if (w) { target = w; }
    }
    if (!target && _deps) {
        const mw = _deps.getMainWindow();
        if (mw && !mw.isDestroyed() && wins.some((x) => x.id === mw.id)) { target = mw; }
    }
    if (!target) { target = wins[0]; }
    return revealWindow(target);
}

/** 屏幕上是否还有「用户真能看见」的主窗（收进托盘的不算；播放器/浏览器宿主/diff 窗也不算）。
 *  唤回谓词唯一源：二次启动、登录回调、一键继问都要先问它，禁各写一份 `!isVisible && !isWindowHiddenInTray`
 *  （写成两份就会漂：一份忘了叠托盘态，桌面图标再点一次就成“没反应”）。 */
export function hasVisibleMainWindow(): boolean {
    return _mainWindows().some((w) => {
        try { return w.isVisible() && !_hidden.has(w.id); } catch { return false; }
    });
}

/** 唤回全部主窗（托盘双击 / 「显示全部窗口」）：先亮托盘窗，再亮其余 */
export function revealAllWindows(): number {
    const tray = _trayWindows().slice().reverse();      // 后收起的先亮（置顶序自然）
    const rest = _mainWindows().filter((w) => !_hidden.has(w.id));
    let n = 0;
    for (const w of tray) { if (revealWindow(w)) { n++; } }
    for (const w of rest) { if (revealWindow(w)) { n++; } }
    return n;
}

export function isWindowHiddenInTray(win: BrowserWindow | null): boolean {
    try { return !!win && !win.isDestroyed() && _hidden.has(win.id); } catch { return false; }
}


/** 外部把「已收起的窗」还原回屏幕（编队热键 broker 的 SW_RESTORE / 其它工具）→ 立即吸收：
 *  撤 skipTaskbar、恢复后台节流、清隐藏标记、按需撤托盘图标。窗口回到屏幕就该是个正常窗，
 *  绝不能留「窗口回来了、托盘还挂着、任务栏没按钮」的分裂状态。幂等（不在集合里直接返回）。 */
function _absorb(id: number, why: string): void {
    if (!_hidden.has(id)) { return; }
    const w = _mainWindows().find((x) => x.id === id) || null;
    if (!w) { _hidden.delete(id); _syncPresence(); return; }
    try { w.setSkipTaskbar(false); } catch { /* ignore */ }
    try { w.webContents.setBackgroundThrottling(true); } catch { /* ignore */ }
    try { (w as any).__qqqTrayWasMax = false; (w as any).__qqqTrayWasFs = false; } catch { /* ignore */ }
    _hidden.delete(id);
    _log('absorb win=' + id + ' via ' + why + ' tray=' + _hidden.size);
    _syncPresence();
}

// ── 收起（● 按钮 → 托盘）──
function _hideToTray(win: BrowserWindow): void {
    const t0 = Date.now();
    try {
        (win as any).__qqqTrayHidAt = Date.now();
        (win as any).__qqqTrayWasMax = win.isMaximized();
        (win as any).__qqqTrayWasFs = win.isFullScreen();
        // ★ 托盘驻留期不节流（Chromium 对 hidden/最小化页把 timer/rAF 压到 1s 级）：
        //   AI 任务/终端/Roam watcher 照常全速跑；revealWindow 负责恢复 true。
        try { win.webContents.setBackgroundThrottling(false); } catch { /* ignore */ }
        // ★ 全屏窗直接藏→显示易黑屏：先退全屏，唤醒时按记忆还原
        try { if (win.isFullScreen()) { win.setFullScreen(false); } } catch { /* ignore */ }
        // ★ 若关闭确认框正弹着：一并收起，唤醒时不留残影
        try { win.webContents.send('qqqide:confirm-close-dismiss', true); } catch { /* ignore */ }
        // ★ 不用 hide()：见文件头铁律——hide 后的窗被外部激活会造出「能看不能点」的假死窗。
        //   最小化 + 摘掉任务栏按钮 = 视觉上同样“收进托盘”，但外部只能 SW_RESTORE（正常路径）。
        //   平台门在 sendWindowToTray 里（非 win32 拿不到这个入口）→ 这里不存在第二套 hide() 分支：
        //   留一条 = 将来谁放开平台门，谁就重新踩出假死窗。
        try { win.setSkipTaskbar(true); } catch (e: any) { _log('skipTaskbar failed win=' + win.id + ' ' + ((e && e.message) || e)); }
        win.minimize();
        _hidden.add(win.id);
        _log('hide win=' + win.id + ' tray=' + _hidden.size + ' ' + (Date.now() - t0) + 'ms');
    } catch (e: any) {
        _log('hide failed win=' + (win && win.id) + ' ' + ((e && e.message) || e));
        try { _hidden.delete(win.id); } catch { /* ignore */ }
    }
}

function _balloonOnce(): void {
    if (_balloonShown || !_tray || _tray.isDestroyed()) { return; }
    _balloonShown = true;
    try {
        const icon = _iconImage();
        _tray.displayBalloon({
            title: _label('main.tray.balloonTitle', 'qd (qqqide) 仍在运行'),
            content: _label('main.tray.balloonBody', '窗口已收进托盘。单击托盘图标可唤回，右键可退出。'),
            ...(icon ? { icon } : {}),
        });
    } catch { /* Win10+ 焦点助手可能吞掉：静默，按钮提示与菜单兜底 */ }
}

/**
 * 收进托盘（唯一入口：标题栏 ● 钮 → IPC → 这里）。
 * 返回诚实结果：建不起图标 → 窗口已经亮回、reason 说明原因（调用方如实上屏）。
 */
export function sendWindowToTray(win: BrowserWindow | null): { ok: boolean; reason?: string } {
    if (!win || win.isDestroyed()) { return { ok: false, reason: 'no-window' }; }
    if (_quitting) { return { ok: false, reason: 'quitting' }; }
    if (process.platform !== 'win32') { return { ok: false, reason: 'unsupported-platform' }; }
    if (!_isMainWindow(win)) { return { ok: false, reason: 'not-main-window' }; }
    if (_hidden.has(win.id)) { return { ok: true } };            // 幂等
    try {
        // ★ 原生模态对话框在场 → 窗口被禁用：此时收起会把用户困在看不见的对话框上
        if (!win.isEnabled()) { return { ok: false, reason: 'modal-open' }; }
    } catch { /* ignore */ }
    _hideToTray(win);
    if (!_hidden.has(win.id)) { return { ok: false, reason: 'hide-failed' }; }
    // ★ 顺序铁律：先收起（上一步），后建图标（这一拍）。建不起来 = _syncPresence 里的回滚
    //   （窗口全部亮回 + 全窗如实告警），这里只把真相回给调用方。
    _syncPresence();
    if (!_trayOk) { return { ok: false, reason: _trayErr || 'tray-unavailable' }; }
    return { ok: true };
}

/** 真退出 / 系统会话结束标记：此后 ● 钮一律拒绝收窗 */
export function markAppQuitting(reason: string): void {
    if (_quitting) { return; }
    _quitting = true;
    _log('quit-intent (' + reason + ')');
}

/** 退出意图（系统关机/注销 / quitAll / before-quit 都会打标）。
 *  ★ close 链必须查它：关机到达的 close 若还去弹确认框，会把系统关机卡在这里。 */
export function isAppQuitting(): boolean { return _quitting; }

// ── 悬停浮层：托盘图标上方就地弹出的「托盘窗列表」──
// 为什么是轮询：Electron 的 Tray 只有 mac 才发 mouse-enter，Windows 侧只能
//   光标点 + tray.getBounds() 命中测试（取不到矩形就整体让位给菜单兜底）。
const POPUP_W = 292;
const POPUP_ROW_H = 26;
const POPUP_PAD = 5;
const POPUP_MAX_ROWS = 12;
const POPUP_GAP = 2;          // 浮层与图标之间的空气（贴紧 = 视觉上属于这个图标）
const RECT_TTL_MS = 800;      // 图标矩形缓存（移动任务栏/换分辨率 → 最多 0.8s 自愈）
const PRESENCE_LINGER_MS = 1200;  // 最后一个托盘窗被唤回后，图标再驻留这么久才撤（防抖动/防「刚点完就没」）
const HOVER_POLL_MS = 50;     // 光标采样
const ABSORB_POLL_MS = 1000;  // 事件兜底巡检（show/restore 事件之外的保险，1s 足够）
const HOVER_DWELL_MS = 60;    // 驻留判定（防路过误弹，同时不许拖沓）
const HOVER_LEAVE_MS = 300;   // 离开宽限（够从图标走到浮层）

function _esc(s: string): string {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _cacheRect(b: any): void {
    try {
        if (b && b.width > 0 && b.height > 0) {
            _lastRect = { x: b.x, y: b.y, width: b.width, height: b.height };
            _rectCache = _lastRect;
            _rectAt = Date.now();
        }
    } catch { /* ignore */ }
}

/** 图标原始矩形。Windows 的 Shell_NotifyIconGetRect 在 Win11 溢出区可能返空，
 *  此时退回最近一次点击事件回填的矩形；两者皆无 = 悬停通道不可用（菜单兜底）。
 *  ★ 空结果同样受 TTL 约束（负缓存）：否则每拍 50ms 都要发一次 Shell_NotifyIconGetRect —— 取不到矩形的
 *    机器上就是 20 次/秒的系统调用。 */
function _trayRaw(): Electron.Rectangle | null {
    const now = Date.now();
    if (now - _rectAt < RECT_TTL_MS) { return _rectCache || _lastRect; }
    let b: Electron.Rectangle | null = null;
    try { if (_tray && !_tray.isDestroyed()) { b = _tray.getBounds(); } } catch { b = null; }
    _rectAt = now;
    if (b && b.width > 0 && b.height > 0) {
        _rectCache = b;
        _lastRect = b;
        return b;
    }
    _rectCache = null;
    return _lastRect;
}

/** 命中测试矩形（含 3px 宽容边） */
function _trayRect(): Electron.Rectangle | null {
    const b = _trayRaw();
    if (!b) { return null; }
    return { x: b.x - 3, y: b.y - 3, width: b.width + 6, height: b.height + 6 };
}

function _hoverAvailable(): boolean {
    if (process.platform !== 'win32') { return false; }
    return !!_trayRaw();
}

function _inRect(p: Electron.Point, r: Electron.Rectangle): boolean {
    return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

function _popupVisible(): boolean {
    try { return !!(_popup && !_popup.isDestroyed() && _popup.isVisible()); } catch { return false; }
}

function _popupRect(): Electron.Rectangle | null {
    if (!_popupVisible()) { return null; }
    try {
        const b = (_popup as BrowserWindow).getBounds();
        return { x: b.x - 4, y: b.y - 4, width: b.width + 8, height: b.height + 8 };
    } catch { return null; }
}

function _popupHtml(rows: string): string {
    const dark = nativeTheme.shouldUseDarkColors;
    const bg = dark ? '#2b2b2b' : '#fbfbfb';
    const bd = dark ? '#3f3f3f' : '#dcdcdc';
    const fg = dark ? '#e4e4e4' : '#262626';
    const hv = dark ? '#3d342c' : '#f0e2d4';      // 暖色高亮（全仓禁蓝）
    const hvfg = dark ? '#ffffff' : '#141414';
    const sb = dark ? '#555555' : '#c9c9c9';
    const xbg = dark ? '#8f3b3b' : '#dc322f';     // 行尾 × 悬停底（同主题红）
    const cap = POPUP_MAX_ROWS * POPUP_ROW_H;
    return '<!doctype html><html><head><meta charset="utf-8">'
        + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">'
        + '<style>'
        + 'html,body{margin:0;padding:0;background:transparent;overflow:hidden;'
        + 'font:12px/1.4 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;'
        + '-webkit-user-select:none;user-select:none;cursor:default}'
        + '#box{box-sizing:border-box;border:1px solid ' + bd + ';border-radius:6px;background:' + bg + ';'
        + 'padding:' + POPUP_PAD + 'px;height:100vh;box-shadow:0 6px 22px rgba(0,0,0,.22);overflow:hidden}'
        + '#list{max-height:' + cap + 'px;overflow-y:auto;overflow-x:hidden}'
        + '#list::-webkit-scrollbar{width:8px}'
        + '#list::-webkit-scrollbar-thumb{background:' + sb + ';border-radius:4px}'
        + '#list::-webkit-scrollbar-track{background:transparent}'
        + '.it{display:flex;align-items:center;height:' + POPUP_ROW_H + 'px;padding:0 5px 0 8px;border-radius:4px;'
        + 'color:' + fg + ';white-space:nowrap}'
        + '.it:hover{background:' + hv + ';color:' + hvfg + '}'
        + '.nm{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
        + '.x{flex:0 0 auto;width:18px;height:18px;margin-left:6px;border-radius:3px;display:flex;'
        + 'align-items:center;justify-content:center;font-size:11px;line-height:1;opacity:.45}'
        + '.x:hover{opacity:1;background:' + xbg + ';color:#fff}'
        + '</style></head><body><div id="box"><div id="list">' + rows + '</div></div>'
        + '<script>'
        + 'document.addEventListener("mousedown",function(e){'
        // ★ 行尾 × 先分流：否则「点 ×」会被当成「点了这一行」（先亮窗再关，看着像闪一下）
        + 'var x=null,n=e.target;'
        + 'while(n&&n.getAttribute){if(n.getAttribute("data-x")!==null){x=n.getAttribute("data-x");break}n=n.parentNode}'
        + 'if(x!==null){e.preventDefault();try{window.qqqTrayPopup.kill(parseInt(x,10))}catch(_){}return}'
        + 'var m=e.target;while(m&&m.getAttribute&&m.getAttribute("data-i")===null){m=m.parentNode}'
        + 'if(m&&m.getAttribute){try{window.qqqTrayPopup.pick(parseInt(m.getAttribute("data-i"),10))}catch(_){}}'
        + '},true);'
        + 'document.addEventListener("contextmenu",function(e){e.preventDefault();try{window.qqqTrayPopup.close()}catch(_){}});'
        + '</script></body></html>';
}

function _createPopup(): BrowserWindow | null {
    if (_popup && !_popup.isDestroyed()) { return _popup; }
    try {
        const dark = nativeTheme.shouldUseDarkColors;
        const w = new BrowserWindow({
            width: POPUP_W,
            height: POPUP_ROW_H * 3,
            show: false,
            frame: false,
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            focusable: false,            // ★ 悬停浮层永不夺焦：用户可能正在别的程序里打字
            hasShadow: true,
            backgroundColor: dark ? '#2b2b2b' : '#fbfbfb',
            webPreferences: {
                preload: path.join(__dirname, 'tray-popup-preload.js'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: false,
                devTools: false,
                spellcheck: false,
            },
        });
        _popup = w;
        _popupBroken = false;      // 建得起来就清掉上次的失败标记（否则菜单永远多出一份窗口列表）
        try { w.webContents.on('will-navigate', (e: any) => { try { e.preventDefault(); } catch { /* ignore */ } }); } catch { /* ignore */ }
        try { w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch { /* ignore */ }
        try {
            w.webContents.on('did-finish-load', () => {
                _popupReady = true;
                if (!_popupPendingShow) { return; }
                _popupPendingShow = false;
                if (_wantShow) { _doShowPopup(); }
            });
        } catch { /* ignore */ }
        try { w.on('closed', () => { _popup = null; _popupReady = false; _wantShow = false; _popupIds = []; _popupSig = ''; }); } catch { /* ignore */ }
        if (!_themeHooked) {
            _themeHooked = true;
            try {
                nativeTheme.on('updated', () => {
                    _popupSig = '';
                    if (_popupVisible()) { _hidePopup(); }
                });
            } catch { /* ignore */ }
        }
        return w;
    } catch (e: any) {
        _log('popup create failed: ' + ((e && e.message) || e));
        _popup = null;
        _popupBroken = true;      // 浮层建不起来 → 右键菜单接管窗口列表
        return null;
    }
}

/** 预热：托盘一就位就把浮层壳与渲染进程建好（隐藏）。首次悬停不再付建窗+冷渲染的账。 */
function _prewarmPopup(): void {
    if (process.platform !== 'win32' || !_trayOk) { return; }
    if (_popup && !_popup.isDestroyed()) { return; }
    const w = _createPopup();
    if (!w) { return; }
    if (!_popupSig) {
        _popupSig = 'warm';
        try {
            w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(_popupHtml('')));
        } catch { /* ignore */ }
    }
    _log('popup prewarmed');
}

function _destroyPopup(): void {
    _popupPendingShow = false;
    _popupReady = false;
    _wantShow = false;
    _filling = false;
    _popupSig = '';
    _popupIds = [];
    try { if (_popup && !_popup.isDestroyed()) { _popup.destroy(); } } catch { /* ignore */ }
    _popup = null;
}

function _placePopup(): void {
    if (!_popup || _popup.isDestroyed()) { return; }
    const r = _trayRaw();
    if (!r) { return; }
    let disp = screen.getPrimaryDisplay();
    try { disp = screen.getDisplayMatching(r); } catch { /* ignore */ }
    const wa = disp.workArea;
    const h = _popupH || (POPUP_ROW_H * 3 + POPUP_PAD * 2 + 2);
    // 水平：浮层中心对齐图标中心（图标本身就是锚点）；真被屏边挡住才钳回工作区
    let x = Math.round(r.x + r.width / 2 - POPUP_W / 2);
    x = Math.max(wa.x + 4, Math.min(x, wa.x + wa.width - POPUP_W - 4));
    // 垂直：图标在下半屏 → 向上展开，否则向下。向上展开时恒贴「图标上缘」与「工作区下缘」中
    //   更靠上的一条并留 2px 空气（底部任务栏的图标本就落在 workArea 之外）。
    const above = (r.y + r.height / 2) > (wa.y + wa.height / 2);
    let y: number;
    if (above) {
        y = Math.min(r.y - POPUP_GAP - h, wa.y + wa.height - POPUP_GAP - h);
        y = Math.max(wa.y + 4, y);
    } else {
        y = r.y + r.height + POPUP_GAP;
        if (y + h > wa.y + wa.height - 4) { y = wa.y + wa.height - h - 4; }
    }
    try { _popup.setBounds({ x: x, y: y, width: POPUP_W, height: h }); } catch { /* ignore */ }
}

function _doShowPopup(): void {
    if (!_popup || _popup.isDestroyed()) { return; }
    _placePopup();
    try { _popup.showInactive(); } catch { /* ignore */ }
}

/** 只换列表 DOM（不重新导航）：预热过的浮层上实测 10~20ms 完成，重载 data URL 要 ~180ms。 */
function _applyRows(rows: string, done: () => void): void {
    const w = _popup;
    if (!w || w.isDestroyed()) { done(); return; }
    const js = 'try{(function(){var l=document.getElementById("list");'
        + 'if(l){l.innerHTML=' + JSON.stringify(rows) + ';l.scrollTop=0;}})()}catch(e){}';
    try {
        w.webContents.executeJavaScript(js, true).then(() => done(), () => done());
    } catch { done(); }
}

/** 弹列表（只列托盘窗；预热过 = 只换 DOM 再亮；从未加载过 = 导航一次） */
function _showPopup(): void {
    if (_menuOpen || !_trayRect() || _filling) { return; }
    const wins = _trayWindows();
    if (!wins.length) { return; }
    if (_popupVisible()) { return; }
    const w0 = _createPopup();
    if (!w0) { return; }
    _wantShow = true;
    _popupIds = wins.map((w) => w.id);
    const shown = Math.min(wins.length, POPUP_MAX_ROWS);
    _popupH = shown * POPUP_ROW_H + POPUP_PAD * 2 + 2;
    const rows = wins.map((w, i) => {
        const t = _esc(_winLabel(w));
        // 禁挂 title：悬停行不再弹系统提示框（会盖住相邻行）
        return '<div class="it" data-i="' + i + '"><span class="nm">' + t + '</span>'
            + '<span class="x" data-x="' + i + '">&#x2715;</span></div>';
    }).join('');
    const sig = (nativeTheme.shouldUseDarkColors ? 'd' : 'l') + '|' + wins.map((w) => w.id + '\u0000' + _winLabel(w)).join('\u0001');
    if (sig === _popupSig) { _doShowPopup(); return; }
    _popupSig = sig;
    if (_popupReady) {
        _filling = true;
        _applyRows(rows, () => { _filling = false; if (_wantShow) { _doShowPopup(); } });
        return;
    }
    _popupPendingShow = true;
    try { w0.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(_popupHtml(rows))); } catch {
        _popupPendingShow = false;
    }
}

function _hidePopup(): void {
    _wantShow = false;
    _cancelShow();
    _cancelHide();
    try { if (_popup && !_popup.isDestroyed() && _popup.isVisible()) { _popup.hide(); } } catch { /* ignore */ }
}

function _cancelShow(): void { _wantShow = false; if (_hoverDwell) { clearTimeout(_hoverDwell); _hoverDwell = null; } }
function _cancelHide(): void { if (_hoverLeave) { clearTimeout(_hoverLeave); _hoverLeave = null; } }

function _armShow(): void {
    if (_hoverDwell || _popupVisible()) { return; }
    _hoverDwell = setTimeout(() => { _hoverDwell = null; _showPopup(); }, HOVER_DWELL_MS);
    try { (_hoverDwell as any).unref?.(); } catch { /* ignore */ }
}

function _armHide(): void {
    if (_hoverLeave) { return; }
    _hoverLeave = setTimeout(() => { _hoverLeave = null; _hidePopup(); }, HOVER_LEAVE_MS);
    try { (_hoverLeave as any).unref?.(); } catch { /* ignore */ }
}

/** 巡检吸收（事件兜底）：托盘窗若已经不在最小化/不可见态，说明它被外部还原回屏幕了。
 *  等 1.2s 让最小化落定再判（避免刚 minimize 的瞬态误清）。
 *  ★ 独立 1s 定时器（原先挂在 50ms 光标采样里）：它只兜 show/restore 事件漏网，不需要 20Hz；
 *    一轮只取一次窗口表，不再每个托盘窗各调一次 BrowserWindow.getAllWindows()。 */
function _absorbRestored(): void {
    if (!_hidden.size) { return; }
    const now = Date.now();
    const wins = _mainWindows();
    for (const id of Array.from(_hidden)) {
        const w = wins.find((x) => x.id === id) || null;
        if (!w) { _hidden.delete(id); _syncPresence(); continue; }
        const hidAt = Number((w as any).__qqqTrayHidAt || 0);
        if (hidAt && now - hidAt < 1200) { continue; }
        // 收起手段恒为 minimize（非 win32 不提供该功能）→ 判据只有一条
        if (w.isVisible() && !w.isMinimized()) { _absorb(id, 'poll'); }
    }
}

function _hoverTick(): void {
    try {
        const tr = _trayRect();
        if (!tr) { _hidePopup(); return; }             // 矩形未知 = 悬停通道不可用（菜单兜底补列表）
        const cur = screen.getCursorScreenPoint();
        if (_inRect(cur, tr)) {
            _cancelHide();
            if (!_menuOpen) { _armShow(); }
            return;
        }
        _cancelShow();
        const pr = _popupRect();
        if (pr && _inRect(cur, pr)) { _cancelHide(); return; }
        if (_popupVisible()) { _armHide(); }
    } catch { /* ignore */ }
}

function _startHoverWatch(): void {
    if (_hoverPoll) { return; }
    if (process.platform !== 'win32') { return; }
    _hoverPoll = setInterval(_hoverTick, HOVER_POLL_MS);
    try { (_hoverPoll as any).unref?.(); } catch { /* ignore */ }
    _absorbPoll = setInterval(_absorbRestored, ABSORB_POLL_MS);
    try { (_absorbPoll as any).unref?.(); } catch { /* ignore */ }
}

function _stopHoverWatch(): void {
    if (_hoverPoll) { clearInterval(_hoverPoll); _hoverPoll = null; }
    if (_absorbPoll) { clearInterval(_absorbPoll); _absorbPoll = null; }
    _cancelShow();
    _cancelHide();
}

// ── 托盘图标本身 ──
function _buildMenu(): Menu {
    const items: MenuItemConstructorOptions[] = [];
    const tray = _trayWindows();
    // ★ 窗口列表归悬停浮层；只有悬停通道不可用（非 win32 / 取不到图标矩形 / 浮层建不起来）
    //   时才在菜单里补回来——绝不出现「列表无处可看」
    if ((!_hoverAvailable() || _popupBroken) && tray.length) {
        for (const w of tray) {
            items.push({
                label: _winLabel(w),
                click: () => { revealWindow(w); },
            });
        }
        items.push({ type: 'separator' });
    }
    items.push({
        label: _label('main.tray.showAll', '显示全部窗口'),
        enabled: tray.length > 0,
        click: () => { revealAllWindows(); },
    });
    items.push({
        label: _label('main.tray.newWindow', '新建窗口'),
        click: () => { try { if (_deps) { _deps.onNewWindow(); } } catch { /* ignore */ } },
    });
    // ★ 更新已就绪（C 启动器在下次启动做原子交换；托盘只如实提示 + 提供退出入口）
    if (_swapReady()) {
        items.push({ type: 'separator' });
        items.push({
            label: _label('main.tray.updateReady', '更新已就绪 · 退出后生效'),
            click: () => { _doQuit('tray-update'); },
        });
    }
    items.push({ type: 'separator' });
    items.push({
        label: _label('main.tray.quit', '退出 qd (qqqide)'),
        click: () => { _doQuit('tray-quit'); },
    });
    return Menu.buildFromTemplate(items);
}

function _swapReady(): boolean {
    try {
        if (!_deps) { return false; }
        return fs.existsSync(path.join(_deps.root, '.swap-ready'));
    } catch { return false; }
}

function _doQuit(reason: string): void {
    markAppQuitting(reason);
    try { if (_deps) { _deps.onQuitAll(); } } catch { /* ignore */ }
}

// ★ 右键菜单不用 setContextMenu（系统自动弹出的那份可能是上一次的旧窗口列表）：
//   每次右键现建现弹 → 窗口列表/更新状态恒新鲜
function _popupMenu(): void {
    if (!_tray || _tray.isDestroyed()) { return; }
    try {
        const menu = _buildMenu();
        _menuOpen = true;
        try { menu.on('menu-will-close', () => { setTimeout(() => { _menuOpen = false; }, 180); }); } catch { /* ignore */ }
        _tray.popUpContextMenu(menu);
    } catch { _menuOpen = false; }
    // popUpContextMenu 在 Windows 上是阻塞式（菜单关闭才返回）→ 返回即解禁悬停，
    // 不依赖 menu-will-close 是否送达（漏一次 = 悬停永久失灵）
    setTimeout(() => { _menuOpen = false; }, 180);
}


function _createTray(): boolean {
    if (_tray && !_tray.isDestroyed()) { _trayOk = true; return true; }
    const img = _iconImage();
    if (!img || img.isEmpty()) {
        _trayOk = false;
        _trayErr = 'icon-missing';
        _log('create failed: icon missing');
        return false;
    }
    const t0 = Date.now();
    try {
        _tray = new Tray(img);
        _trayOk = true;
        _trayErr = '';
        _tray.on('click', (_e: any, b: any) => {
            _cacheRect(b);
            _hidePopup();
            revealMostRecentWindow();
        });
        _tray.on('double-click', (_e: any, b: any) => {
            _cacheRect(b);
            _hidePopup();
            revealAllWindows();
        });
        _tray.on('right-click', (_e: any, b: any) => {
            _cacheRect(b);
            _hidePopup();
            _popupMenu();
        });
        _startPatrol();
        _startHoverWatch();
        // 预热浮层（托盘就位 1.5s 后、空闲时建）
        const warm = setTimeout(_prewarmPopup, 1500);
        try { (warm as any).unref?.(); } catch { /* ignore */ }
        _log('created (platform=' + process.platform + ') build+create=' + (Date.now() - t0) + 'ms');
        return true;
    } catch (e: any) {
        _trayOk = false;
        _trayErr = 'create-failed: ' + ((e && e.message) || e);
        _log('create failed: ' + _trayErr);
        try { if (_tray) { _tray.destroy(); } } catch { /* ignore */ }
        _tray = null;
        return false;
    }
}

function _destroyTray(): void {
    if (_presenceTimer) { clearTimeout(_presenceTimer); _presenceTimer = null; }
    _stopHoverWatch();
    _destroyPopup();
    _menuOpen = false;
    _rectCache = null;      // 图标已撤销：旧矩形立即作废（重建后重新问系统）
    _lastRect = null;
    _rectAt = 0;
    try { if (_tray && !_tray.isDestroyed()) { _tray.destroy(); } } catch { /* ignore */ }
    _tray = null;
    _trayOk = false;
    if (_patrol) { clearInterval(_patrol); _patrol = null; }
    _log('destroyed');
}

/** 最后一个主窗已销毁：先收浮层；若整机再没有别的窗口（播放器窗之类仍存则放行），
 *  补一次真退出——等价于 window-all-closed 的语义，不让预热窗把退出拦下来。 */
function _afterLastMainClosed(): void {
    try {
        if (_mainWindows().length) { return; }
        _destroyPopup();
        const rest = BrowserWindow.getAllWindows().filter((w) => { try { return !w.isDestroyed(); } catch { return false; } });
        if (!rest.length && process.platform !== 'darwin') {
            _log('last main window closed → quit (popup dropped)');
            try { app.quit(); } catch { /* ignore */ }
        }
    } catch { /* ignore */ }
}

/** 托盘在场条件 = 仍有托盘窗（没有窗口收进去就永不显示图标）。
 *  最后一个托盘窗被唤回后宽限 PRESENCE_LINGER_MS 再撤（防反复藏/唤造成图标抖动）。
 *  ★ 这里也是「托盘建不起来」的唯一兜底点：藏了却建不出图标 = 失联，必须当场亮回 + 告警。 */
function _syncPresence(): void {
    if (_rollingBack) { return; }        // 回滚中（见 _rollbackHidden）：不再触发建图标/再回滚
    const need = _hidden.size > 0;
    if (need) {
        if (_presenceTimer) { clearTimeout(_presenceTimer); _presenceTimer = null; }
        if (_createTray()) { _balloonOnce(); } else { _rollbackHidden(); }
        return;
    }
    if (!_tray) { return; }
    if (_presenceTimer) { return; }
    _presenceTimer = setTimeout(() => {
        _presenceTimer = null;
        if (_hidden.size > 0) { _createTray(); return; }
        _destroyTray();
    }, PRESENCE_LINGER_MS);
    try { (_presenceTimer as any).unref?.(); } catch { /* ignore */ }
}

/** 全窗广播「托盘不可用」（渲染层如实上屏，禁静默） */
function _notifyUnavailable(reason: string): void {
    for (const w of BrowserWindow.getAllWindows()) {
        try {
            if (!w.isDestroyed() && !w.webContents.isDestroyed()) { w.webContents.send('qqqide:tray:failed', { reason: reason }); }
        } catch { /* ignore */ }
    }
}

/** ★ 兜底铁律：托盘建不起来 = 绝不允许把窗口留在托盘里（藏了又没出口 = 失联）。
 *  全部亮回 + 全窗如实告警——没有开关可回滚了，答案只能是「当场不藏」。
 *  ★ 回滚期间禁再进 _syncPresence：revealWindow 会回调它 → 建图标又失败 → 再回滚，
 *    同一批窗被反复告警（递归）。回滚自己就是那次收敛，收尾统一调一次。 */
let _rollingBack = false;
function _rollbackHidden(): void {
    if (_rollingBack || !_hidden.size) { return; }
    _rollingBack = true;
    const reason = _trayErr || 'tray-unavailable';
    _trayOk = false;
    _log('tray unavailable → rollback hide(s): ' + reason);
    _notifyUnavailable(reason);
    try {
        for (const id of Array.from(_hidden)) {
            const w = _mainWindows().find((x) => x.id === id) || null;
            if (w) { revealWindow(w); } else { _hidden.delete(id); }
        }
    } finally { _rollingBack = false; }
    _syncPresence();
}

// ★ 巡检兜底：图标对象被系统/宿主弄死（非 explorer 重启那类——那由 Electron 的 TaskbarCreated 自愈）
//   → 幂等重建。判据只用 isDestroyed（矩形不可作判据：Win11 溢出区矩形恒空 = 假阳）。
//   ★ 最终失联兜底 = 二次启动：桌面/开始菜单再点一次图标 → second-instance → revealMostRecentWindow。
function _startPatrol(): void {
    if (_patrol) { return; }
    _patrol = setInterval(() => {
        try {
            if (_tray && !_tray.isDestroyed()) { return; }
            _tray = null;
            _trayOk = false;
            _syncPresence();      // 无托盘窗就不再重建（按需在场）
            if (_hidden.size > 0 && !_trayOk) { _log('patrol: tray gone and rebuild failed (tray=' + _hidden.size + ')'); }
        } catch { /* ignore */ }
    }, 60 * 1000);
    try { (_patrol as any).unref?.(); } catch { /* ignore */ }
}

// ── IPC（本域唯一注册点）──
function _registerIpc(): void {
    if (_ipcDone) { return; }
    _ipcDone = true;
    // 悬停浮层回执：行号 → 亮该窗（id 快照按弹层时刻抓，行号与窗口一一对应）
    ipcMain.on('qqqide:tray-popup:pick', (_e: any, i: any) => {
        const id = _popupIds[Number(i) || 0];
        _hidePopup();
        if (!id) { return; }
        const w = _mainWindows().find((x) => x.id === id) || null;
        revealWindow(w);
    });
    // 行尾 ×：先亮出来（否则确认框画在看不见的窗上）→ 再走与 ✕ 同一条关闭确认链
    ipcMain.on('qqqide:tray-popup:kill', (_e: any, i: any) => {
        const id = _popupIds[Number(i) || 0];
        _hidePopup();
        if (!id) { return; }
        const w = _mainWindows().find((x) => x.id === id) || null;
        if (!w) { return; }
        revealWindow(w);
        try { if (_deps) { _deps.onRequestClose(w); } } catch { /* ignore */ }
    });
    ipcMain.on('qqqide:tray-popup:close', () => { _hidePopup(); });
}

// ── 初始化 ──
export async function initTray(deps: TrayDeps): Promise<void> {
    _deps = deps;
    _registerIpc();
    // 焦点历史（唤回「最近一个」的依据；与 player-host 的选窗历史互不干涉）
    try {
        app.on('browser-window-focus', (_e, w) => {
            try { if (w && !w.isDestroyed() && _isMainWindow(w as BrowserWindow)) { _lastMainId = w.id; } } catch { /* ignore */ }
        });
        app.on('browser-window-created', (_e, w) => {
            const wid = w.id;
            try {
                w.on('closed', () => { _hidden.delete(wid); _syncPresence(); _afterLastMainClosed(); });
                w.on('show', () => { _absorb(wid, 'show'); _syncPresence(); });
                // ★ 外部还原（编队热键/第三方工具）也要吸收：否则窗口回来了托盘还挂着
                w.on('restore', () => { _absorb(wid, 'restore'); });
                // ★ 预热浮层是一个真实 BrowserWindow——最后一个主窗真正关闭时必须一并收掉，
                //   否则 window-all-closed 永不触发（进程无主残留）。用 close（早于销毁）而不是 closed。
                w.on('close', () => {
                    try {
                        const others = _mainWindows().filter((x) => x !== w && !x.isDestroyed() && x.isVisible());
                        if (!others.length && _hidden.size === 0) { _destroyPopup(); }
                    } catch { /* ignore */ }
                });
            } catch { /* ignore */ }
        });
    } catch { /* ignore */ }

    // ★ 启动即无托盘窗 → 不建图标（按需在场）：用户点 ● 才现建现用
         _log('init done tray=absent');
}

/** 退出收尾（主进程 before-quit 调用）：先标记放行再销毁图标 */
export function shutdownTray(): void {
    markAppQuitting('shutdown');
    _destroyTray();
}
