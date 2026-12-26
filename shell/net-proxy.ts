// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// net-proxy.ts — 系统代理自救（回环代理死了，不许把整机网络一起埋掉）
//
// 事实（2026-12-25 实锤）：本机代理工具把 Windows 系统代理设成 127.0.0.1:<port> 后
//   进程被杀/崩溃，注册表 ProxyEnable 仍是 1 —— 所有走 Chromium 网络栈的请求
//   （浏览器、qd 的远程页面与接口）全打向没人监听的端口：现象就是「所有网站打不开」，
//   而走 Node 直连的客户端毫发无损。
//
// 唯一职责：把「回环代理」与「远端代理」分开对待 ——
//   回环且端口没人听 → 本会话强制直连（此时代理本就不可用，直连严格更优）
//   回环且端口在听   → 交还系统策略（该走隧道照走）
//   非回环（公司代理/远端）或配了 PAC → 一律不碰，交还系统策略
// 启动判定一次，之后 20s 复查；只在结论变化时调 session.setProxy（不抖动）。
// ============================================================================

import { session } from 'electron';
import { execFile } from 'child_process';
import * as net from 'net';

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);
const RECHECK_MS = 20000;

export type ProxyMode = 'system' | 'direct';

export interface ProxySnapshot {
    enable: boolean;
    server: string;
    pac: string;
    portOpen: boolean;
}

/** 纯判定：只把「指向本机且没人听」的代理判成直连，其余一律交还系统。 */
export function decideMode(s: { enable: boolean; server: string; pac: string; portOpen: boolean }): ProxyMode {
    if (!s.enable || s.pac) { return 'system'; }
    const ep = pickEndpoint(s.server);
    if (!ep || !LOOPBACK.has(ep.host)) { return 'system'; }
    return s.portOpen ? 'system' : 'direct';
}

/** "127.0.0.1:10808" / "http=127.0.0.1:10808;https=..." → {host, port} */
export function pickEndpoint(server: string): { host: string; port: number } | null {
    for (const raw of String(server || '').split(';')) {
        const eq = raw.indexOf('=');
        const v = (eq >= 0 ? raw.slice(eq + 1) : raw).trim();
        const m = v.match(/^\[?([0-9A-Za-z.:_-]+?)\]?:(\d{1,5})$/);
        if (!m) { continue; }
        const port = parseInt(m[2], 10);
        if (port > 0 && port < 65536) { return { host: m[1].toLowerCase(), port }; }
    }
    return null;
}

function readWinHttpProxy(): Promise<{ enable: boolean; server: string; pac: string }> {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') { resolve({ enable: false, server: '', pac: '' }); return; }
        execFile('reg', ['query', REG_KEY], { windowsHide: true, timeout: 4000, encoding: 'buffer' },
            (err, stdout) => {
                const out = { enable: false, server: '', pac: '' };
                if (err || !stdout) { resolve(out); return; }
                const txt = Buffer.from(stdout).toString('latin1');
                for (const line of txt.split(/\r?\n/)) {
                    const m = line.match(/^\s+(ProxyEnable|ProxyServer|AutoConfigURL)\s+REG_\w+\s+(.*?)\s*$/);
                    if (!m) { continue; }
                    if (m[1] === 'ProxyEnable') { out.enable = /0x1$/i.test(m[2]); }
                    else if (m[1] === 'ProxyServer') { out.server = m[2]; }
                    else { out.pac = m[2]; }
                }
                resolve(out);
            });
    });
}

function probePort(host: string, port: number, timeout = 600): Promise<boolean> {
    return new Promise((resolve) => {
        let done = false;
        const fin = (ok: boolean) => { if (done) { return; } done = true; try { sock.destroy(); } catch { /* ignore */ } resolve(ok); };
        const sock = net.connect({ host, port });
        sock.setTimeout(timeout);
        sock.once('connect', () => fin(true));
        sock.once('timeout', () => fin(false));
        sock.once('error', () => fin(false));
    });
}

async function snapshot(): Promise<ProxySnapshot> {
    const st = await readWinHttpProxy();
    if (!st.enable || st.pac) { return { ...st, portOpen: true }; }
    const ep = pickEndpoint(st.server);
    if (!ep || !LOOPBACK.has(ep.host)) { return { ...st, portOpen: true }; }
    return { ...st, portOpen: await probePort(ep.host, ep.port) };
}

let _applied: ProxyMode | null = null;
let _timer: any = null;

async function tick(say: (m: string) => void): Promise<void> {
    let mode: ProxyMode = 'system';
    try {
        const s = await snapshot();
        mode = decideMode(s);
        if (mode === 'direct') {
            const ep = pickEndpoint(s.server);
            say('[net-proxy] 系统代理指向本机死端口 ' + (ep ? ep.host + ':' + ep.port : s.server)
                + ' → 本次会话直连（页面与接口不再被死代理拖死）');
        }
    } catch (e: any) {
        say('[net-proxy] 判定失败，保持系统策略: ' + ((e && e.message) || e));
        mode = 'system';
    }
    if (mode === _applied) { return; }
    try {
        await session.defaultSession.setProxy(mode === 'direct' ? { mode: 'direct' } : { mode: 'system' });
        _applied = mode;
        if (mode === 'system') { say('[net-proxy] 系统代理可用（或非回环）→ 交还系统策略'); }
    } catch (e: any) {
        say('[net-proxy] setProxy 失败: ' + ((e && e.message) || e));
    }
}

/** 启动自救判定（IDE 域 whenReady 里、任何窗口 loadURL 之前调用；重复调用无副作用）。 */
export function startSystemProxyGuard(say?: (m: string) => void): void {
    const log = say || ((m: string) => { try { console.log(m); } catch { /* ignore */ } });
    void tick(log);
    if (_timer) { return; }
    _timer = setInterval(() => { void tick(log); }, RECHECK_MS);
    try { _timer.unref?.(); } catch { /* ignore */ }
}
