// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// bin-resolve.ts — 「引擎目录里的东西到底在哪」的唯一知识（布局 + 解析阶梯）
//
// 为什么单独成文件（改这里先读）：
//   2026-12-11 同一天连出两次事故，根都是「同一件事有第二份路径表」：
//     ① 探活探的是裸命令名（只测用户系统 PATH），包内 git 被判死 → 能力闸连绝对路径一起拦；
//     ② 修了①，但阶梯在发布布局下没展开引擎子目录 → 发布包里仍然解析不到。
//   随后清账又发现同一张「两套布局」表被抄了七处（媒体帧 / kp_bridge / 音频脚本 /
//   ripgrep / goods 旧载荷 / vc_runtime / 组件清单）。任何一处跟不上就是一条静默降级。
//
// 所以本文件同时持有两件知识，别处禁再抄：
//   ① 布局：enginesRoots(appRoot) —— app 根在哪（开发 / 绿色包 / mac .app）
//   ② 阶梯：resolveBinary / resolveEngineFile / resolveEngineDir —— 怎么找到它
//
// 阶梯（顺序即优先级）：
//   绝对路径 → 引擎目录（包内自带，比客户机上碰巧存在的同名程序可信）→ PATH。
//   引擎目录内按约定展开：engines 根 → engines/<命令名> → engines/<命令名>/<平台> →
//   node / git(mgw64|usr|cmd) / python 固定子目录。
//
// 边界：本模块只回答「在不在」，不判定「能不能跑」——后者是 cap-matrix 的活。
// ============================================================================

import * as path from 'path';
import * as fs from 'fs';

/** 存在且是文件（目录、坏符号链接一律不算） */
export function isFile(p: string): boolean {
    try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** 存在且是目录 */
export function isDir(p: string): boolean {
    try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 平台目录名（清单 `_platform_subdir` 与引擎安装目录同一口径） */
export function platformKey(): string {
    const p = process.platform;
    const a = process.arch === 'x64' ? 'x64' : 'arm64';
    if (p === 'win32') { return 'win32-x64'; }
    if (p === 'darwin') { return a === 'arm64' ? 'darwin-arm64' : 'darwin-x64'; }
    return 'linux-x64';
}

/**
 * 「app 根」的候选（顺序即优先级）—— 引擎目录布局的唯一知识。
 *   ① 绿色包：{包根}/resources/app（engines 在 app 下）
 *   ② 开发 / 直接运行：appRoot 本身就是 app 目录
 *   ③ mac .app：app.getAppPath()（Contents/MacOS 拼不出 engines，实挂 Contents/Resources/app）
 * 要进 engines 拿任何东西（可执行 / py 脚本 / 数据目录 / 清单）一律从这里出发。
 */
export function enginesRoots(appRoot?: string): string[] {
    const out: string[] = [];
    const push = (p: any) => {
        const s = String(p || '').trim();
        if (s && out.indexOf(s) < 0) { out.push(s); }
    };
    if (appRoot) {
        push(path.join(String(appRoot), 'resources', 'app'));
        push(appRoot);
    }
    // mac .app 是唯一存在「exe 目录 ≠ app 目录」的布局（Contents/MacOS vs Contents/Resources/app），
    // 所以这条兜底只在 darwin 上启用：win/linux 两个候选已穷尽，再掺进 app.getAppPath()
    // 只会让阶梯变成「向当前进程碰巧跑的那个 app 解析」（测试就不 hermetic 了）。
    if (process.platform === 'darwin') {
        try { push((require('electron').app as any).getAppPath()); } catch { /* electron 不可用（测试 / dev 早期） */ }
    }
    return out;
}

/** 引擎目录下的一个文件（py 脚本 / 清单 / 数据）：找不到 = null。 */
export function resolveEngineFile(relPath: string, appRoot?: string): string | null {
    const rel = String(relPath || '').replace(/^[\\/]+/, '');
    if (!rel) { return null; }
    for (const root of enginesRoots(appRoot)) {
        const p = path.join(root, 'engines', rel);
        if (isFile(p)) { return p; }
    }
    return null;
}

/** 引擎目录下的一个子目录（如 vc_runtime/<平台>）：找不到 = null。 */
export function resolveEngineDir(relPath: string, appRoot?: string): string | null {
    const rel = String(relPath || '').replace(/^[\\/]+/, '');
    if (!rel) { return null; }
    for (const root of enginesRoots(appRoot)) {
        const p = path.join(root, 'engines', rel);
        if (isDir(p)) { return p; }
    }
    return null;
}

/** 把一个裸命令名解析成绝对路径（解析不到 = null，调用方据此提前失败）。 */
export function resolveBinary(name: string, appRoot?: string): string | null {
    const raw = String(name || '').trim();
    if (!raw || raw === '.' || raw === '..') { return null; }
    if (/[\\/]/.test(raw)) { return isFile(raw) ? raw : null; }

    const isWin = process.platform === 'win32';
    const exts = isWin
        ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean).map((s) => s.toLowerCase())
        : [''];
    // Windows 上优先带扩展名的真实可执行文件（.EXE 在前），再把裸名放最后：
    // 裸名虽然也能被 CreateProcess 拉起（PE 不看扩展名），但先给 .exe 更确定，
    // 也避免同目录下同名无扩展名的数据文件被误选。
    const names: string[] = [];
    const lower = raw.toLowerCase();
    if (isWin && exts.some((e) => e && lower.endsWith(e))) {
        names.push(raw);
    } else {
        if (isWin) { for (const e of exts) { if (e) { names.push(raw + e); } } }
        names.push(raw);
    }

    // 命令名要能安全地当目录名用（禁把 ../ 之类塞进候选路径）
    const safeName = /^[A-Za-z0-9._-]+$/.test(raw);

    const dirs: string[] = [];
    for (const root of enginesRoots(appRoot)) {
        const er = path.join(root, 'engines');
        dirs.push(er);
        if (safeName) {
            // 清单 install_to == 命令名的组件（ripgrep 之外的一切单文件组件都在这一层）
            dirs.push(path.join(er, raw));
            // 再下一层平台目录（清单 _platform_subdir: ffmpeg / ffprobe）
            dirs.push(path.join(er, raw, platformKey()));
        }
        dirs.push(
            path.join(er, 'node'),
            path.join(er, 'git', 'mingw64', 'bin'),
            path.join(er, 'git', 'usr', 'bin'),
            path.join(er, 'git', 'cmd'),
            path.join(er, 'python'),
        );
    }
    for (const d of String(process.env.PATH || '').split(path.delimiter)) {
        if (d) { dirs.push(d); }
    }
    for (const d of dirs) {
        for (const n of names) {
            const p = path.join(d, n);
            if (isFile(p)) { return p; }
        }
    }
    return null;
}

// ghrun 缓存：只缓存「命中」，且按 appRoot 分键（不同布局不同答案；禁一个根的结果污染另一个）。
// 解析不到不许缓存 —— 文件可能稍后才就位（组件按需安装 / 用户修好安装），
// 把 null 记死会让整个进程永久落 nodeTier（Job Object 内存保护失效），而且没法测。
const _ghrunBinCache = new Map<string, string>();

/**
 * ghrun 只比通用阶梯多两件事：① 环境变量显式指定优先 ② $QQQIDE_QDIR 便携约定。
 * 其余候选（含 mac .app 布局）一律交给 resolveBinary / enginesRoots，禁在这里另立一份目录表。
 */
export function resolveGhrunBin(appRoot?: string): string | null {
    const key = String(appRoot || '');
    const cached = _ghrunBinCache.get(key);
    if (cached) { return cached; }
    const keep = (p: string) => { _ghrunBinCache.set(key, p); return p; };

    const env = process.env.QQQIDE_QDIR_GHRUN;
    if (env && isFile(env)) { return keep(env); }
    // portable 约定：$QQQIDE_QDIR/ghrun(.exe)
    const qdir = process.env.QQQIDE_QDIR;
    if (qdir) {
        const ext = process.platform === 'win32' ? '.exe' : '';
        const p = path.join(qdir, 'ghrun' + ext);
        if (isFile(p)) { return keep(p); }
    }
    const hit = resolveBinary('ghrun', appRoot);
    return hit ? keep(hit) : null;
}
