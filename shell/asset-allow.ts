// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// asset-allow.ts — 资产协议路径白名单的唯一判据（唯一源）
// ============================================================================
// 判定基于 realpath，不是 path.normalize：
//   · 只 normalize 比字符串时，用户目录里的 junction / 符号链接可以让「根内」的路径
//     指向根外任意文件（沙箱目录里建一个 junction 就能读到跨卷的任意文件）。
//   · realpath 先把目标与根都解到真实路径，再按路径分隔符边界比前缀。
//   · realpath 失败（不存在 / 无权读）→ 一律拒。
//   · Windows 文件系统不区分大小写 → 比较前统一小写（native realpath 同时把盘符与
//     目录名归一成磁盘上的真身写法，两边写法不同也能比中）。

import * as fs from 'fs';
import * as path from 'path';

/** 真实路径（realpath）归一；解析不出 → 空串（调用方一律按拒处理） */
export function canonPath(abs: string): string {
    if (!abs || typeof abs !== 'string') { return ''; }
    let real: string;
    try {
        const resolved = path.resolve(abs);
        const rs: any = fs.realpathSync as any;
        real = rs && rs.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
    } catch {
        return '';
    }
    if (!real) { return ''; }
    return process.platform === 'win32' ? real.toLowerCase() : real;
}

/** 目标真实路径是否落在根真实路径之内（含根自身）；边界按路径分隔符，防前缀混淆 */
export function withinRoot(rootReal: string, targetReal: string): boolean {
    if (!rootReal || !targetReal) { return false; }
    if (targetReal === rootReal) { return true; }
    const base = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    return targetReal.startsWith(base);
}

/** 目标是否被任一允许根覆盖（roots 传原始根路径，内部逐个 realpath） */
export function isAllowedUnderRoots(abs: string, roots: Iterable<string>): boolean {
    const target = canonPath(abs);
    if (!target) { return false; }
    for (const root of roots) {
        if (withinRoot(canonPath(root), target)) { return true; }
    }
    return false;
}
