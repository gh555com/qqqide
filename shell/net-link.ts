// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// net-link.ts — 网络基址端口（唯一对外入口）
//
// 为什么有这一层：
//   「线路判定 + 主机自证」那一整套实现属于**可选部件**，不在每个发布树里都有。
//   本文件是它唯一的对外接口：部件在场 → 全部原样转发；部件缺席 → 按「只有域名档」
//   降级（不抛错、不阻断任何调用）。因此**一切消费方只 import 本文件**，
//   永远看不到、也不需要知道部件本身在不在。
//
// 铁律：
//   ① 本文件禁写任何判定逻辑（判定归部件）——这里只有转发与降级两条路。
//   ② 降级路径恒等于「域名档」：普通 https、不挂证书钩子、零附加主机候选。
//      任何新增导出都必须有「部件缺席」的语义，禁把缺席当异常。
//   ③ 装载只做一次，失败恒返回 null 且永不重试、永不抛错（缺席 = 能力不存在）。
//   ④ 部件文件名只出现在下面的装载函数里，禁在别处出现第二个装载点。
// ============================================================================

import * as https from 'https';
import { ClientRequest } from 'http';

/**
 * 可选部件的装载结果（once）。
 * 用运行期拼路径 + existsSync 而不是静态 import：构建期因此不需要该文件存在，
 * 缺席时构建产物里也不会留下一个必然抛错的 require。
 */
const _impl: any = (function loadOptional(): any {
    try {
        const pathMod = require('path') as typeof import('path');
        const fsMod = require('fs') as typeof import('fs');
        const dir = typeof __dirname === 'string' ? __dirname : '.';
        const file = pathMod.join(dir, 'net-origin.js');
        if (!fsMod.existsSync(file)) { return null; }
        return require(file);
    } catch (e) {
        try { console.warn('[net-link] optional part load fail:', e); } catch (_) { /* 日志失败不影响降级 */ }
        return null;
    }
})();

/** 可选部件是否在场（排障/自检用；调用方禁据此改变业务分支——业务分支只看下面各导出的语义） */
export function hasNetLink(): boolean { return !!_impl; }

// ── 线路结论 ────────────────────────────────────────────────────────────────

/** 当前 API 基址。仅在判定机已改档时有意义；部件缺席时返回空串（调用方只在 isIpMode() 为真时才用）。 */
export function getApiBase(): string {
    if (_impl) { return _impl.getApiBase(); }
    return '';
}

/** 是否处于「非域名档」。部件缺席恒 false = 永远走域名档。 */
export function isIpMode(): boolean {
    if (_impl) { return _impl.isIpMode(); }
    return false;
}

/** 判定机已自证的主机名（供按主机名轮换的模块追加到候选表末位）。部件缺席恒空表。 */
export function getVerifiedIpHosts(): string[] {
    if (_impl) { return _impl.getVerifiedIpHosts(); }
    return [];
}

// ── 连接（唯一实现；降级 = 普通 https） ─────────────────────────────────────

export function requestVia(
    base: string,
    options: https.RequestOptions,
    cb?: (res: any) => void,
): ClientRequest {
    if (_impl) { return _impl.requestVia(base, options, cb); }
    let host = '';
    let port = 443;
    try {
        const u = new URL(base);
        host = u.hostname;
        port = u.port ? parseInt(u.port, 10) : 443;
    } catch (e) { /* base 非法 → 交给 https.request 报错，与部件行为一致 */ }
    const opts: https.RequestOptions = Object.assign({}, options, { hostname: host, port, protocol: 'https:' });
    return cb ? https.request(opts, cb) : https.request(opts);
}

// ── 证书闸门（主进程 certificate-error 专用） ──────────────────────────────

/** 判定机已自证该主机且指纹逐字节相符 → true。部件缺席恒 false（不放行任何例外）。 */
export function allowPinnedIpUrl(url: string, certificate: any): boolean {
    if (_impl) { return _impl.allowPinnedIpUrl(url, certificate); }
    return false;
}

// ── 生命周期（缺席 = 空操作） ───────────────────────────────────────────────

export function initNetOrigin(opts?: { dataDir?: string }): void {
    if (_impl) { _impl.initNetOrigin(opts); }
}

export function startNetOrigin(): void {
    if (_impl) { _impl.startNetOrigin(); }
}
