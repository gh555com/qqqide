// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// desktop-shortcut.ts — 桌面快捷方式所有权机器（唯一实现）
//
// ★ 语义转变（本模块存在的全部理由）：
//   旧模型 =「同步一个设置项」——假设"桌面可能在哪，就全送一份"（系统真值桌面 + C 盘用户桌面 + 公共桌面），
//     写 N 个位置就有 N 种"多出来"的组合，逐洞堵永远追不上；触发点还排在渲染层（每窗 init 各调一次），
//     关掉开关不删（残骸永存），判据是"我写过的路径"而不是"这个文件是什么"→ 用户自建/旧版本遗留永不收敛。
//   新模型 =「对账一份所有权」——只问一句：这台机器上哪几个文件夹会被合并成同一个可见桌面？
//     然后对该集合只保证一件事：里面"属于 qd"的 .lnk 恰好 1 个。
//
// 六条铁律（改本文件前先读）：
//   R1 只认两个写根：系统真值桌面 + 公共桌面。homedir\Desktop 退出写入名单（realpath 归一后它
//      就是真值时才算同一根），但保留在「对账面」里——旧版本在 C 盘留的底必须能被收走。
//   R2 只写第一个成功者（first-success，不是 fan-out）：主根可写就只写它；不可写/不可达才退公共桌面。
//      数量上结构性地 ≤1。
//   R3 判据是内容不是名字：.lnk 目标 basename ∈ {qqqide.exe, joker.exe} 或目标落在 gh555.com 包内
//      = 属于 qd。名字只用来决定"留哪一个"。
//   R4 期望状态只有两个值：on = 恰好 1 / off = 0。执行 = 对账五步（列 → 分类 → 定保留 → 建/改 → 回收其余），
//      幂等可重放。
//   R5 删除只进回收站（SHFileOperation + FOF_ALLOWUNDO），失败如实上屏、下次重试；绝不硬删。
//   R6 开关真值上移到 OS 账本 {OS 根}/qqqide/desktop-shortcut.json（跨绿色包/跨实例一致；先例 =
//      fa-editor-prefs.json）+ 对账加锁 + 主进程节流。多包多版本不再互相打架。
//
// 唯一硬边界（如实说）：第三方工具在桌面目录之外自建的图标坞不属于桌面文件，管不到。
// ============================================================================

import { app, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import { getOsBaseDir } from './portable-paths';

const LEDGER_V = 1;
const LOCK_STALE_MS = 30_000;
const SAME_DESIRE_THROTTLE_MS = 30_000;
const QD_LNK_NAME = 'qqqide.lnk';

// ════════════════════════════════════════════════════════════════════════════
// 基础工具：PowerShell 执行器（唯一实现；task-ops 也用这一份）
// ════════════════════════════════════════════════════════════════════════════
export interface PsResult { ok: boolean; out: string; err: string }

function _psExe(): string {
    const sys = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    return path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** 跑一段 PS 脚本（写临时 .ps1 → -File 执行）。返回退出码与标准输出。 */
export function runPs(script: string, timeout = 60000): PsResult {
    const tmp = path.join(os.tmpdir(), 'qd-ps-' + process.pid + '-' + Date.now().toString(36) + '.ps1');
    try {
        // ★ 恒带 BOM：否则 PS2 按 ANSI 读脚本，含中文路径/注释会乱码
        fs.writeFileSync(tmp, '\ufeff' + script, 'utf8');
        const out = execFileSync(_psExe(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp], {
            encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 << 20
        });
        return { ok: true, out: String(out || ''), err: '' };
    } catch (e: any) {
        return {
            ok: false,
            out: String((e && e.stdout) || ''),
            err: String((e && (e.stderr || e.message)) || 'powershell failed')
        };
    } finally {
        try { fs.unlinkSync(tmp); } catch { /* 临时脚本删不掉不影响结果 */ }
    }
}

export function psQuote(s: string): string { return String(s).replace(/'/g, "''"); }

/** 原子写 JSON（tmp + rename；解析失败不覆盖旧文件） */
function _writeJson(file: string, data: any): boolean {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = file + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
        try { fs.renameSync(tmp, file); } catch {
            try { fs.unlinkSync(file); } catch { /* 目标不存在 */ }
            fs.renameSync(tmp, file);
        }
        return true;
    } catch (e: any) {
        console.warn('[shortcut] writeJson failed: ' + ((e && e.message) || e));
        return false;
    }
}

function _readJson(file: string): any {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function _isWin(): boolean { return process.platform === 'win32'; }

/** 目录身份键（realpath + 盘符小写归一）——junction/短名/大小写差异都收敛成同一个根 */
export function dirKey(dir: string): string {
    let p = String(dir || '');
    if (!p) { return ''; }
    try { if (fs.existsSync(p)) { p = (fs.realpathSync as any).native ? fs.realpathSync.native(p) : fs.realpathSync(p); } } catch { /* 不存在 → 用原串 */ }
    try { p = path.resolve(p); } catch { /* 非法路径 → 用原串 */ }
    return process.platform === 'win32' ? p.toLowerCase() : p;
}

export function dedupeDirs(dirs: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const d of dirs || []) {
        if (!d) { continue; }
        const k = dirKey(d);
        if (!k || seen.has(k)) { continue; }
        seen.add(k);
        out.push(d);
    }
    return out;
}

// ════════════════════════════════════════════════════════════════════════════
// 系统真值：桌面（客户改过位置也算对）
// ════════════════════════════════════════════════════════════════════════════
export interface ShellFolders { desktop: string; desktopFallback: string; desktopPublic: string; source: string; }

export function resolveShellFolders(): ShellFolders {
    const fb: ShellFolders = {
        desktop: '', desktopFallback: '',
        desktopPublic: process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Desktop') : '',
        source: 'fallback'
    };
    if (!_isWin()) {
        fb.desktop = path.join(os.homedir(), 'Desktop');
        fb.desktopFallback = fb.desktop;
        return fb;
    }
    const out = path.join(os.tmpdir(), 'qd-folders-' + process.pid + '-' + Date.now().toString(36) + '.txt');
    try {
        const script = [
            "$ErrorActionPreference = 'SilentlyContinue'",
            "$p = ''",
            "try { $p = [Environment]::GetFolderPath('Desktop') } catch { $p = '' }",
            "if ((-not $p) -or (-not (Test-Path -LiteralPath $p))) {",
            "  try {",
            "    $k = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'",
            "    $p2 = $k.Desktop",
            "    if ($p2) { $p2 = [Environment]::ExpandEnvironmentVariables($p2) }",
            "    if ($p2 -and (Test-Path -LiteralPath $p2)) { $p = $p2 }",
            "  } catch { }",
            "}",
            "[IO.File]::WriteAllText('" + psQuote(out) + "', $p, (New-Object System.Text.UTF8Encoding($false)))"
        ].join('\r\n');
        const r = runPs(script, 25000);
        let raw = '';
        try { raw = fs.readFileSync(out, 'utf8'); } catch { raw = r.out || ''; }
        raw = String(raw || '').replace(/^\ufeff/, '').trim();
        if (raw) { fb.desktop = raw; fb.source = 'shell'; }
    } catch (e: any) {
        console.warn('[shortcut] resolveShellFolders: ' + ((e && e.message) || e));
    } finally {
        try { fs.unlinkSync(out); } catch { /* 忽略 */ }
    }
    if (!fb.desktopFallback) { fb.desktopFallback = path.join(os.homedir(), 'Desktop'); }
    if (!fb.desktop) { fb.desktop = fb.desktopFallback; fb.source = 'fallback'; }
    return fb;
}

/** 桌面目录（主入口；重定向/OneDrive/多盘都走系统真值） */
export function resolveDesktopDirSync(): string {
    if (!_isWin()) { return path.join(os.homedir(), 'Desktop'); }
    return resolveShellFolders().desktop;
}

/** 写候选根（顺序 = 优先级；≤2）：① 系统真值桌面（D 盘/OneDrive/重定向都对）② 公共桌面。
 *  ★ homedir\Desktop 不在这里——它只是"历史留底"的清理面，见 desktopScanDirs。 */
export function desktopRoots(): string[] {
    if (!_isWin()) { return []; }
    const f = resolveShellFolders();
    return dedupeDirs([f.desktop, f.desktopPublic]);
}

/** 对账面 = 写候选根 + 旧版本可能留底的 homedir\Desktop（只清不建；realpath 归一后同根则不重复） */
export function desktopScanDirs(): string[] {
    if (!_isWin()) { return []; }
    return dedupeDirs(desktopRoots().concat([path.join(os.homedir(), 'Desktop')]));
}

function _writable(dir: string): boolean {
    try {
        if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { return false; }
        fs.accessSync(dir, fs.constants.W_OK);
        return true;
    } catch { return false; }
}

/** 第一个可写根（R2 first-success）；全不可写 → '' */
export function pickTargetDir(roots?: string[]): string {
    for (const d of (roots || desktopRoots())) {
        if (_writable(d)) { return d; }
    }
    return '';
}

// ════════════════════════════════════════════════════════════════════════════
// .lnk：建 / 列 / 回收（全部单次 PowerShell，禁一条一个进程）
// ════════════════════════════════════════════════════════════════════════════
export interface ShortcutSpec { lnk: string; target: string; workDir?: string; icon?: string; desc?: string; }

/**
 * 批量建 .lnk（WScript.Shell COM；Win7→Win11 全兼容）。
 * ★ 唯一实现：qd 自身快捷方式、Everything 快捷方式全走这里（禁第二套）。
 * ★ 成功与否只认「文件真的落盘」（回读），不认退出码。
 */
export function createShortcuts(specs: ShortcutSpec[]): { ok: boolean; made: string[]; error?: string } {
    if (!_isWin()) { return { ok: false, made: [], error: 'unsupported-platform' }; }
    const list = (specs || []).filter(s => !!(s && s.lnk && s.target));
    if (!list.length) { return { ok: false, made: [], error: 'empty-specs' }; }
    const lines: string[] = ["$ErrorActionPreference = 'Continue'", '$ws = New-Object -ComObject WScript.Shell'];
    for (const s of list) {
        const dir = path.dirname(s.lnk);
        try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 不可建 → 下面建不出来，回读会如实报缺 */ }
        if (!fs.existsSync(dir)) { continue; }
        const icon = s.icon || '';
        const desc = s.desc || '';
        lines.push('try {');
        lines.push("  $s = $ws.CreateShortcut('" + psQuote(s.lnk) + "')");
        lines.push("  $s.TargetPath = '" + psQuote(s.target) + "'");
        lines.push("  $s.WorkingDirectory = '" + psQuote(s.workDir || path.dirname(s.target)) + "'");
        lines.push("  if ('" + psQuote(icon) + "') { $s.IconLocation = '" + psQuote(icon) + "' }");
        lines.push("  if ('" + psQuote(desc) + "') { $s.Description = '" + psQuote(desc) + "' }");
        lines.push('  $s.Save()');
        lines.push('} catch { }');
    }
    lines.push('exit 0');
    const r = runPs(lines.join('\r\n'), 30000);
    const made: string[] = [];
    for (const s of list) {
        try { if (fs.existsSync(s.lnk)) { made.push(s.lnk); } } catch { /* 权限/路径异常 → 视作未创建 */ }
    }
    if (!made.length) { return { ok: false, made, error: (r.err || 'shortcut-create-failed').slice(0, 300) }; }
    return { ok: true, made };
}

export interface LnkEntry { file: string; name: string; target: string; args: string }

/** 列出若干目录里的 .lnk 及其目标（单次 PS；结果走 UTF-8 文件中转，中文路径不乱码） */
export function listShortcuts(dirs: string[]): LnkEntry[] {
    if (!_isWin()) { return []; }
    const list = dedupeDirs((dirs || []).filter(d => { try { return fs.existsSync(d); } catch { return false; } }));
    if (!list.length) { return []; }
    const out = path.join(os.tmpdir(), 'qd-lnks-' + process.pid + '-' + Date.now().toString(36) + '.txt');
    const lines: string[] = ["$ErrorActionPreference = 'SilentlyContinue'", '$ws = New-Object -ComObject WScript.Shell'];
    lines.push('$res = New-Object System.Collections.ArrayList');
    for (const d of list) {
        // ★ PS2.0 语法：-File 参数是 PS3 才有的，这里用 Where-Object 过滤
        lines.push("foreach ($f in (Get-ChildItem -LiteralPath '" + psQuote(d) + "' -Force | Where-Object { -not $_.PSIsContainer -and $_.Name -like '*.lnk' })) {");
        lines.push('  $t = ""; $a = ""');
        lines.push('  try { $s = $ws.CreateShortcut($f.FullName); $t = [string]$s.TargetPath; $a = [string]$s.Arguments } catch { }');
        lines.push('  [void]$res.Add($f.FullName + "|" + $t + "|" + $a)');
        lines.push('}');
    }
    lines.push("[IO.File]::WriteAllLines('" + psQuote(out) + "', $res, (New-Object System.Text.UTF8Encoding($false)))");
    const r = runPs(lines.join('\r\n'), 30000);
    const entries: LnkEntry[] = [];
    try {
        const raw = fs.readFileSync(out, 'utf8').replace(/^\ufeff/, '');
        for (const line of raw.split(/\r?\n/)) {
            const s = line.trim();
            if (!s) { continue; }
            const parts = s.split('|');
            const file = parts[0] || '';
            if (!file) { continue; }
            entries.push({
                file,
                name: path.basename(file),
                target: String(parts[1] || '').trim(),
                args: String(parts[2] || '').trim()
            });
        }
    } catch {
        // 读不到结果 = 枚举失败（不是"没有快捷方式"）：如实返回空，由上层按"未验证"处理
        console.warn('[shortcut] list failed: ' + (r.err || 'no-output'));
    } finally {
        try { fs.unlinkSync(out); } catch { /* 忽略 */ }
    }
    return entries;
}

/** 送回收站（SHFileOperation + FOF_ALLOWUNDO；零对话框，绝不硬删）。返回逐个结果。 */
export function recycleFiles(files: string[]): { ok: boolean; done: string[]; failed: { file: string; error: string }[] } {
    const list = (files || []).filter(Boolean);
    const res = { ok: true, done: [] as string[], failed: [] as { file: string; error: string }[] };
    if (!list.length) { return res; }
    if (!_isWin()) {
        res.ok = false;
        list.forEach(f => res.failed.push({ file: f, error: 'unsupported-platform' }));
        return res;
    }
    const out = path.join(os.tmpdir(), 'qd-recycle-' + process.pid + '-' + Date.now().toString(36) + '.txt');
    const src = [
        'using System;',
        'using System.Runtime.InteropServices;',
        'public static class QdRecycle {',
        '    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
        '    private struct SHFILEOPSTRUCT {',
        '        public IntPtr hwnd;',
        '        public uint wFunc;',
        '        public string pFrom;',
        '        public string pTo;',
        '        public ushort fFlags;',
        '        public bool fAnyOperationsAborted;',
        '        public IntPtr hNameMappings;',
        '        public string lpszProgressTitle;',
        '    }',
        '    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
        '    private static extern int SHFileOperation(ref SHFILEOPSTRUCT op);',
        '    public static int Run(string p) {',
        '        SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();',
        '        op.wFunc = 3;',
        '        op.pFrom = p + "\\0\\0";',
        '        op.fFlags = 0x0040 | 0x0010 | 0x0004 | 0x0400 | 0x0200;',
        '        return SHFileOperation(ref op);',
        '    }',
        '}'
    ].join('\r\n');
    const lines: string[] = ["$ErrorActionPreference = 'SilentlyContinue'"];
    lines.push('$src = @"');
    lines.push(src);
    lines.push('"@');
    lines.push('$ok = $true; $why = ""');
    lines.push('try { Add-Type -TypeDefinition $src -ErrorAction Stop } catch { $ok = $false; $why = [string]$_.Exception.Message }');
    lines.push('$res = New-Object System.Collections.ArrayList');
    lines.push("foreach ($p in @(" + list.map(f => "'" + psQuote(f) + "'").join(',') + ")) {");
    lines.push('  if (-not $ok) { [void]$res.Add($p + "|err:" + $why); continue }');
    lines.push('  if (-not (Test-Path -LiteralPath $p)) { [void]$res.Add($p + "|ok"); continue }');
    lines.push('  $rc = -1');
    lines.push('  try { $rc = [QdRecycle]::Run($p) } catch { $rc = -1 }');
    lines.push('  if ((-not (Test-Path -LiteralPath $p)) -and ($rc -eq 0)) { [void]$res.Add($p + "|ok") }');
    lines.push('  else { [void]$res.Add($p + "|err:rc=" + $rc) }');
    lines.push('}');
    lines.push("[IO.File]::WriteAllLines('" + psQuote(out) + "', $res, (New-Object System.Text.UTF8Encoding($false)))");
    runPs(lines.join('\r\n'), 30000);
    let seen = new Set<string>();
    try {
        const raw = fs.readFileSync(out, 'utf8').replace(/^\ufeff/, '');
        for (const line of raw.split(/\r?\n/)) {
            const s = line.trim();
            if (!s) { continue; }
            const i = s.lastIndexOf('|');
            const file = i < 0 ? s : s.slice(0, i);
            const code = i < 0 ? 'err:no-result' : s.slice(i + 1);
            if (!file) { continue; }
            seen.add(file);
            if (code === 'ok') { res.done.push(file); }
            else { res.failed.push({ file, error: code }); }
        }
    } catch { /* 走下面的补判 */ }
    // PS 结果文件读不到 → 以磁盘真相为准（不存在 = 已删；存在 = 失败），禁假成功
    for (const f of list) {
        if (seen.has(f)) { continue; }
        let exists = true;
        try { exists = fs.existsSync(f); } catch { exists = true; }
        if (exists) { res.failed.push({ file: f, error: 'no-result' }); }
        else { res.done.push(f); }
    }
    res.ok = res.failed.length === 0;
    return res;
}

// ════════════════════════════════════════════════════════════════════════════
// 分类：这个 .lnk 是不是 qd 的（R3 内容判据，不是名字）
// ════════════════════════════════════════════════════════════════════════════
export function isQdLnk(e: LnkEntry): boolean {
    const t = String((e && e.target) || '').trim();
    if (!t) { return false; }
    const norm = t.replace(/\//g, '\\').toLowerCase().replace(/\\+$/, '');
    const bn = norm.slice(norm.lastIndexOf('\\') + 1);
    if (bn === 'qqqide.exe' || bn === 'joker.exe') { return true; }
    return /\\gh555\.com\\/.test(norm);
}

// ════════════════════════════════════════════════════════════════════════════
// 计划（纯函数：输入枚举结果，输出"留哪个 / 建在哪 / 回收哪些"）
// ════════════════════════════════════════════════════════════════════════════
export interface PlanOpts {
    roots: string[];          // 写候选根（有序；第一个 = 主根）
    scanDirs?: string[];      // 对账面（默认 = roots）
    entries: LnkEntry[];
    desired: boolean;
    name?: string;            // 期望文件名（默认 qqqide.lnk）
}

export interface ShortcutPlan {
    desired: boolean;
    action: 'create' | 'update' | 'remove' | 'none' | 'conflict';
    keep: string;             // 期望保留/写入的 .lnk 路径（desired=false 时为空）
    name: string;
    recycle: string[];
    dupes: number;
    reason?: string;
}

/** 同名位置避让：我方文件可复用；别人的文件绝不覆盖（挨个换名） */
function _freeLnkPath(dir: string, name: string, entries: LnkEntry[]): string {
    const byKey = new Map<string, LnkEntry>();
    for (const e of entries) { byKey.set(dirKey(e.file), e); }
    for (const n of [name, 'qd.lnk', 'qd (qqqide).lnk', QD_LNK_NAME + '.lnk']) {
        const p = path.join(dir, n);
        let exists = false;
        try { exists = fs.existsSync(p); } catch { exists = false; }
        if (!exists) { return p; }
        const hit = byKey.get(dirKey(p));
        if (hit && isQdLnk(hit)) { return p; }
    }
    return '';
}

export function planShortcuts(o: PlanOpts): ShortcutPlan {
    const name = o.name || QD_LNK_NAME;
    const roots = (o.roots || []).filter(Boolean);
    const scan = dedupeDirs((o.scanDirs && o.scanDirs.length ? o.scanDirs : roots));
    const scanKeys = new Set(scan.map(dirKey));
    const owned = (o.entries || []).filter(e => isQdLnk(e) && scanKeys.has(dirKey(path.dirname(e.file))));

    if (!o.desired) {
        return {
            desired: false,
            action: owned.length ? 'remove' : 'none',
            keep: '', name,
            recycle: owned.map(e => e.file),
            dupes: owned.length
        };
    }
    if (!roots.length) {
        return { desired: true, action: 'conflict', keep: '', name, recycle: [], dupes: owned.length, reason: 'no-desktop-root' };
    }

    const prefKey = dirKey(roots[0]);
    const inPref = owned.filter(e => dirKey(path.dirname(e.file)) === prefKey);
    // 规范名优先，其次名字序（稳定可重放：同样的输入永远同样的计划）
    inPref.sort((a, b) => {
        const an = a.name.toLowerCase() === name.toLowerCase() ? 0 : 1;
        const bn = b.name.toLowerCase() === name.toLowerCase() ? 0 : 1;
        if (an !== bn) { return an - bn; }
        return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;
    });

    let keep = inPref.length ? inPref[0].file : '';
    let action: ShortcutPlan['action'] = 'update';
    if (!keep) {
        keep = _freeLnkPath(roots[0], name, o.entries || []);
        if (!keep) {
            return { desired: true, action: 'conflict', keep: '', name, recycle: [], dupes: owned.length, reason: 'name-conflict' };
        }
        action = 'create';
    }
    const keepKey = dirKey(keep);
    const recycle = owned.filter(e => dirKey(e.file) !== keepKey).map(e => e.file);
    return { desired: true, action, keep, name, recycle, dupes: owned.length };
}

// ════════════════════════════════════════════════════════════════════════════
// OS 账本：开关真值（跨绿色包/跨实例一致）
// ════════════════════════════════════════════════════════════════════════════
export interface ShortcutLedger { v: number; enabled: boolean | null; at: number; by?: string; lastReconcileAt?: number; lastResult?: string; lastCount?: number }

export function ledgerFile(storeDir?: string): string {
    let dir = storeDir || '';
    if (!dir) {
        try { dir = path.join(getOsBaseDir(), 'qqqide'); } catch { dir = path.join(os.homedir(), '.qqqide'); }
    }
    return path.join(dir, 'desktop-shortcut.json');
}

export function readShortcutLedger(storeDir?: string): ShortcutLedger {
    const j = _readJson(ledgerFile(storeDir)) || {};
    return {
        v: LEDGER_V,
        enabled: (typeof j.enabled === 'boolean') ? j.enabled : null,
        at: Number(j.at) || 0,
        by: typeof j.by === 'string' ? j.by : '',
        lastReconcileAt: Number(j.lastReconcileAt) || 0,
        lastResult: typeof j.lastResult === 'string' ? j.lastResult : '',
        lastCount: Number(j.lastCount) || 0
    };
}

export function writeShortcutLedger(patch: Partial<ShortcutLedger>, storeDir?: string): boolean {
    const cur = readShortcutLedger(storeDir);
    const next: any = Object.assign({}, cur, patch, { v: LEDGER_V });
    if (typeof patch.enabled === 'boolean' && patch.at === undefined) { next.at = Date.now(); }
    return _writeJson(ledgerFile(storeDir), next);
}

// ── 跨进程锁（并发对账 = 两个实例同时建/删 → 只让一个干活，其余跳过）──
function _lockFile(): string { return ledgerFile().replace(/\.json$/, '.lock'); }

function _acquireLock(): boolean {
    const f = _lockFile();
    const take = () => {
        try {
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now() }), { encoding: 'utf8', flag: 'wx' });
            return true;
        } catch { return false; }
    };
    if (take()) { return true; }
    // 陈旧锁（≤30s 内没有心跳）→ 清掉重试一次；活锁 → 让给别人
    try {
        const j = _readJson(f) || {};
        const at = Number(j.at) || 0;
        if (Date.now() - at > LOCK_STALE_MS) {
            try { fs.unlinkSync(f); } catch { /* 别人先删了 */ }
            return take();
        }
    } catch { /* 读不到 → 当作活锁 */ }
    return false;
}

function _releaseLock(): void {
    try { fs.unlinkSync(_lockFile()); } catch { /* 已被清理 */ }
}

// ── 进程内节流（同一期望值 30s 内不重跑；多窗 init 不再互相加戏）──
let _lastDesire: boolean | null = null;
let _lastAt = 0;

// ════════════════════════════════════════════════════════════════════════════
// qd 自身启动器信息
// ════════════════════════════════════════════════════════════════════════════
export interface QdExeInfo { target: string; workDir: string; icon: string }

/** root = 载荷根（打包态 <包根>/gh555.com；开发态项目根）。找不到 qqqide.exe 返回 null。 */
export function qdExeInfo(root: string): QdExeInfo | null {
    if (!root) { return null; }
    let rootDir = root;
    let target = path.join(root, 'qqqide.exe');
    try {
        if (!fs.existsSync(target)) {
            rootDir = path.dirname(root);
            target = path.join(rootDir, 'qqqide.exe');
        }
        if (!fs.existsSync(target)) { return null; }
    } catch { return null; }
    let icon = '';
    try {
        const joker = path.join(root, 'joker.exe');
        if (fs.existsSync(joker)) { icon = joker + ',0'; }
        else {
            const ico = path.join(root, 'shell', 'icon.ico');
            icon = fs.existsSync(ico) ? ico : target + ',0';
        }
    } catch { icon = target + ',0'; }
    return { target, workDir: rootDir, icon };
}

function _startMenuPrograms(): string {
    // 环境变量优先（与旧实现同一口径，且不会被任何 app 层重定向影响）；取不到再问 app
    let base = process.env.APPDATA || '';
    if (!base) { try { base = app.getPath('appData'); } catch { base = ''; } }
    if (!base) { base = path.join(os.homedir(), 'AppData', 'Roaming'); }
    const dir = path.join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    // ★ 目录不存在就不写（createShortcuts 会 mkdir 整条树——宁可跳过，也不在别人的盘上造出一棵假 Start Menu）
    try { if (!fs.existsSync(dir)) { return ''; } } catch { return ''; }
    return dir;
}

// ════════════════════════════════════════════════════════════════════════════
// 对账（R4 五步：列 → 分类 → 定保留 → 建/改 → 回收其余）
// ════════════════════════════════════════════════════════════════════════════
export interface ReconcileOpts {
    root?: string;
    enabled?: boolean;
    force?: boolean;
    reason?: string;
    allowUnpackaged?: boolean;   // 单测/真机验证用；生产恒 false（开发态不碰用户桌面）
    storeDir?: string;           // 账本目录覆盖（单测）
}

export interface ReconcileResult {
    ok: boolean;
    skipped?: string;
    error?: string;
    desired: boolean;
    action?: string;
    kept?: string;
    removed?: string[];
    failed?: { file: string; error: string }[];
    count?: number;
    zones?: Array<{ zone: string; action: string; kept: string; removed: number; failed: number }>;
}

/** 一个「可见区」的完整对账：列 → 计划 → 建/改（目标已正确则跳过）→ 回收其余 */
function _zoneApply(zone: string, roots: string[], scanDirs: string[], spec: QdExeInfo | null, desired: boolean, name: string) {
    const entries = listShortcuts(scanDirs);
    const plan = planShortcuts({ roots, scanDirs, entries, desired, name });
    const out = { zone, plan, entries, created: false, createError: '', removed: [] as string[], failed: [] as { file: string; error: string }[] };
    if (plan.keep && spec) {
        // 目标已正确 → 不重写（启动路径上省一次 PS 进程）
        const cur = entries.filter(e => dirKey(e.file) === dirKey(plan.keep))[0];
        const same = !!cur && String(cur.target || '').toLowerCase() === String(spec.target || '').toLowerCase();
        let exists = false;
        try { exists = fs.existsSync(plan.keep); } catch { exists = false; }
        if (!(same && exists)) {
            const r = createShortcuts([{ lnk: plan.keep, target: spec.target, workDir: spec.workDir, icon: spec.icon, desc: 'qd (qqqide)' }]);
            out.created = r.ok;
            if (!r.ok) { out.createError = r.error || 'shortcut-create-failed'; }
        }
    }
    if (plan.recycle.length) {
        const rr = recycleFiles(plan.recycle);
        out.removed = rr.done;
        out.failed = rr.failed;
    }
    return out;
}

export function reconcileQdShortcut(opts: ReconcileOpts = {}): ReconcileResult {
    const storeDir = opts.storeDir;
    const led = readShortcutLedger(storeDir);
    const desired = (typeof opts.enabled === 'boolean') ? opts.enabled : (led.enabled === null ? true : led.enabled);
    const base: ReconcileResult = { ok: true, desired };

    if (!_isWin()) { return Object.assign(base, { skipped: 'unsupported-platform' }); }
    if (!app.isPackaged && !opts.allowUnpackaged) {
        // 开发态不碰用户桌面（与文件关联启动自愈同规）：dev 的 .lnk 目标 = electron.exe，
        // 内容判据认不出，去删只会误伤。
        return Object.assign(base, { skipped: 'dev' });
    }
    if (!opts.force && _lastDesire === desired && (Date.now() - _lastAt) < SAME_DESIRE_THROTTLE_MS) {
        return Object.assign(base, { skipped: 'throttled' });
    }
    const spec = qdExeInfo(opts.root || '');
    if (!spec && desired) {
        base.ok = false;
        base.error = 'no-qqqide-exe';
        return base;
    }
    if (!_acquireLock()) { return Object.assign(base, { skipped: 'locked' }); }
    try {
        _lastDesire = desired; _lastAt = Date.now();
        const zones: ReconcileResult['zones'] = [];
        const removed: string[] = [];
        const failed: { file: string; error: string }[] = [];
        let changed = false;
        let kept = '';
        let action = 'none';

        // ── zone 1：桌面（写根 = 真值桌面 → 公共桌面；对账面含旧版留底的 homedir\Desktop）──
        const roots = desktopRoots();
        const scan = desktopScanDirs();
        const targetDir = desired ? (pickTargetDir(roots) || roots[0] || '') : '';
        if (desired && !targetDir) {
            base.ok = false;
            base.error = 'desktop-unreachable';
            return base;
        }
        const zone1Roots = desired ? [targetDir].concat(roots.filter(r => dirKey(r) !== dirKey(targetDir))) : roots;
        const z1 = _zoneApply('desktop', zone1Roots, scan, spec, desired, QD_LNK_NAME);
        action = z1.plan.action;
        kept = z1.plan.keep;
        if (z1.createError) { base.ok = false; base.error = z1.createError; }
        if (z1.created) { changed = true; }
        z1.removed.forEach(f => removed.push(f));
        z1.failed.forEach(x => failed.push(x));
        if (z1.plan.recycle.length) { changed = true; }
        zones.push({ zone: 'desktop', action: z1.plan.action, kept: z1.plan.keep, removed: z1.removed.length, failed: z1.failed.length });

        // ── zone 2：开始菜单 Programs 根（单目录；Win11 无桌面图标用户走这里）──
        const prog = _startMenuPrograms();
        if (prog) {
            const z2 = _zoneApply('startmenu', [prog], [prog], spec, desired, QD_LNK_NAME);
            if (z2.createError) { base.ok = false; base.error = (base.error ? base.error + '; ' : '') + z2.createError; }
            if (z2.created) { changed = true; }
            z2.removed.forEach(f => removed.push(f));
            z2.failed.forEach(x => failed.push(x));
            if (z2.plan.recycle.length) { changed = true; }
            zones.push({ zone: 'startmenu', action: z2.plan.action, kept: z2.plan.keep, removed: z2.removed.length, failed: z2.failed.length });
        }

        // ── 回读自证：可见桌面上属于 qd 的 .lnk 必须恰好 = desired ? 1 : 0 ──
        //   什么都没动 → 第一次枚举就是真相（不再多花一次 PS）
        const after = changed ? listShortcuts(scan).filter(isQdLnk) : z1.entries.filter(isQdLnk);
        const visibleKeys = new Set(desktopRoots().map(dirKey));
        const visible = after.filter(e => visibleKeys.has(dirKey(path.dirname(e.file))));
        base.count = visible.length;
        const want = desired ? 1 : 0;
        if (visible.length !== want) {
            base.ok = false;
            base.error = (base.error ? base.error + '; ' : '') + 'count=' + visible.length + ' want=' + want;
        }
        writeShortcutLedger({
            enabled: desired,
            at: led.enabled === desired ? led.at : Date.now(),
            by: opts.root || led.by,
            lastReconcileAt: Date.now(),
            lastResult: base.ok ? 'ok' : String(base.error || 'fail'),
            lastCount: visible.length
        }, storeDir);
        return Object.assign(base, {
            action, kept,
            removed: Array.from(new Set(removed)),
            failed,
            zones
        });
    } catch (e: any) {
        return Object.assign(base, { ok: false, error: (e && e.message) || String(e) });
    } finally {
        _releaseLock();
    }
}

// ════════════════════════════════════════════════════════════════════════════
// 单个外来 App 的快捷方式（Everything 等）：同样 first-success + 收敛旧副本
// ════════════════════════════════════════════════════════════════════════════
export interface AppShortcutSpec { name: string; target: string; workDir?: string; icon?: string; desc?: string }

export function reconcileAppShortcut(s: AppShortcutSpec): { ok: boolean; path: string; removed: string[]; error?: string } {
    if (!_isWin()) { return { ok: false, path: '', removed: [], error: 'unsupported-platform' }; }
    const roots = desktopRoots();
    const targetDir = pickTargetDir(roots);
    if (!targetDir) { return { ok: false, path: '', removed: [], error: 'desktop-unreachable' }; }
    const scan = desktopScanDirs();
    const entries = listShortcuts(scan);
    const wantBase = path.basename(String(s.target || '')).toLowerCase();
    const mine = entries.filter(e => {
        if (e.name.toLowerCase() !== String(s.name).toLowerCase()) { return false; }
        const base = path.basename(String(e.target || '').replace(/\//g, '\\')).toLowerCase();
        return !!wantBase && base === wantBase;
    });
    let lnk = path.join(targetDir, s.name);
    const atLnk = entries.filter(e => dirKey(e.file) === dirKey(lnk))[0];
    if (atLnk && !mine.some(e => dirKey(e.file) === dirKey(lnk))) {
        // 同名位置是别人的文件 → 换名，绝不覆盖
        lnk = path.join(targetDir, s.name.replace(/\.lnk$/i, ' (qd).lnk'));
    }
    const recycle = mine.filter(e => dirKey(e.file) !== dirKey(lnk)).map(e => e.file);
    const created = createShortcuts([{ lnk, target: s.target, workDir: s.workDir, icon: s.icon, desc: s.desc }]);
    if (!created.ok) { return { ok: false, path: lnk, removed: [], error: created.error || 'shortcut-create-failed' }; }
    const rr = recycleFiles(recycle);
    return {
        ok: rr.ok,
        path: lnk,
        removed: rr.done,
        error: rr.ok ? undefined : ('recycle-partial:' + rr.failed.map(f => f.file).join(' , '))
    };
}

// ════════════════════════════════════════════════════════════════════════════
// IPC：设置开关（渲染层唯一入口）+ 状态（唯一读口）
// ════════════════════════════════════════════════════════════════════════════
export function registerDesktopShortcutIpc(root: string): void {
    ipcMain.handle('qqqide:desktop:sync-shortcut', (_e: any, enabled: any) => {
        const want = (enabled === true || enabled === 'true');
        // 账本先落（跨包真值），再对账；对账失败如实回传（禁假成功）
        const wrote = writeShortcutLedger({ enabled: want, by: root });
        const r = reconcileQdShortcut({ root, enabled: want, force: true, reason: 'toggle' });
        if (!wrote) { r.ok = false; r.error = (r.error ? r.error + '; ' : '') + 'ledger-write-failed'; }
        return r;
    });
    ipcMain.handle('qqqide:desktop:shortcut-state', () => {
        const led = readShortcutLedger();
        return {
            ok: true,
            platform: process.platform,
            enabled: led.enabled,          // null = 账本还没写过（老版本首启 → 渲染层把本包历史选择迁进来）
            at: led.at,
            ledger: !!led.at,
            lastReconcileAt: led.lastReconcileAt,
            lastResult: led.lastResult,
            lastCount: led.lastCount
        };
    });
}

// ── 单测凸口（纯逻辑；不做任何落盘）──
export const __test = { _freeLnkPath, _startMenuPrograms, _lockFile, LEDGER_V };
