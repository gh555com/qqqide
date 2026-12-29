// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ext-scheme.ts — 外部移交与本地路径的白名单（唯一判定源）
//
// 两条出口都通向 ShellExecute 语义（cmd start / shell.openExternal）：
//   · openExternal（含 window.open / 主帧导航）→ 只放 http / https / mailto / tel
//   · openPath → 只收本机绝对路径；任何 URL scheme（file: / data: / 自定义）一律拒
// 放行 file: 等于让渲染层任意 JS 直接执行本机程序（.exe 走默认处理器 = 执行）。
// ============================================================================

import { URL } from 'url';
import * as path from 'path';

export const EXTERNAL_SCHEMES: string[] = ['http:', 'https:', 'mailto:', 'tel:'];

/** 交系统外部程序打开：仅四种协议。 */
export function isExternalSchemeAllowed(url: string): boolean {
    if (typeof url !== 'string' || !url) { return false; }
    try {
        return EXTERNAL_SCHEMES.indexOf(new URL(url).protocol) !== -1;
    } catch { return false; }
}

/** openPath 只收本机绝对路径：URL scheme 一律拒（Windows 盘符只有一位，不算 scheme）。 */
export function isOpenPathAllowed(p: string): boolean {
    if (typeof p !== 'string' || !p) { return false; }
    if (/^[a-zA-Z][a-zA-Z0-9+.\-]+:/.test(p)) { return false; }
    return path.isAbsolute(p);
}
