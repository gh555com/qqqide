// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// squad-manager.ts — 窗口编队 OS 级唯一真理源 (%LOCALAPPDATA%/qqqide/squads.json)
//
// 语义 (2026-08-08 定案):
//   · 编队 = 窗口（非启动包路径）。8 槽位顺序: 1 2 q w a s z x。
//   · 窗口创建即按序认领最近空闲槽位；关闭即释放；>8 窗口无编队、不可召回。
//   · 窗口标题 = {squad}■{主文件夹名}（无编队则纯文件夹名）— 主进程唯一标题权威。
//   · 召唤: py-broker (pynput, Space+key) 读 squads.json → 校验 hwnd/pid → 前置激活。
//   · 写入: 仅 Electron 主进程单写入者，tmp+rename 原子落盘；py-broker 只读。
//   · 陈旧回收: 同进程按 winId 精确校验（BrowserWindow.fromId）；跨进程按 pid 存活。
//   · 广播: 状态变更 → 'qqqide:squad:changed' → 各窗口重新 get（秒同步标题+按钮）。
//   · ★ 跨实例中心大脑（2026-08-10）: 认领=读-改-写非原子 → dev+绿色包同跑并发认领同槽
//     时 LWW 只保证后写者赢，败者内存与磁盘分裂（按钮/下拉/标题全部各说各话）。
//     修复: ① 写后验证+重试（claim/set 写盘后立即回读确认槽位仍属自己）② fs.watch 目录
//     监听 squads.json（gaea-process 状态文件同款: 200ms 防抖 + error 指数退避重建 1s→30s
//     + 30s 兜底 poll）→ 外部写盘即时 _loadFresh → 窗口失去槽位自动重认领空闲槽 →
//     标题/按钮/下拉秒纠正并广播 ③ tmp 名 pid 后缀防双写互踩 ④ getSquadState 强刷磁盘。
//   · ★ .prev 恢复链（2026-08-10 F18）: 全项目最后一块持久化缺口。写前轮换（主文件完好
//     才轮换，损坏不覆盖既有 .prev）+ 读路径两级恢复链 主文件→.prev（损坏自动回退上一
//     完好版，不直接建空库），与 goods 库三级防线同款（铁律 8.2）。
// ============================================================================

import { BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getOsBaseDir } from './portable-paths';
import { isWindowHiddenInTray, revealWindow } from './tray';

export const SQUAD_ORDER = ['1', '2', 'q', 'w', 'a', 's', 'z', 'x'];

const TITLE_PREFIX_RE = /^[1-2qwaszx]\u25A0/;

// ★ 存活心跳窗口（2026-08-20 自动公证机构）: 窗口活着 → 30s poll 心跳刷 ts；
//   ts 超过该阈值且 pid 活 → 判定窗口已亡（释放事件丢失/被合并复活）→ 可回收。
//   90s = 3 个心跳周期，休眠唤醒误判由 watcher 自愈纠正（标题/重认领）。
const SQUAD_STALE_MS = 90_000;

interface SquadEntry {
    winId: number;
    hwnd: string;   // 字符串存储，防 64 位精度丢失
    pid: number;
    folder: string;
    title: string;
    ts: number;
}

interface SquadRegistry {
    version: 1;
    updatedAt: number;
    slots: Record<string, SquadEntry | null>;
}

let _cache: SquadRegistry | null = null;

function registryPath(): string {
    // ★ 探针/测试覆盖（QQQIDE_COPY_TX 同款先例）：QQQIDE_SQUADS_FILE 指向替身文件时零污染真实注册表
    const ov = process.env.QQQIDE_SQUADS_FILE;
    if (ov) {
        try { fs.mkdirSync(path.dirname(ov), { recursive: true }); } catch { /* ignore */ }
        return ov;
    }
    const dir = path.join(getOsBaseDir(), 'qqqide');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    return path.join(dir, 'squads.json');
}

function _empty(): SquadRegistry {
    const slots: Record<string, SquadEntry | null> = {};
    for (const k of SQUAD_ORDER) { slots[k] = null; }
    return { version: 1, updatedAt: Date.now(), slots };
}

function _load(): SquadRegistry {
    if (_cache) { return _cache; }
    try {
        const j = JSON.parse(fs.readFileSync(registryPath(), 'utf-8'));
        if (j && j.version === 1 && j.slots && typeof j.slots === 'object') { _cache = j; return j; }
    } catch { /* 缺失/损坏 → 重建空注册表 */ }
    _cache = _empty();
    return _cache;
}

/** 读磁盘原始内容（不碰 _cache）；失败返回 null
 *  ★ 两级恢复链（2026-08-10 F18）: 主文件损坏 → 自动回退 .prev（上一完好版），
 *  双损才返回 null（调用方各自兜底: _loadFresh 保留内存态 / watcher 等下次事件） */
function _readDisk(): SquadRegistry | null {
    const p = registryPath();
    for (const f of [p, p + '.prev']) {
        try {
            const j = JSON.parse(fs.readFileSync(f, 'utf-8'));
            if (j && j.version === 1 && j.slots && typeof j.slots === 'object') { return j; }
        } catch { /* ignore */ }
    }
    return null;
}

/** 写前 .prev 轮换（2026-08-10 F18）: 主文件完好才轮换（.prev 恒为上一完好版）；
 *  主文件缺失/损坏 → 跳过，绝不把损坏内容覆盖到既有 .prev 上 */
function _rotatePrev(): void {
    const p = registryPath();
    try {
        const stat = fs.statSync(p);
        if (!stat.isFile()) { return; }
        JSON.parse(fs.readFileSync(p, 'utf-8')); // 完好性校验
        fs.copyFileSync(p, p + '.prev');
    } catch { /* 缺失/损坏 → 不轮换，保留既有 .prev */ }
}

function _loadFresh(): SquadRegistry {
    const disk = _readDisk();
    if (disk) { _cache = disk; return disk; }
    if (_cache) { return _cache; } // 磁盘读失败 → 保留内存态，绝不整库清空
    _cache = _empty();
    return _cache;
}

/** 槽位级写前合并（合并三律唯一实现；_save 与单元测试共用——isStale/selfPid 注入以便脱离 Electron 测试）:
 *   ① 双方皆有 → ts 新者胜（平局归我）；胜者已陈旧（pid 亡 / 心跳超时）→ 直接落 null（陈旧即焚）
 *   ② 仅我有（磁盘无）→ 磁盘说该槽无人占 = 唯一真理：本实例活窗条目重新断言（刷心跳）；
 *      其余（他实例已释放残留 / 本实例已死窗口）→ 清除（旧实现此分支不处理 → 他实例释放的槽
 *      被本实例陈旧内存态复活回写 ——「关闭窗口后 w 被占用」实锤根因）
 *   ③ 仅磁盘有 → 他实例条目且未陈旧 → 恢复；本实例条目（已释放）→ 不再复活 */
export function _mergeSlotsForSave(
    reg: SquadRegistry,
    diskRaw: unknown,
    selfPid: number,
    isStale: (e: SquadEntry) => boolean
): void {
    const j = diskRaw as { version?: number; slots?: Record<string, SquadEntry | null> } | null;
    if (!(j && j.version === 1 && j.slots && typeof j.slots === 'object')) { return; }
    for (const k of SQUAD_ORDER) {
        const mine = reg.slots[k];
        const theirs = j.slots[k];
        if (mine && theirs) {
            const winner = (theirs.ts ?? 0) > (mine.ts ?? 0) ? theirs : mine;
            reg.slots[k] = isStale(winner) ? null : winner;
        } else if (mine && !theirs) {
            if (mine.pid === selfPid && !isStale(mine)) {
                mine.ts = Date.now();
                reg.slots[k] = mine;
            } else {
                reg.slots[k] = null;
            }
        } else if (!mine && theirs) {
            if (theirs.pid !== selfPid && !isStale(theirs)) {
                reg.slots[k] = theirs;
            } else {
                reg.slots[k] = null;
            }
        }
    }
}

/** 写前磁盘合并（2026-08-10 F15 缺口2）: 跨实例（dev+绿色包同跑）防互踩 — 重读磁盘 →
 *  槽位级合并（三律唯一实现 = _mergeSlotsForSave），绝不整库覆盖。
 *  写盘降级链: rename → copyFile → unlink+rename（防 AV/特殊共享句柄令原子替换失败而静默丢更新）。 */
function _save(): boolean {
    const reg = _load();
    reg.updatedAt = Date.now();
    try {
        const j = JSON.parse(fs.readFileSync(registryPath(), 'utf-8'));
        _mergeSlotsForSave(reg, j, process.pid, _isStale);
    } catch { /* 磁盘缺失/损坏 → 内存态直写 */ }
    const p = registryPath();
    _rotatePrev(); // 写前轮换 .prev（F18: 保留上一完好版，磁盘损坏可回退）
    const tmp = p + '.tmp-' + process.pid; // pid 后缀防跨实例双写互踩（固定名会互相覆盖 tmp）
    try {
        fs.writeFileSync(tmp, JSON.stringify(reg, null, 1), 'utf-8');
    } catch {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        return false;
    }
    // 降级链（2026-09-12）: rename 原子替换 → 目标被特殊句柄占用则 copyFile 覆盖 → 最后 unlink+rename。
    // 旧实现 rename 一失败即静默放弃（AV/瞬时锁定）→ 释放/认领丢失却无人知晓。
    try { fs.renameSync(tmp, p); return true; } catch { /* fallthrough */ }
    try { fs.copyFileSync(tmp, p); try { fs.unlinkSync(tmp); } catch { /* ignore */ } return true; } catch { /* fallthrough */ }
    try {
        fs.unlinkSync(p);
        fs.renameSync(tmp, p);
        return true;
    } catch {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        try { console.warn('[squad] registry save failed (all write strategies exhausted)'); } catch { /* ignore */ }
        return false;
    }
}

/** 槽位是否陈旧可回收（自动公证机构 2026-08-20）:
 *  同进程 → winId 精确验证（窗口销毁即 stale，强证明）；
 *  跨进程 → pid 存活 + ts 心跳双条件——pid 活但 ts 超 SQUAD_STALE_MS（窗口已亡、
 *  释放事件丢失/被他实例 _save 合并复活）→ stale 可回收（旧实现只看 pid：
 *  joker 主进程活着而窗口全关 → 槽位永久锁死，无论开多少新窗口都拿不到，实锤）。 */
function _isStale(e: SquadEntry): boolean {
    if (e.pid === process.pid) {
        const win = BrowserWindow.fromId(e.winId);
        return !win || win.isDestroyed();
    }
    try { process.kill(e.pid, 0); } catch { return true; }
    return Date.now() - (e.ts || 0) > SQUAD_STALE_MS;
}

function _hwndOf(win: BrowserWindow): string {
    try {
        const h = win.getNativeWindowHandle();
        if (h && h.length >= 4) {
            return (h.length === 8 ? h.readBigUInt64LE(0) : h.readUInt32LE(0)).toString();
        }
    } catch { /* ignore */ }
    return '0';
}

function _folderName(folder: string): string {
    const f = String(folder || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!f) { return ''; }
    return f.split('/').pop() || f;
}

function _titleText(squad: string | null, name: string): string {
    const n = _folderName(name) || 'qd (qqqide)';
    return squad ? squad + '\u25A0' + n : n;
}

function _stripPrefix(title: string): string {
    return String(title || '').replace(TITLE_PREFIX_RE, '');
}

/** 唯一标题权威：编队/文件夹变化 → 立即刷新 OS 标题 */
function _applyTitle(win: BrowserWindow, squad: string | null, name: string): void {
    if (!win || win.isDestroyed()) { return; }
    try { win.setTitle(_titleText(squad, name)); } catch { /* ignore */ }
}

export function getSquadOf(winId: number): string | null {
    const reg = _load();
    for (const k of SQUAD_ORDER) {
        const e = reg.slots[k];
        // ★ 2026-08-16 winId 跨实例碰撞: BrowserWindow.id 是 per-instance 计数器（dev+绿色包
        // 主窗口都是 1），他实例条目（含死进程残留）会幽灵匹配 → 键盘到 x 显示 a 事故实锤。
        // 必须 pid===process.pid 双条件，winId 单条件匹配一律禁止。
        if (e && e.pid === process.pid && e.winId === winId) { return k; }
    }
    return null;
}

/** 编队热键在进程内的唤醒环节（winId+pid 双条件匹配，他实例窗口不碰）。
 *  ★ mac：NSRunningApplication 激活无法还原最小化窗口 → 本函数 restore/show/focus。
 *  ★ Windows：隐藏（收进托盘）窗一律交 revealWindow（唯一唤醒入口）；
 *    绝不在 broker 侧从外部 ShowWindow——那会让 Chromium 与 OS 可见性脱节，窗口能看不能点。 */
export function focusWindowBySlot(slot: string): boolean {
    try {
        const reg = _loadFresh();
        const e = reg.slots[slot];
        if (!e || e.pid !== process.pid) { return false; }
        const win = BrowserWindow.fromId(e.winId);
        if (!win || win.isDestroyed()) { return false; }
        // ★ 已收进托盘 → 唯一唤醒入口（钳屏 / 还原最大化全屏 / 解节流 / 同步撤图标 全在那边）
        if (isWindowHiddenInTray(win)) { return revealWindow(win); }
        try { if (win.isMinimized()) { win.restore(); } } catch { /* ignore */ }
        // ★ 禁 hide()+show() 同拍（实测：会造出「能看不能点」的假死态——OS 可见而渲染层仍 hidden）

        try { win.show(); } catch { /* ignore */ }
        try { win.focus(); } catch { /* ignore */ }
        return true;
    } catch { return false; }
}

function _findFreeSlot(): string | null {
    const reg = _load();
    for (const k of SQUAD_ORDER) {
        const e = reg.slots[k];
        if (!e || _isStale(e)) { return k; }
    }
    return null;
}

/** 窗口创建即认领（顺序 1 2 q w a s z x，取最近空闲）；无空闲返回 null（>8 窗口）
 *  写后验证（2026-08-10）: 认领后立即回读磁盘确认槽位仍属自己——跨实例并发认领同槽时
 *  LWW 会让后写者赢，败者必须立刻发现并重选，绝不带着分裂状态活下来。 */
export function claimSquad(win: BrowserWindow): string | null {
    _manualNone.delete(win.id); // 自动认领 → 清除主动 none 标记
    for (let attempt = 0; attempt < 3; attempt++) {
        _loadFresh(); // 认领前看磁盘真相（防陈旧缓存抢到已被他实例占用的槽位）
        const slot = _findFreeSlot();
        if (!slot) { return null; }
        const reg = _load();
        reg.slots[slot] = { winId: win.id, hwnd: _hwndOf(win), pid: process.pid, folder: '', title: '', ts: Date.now() };
        _save();
        // 写后验证：槽位在磁盘上必须仍是自己（防被并发写盘顶掉）
        const mine = _loadFresh().slots[slot];
        if (mine && mine.winId === win.id && mine.pid === process.pid) { return slot; }
    }
    return null; // 3 次全被抢 → 放弃（watcher 自愈会再找机会）
}

/** 窗口关闭 → 槽位回到空闲（2026-09-12 写后验证+重试: 磁盘上仍属自己 → 重写——
 *  防 AV/瞬时锁令释放丢失 → 他实例只见鬼条目「w 被占用」） */
export function releaseSquad(winId: number): void {
    _manualNone.delete(winId);
    for (let attempt = 0; attempt < 2; attempt++) {
        const reg = _loadFresh(); // 释放前看磁盘真相（防释放路径凭旧缓存把他人条目误清）
        let changed = false;
        for (const k of SQUAD_ORDER) {
            const e = reg.slots[k];
            if (e && e.pid === process.pid && e.winId === winId) { reg.slots[k] = null; changed = true; }
        }
        if (!changed) { return; }
        if (_save()) {
            const after = _readDisk();
            if (after) {
                let still = false;
                for (const k of SQUAD_ORDER) {
                    const e = after.slots[k];
                    if (e && e.pid === process.pid && e.winId === winId) { still = true; break; }
                }
                if (!still) { return; }
            }
        }
    }
}

/** 辅助窗（SD 文档窗 / 广告窗）：不进编队 —— 不认领槽位；心跳 / 自愈也不得自动补认领。
 *  编队槽位（1 2 q w a s z x）只给真窗口（主窗 / 播放器窗）：这类窗是主窗里一张卡片的延伸，
 *  占一个编号会把其余窗口挤到「无槽位」。*/
export function noSquad(win: BrowserWindow): void {
    if (!win || win.isDestroyed()) { return; }
    _manualNone.add(win.id);
    const reg = _loadFresh();
    let changed = false;
    for (const k of SQUAD_ORDER) {
        const e = reg.slots[k];
        if (e && e.pid === process.pid && e.winId === win.id) { reg.slots[k] = null; changed = true; }
    }
    if (!changed) { return; }
    _cache = reg;
    if (_save()) { broadcastSquadState(); }
}

/** 文件夹/标题刷新（renderer setTitle 路径）→ 更新条目 + 应用 OS 标题 */
export function refreshWindowEntry(win: BrowserWindow, folder: string, rawTitle: string): void {
    const reg = _loadFresh(); // 看磁盘真相：条目已被他实例顶掉 → 走下方无条目分支（去前缀）
    const clean = _stripPrefix(rawTitle);
    const folderClean = String(folder || '').replace(/\\/g, '/').replace(/\/+$/, '');
    for (const k of SQUAD_ORDER) {
        const e = reg.slots[k];
        if (e && e.pid === process.pid && e.winId === win.id) {
            e.folder = folderClean;
            e.title = _titleText(k, folderClean || clean);
            e.ts = Date.now();
            _save();
            _applyTitle(win, k, folderClean || clean);
            return;
        }
    }
    _applyTitle(win, null, folderClean || clean);
}

/** 手动改编队（UI 按钮下拉）; target='none' → 解除编队（无分组, 标题去前缀, 不可召回） */
export function setSquad(win: BrowserWindow, target: string, folder: string): { ok: boolean; reason?: string } {
    if (target === 'none' || target === '') {
        const current = getSquadOf(win.id);
        if (current === null) { return { ok: false, reason: 'same_slot' }; }
        _manualNone.add(win.id); // 主动 none → watcher 自愈不再自动重认领
        const reg = _loadFresh();
        for (const k of SQUAD_ORDER) {
            const e = reg.slots[k];
            if (e && e.pid === process.pid && e.winId === win.id) { reg.slots[k] = null; }
        }
        _save();
        let name = String(folder || '').replace(/\\/g, '/').replace(/\/+$/, '');
        if (!name) {
            try { name = _stripPrefix(win.isDestroyed() ? '' : win.getTitle()); } catch { name = ''; }
        }
        _applyTitle(win, null, name);
        return { ok: true };
    }
    if (!SQUAD_ORDER.includes(target)) { return { ok: false, reason: 'invalid_slot' }; }
    _manualNone.delete(win.id); // 手动选组 → 恢复可自动认领
    const reg = _loadFresh(); // 改编队前看磁盘真相（防陈旧缓存把已占槽位判为空闲）
    const current = getSquadOf(win.id);
    if (current === target) { return { ok: false, reason: 'same_slot' }; }
    const existing = reg.slots[target];
    if (existing && !_isStale(existing)) { return { ok: false, reason: 'occupied' }; }
    for (const k of SQUAD_ORDER) {
        const e = reg.slots[k];
        if (e && e.pid === process.pid && e.winId === win.id) { reg.slots[k] = null; }
    }
    const folderClean = String(folder || '').replace(/\\/g, '/').replace(/\/+$/, '');
    let name = folderClean;
    if (!name) {
        try { name = _stripPrefix(win.isDestroyed() ? '' : win.getTitle()); } catch { name = ''; }
    }
    reg.slots[target] = { winId: win.id, hwnd: _hwndOf(win), pid: process.pid, folder: folderClean, title: _titleText(target, name), ts: Date.now() };
    _save();
    // 写后验证：目标槽位被并发抢占 → 如实报 occupied（内存已是磁盘真值，下拉刷新后正确）
    const mine = _loadFresh().slots[target];
    if (!mine || mine.winId !== win.id || mine.pid !== process.pid) { return { ok: false, reason: 'occupied' }; }
    _applyTitle(win, target, name);
    return { ok: true };
}

/** IPC get 状态快照 */
export function getSquadState(winId: number): {
    squad: string | null;
    none: boolean;   // 主动 none（解除编队）——按钮显示 —，与 >8 窗口无槽位（■）区分
    order: string[];
    slots: Record<string, { winId: number; pid: number; folder: string; title: string } | null>;
    updatedAt: number;
} {
    const reg = _loadFresh(); // 每次 get 强刷磁盘真相（watcher 未就绪/被顶期间下拉也绝不分裂）
    const squad = getSquadOf(winId);
    const slots: Record<string, { winId: number; pid: number; folder: string; title: string } | null> = {};
    for (const k of SQUAD_ORDER) {
        const e = reg.slots[k];
        slots[k] = e && !_isStale(e) ? { winId: e.winId, pid: e.pid, folder: e.folder, title: e.title } : null;
    }
    return { squad, none: _manualNone.has(winId), order: SQUAD_ORDER, slots, updatedAt: reg.updatedAt };
}

/** 状态变更广播 → 各窗口收到后重新 get（秒同步标题+按钮） */
export function broadcastSquadState(): void {
    for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed() || win.webContents.isDestroyed()) { continue; }
        try { win.webContents.send('qqqide:squad:changed'); } catch { /* ignore */ }
    }
}

// ═══════════════════════════════════════════════════════════════
// 跨实例中心大脑 — fs.watch 监听 squads.json（2026-08-10）
// 原理: gaea-process 状态文件监听同款（F22 验证模式）——文件系统即 IPC。
//       其他启动路径实例写盘 → 本实例 watcher 事件 → 200ms 防抖 →
//       _loadFresh 重读 → 窗口失去槽位自动重认领 / 标题纠正 → 广播秒同步。
// 自愈: error → 指数退避重建（1s→30s cap）；30s 兜底 poll 防 watcher 静默死亡。
// 自写去重: 磁盘与 _cache 逐槽位 (pid,winId,ts) 全等 → 跳过，零噪音。
// ═══════════════════════════════════════════════════════════════

let _watcher: fs.FSWatcher | null = null;
let _watchTimer: NodeJS.Timeout | null = null;
let _watchRetry: { timer: NodeJS.Timeout; backoff: number } | null = null;
let _watchPoll: NodeJS.Timeout | null = null;
let _watchStarted = false;
let _tmpCleaned = false;
/** 主动 none 的窗口（winId）→ 被顶掉/条目蒸发时绝不自动重认领（用户意图优先） */
const _manualNone = new Set<number>();

function _cleanStaleTmp(): void {
    if (_tmpCleaned) { return; }
    _tmpCleaned = true;
    try {
        const dir = path.join(getOsBaseDir(), 'qqqide');
        for (const f of fs.readdirSync(dir)) {
            if (f.startsWith('squads.json.tmp-')) {
                try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
            }
        }
    } catch { /* ignore */ }
}

function _sameEntry(a: SquadEntry | null, b: SquadEntry | null): boolean {
    if (!a || !b) { return a === b; }
    return a.pid === b.pid && a.winId === b.winId && a.ts === b.ts;
}

/** watcher/poll 触发 → 磁盘即真理：合并 + 自愈（重认领/标题纠正）+ 广播 */
function _onRegistryChanged(): void {
    const disk = _readDisk();
    if (!disk) { return; } // 磁盘不可读（瞬时空窗）→ 等下次事件/poll
    const mem = _cache;
    if (mem) {
        let same = true;
        for (const k of SQUAD_ORDER) {
            if (!_sameEntry(disk.slots[k], mem.slots[k])) { same = false; break; }
        }
        _cache = disk;
        if (same) { return; } // 自写/无实质变化 → 零噪音
    } else {
        _cache = disk;
    }
    // ★ 2026-09-12 陈旧清剿: 采纳外部新态后如含死条目（他实例崩溃残留 / 释放竞态鬼影）→
    //   立即经 _save 合并落 null（合并层「陈旧即焚」），磁盘与全部实例 ≤1 个事件周期内收敛
    for (const k of SQUAD_ORDER) {
        const e = _cache.slots[k];
        if (e && _isStale(e)) { _save(); break; }
    }
    // 自愈：本进程窗口槽位纠正 + 被顶掉者自动重认领
    for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) { continue; }
        const slot = getSquadOf(win.id); // 读 _cache（=磁盘真值）
        if (!slot) {
            if (_manualNone.has(win.id)) { continue; } // 主动 none，不打扰
            claimSquad(win); // 被顶/条目蒸发 → 自动重认领空闲槽（内部写后验证+广播时机由调用方定）
            continue;
        }
        // 标题纠正：磁盘槽位 vs 窗口当前标题前缀（防标题分裂）
        try {
            const t = win.getTitle();
            if (!t.startsWith(slot + '\u25A0')) {
                _applyTitle(win, slot, _stripPrefix(t));
            }
        } catch { /* ignore */ }
    }
    broadcastSquadState();
}

/** 心跳（2026-08-20 自动公证机构；2026-09-12 补认领收敛）: 本实例在册活窗口刷新条目 ts（存活证明）。
 *  窗口关闭但释放事件丢失/被合并复活 → 该窗口条目 ts 停止更新 → 90s 后他实例
 *  凭 _isStale 自动回收，无需任何窗口事件参与（公证机构不依赖当事人申报）。
 *  25s 防抖阈值（< poll 30s）：每次 poll 至多刷一次，自写事件零循环。
 *  ★ 2026-09-12: 无槽窗口（>8 窗口 / 槽位被回收 / 认领期全占）每 tick 自动补认领空闲槽
 *  → 任何实例释放槽位后 ≤30s 本实例自动落位（不依赖 registry 变化事件送达）。 */
function _heartbeat(): void {
    const now = Date.now();
    let dirty = false;
    {
        const reg = _load();
        for (const win of BrowserWindow.getAllWindows()) {
            if (win.isDestroyed()) { continue; }
            const slot = getSquadOf(win.id);
            if (!slot) { continue; }
            const e = reg.slots[slot];
            if (e && e.pid === process.pid && e.winId === win.id && now - e.ts > 25000) {
                e.ts = now;
                dirty = true;
            }
        }
        if (dirty) { _save(); }
    }
    // ★ 2026-09-12: 无槽窗口自动补认领（主动 none 除外——用户意图优先）
    let claimed = false;
    for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) { continue; }
        if (getSquadOf(win.id)) { continue; }
        if (_manualNone.has(win.id)) { continue; }
        if (claimSquad(win)) { claimed = true; }
    }
    if (claimed) { broadcastSquadState(); }
}

/** 启动跨实例监听（registerSquadIpc 时调用一次；幂等） */
export function startSquadWatcher(): void {
    if (_watchStarted) { return; }
    _watchStarted = true;
    _cleanStaleTmp();
    // ★ 30s 兜底 poll 总是启动：watcher 静默死亡（目录被删/句柄失效无 error）也有界收敛；
    //   同时驱动心跳（先心跳刷 ts 再自愈，本实例条目 ts 新鲜不被误判）
    _watchPoll = setInterval(() => { _heartbeat(); _onRegistryChanged(); }, 30000);
    _startWatcher();
}

function _startWatcher(): void {
    try {
        const dir = path.join(getOsBaseDir(), 'qqqide');
        fs.mkdirSync(dir, { recursive: true });
        const watcher = fs.watch(dir, (_evt, filename) => {
            // 有事件 = watcher 活着 → 取消挂起的重建退避
            if (_watchRetry) { clearTimeout(_watchRetry.timer); _watchRetry = null; }
            const name = filename ? String(filename) : '';
            // ★ 2026-09-12: name 空（ReadDirectoryChangesW 缓冲溢出时 libuv 传 null——同目录
            //   sql.js 库/临时文件高频写易触发）→ 无法判断文件名，一律按「可能有变」调度；
            //   _onRegistryChanged 内含 disk vs cache 逐槽比对，误跑零副作用。旧实现直接丢弃
            //   → 漏掉 squads.json 事件 → 回收/同步迟到最长 30s（「做不到实时」根因之一）。
            if (!name || name === 'squads.json' || name.startsWith('squads.json.tmp-')) {
                if (_watchTimer) { clearTimeout(_watchTimer); }
                _watchTimer = setTimeout(() => { _watchTimer = null; _onRegistryChanged(); }, 200);
            }
        });
        // error（目录被删等）→ 关闭 → 指数退避重建 1s→2s→…→30s cap
        watcher.on('error', () => {
            console.warn('[squad] registry watch error, rebuild with backoff');
            try { watcher.close(); } catch { /* ignore */ }
            if (_watcher === watcher) { _watcher = null; }
            const delay = _watchRetry ? Math.min(_watchRetry.backoff * 2, 30000) : 1000;
            _watchRetry = {
                timer: setTimeout(() => { _watchRetry = null; _startWatcher(); }, delay),
                backoff: delay,
            };
        });
        _watcher = watcher;
        console.log('[squad] registry watch started: ' + dir);
    } catch (e: any) {
        console.warn('[squad] registry watch failed: ' + (e && e.message ? e.message : e) + ' (30s poll fallback active)');
    }
}
