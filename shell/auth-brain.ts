// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// auth-brain.ts — 主进程认证中心大脑（2026-07-31 F34 简化版）
//
// 单例，主进程持有唯一真理。所有窗口通过 IPC 订阅变更。
// safeStorage 读写 + 余额/LV 周期性拉取 + 登录管理。
//
// ★ F34 简化: 砍掉 BrowserWindow 内嵌登录（~150行死代码），
//   砍掉 registerAuthProtocol（仅 BrowserWindow 有用）。
//   登录唯一通道：外部浏览器（走 browser-launcher 健壮 fallback 链）
//   + OS 协议回调 + 主进程轮询兜底。
// ============================================================================

import { safeStorage, BrowserWindow, ipcMain, shell } from 'electron';
import { waitMainWindowShown } from './ipc-secure';
import { getApiBase, isIpMode, requestVia } from './net-link';
import * as crypto from 'crypto';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import { openUrl } from './browser-launcher';
import { setAuthPhone, setAuthToken } from './auth-state';
import { notifyAuthReady } from './wq-ping';

// ═══ 类型 ═══

export interface AuthSnapshot {
    loggedIn: boolean;
    phone: string;
    phoneTail: string;
    countryIso2: string;
    purchased: boolean;
    balanceGe: number | null;
    lvData: LvData | null;
    /** ★ 身份链 B+：等待用户显式授权的账号（拿到即显示确认屏，禁静默落盘） */
    pending: AuthPendingPublic | null;
    /** ★ 一次性登录态通知（UI 按 ts 去重上屏；null = 无） */
    notice: AuthNotice | null;
}

/** 登录态通知
 *  sessionExpired = 服务端判本机凭据已死（设备被吊销 / token 无效）→ 必须重新登录
 *  persistFailed  = 登录态写不进本机安全存储（钥匙串不可用）→ 重启后会掉登录 */
export interface AuthNotice {
    code: 'sessionExpired' | 'persistFailed';
    ts: number;
}

/** 待确认账号（对外投影：不含 token） */
export interface AuthPendingPublic {
    phone: string;
    phoneTail: string;
    countryIso2: string;
    purchased: boolean;
    deviceName: string;
    origin: string;
    ts: number;
}

/** 待确认账号（主进程内持有，含一次性 token） */
interface AuthPending extends AuthPendingPublic {
    token: string;
    session: string;
    /** 回执通道（诊断用：poll / protocol） */
    source: string;
}

export interface LvData {
    level: number;
    level_floor: number;
    progress_pct: number;
    season_short: string;
    season_idx?: number;          // 累计赛季序号（服务端下发，0 起；展示恒 +1）
    total_consumed_ge: string;
    companion_ge: string;         // 当前赛季陪伴折算 ge（等级 = (消费 + 陪伴) / 10）
    total_free_ge: string;
    total_consumed_all_ge: string;
    last_season_level: number;
    country_iso2?: string;
}

export type AuthListener = (snap: AuthSnapshot) => void;

// ═══ 单例 ═══

let _instance: AuthBrain | null = null;

export function getAuthBrain(): AuthBrain {
    if (!_instance) throw new Error('AuthBrain not initialized — call initAuthBrain first');
    return _instance;
}

// ★ 身份链 B+：待确认账号出现/消失的一次性 UI 钩子（唯一注册点 = main.ts）
//   本模块只发「有待确认 / 待确认已清」这一个信号，绝不碰窗口句柄（窗口归 boot.ts / main.ts）。
let _pendingUiHook: ((pending: boolean) => void) | null = null;
export function setPendingUiHook(fn: ((pending: boolean) => void) | null): void { _pendingUiHook = fn; }

export function initAuthBrain(userDataPath: string, portableRoot: string, appVersion: string, isDev: boolean): AuthBrain {
    if (_instance) return _instance;
    _instance = new AuthBrain(userDataPath, portableRoot, appVersion, isDev);
    return _instance;
}

// ═══ 常量 ═══

const AUTH_FILE = 'auth.enc';
// ★ 2026-11-20 入口多线（境内反诈名单事件）：apex `gh555.com` 在境内被置 0.0.0.0（阿里/腾讯递归 DNS）
//   且浏览器 TLS 被 RST → 登录页与 API 全断；子域（灰云直连 CN）不受影响（三条实测全 200）。
//   策略：登录页 + API 一律走候选表，按需探活（5 分钟缓存），请求异常自动轮换下一条，永不回退 apex。
//   ★ 2026-12-26：末尾补 www.qqqide.com —— 第二备案域（同后端、独立域名族）。
//     gh555.com 整族不可达时（12-20 联通案例），前三条全挂后仍有可用入口。
const HOST_CANDIDATES = ['www.gh555.com', 'cnk.gh555.com', 'direct-cn.gh555.com', 'www.qqqide.com'];
const HOST_TTL_MS = 300_000;
let _hostIdx = 0;
let _hostAt = 0;
let _hostProbe: Promise<void> | null = null;

function _host(): string { return HOST_CANDIDATES[_hostIdx]; }
function _origin(): string { return 'https://' + _host(); }

// ★ API 基址（登录页 URL 不跟）：域名档维持既有 www→cnk→direct-cn 轮换；
//   线路判定机改档后基址随之改（经 net-link 转发）——否则余额/会话/轮询
//   会一直在同一条已不可达的线上重试。
function _apiOrigin(): string {
    try { if (isIpMode()) { return getApiBase(); } } catch { /* 判定机未就绪 → 走域名档 */ }
    return _origin();
}
function _apiUrl(p: string): string { return _apiOrigin() + '/api' + p; }

// 换下一条线（只在确认该线不可用时调用）
function _rotateHost(reason: string): void {
    if (Date.now() - _hostAt < 10_000) return;   // 抖动保护：10s 内不重复轮换
    _hostIdx = (_hostIdx + 1) % HOST_CANDIDATES.length;
    _hostAt = Date.now();
    console.warn('[auth-brain] host rotate → ' + _host() + ' (' + reason + ')');
}

// 探活：GET /dl/qqqide-up/latest.txt（6 字节静态文本，任意 <400 即视为该线可用）
function _probeHost(host: string): Promise<boolean> {
    return new Promise((resolve) => {
        let done = false;
        const finish = (ok: boolean) => { if (!done) { done = true; resolve(ok); } };
        try {
            const req = https.get('https://' + host + '/dl/qqqide-up/latest.txt',
                { timeout: 5000, headers: { 'User-Agent': 'qqqide-auth' } },
                (res) => { res.resume(); finish((res.statusCode || 0) > 0 && (res.statusCode || 0) < 400); });
            req.on('timeout', () => { try { req.destroy(); } catch (_) { } finish(false); });
            req.on('error', () => finish(false));
        } catch { finish(false); }
    });
}

// 保证当前主机可用（缓存 5 分钟；全不可用也不阻塞流程，5 分钟后重试）
async function ensureHost(): Promise<void> {
    // ★ 判定机已改档（非域名档）：候选域名必然不可达，逐个探活只是白等 3×5s → 跳过
    try { if (isIpMode()) { _hostAt = Date.now(); return; } } catch { /* ignore */ }
    if (_hostAt > 0 && Date.now() - _hostAt < HOST_TTL_MS) return;
    if (_hostProbe) return _hostProbe;
    _hostProbe = (async () => {
        const start = _hostIdx;
        for (let i = 0; i < HOST_CANDIDATES.length; i++) {
            const idx = (start + i) % HOST_CANDIDATES.length;
            if (await _probeHost(HOST_CANDIDATES[idx])) { _hostIdx = idx; _hostAt = Date.now(); return; }
        }
        _hostAt = Date.now();
    })().then(() => { _hostProbe = null; }, () => { _hostProbe = null; });
    return _hostProbe;
}
// ★ 2026-10-02 请求治理：余额/LV 后台轮询 60s → 180s。即时性不靠轮询——
//   每笔计费由 onBillingEvent 合并式补拉（≤2s 广播全窗口），渲染层已停自拉（300s 心跳门）；
//   后台轮询只兜日常闲变（收礼/推荐奖励/陪伴折算），3 分钟节拍无感。
//   多实例 × 多窗口常驻轮询总量砍 2/3（实测 fleet 峰值 lv≈26/分、balance≈22/分）。
const BALANCE_INTERVAL = 180_000;
const LV_INTERVAL = 180_000;
const SESSION_POLL_MS = 3_000;
// ★ 落盘失败通知的重复上限：同一类通知最多每 30 分钟打扰一次（禁每条写盘失败都弹一遍）
const PERSIST_NOTICE_INTERVAL_MS = 30 * 60_000;
// ★ 身份链 B+：登录发起的轮询寿命硬上限（用户不开浏览器/中途放弃 → 禁无限 3s 空转）
const SESSION_MAX_MS = 600_000;
// ★ 手动登录（复制链接）：同一份会话的复用窗——用户反复右键必须是同一条链接，
//   否则后一次右键会把前一条（可能已经粘进某个浏览器）当场变成死链。
const LOGIN_LINK_REUSE_MS = 300_000;
// ★ 身份链 B+：退出登录的服务端吊销预算（三处断开的第二处；超时即如实上报未断开）
const REVOKE_TIMEOUT_MS = 6_000;

// ★ 2026-10-05: 平台感知设备名（对齐载荷 _buildDeviceName 与服务端 {IDE品类}_{OS}_{arch} 契约）。
//   旧为硬编码 'qqqide_Win_x64'——mac/linux 上也显示 Win_x64（登录 URL + 设备记录全错）。
//   映射：win32→Win / darwin→macOS / linux→Linux；arch：arm64 原样，其余 x64。
function _deviceName(): string {
    const plat = process.platform === 'darwin' ? 'macOS' : process.platform === 'linux' ? 'Linux' : 'Win';
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    return `qqqide_${plat}_${arch}`;
}

// ★ HTTP JSON 往返：Electron 22.3.27 的 net 模块无 fetch（该版源码仅 request/isOnline）——
//   统一走 Node https（wq-ping 同款模式）；返回形状对齐 fetch 最小面 { ok, status, data }。
// ★ 一律经 net-link.requestVia 发出：连接方式由线路判定机决定（部件缺席 = 普通 https）
function _apiJson(
    url: string,
    opts: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; timeout?: number },
): Promise<{ ok: boolean; status: number; data: any }> {
    return new Promise((resolve, reject) => {
        let origin = '';
        let pathAndQuery = '';
        try {
            const u = new URL(url);
            origin = u.origin;
            pathAndQuery = u.pathname + u.search;
        } catch (e) { reject(e); return; }
        const req = requestVia(origin, {
            path: pathAndQuery,
            method: opts.method,
            headers: opts.headers,
            timeout: opts.timeout || 15_000,
        }, (res: any) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
                const status = res.statusCode || 0;
                let data: any = null;
                try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* 非 JSON → data=null */ }
                resolve({ ok: status >= 200 && status < 300, status, data });
            });
        });
        req.on('timeout', () => { req.destroy(new Error('timeout')); });
        req.on('error', reject);
        if (opts.body) { try { req.write(opts.body); } catch { /* ignore */ } }
        req.end();
    });
}

function _apiGetJson(url: string, init?: { headers?: Record<string, string> }): Promise<{ ok: boolean; status: number; data: any }> {
    return _apiJson(url, { method: 'GET', headers: init?.headers });
}

// ★ 401/403 是否等于「这份凭据已经死了」——只有这些码才允许本地登出。
//   SECOND_AUTH_REQUIRED / banned / spend_verify_required 都不算：凭据本身还有效，
//   一律登出只会让用户莫名其妙掉登录（旧实现只要 401 就 clearAuth，这是个真 bug）。
function _isDeadCredential(status: number, data: any): boolean {
    if (status !== 401) return false;
    const code = String((data && (data.code || data.error)) || '');
    return code === 'DEVICE_REVOKED' || code === 'INVALID_TOKEN' || code === 'MISSING_TOKEN' || code === 'UNAUTHORIZED';
}

// ═══ 实现 ═══

class AuthBrain {
    private authData: { token: string; phone: string; country_iso2: string; purchased: boolean; device_name: string; ts: number } | null = null;
    private balanceGe: number | null = null;
    private lvData: LvData | null = null;
    private listeners: Set<AuthListener> = new Set();
    private balanceTimer: ReturnType<typeof setInterval> | null = null;
    private lvTimer: ReturnType<typeof setInterval> | null = null;
    private _balanceRefetchTimer: ReturnType<typeof setTimeout> | null = null;
    private _lastBalanceFetchAt = 0;
    private _lastLvFetchAt = 0;
    private authFile: string;
    private _sessionId: string | null = null;
    private _sessionPollTimer: ReturnType<typeof setInterval> | null = null;
    // ★ 身份链 B+：登录会话的起点时刻与目标入口（轮询寿命闸 + 确认屏「来源」展示）
    private _sessionStartedAt = 0;
    private _sessionHost = '';
    /** 本次登录会话的登录页 URL（手动登录要把它交给用户，重复右键必须交出同一条） */
    private _sessionUrl = '';
    // ★ 身份链 B+：待确认账号——轮询/协议回执只把账号提上来，落盘一律等用户点头
    private _pending: AuthPending | null = null;
    /** 上一次已通知壳层的 pending 时刻（0 = 无）——只在「有↔无」变化时发信号，防高频广播打爆 */
    private _notifiedPendingTs = 0;
    /** ★ 登录态通知（凭据失效 / 无法落盘）——随 snapshot 下发给 UI，按 ts 去重上屏 */
    private _notice: AuthNotice | null = null;

    constructor(
        private userDataPath: string,
        private portableRoot: string,
        private appVersion: string,
        private isDev: boolean,
    ) {
        this.authFile = path.join(userDataPath, 'alphal', AUTH_FILE);
    }

    // ═══ 公开只读属性 ═══

    get isLoggedIn() { return !!(this.authData?.token); }
    get phone() { return this.authData?.phone || ''; }
    get token() { return this.authData?.token || ''; }
    get countryIso2() { return this.authData?.country_iso2 || ''; }
    get purchased() { return !!(this.authData?.purchased); }
    get balance() { return this.balanceGe; }
    get lv() { return this.lvData; }

    // ═══ 订阅 ═══

    subscribe(fn: AuthListener): () => void {
        this.listeners.add(fn);
        try { fn(this._snapshot()); } catch { /* ignore */ }
        return () => { this.listeners.delete(fn); };
    }

    // ═══ 认证操作 ═══

    /** ★ 待确认账号的对外投影（无 token） */
    get pending(): AuthPendingPublic | null {
        const p = this._pending;
        if (!p) return null;
        return {
            phone: p.phone, phoneTail: p.phoneTail, countryIso2: p.countryIso2,
            purchased: p.purchased, deviceName: p.deviceName, origin: p.origin, ts: p.ts,
        };
    }

    async setAuth(token: string, phone: string, countryIso2?: string, purchased?: boolean): Promise<void> {
        this.authData = {
            token, phone,
            country_iso2: countryIso2 || '',
            purchased: !!purchased,
            device_name: _deviceName(),
            ts: Date.now(),
        };
        this._notice = null;   // 新登录成功 → 旧的一切通知作废
        await this._persist();
        this._startPolling();
        this._stopSessionPoll();
        this._broadcast('login');
        setAuthPhone(phone);
        setAuthToken(token);
        notifyAuthReady();
    }

    /** ★ 激活状态落盘（认证态唯一真理源 = 本文件的 auth.enc）。
     *  为什么必须落：purchased 只在登录/协议握手时由服务器带下来；用户用完免费额度再买 ——
     *  不落盘则下次启动 purchased=false → 激活用户也要现查一次（零缓存失效），
     *  且渲染层那句「查到激活就落盘」当年指向一个不存在的函数（悬空引用，实锤）。 */
    async markPurchased(): Promise<boolean> {
        if (!this.authData || this.authData.purchased) { return !!this.authData; }
        this.authData.purchased = true;
        try { await this._persist(); } catch { /* 落盘失败不阻断：下次现查仍能拿到真值 */ }
        this._broadcast('purchased');
        return true;
    }

    // ★ 身份链 B+：退出 = 三处同时断开
    //   ① 本机（auth.enc 与内存、余额/LV 缓存）  ② 服务端设备记录（device 行吊销）
    //   ③ 浏览器（自 B+ 起不再是身份决定者：浏览器副本只用于一次性授权，不参与日常身份）
    //   服务端那一处必须真断：删本地文件不等于失效（10 年有效期的 token 仍能调 API）。
    //   网络不通时不阻断本地退出（用户意图优先），但如实返回 revoked=false 让 UI 说清楚。
    async clearAuth(): Promise<{ revoked: boolean }> {
        const tok = this.authData?.token || '';
        let revoked = true;
        if (tok) { revoked = await this._revokeToken(tok); }
        this.authData = null;
        this.balanceGe = null;
        this.lvData = null;
        this._pending = null;
        this._notice = null;   // 主动退出：不留任何旧状态的提示
        this._stopPolling();
        this._stopSessionPoll();
        setAuthPhone('');
        setAuthToken('');
        try { if (fs.existsSync(this.authFile)) fs.unlinkSync(this.authFile); } catch { /* ignore */ }
        this._broadcast('logout');
        if (!revoked) { console.warn('[auth-brain] logout: local cleared, server-side revoke FAILED (offline)'); }
        return { revoked };
    }

    // ★ 服务端吊销单个设备 token（POST /api/logout 幂等，带该 token 即吊销自己的 device 行）
    private async _revokeToken(tok: string): Promise<boolean> {
        if (!tok) return true;
        try {
            const resp = await _apiJson(_apiUrl('/logout'), {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', 'Content-Length': '2' },
                body: '{}',
                timeout: REVOKE_TIMEOUT_MS,
            });
            if (resp.ok) return true;
            console.warn('[auth-brain] revoke HTTP ' + resp.status);
            return false;
        } catch (e: any) {
            console.warn('[auth-brain] revoke error: ' + ((e && e.message) || e));
            return false;
        }
    }

    async restore(): Promise<boolean> {
        // ★ mac 安全阀（2026-09-19）: safeStorage 首次访问可能触发系统钥匙串授权弹窗
        //   （应用重签名后 ACL 变更）——同步调用会冻结主进程事件循环 → 窗口永不出现。
        //   与 ipc-secure 同款门：等主窗口可见后再访问钥匙串（弹窗出现在窗口上方而非冻结 boot）。
        //   ★ 2026-10-05: 门扩展到 linux（keyring 锁定/locked 时 libsecret 同步调用同样冻结）——其余平台立即放行。
        await waitMainWindowShown();
        if (!safeStorage.isEncryptionAvailable()) return false;
        try {
            if (!fs.existsSync(this.authFile)) return false;
            const encrypted = fs.readFileSync(this.authFile);
            const raw = safeStorage.decryptString(encrypted);
            const data = JSON.parse(raw);
              if (data?.token && data?.phone) {
                // ★ 2026-10-05: 迁移历史值——旧版全平台硬编码 'qqqide_Win_x64'，不符当前平台即重算并回写
                //   （老 mac/linux 用户自愈；Windows 值本就相符 → 零变化）。
                const dn = _deviceName();
                const needFix = data.device_name !== dn;
                this.authData = {
                    token: data.token, phone: data.phone,
                    country_iso2: data.country_iso2 || '',
                    purchased: !!data.purchased,
                    device_name: dn,
                    ts: Date.now(),
                };
                this._startPolling();
                if (needFix) { try { await this._persist(); } catch { /* ignore */ } }
                this._broadcast('restore');
                return true;
            }       } catch { /* ignore */ }
        return false;
    }

    // ═══ 余额 / LV ═══

    updateBalance(ge: number): void {
        this.balanceGe = ge;
        this._broadcast('balance');
    }

    async onBillingEvent(costWge: number): Promise<void> {
        if (this.lvData && costWge > 0) {
            const WL = 10 * 10000;
            const wge = (this.lvData.level_floor * WL) + (this.lvData.progress_pct / 100 * WL) + costWge;
            this.lvData.level_floor = Math.floor(wge / WL);
            this.lvData.progress_pct = (wge % WL) / WL * 100;
        }
        this._broadcast('billing');
        // ★ 2026-10-01：billing 后合并式补拉余额（服务端真值）→ 广播全窗口——
        //   替代渲染层「整数余额 − 小数费用」本地扣减（曾致 373/374 反复横跳）；钱花掉 ≤2s 全窗口同步
        this._scheduleBalanceRefetch();
        this._fetchLvThrottled();
    }

    // ═══ 登录 — 外部浏览器 + OS 协议回调 + 轮询兜底 ═══
    // ★ 走 browser-launcher 健壮 fallback 链（ShellExecuteW → explorer → …），
    //   根治 Win11 Edge Startup Boost 旧 bug。非裸 shell.openExternal。

    // ★ 身份链 B+：两个入口语义
    //   普通登录 = 复用浏览器已有登录态（体验优先，账号由随后的确认屏显露）
    //   fresh=true = 「换账号」：登录页跳过快速路径并清掉本域存量身份，强制走真实验证码
    async openLoginExternal(opts?: { fresh?: boolean }): Promise<string> {
        const loginUrl = await this._beginLoginSession(opts);
        // ★ 走 browser-launcher 完整 fallback 链（用户没有选择权：这就是系统默认浏览器）
        openUrl(loginUrl);
        return loginUrl;
    }

    /** ★ 手动登录（登录钮右键）：只交出一条登录链接，一个浏览器都不打开。
     *  为什么需要：左键只能交给系统默认浏览器——账号由那个浏览器既有的登录态决定；
     *  一台机器常有多套浏览器（各自登录着不同账号）时，用户需要自己挑一个浏览器。
     *  链接与左键完全同构（同一套会话/轮询/确认屏），差别只在「谁来打开」。
     *  - 已登录 → null（登录钮此时本就隐藏）
     *  - 已有存活会话 → 原样复用（反复右键 = 同一条链接，禁让手里那份当场作废）
     *  - 否则新建一次会话（旧的待确认按既有语义作废，与左键一致） */
    async copyLoginLink(): Promise<string | null> {
        if (this.isLoggedIn) return null;
        const alive = !!this._sessionUrl && !!this._sessionId && !!this._sessionStartedAt &&
            (Date.now() - this._sessionStartedAt) < LOGIN_LINK_REUSE_MS;
        if (alive && !this._pending) {
            console.log('[auth-brain] copyLoginLink: reuse session=' + String(this._sessionId).slice(0, 8));
            this._startSessionPoll();   // 幂等：确保轮询仍在跑
            return this._sessionUrl;
        }
        return await this._beginLoginSession();
    }

    /** 建立一次登录会话（建会话 + 开始轮询），不打开浏览器——两条入口共用，URL 只在这一处拼装 */
    private async _beginLoginSession(opts?: { fresh?: boolean }): Promise<string> {
        const sessionId = this._genSessionId();
        this._sessionId = sessionId;
        this._sessionStartedAt = Date.now();
        // ★ 重开登录 = 旧的待确认作废：必须广播一次，否则确认屏会停在屏幕上指向一份已作废的凭据
        const hadPending = !!this._pending;
        this._pending = null;
        if (hadPending) this._broadcast('pending-cleared');
        // ★ 2026-11-20：先确认一条可用入口线（这是「用户浏览器能不能打开登录页」的唯一决定点）
        await ensureHost();
        // ★ 2026-12-20：线路判定机已改档时，登录页与 API 必须同一基址（页面静态资源已改同源相对路径）；
        //   域名档行为不变（_apiOrigin() 仍是当前 host 候选）。
        const base = _apiOrigin();
        this._sessionHost = base.replace(/^https:\/\//, '');
        const fresh = opts?.fresh ? '&fresh=1' : '';
        const loginUrl = `${base}/login?from=ide&session=${sessionId}&device_name=${_deviceName()}&goods=qqqide${fresh}`;
        this._sessionUrl = loginUrl;

        console.log('[auth-brain] login session: ' + sessionId.slice(0, 8) + (opts?.fresh ? ' (fresh)' : '') + '...');

        // ★ 启动轮询（3s 间隔，拿到账号即停并升为待确认）
        this._startSessionPoll();
        return loginUrl;
    }

    // ★ 身份链 B+：待确认账号的唯一入口（轮询与协议回执都汇到这里，保证一个语义）
    //   禁在这里落盘：拿到 token ≠ 用户授权。账号尾号 / 设备名 / 来源先上去让人看一眼。
    private _offerPending(p: AuthPending): void {
        if (!p.token) return;
        if (this.isLoggedIn) { console.log('[auth-brain] pending ignored: already logged in'); return; }
        this._pending = p;
        this._stopSessionPoll();
        console.log('[auth-brain] pending account offered: phone=' + (p.phoneTail || '') + ' via ' + p.source);
        this._broadcast('pending');
    }

    // ★ 身份链 B+：【就是它】= 唯一的落盘入口
    async confirmPending(): Promise<boolean> {
        const p = this._pending;
        if (!p) return false;
        this._pending = null;
        console.log('[auth-brain] pending confirmed: phone=' + (p.phoneTail || ''));
        await this.setAuth(p.token, p.phone, p.countryIso2, p.purchased);
        return true;
    }

    // ★ 身份链 B+：【换账号】= 丢弃 + 服务端吊销 + 强制真实登录
    //   丢弃必须真丢：那个 token 是 10 年有效期的设备凭据，不吊销 = 一个无人持有却能用的身份。
    async rejectPending(): Promise<boolean> {
        const p = this._pending;
        if (!p) return false;
        this._pending = null;
        console.log('[auth-brain] pending rejected: phone=' + (p.phoneTail || '') + ' → revoke + fresh login');
        this._broadcast('pending-cleared');
        await this._revokeToken(p.token);
        await this.openLoginExternal({ fresh: true });
        return true;
    }

    /** ★ 身份链 B+：协议回执（qqqide://auth）——只当冗余传输，且必须能对上本次发起的 session
     *  不对上（浏览器历史/旧标签刷新/别人的链接）= 一律丢弃，禁把任何陈年回执变成身份。 */
    offerFromProtocol(token: string, phone: string, countryIso2: string, purchased: boolean, session: string): boolean {
        if (!token) return false;
        if (this.isLoggedIn) { console.log('[auth-brain] protocol auth ignored: already logged in'); return false; }
        if (!this._sessionId || !session || session !== this._sessionId) {
            console.log('[auth-brain] protocol auth ignored: stale session (got=' + (session ? session.slice(0, 8) : 'none') + ')');
            return false;
        }
        this._offerPending({
            token, phone, phoneTail: phone ? phone.slice(-4) : '', countryIso2, purchased,
            deviceName: _deviceName(), origin: this._sessionHost || _host(),
            session, ts: Date.now(), source: 'protocol',
        });
        return true;
    }

    private _genSessionId(): string {
        return crypto.randomBytes(16).toString('hex');
    }

    // ═══ 会话轮询（OS 协议回调失败时的兜底） ═══
    // ★ F39 修复: _stopSessionPoll() 会清空 _sessionId → _startSessionPoll 直接 return →
    //   轮询从未启动（F25 引入，n ginx 日志 auth/poll 请求数为 0）。
    //   此处只清旧 timer，保留 _sessionId。

    private _startSessionPoll(): void {
        if (this._sessionPollTimer) {
            clearInterval(this._sessionPollTimer);
            this._sessionPollTimer = null;
        }
        if (!this._sessionId) return;
        const sid = this._sessionId;
        this._sessionPollTimer = setInterval(async () => {
            if (!this._sessionId || this._sessionId !== sid || this.isLoggedIn || this._pending) {
                this._stopSessionPoll();
                return;
            }
            // ★ 寿命硬上限：用户中途放弃 → 禁无限 3s 空转（服务端零负载，也不再白占 session）
            if (this._sessionStartedAt && Date.now() - this._sessionStartedAt > SESSION_MAX_MS) {
                console.log('[auth-brain] session poll expired (' + Math.round(SESSION_MAX_MS / 60000) + 'min)');
                this._stopSessionPoll();
                this._broadcast('expired');
                return;
            }
            try {
                // ★ 与登录页同域（同一 host 候选）——客户能打开登录页就能 poll。
                const resp = await _apiGetJson(_apiUrl(`/gaea/qqq/auth/poll?session=${sid}`));
                if (!resp.ok) {
                    console.warn('[auth-brain] poll HTTP ' + resp.status + ' for session=' + sid.slice(0, 8));
                    return;
                }
                const data = resp.data;
                if (data?.ok && data.token) {
                    console.log('[auth-brain] poll got token, phone=' + (data.phone || '').slice(-4) + ' → await confirmation');
                    // ★ 身份链 B+：禁在这里 setAuth——拿到 token ≠ 用户授权（静默落盘 = 本次事故的根因）
                    this._offerPending({
                        token: data.token,
                        phone: data.phone || '',
                        phoneTail: data.phone ? String(data.phone).slice(-4) : '',
                        countryIso2: data.country_iso2 || '',
                        purchased: !!data.purchased,
                        deviceName: _deviceName(),
                        origin: this._sessionHost || _host(),
                        session: sid,
                        ts: Date.now(),
                        source: 'poll',
                    });
                }
            } catch (e: any) {
                console.warn('[auth-brain] poll fetch error for session=' + sid.slice(0, 8) + ': ' + (e?.message || e));
                _rotateHost('poll fetch failed');
            }
        }, SESSION_POLL_MS);
    }

    private _stopSessionPoll(): void {
        if (this._sessionPollTimer) {
            clearInterval(this._sessionPollTimer);
            this._sessionPollTimer = null;
        }
        this._sessionId = null;
    }

    // ═══ 内部 ═══

    _snapshot(): AuthSnapshot & { token?: string } {
        return {
            loggedIn: this.isLoggedIn,
            phone: this.phone,
            phoneTail: this.phone ? this.phone.slice(-4) : '',
            countryIso2: this.countryIso2,
            purchased: this.purchased,
            balanceGe: this.balanceGe,
            lvData: this.lvData,
            pending: this.pending,
            notice: this._notice,
            token: this.token || undefined,
        };
    }

    private async _persist(): Promise<void> {
        // ★ 2026-10-05: 与 restore 同门——encrypt（store_sync）同样可能冻结主进程（linux keyring / mac 钥匙串）
        await waitMainWindowShown();
        if (!this.authData) return;
        if (!safeStorage.isEncryptionAvailable()) {
            // ★ 禁静默：安全存储不可用 = 这份登录态永远不会落盘（重启即掉登录），必须让人知道
            console.warn('[auth-brain] persist skipped: safeStorage unavailable');
            this._raiseNotice('persistFailed');
            return;
        }
        try {
            const dir = path.dirname(this.authFile);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const payload = {
                token: this.authData.token,
                phone: this.authData.phone,
                country_iso2: this.authData.country_iso2,
                purchased: this.authData.purchased,
                device_name: this.authData.device_name,
            };
            const encrypted = safeStorage.encryptString(JSON.stringify(payload));
            fs.writeFileSync(this.authFile, new Uint8Array(encrypted));
        } catch (e: any) {
            // ★ 禁静默：写盘失败 = 下次启动掉登录，用户有权在当下就知道（而不是重启后疑惑）
            console.warn('[auth-brain] persist failed: ' + ((e && e.message) || e));
            this._raiseNotice('persistFailed');
        }
    }

    /** ★ 渲染层转达「服务端说这份凭据已死」（401 DEVICE_REVOKED）→ 本地登出 + 上屏。
     *  登出权留在主进程：渲染层只是信使，不掌握账号状态真值。 */
    notifyInvalidFromRenderer(): void {
        this._signOutLocally('sessionExpired');
    }

    /** 立一条登录态通知并广播（同码 30 分钟内不重复打扰） */
    private _raiseNotice(code: AuthNotice['code']): void {
        const now = Date.now();
        if (this._notice && this._notice.code === code && now - this._notice.ts < PERSIST_NOTICE_INTERVAL_MS) return;
        this._notice = { code, ts: now };
        this._broadcast('notice-' + code);
    }

    /** ★ 服务端判本机凭据已死 → 本地登出 + 如实上屏
     *  禁走 clearAuth()：那条路会再打一次 /logout（死 token 必失败），UI 只会说「注销未完成」，
     *  把真正的「凭证已失效，请重新登录」掩盖掉。 */
    private _signOutLocally(code: AuthNotice['code']): void {
        if (!this.authData) return;
        console.warn('[auth-brain] local sign-out: ' + code);
        this.authData = null;
        this.balanceGe = null;
        this.lvData = null;
        this._pending = null;
        this._stopPolling();
        this._stopSessionPoll();
        setAuthPhone('');
        setAuthToken('');
        try { if (fs.existsSync(this.authFile)) fs.unlinkSync(this.authFile); } catch { /* ignore */ }
        this._notice = { code, ts: Date.now() };
        this._broadcast('signout-local');
    }

    private _broadcast(reason: string): void {
        const snap = this._snapshot();
        // ★ 身份链 B+：待确认账号首次出现 / 消失 → 通知壳层（把窗口亮到人眼前 / 清任务栏闪烁）
        const pts = this._pending ? this._pending.ts : 0;
        if (pts !== this._notifiedPendingTs) {
            this._notifiedPendingTs = pts;
            try { if (_pendingUiHook) _pendingUiHook(!!pts); } catch { /* ignore */ }
        }
        for (const win of BrowserWindow.getAllWindows()) {
            if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
            try { win.webContents.send('qqqide:auth:changed', snap); } catch { /* ignore */ }
        }
        for (const fn of this.listeners) {
            try { fn(snap); } catch { /* ignore */ }
        }
    }

    private _startPolling(): void {
        this._stopPolling();
        this._fetchBalance();
        this._fetchLv();
        this.balanceTimer = setInterval(() => this._fetchBalance(), BALANCE_INTERVAL);
        this.lvTimer = setInterval(() => this._fetchLv(), LV_INTERVAL);
    }

    private _stopPolling(): void {
        if (this.balanceTimer) { clearInterval(this.balanceTimer); this.balanceTimer = null; }
        if (this.lvTimer) { clearInterval(this.lvTimer); this.lvTimer = null; }
    }

    private async _fetchBalance(): Promise<void> {
        if (!this.authData?.token) return;
        this._lastBalanceFetchAt = Date.now();
        try {
            const resp = await _apiGetJson(_apiUrl('/wallet/balance'), {
                headers: { 'Authorization': 'Bearer ' + this.authData.token }
            });
            if (resp.ok) {
                const data = resp.data;
                if (data?.ok && typeof data.balance !== 'undefined') {
                    this.balanceGe = data.balance;
                    this._broadcast('balance-fetch');
                }
            } else if (resp.status === 401 || resp.status === 403) {
                if (_isDeadCredential(resp.status, resp.data)) {
                    this._signOutLocally('sessionExpired');
                } else {
                    // 二次认证 / 封禁一类：凭据没死，停轮询等用户处理（禁登出）
                    this._stopPolling();
                }
            }
        } catch { _rotateHost('balance fetch failed'); }
    }

    private async _fetchLv(): Promise<void> {
        if (!this.authData?.token) return;
        this._lastLvFetchAt = Date.now();
        try {
            const resp = await _apiGetJson(_apiUrl('/qqq/lv'), {
                headers: { 'Authorization': 'Bearer ' + this.authData.token }
            });
            if (resp.ok) {
                const data = resp.data;
                if (data?.ok) {
                    this.lvData = {
                        level: data.level,
                        level_floor: data.level_floor ?? 0,
                        progress_pct: data.progress_pct ?? 0,
                        season_short: data.season_short || '',
                        season_idx: typeof data.season_idx === 'number' ? data.season_idx : undefined,
                        total_consumed_ge: data.total_consumed_ge || '0',
                        companion_ge: data.companion_ge || '0',
                        total_free_ge: data.total_free_ge || '0',
                        total_consumed_all_ge: data.total_consumed_all_ge || data.total_consumed_ge || '0',
                        last_season_level: data.last_season_level ?? 0,
                        country_iso2: data.country_iso2,
                    };
                    if (data.country_iso2 && this.authData && !this.authData.country_iso2) {
                        this.authData.country_iso2 = data.country_iso2;
                        await this._persist();
                    }
                    this._broadcast('lv-fetch');
                }
            } else if (resp.status === 401 || resp.status === 403) {
                // ★ 只有「凭据已死」才登出；二次认证/封禁/风控登出用户 = 把人赶出去却不知道原因
                if (_isDeadCredential(resp.status, resp.data)) {
                    console.warn('[auth-brain] lv fetch ' + resp.status + ' (' + String(resp.data?.code || '') + ') → sign out locally');
                    this._signOutLocally('sessionExpired');
                }
            }
        } catch { _rotateHost('lv fetch failed'); }
    }

    // ★ 2026-10-01 请求治理：billing 触发的补拉必须合并 + 限频
    //   （高频计费 × 多窗口曾把 balance/lv 拉成全站 Top1/Top2 流量——渲染层已停自拉，此处兜住主进程侧）
    private _scheduleBalanceRefetch(): void {
        if (this._balanceRefetchTimer) return;
        const since = Date.now() - this._lastBalanceFetchAt;
        const delay = since < 20_000 ? (20_000 - since) : 1_500;
        this._balanceRefetchTimer = setTimeout(() => {
            this._balanceRefetchTimer = null;
            this._fetchBalance();
        }, delay);
    }

    private _fetchLvThrottled(): void {
        if (Date.now() - this._lastLvFetchAt < 60_000) return;
        this._fetchLv();
    }

}

// ═══ IPC 注册 ═══

export function registerAuthBrainIpc(brain: AuthBrain): void {
    ipcMain.handle('qqqide:auth:open-login-external', async (_e, opts?: { fresh?: boolean }) => {
        return await brain.openLoginExternal(opts);
    });

    // ★ 手动登录（登录钮右键）：只交出链接，不打开任何浏览器（用户自己挑浏览器 = 自己挑账号）
    ipcMain.handle('qqqide:auth:copy-login-link', async () => {
        return await brain.copyLoginLink();
    });

    // ★ 身份链 B+：确认屏两钮（唯一的落盘 / 丢弃入口）
    ipcMain.handle('qqqide:auth:confirm-pending', async () => {
        return await brain.confirmPending();
    });

    ipcMain.handle('qqqide:auth:reject-pending', async () => {
        return await brain.rejectPending();
    });

    ipcMain.handle('qqqide:auth:logout', async () => {
        return await brain.clearAuth();
    });

    ipcMain.handle('qqqide:auth:get-state', async () => {
        return brain._snapshot();
    });

    // ★ 渲染层收到 DEVICE_REVOKED 的转达口：本地登出由主进程执行（状态真相只在主进程）
    ipcMain.handle('qqqide:auth:invalidate', async () => {
        brain.notifyInvalidFromRenderer();
        return true;
    });

    // ★ 激活状态落盘（不是第二套身份入口：不许写 token/phone，只把已有会话的 purchased 置真并写 auth.enc）
    ipcMain.handle('qqqide:auth:mark-purchased', async () => {
        try { return { ok: await brain.markPurchased() }; } catch { return { ok: false }; }
    });


    ipcMain.on('qqqide:auth:billing', (_e, costWge: number) => {
        brain.onBillingEvent(costWge);
    });

    // ★ 身份链 B+：身份只能在主进程里产生（轮询/协议回执 → confirmPending），
    //   渲染层无任何「把一份 token 写进去」的入口——旧的 qqqide:auth:save 是第二个落盘权，已拆除。
    ipcMain.handle('qqqide:auth:load', async () => {
        if (brain.isLoggedIn) {
            return { token: brain.token, phone: brain.phone, country_iso2: brain.countryIso2, purchased: brain.purchased };
        }
        return null;
    });

    ipcMain.handle('qqqide:auth:clear', async () => {
        const r = await brain.clearAuth();
        return r.revoked;
    });
}
