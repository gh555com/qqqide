// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ipc-audio.ts
// Registers qqqide:audio:* IPC handlers routing to the AudioEngine singleton
// (miniaudio_v16.py AudioHub via engines/miniaudio_bridge.py).
//
// Path resolution for play():
//   - "yz:<name>"        → <webapp>/assets/yz/<name>   (roam sfx semantic)
//   - "assets/<rel>"     → <webapp>/<file>             (payload static assets)
//   - absolute path      → used as-is
// ============================================================================

import { ipcMain, BrowserWindow } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { AudioEngine } from './audio-engine';
import { getDataDir } from './portable-paths';

function resolveWebappDir(appRoot: string): string | null {
    const candidates = [
        path.join(getDataDir(), 'webapp'),          // packaged (mac: qqqide-data/Data · win: gh555.com/Data)
        path.join(appRoot, 'server-app'),           // dev (project root)
        path.join(appRoot, 'resources', 'app', 'webapp'),
    ];
    for (const p of candidates) {
        try {
            if (fs.existsSync(path.join(p, 'index.html'))) { return p; }
        } catch { /* ignore */ }
    }
    return null;
}

// ★ 音效开关闸门（2026-09-04）：渲染层经 audio:invoke('setSfxDisabled',{patterns}) 推送文件子串黑名单
//   命中即静默跳过（play 返回 {ok:true} 防调用方 .then/.catch 链异常）——所有播放点（含 iframe
//   Roam/kmd/QA、主进程编队召回 playSfxFile）统一被拦，播放点零侵入。主进程初始空 = 全响，
//   渲染层 audio-volume.js 加载后自动推送当前用户设置（默认全开 → 空集）。
let _sfxDisabledPatterns: string[] = [];
function _sfxSkipped(file: string): boolean {
    if (!file || _sfxDisabledPatterns.length === 0) { return false; }
    return _sfxDisabledPatterns.some(p => p && file.includes(p));
}

function resolveSfxPath(appRoot: string, file: string): string {
    if (!file) { return ''; }
    if (file.startsWith('yz:')) {
        const wd = resolveWebappDir(appRoot);
        if (wd) { return path.join(wd, 'assets', 'yz', file.slice(3)); }
        return file;
    }
    if (file.startsWith('assets/') || file.startsWith('assets\\') || file.startsWith('../assets/')) {
        const wd = resolveWebappDir(appRoot);
        const rel = file.replace(/^\.\.\//, ''); // '../assets/...' → 'assets/...' (ai-panel iframe 相对路径)
        if (wd) { return path.join(wd, rel); }
        return file;
    }
    return file; // absolute path as-is
}

export function registerAudioIpc(engine: AudioEngine, appRoot: string): void {
    // ★ 懒启配套（2026-10-02）：引擎未存活时收到的电台状态缓存（引擎拉起的首个真实播放前重放）
    let _pendingRadio: any = null;

    // ═══ 统一预热（2026-12-24 定案，取代 10-02「禁为预热拉起引擎」与 q565 意图门控）═══
    //   实测冷启 ≈450ms，每进程只付一次（pythonw 60 + import miniaudio 200（其中 numpy 106）+ hub 16
    //   + 解码 15；开设备 32 仍留给首播）。每次真实会话几乎必然要用到音效（楼层落定 / 木鱼 / Roam /
    //   子弹 / LV 任一），所以 ready 后 8s 一次性把常用音效铺进解码缓存（≈5MB PCM）→ 此后任何第一声
    //   零前摇（含开局第一枪，pointerenter 那点提前量不再需要）。音效开关全关（黑名单盖住全部候选）
    //   → 一个文件都不发 = 引擎不拉起（「整会话零声音 = 零音频进程」仍然成立）。
    const WARM_DELAY_MS = 8000;
    function _warmSfx(): void {
        try {
            const wd = resolveWebappDir(appRoot);
            if (!wd) { return; }
            const _files = (dir: string): string[] => { try { return fs.readdirSync(dir); } catch { return []; } };
            const args: string[] = [];
            const _collect = (dir: string, prefix: string, re: RegExp): void => {
                for (const n of _files(dir)) {
                    if (re.test(n) && !_sfxSkipped(prefix + n)) { args.push(prefix + n); }
                }
            };
            _collect(path.join(wd, 'assets', 'bullet'), '../assets/bullet/', /\.wav$/i);
            _collect(path.join(wd, 'assets', 'yz'), 'yz:', /\.mp3$/i);
            _collect(path.join(wd, 'assets'), '../assets/', /^lv-up(-milestone)?\.mp3$/i);   // AI 面板 LV 音走同一引擎
            if (args.length === 0) { return; }
            const abs = args.map(a => resolveSfxPath(appRoot, a)).filter(Boolean);
            if (abs.length === 0) { return; }
            engine.invoke('prime_sfx', { paths: abs }, 10000).catch((e: any) => {
                console.warn('[audio] warm failed:', String((e && e.message) || e));
            });
        } catch (e: any) {
            console.warn('[audio] warm error:', String((e && e.message) || e));
        }
    }

    // ★ 引擎主动事件广播（Savor 2026-09-19）: audio_state_changed / audio_finished → 全窗口
    engine.onEvent((evt: any) => {
        try {
            for (const w of BrowserWindow.getAllWindows()) {
                if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
                    try { w.webContents.send('qqqide:audio:event', evt); } catch { /* ignore */ }
                }
            }
        } catch { /* ignore */ }
    });

    ipcMain.handle('qqqide:audio:play', async (_e, file: string, opts?: any) => {
        try {
            const f = String(file || '');
            if (_sfxSkipped(f)) { return { ok: true, skipped: true }; }
            const abs = resolveSfxPath(appRoot, f);
            if (!abs) { return { ok: false, error: 'empty_path' }; }
            const vol = opts && typeof opts.volume === 'number' ? opts.volume : 1.0;
            return await engine.invoke('play_sfx', { path: abs, volume: vol }, 5000);
        } catch (err: any) {
            return { ok: false, error: String((err && err.message) || err) };
        }
    });

    ipcMain.handle('qqqide:audio:stop', async (_e, scope?: string) => {
        try {
            const s = String(scope || 'all');
            if (s === 'music') { return await engine.invoke('stop_music', {}, 5000); }
            if (s === 'clipboard') { return await engine.invoke('stop_clipboard', {}, 5000); }
            return await engine.invoke('stop_all', {}, 5000);
        } catch (err: any) {
            return { ok: false, error: String((err && err.message) || err) };
        }
    });

    ipcMain.handle('qqqide:audio:invoke', async (_e, action: string, params?: any) => {
        // ★ 音效开关同步（渲染层 audio-volume.js 唯一推送方，覆盖式幂等）
        if (String(action || '') === 'setSfxDisabled') {
            const pats = params && Array.isArray(params.patterns) ? params.patterns : [];
            _sfxDisabledPatterns = pats.map((p: any) => String(p)).filter(Boolean);
            return { ok: true };
        }
        // ★ 懒启铁律（2026-10-02 实锤：savor 启动同步 get_audio_state → 隐式 spawn → 懒启被击穿）：
        //   只读/状态类调用禁拉起引擎——未存活即如实返回（引擎在首个真实播放时自然拉起，状态由事件自然对齐）。
        
        if (!engine.isAlive()) {
            if (String(action || '') === 'get_audio_state') { return { ok: true, playing: false, alive: false }; }
            if (String(action || '') === 'set_radio_status') { _pendingRadio = { ...(params || {}) }; return { ok: true, deferred: true }; }
        }
        // ★ Savor 音乐：路径经统一解析（'assets/savor/x.mp3' → webapp 绝对路径，同 play 语义）
        // ★ 电台状态重放（懒启配套）：引擎即将拉起 → 先补送先前缓存的电台状态（防首播误走本地）
        if (_pendingRadio) {
            try { await engine.invoke('set_radio_status', _pendingRadio, 5000); } catch { /* ignore */ }
            _pendingRadio = null;
        }
        if (String(action || '') === 'play_music') {
            try {
                const p: any = { ...(params || {}) };
                if (p.path) { p.path = resolveSfxPath(appRoot, String(p.path)); }
                if (p.intro) { p.intro = resolveSfxPath(appRoot, String(p.intro)); }
                return await engine.invoke('play_music', p, 15000);
            } catch (err: any) {
                return { ok: false, error: String((err && err.message) || err) };
            }
        }
        try {
            return await engine.invoke(String(action || ''), params || {}, 10000);
        } catch (err: any) {
            return { ok: false, error: String((err && err.message) || err) };
        }
    });

    ipcMain.handle('qqqide:audio:isAlive', () => engine.isAlive());

    // ★ 统一预热到点执行（唯一预热入口，不走 IPC）。unref：绝不拖住应用退出。
    const _warmTimer = setTimeout(_warmSfx, WARM_DELAY_MS);
    if (typeof (_warmTimer as any).unref === 'function') { (_warmTimer as any).unref(); }
}

/** 主进程直呼音效（编队召唤成功反馈等）— 与 qqqide:audio:play 同一路径解析 */
export function playSfxFile(engine: AudioEngine, appRoot: string, file: string, volume = 1.0): void {
    try {
        const f = String(file || '');
        if (_sfxSkipped(f)) { return; }
        const abs = resolveSfxPath(appRoot, f);
        if (!abs) { return; }
        engine.invoke('play_sfx', { path: abs, volume }, 5000).catch(() => { /* ignore */ });
    } catch { /* ignore */ }
}
