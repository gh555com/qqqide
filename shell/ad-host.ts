// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ad-host.ts — 投放面（独立广告窗）
//
// 四条不变式：
//   I1 只下数据不下代码：广告窗只载本地 webapp/ad/ad.html（只读协议），服务端永不下发 HTML/JS/样式
//   I2 内容即哈希、清单即签名：清单 Ed25519（与发布同一信任根）+ 媒体 sha256；改一字节就播不出来
//   I3 不可信内容不进主窗：独立 BrowserWindow（沙箱 / 独立内存 session / 零网络 / 禁导航 / 极简 preload）
//   I4 能力协商：渲染层按真实能力声明 caps（activity-strip.js），老客户端永远收不到 ad 槽位
//
// 协议 qqqide-ad://
//   qqqide-ad://app/ad.{html,js,css}  → webapp 目录 ad/ 下三件套（白名单）
//   qqqide-ad://media/<sha256>        → 下载并校验过的媒体（只认本次会话登记过的哈希）
//
// 发奖判据在服务端（ad.start 记 t0 → ad.claim 要求 now - t0 ≥ dur）；本文件只保证「播的是验过的东西」。
// ============================================================================

import { BrowserWindow, ipcMain, protocol, session } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';
import { verifyEd25519 } from './auto-updater';
import { openUrl } from './browser-launcher';
import { getDataDir } from './portable-paths';

export const AD_SCHEME = 'qqqide-ad';

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_MEDIA_BYTES = 40 * 1024 * 1024;
const MEDIA_MIME_EXT: Record<string, string> = {
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'image/gif': '.gif',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
};

interface AdMedia { url: string; sha256: string; bytes: number; mime: string; }
interface AdManifest { v: number; cid: string; dur?: number; media: AdMedia[]; landing?: string; text?: any; }

interface AdSessionInit {
    cid: string;
    opener: Electron.WebContents | null;
    title: string;
    sub: string;
    btn: string;
    kind: 'video' | 'image';
    mediaSha: string;
    dur: number;
    landing: string;
}

interface AdSession extends AdSessionInit {
    win: BrowserWindow;
    id: number;
    playAt: number;
    finished: boolean;      // 已把事件回传给发起窗（done / close 只发一次）
}

let _appRoot = '';
let _cacheRoot = '';
let _registered = false;
let _active: AdSession | null = null;
const _mediaMap = new Map<string, string>();   // sha256 → 本地绝对路径（只登记验过的）

// ── 路径 ────────────────────────────────────────────────────────────────────

function _webappDir(): string | null {
    const cand = [
        path.join(getDataDir(), 'webapp'),                       // packaged 运行副本
        path.join(_appRoot, 'server-app'),                       // dev（项目根）
        path.join(_appRoot, 'resources', 'app', 'webapp'),
    ];
    for (const p of cand) {
        try { if (fs.existsSync(path.join(p, 'index.html'))) { return p; } } catch { /* ignore */ }
    }
    return null;
}

function _adCacheDir(): string { return path.join(_cacheRoot, 'ad'); }

// ── 网络（只 https；清单/媒体都整包下载后校验，绝不边下边播）──────────────

function _fetchBuffer(url: string, maxBytes: number, depth = 0): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        if (!/^https:\/\//i.test(url)) { reject(new Error('bad url')); return; }
        const req = https.get(url, {
            timeout: 20000,
            headers: { 'User-Agent': 'qqqide-ad/1' },
        }, (res) => {
            const sc = res.statusCode || 0;
            if (sc >= 300 && sc < 400 && res.headers.location && depth < 3) {
                res.resume();
                let next = '';
                try { next = new URL(res.headers.location, url).toString(); } catch { reject(new Error('bad redirect')); return; }
                resolve(_fetchBuffer(next, maxBytes, depth + 1));
                return;
            }
            if (sc !== 200) { res.resume(); reject(new Error('http ' + sc)); return; }
            const chunks: Buffer[] = [];
            let len = 0;
            res.on('data', (c: Buffer) => {
                len += c.length;
                if (len > maxBytes) { try { req.destroy(); } catch { /* ignore */ } reject(new Error('too large')); return; }
                chunks.push(c);
            });
            res.on('end', () => { resolve(Buffer.concat(chunks)); });
            res.on('error', () => { reject(new Error('net')); });
        });
        req.on('timeout', () => { try { req.destroy(); } catch { /* ignore */ } reject(new Error('timeout')); });
        req.on('error', () => { reject(new Error('net')); });
    });
}

// ── 清单（Ed25519 验签 + 结构校验）────────────────────────────────────────

async function _loadManifest(manifestUrl: string, cid: string): Promise<AdManifest> {
    if (!/^https:\/\//i.test(manifestUrl)) { throw new Error('bad manifest'); }
    const raw = await _fetchBuffer(manifestUrl, MAX_MANIFEST_BYTES);
    const sig = await _fetchBuffer(manifestUrl + '.sig', 1024);
    if (!sig || sig.length !== 64 || !verifyEd25519(raw, sig)) { throw new Error('bad signature'); }
    let m: AdManifest;
    try { m = JSON.parse(raw.toString('utf8')); } catch { throw new Error('bad json'); }
    if (!m || m.v !== 1 || String(m.cid || '') !== cid) { throw new Error('bad manifest'); }
    if (!Array.isArray(m.media) || !m.media.length) { throw new Error('no media'); }
    const media = m.media[0];
    if (!media || !/^[0-9a-f]{64}$/.test(String(media.sha256 || ''))) { throw new Error('bad sha'); }
    if (!MEDIA_MIME_EXT[String(media.mime || '')]) { throw new Error('bad mime'); }
    if (!(Number(media.bytes) > 0 && Number(media.bytes) <= MAX_MEDIA_BYTES)) { throw new Error('bad size'); }
    if (!/^https:\/\//i.test(String(media.url || ''))) { throw new Error('bad media url'); }
    return { v: 1, cid, dur: Number(m.dur) || 0, media: [media], landing: String(m.landing || ''), text: m.text || {} };
}

function _sha256File(p: string): string {
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

async function _ensureMedia(m: AdMedia): Promise<string> {
    const dir = _adCacheDir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    const file = path.join(dir, m.sha256 + MEDIA_MIME_EXT[m.mime]);
    try {
        const st = fs.statSync(file);
        if (st.size === m.bytes && _sha256File(file) === m.sha256) { return file; }
    } catch { /* 未命中 → 下载 */ }
    const buf = await _fetchBuffer(m.url, MAX_MEDIA_BYTES);
    if (buf.length !== m.bytes) { throw new Error('size mismatch'); }
    if (crypto.createHash('sha256').update(buf).digest('hex') !== m.sha256) { throw new Error('hash mismatch'); }
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    return file;
}

// ── 文案（清单 text 按窗口语言挑）─────────────────────────────────────────

function _pickText(t: any, lang: string): string {
    if (!t) { return ''; }
    if (typeof t === 'string') { return t; }
    const l = String(lang || 'zh').toLowerCase();
    const base = l.split(/[-_]/)[0];
    const v = t[l] || t[base] || t.zh || t.en;
    if (typeof v === 'string') { return v; }
    for (const k of Object.keys(t)) { if (typeof t[k] === 'string') { return t[k]; } }
    return '';
}

// ── 窗口 ────────────────────────────────────────────────────────────────────

function _sessionOf(wc: Electron.WebContents): AdSession | null {
    if (!_active) { return null; }
    try { return _active.win.webContents.id === wc.id ? _active : null; } catch { return null; }
}

function _notify(s: AdSession, ev: any): void {
    if (s.finished) { return; }
    s.finished = true;
    try {
        if (s.opener && !s.opener.isDestroyed()) { s.opener.send('qqqide:ad:event', ev); }
    } catch { /* 发起窗已关 */ }
}

function _openWindow(init: AdSessionInit): BrowserWindow {
    const ses = session.fromPartition(AD_SCHEME);   // 非 persist: → 内存 session，零盘上残留
    try { ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false)); } catch { /* ignore */ }
    const win = new BrowserWindow({
        width: 420, height: 720, minWidth: 360, minHeight: 480,
        show: true, autoHideMenuBar: true, backgroundColor: '#0d0f14',
        title: 'qd (qqqide)',
        webPreferences: {
            preload: path.join(__dirname, 'ad-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            spellcheck: false,
            partition: AD_SCHEME,
        },
    });
    const rec: AdSession = { ...init, win, id: win.id, playAt: 0, finished: false };
    _active = rec;

    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch { /* ignore */ }
    try { win.webContents.on('will-navigate', (e: any) => { e.preventDefault(); }); } catch { /* ignore */ }
    win.on('closed', () => {
        if (_active === rec) { _active = null; }
        _notify(rec, { type: 'close', cid: rec.cid });
    });
    try { win.loadURL(AD_SCHEME + '://app/ad.html'); } catch { /* ignore */ }
    return win;
}

// ── IPC / 协议注册 ──────────────────────────────────────────────────────────

export function registerAdIpc(appRoot: string, cacheRoot: string): void {
    _appRoot = appRoot;
    _cacheRoot = cacheRoot;
    if (_registered) { return; }
    _registered = true;

    // 只读协议：白名单三件套 + 本次会话登记过的媒体哈希
    try {
        protocol.registerFileProtocol(AD_SCHEME, (request: any, callback: any) => {
            try {
                const u = new URL(request.url);
                if (u.hostname === 'app') {
                    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
                    if (!/^ad\.(html|js|css)$/.test(rel)) { callback({ error: -6 }); return; }
                    const wd = _webappDir();
                    const abs = wd ? path.join(wd, 'ad', rel) : '';
                    if (abs && fs.existsSync(abs)) { callback({ path: abs }); } else { callback({ error: -6 }); }
                    return;
                }
                if (u.hostname === 'media') {
                    const sha = decodeURIComponent(u.pathname).replace(/^\/+/, '');
                    if (!/^[0-9a-f]{64}$/.test(sha)) { callback({ error: -6 }); return; }
                    const p = _mediaMap.get(sha);
                    if (p && fs.existsSync(p)) { callback({ path: p }); } else { callback({ error: -6 }); }
                    return;
                }
                callback({ error: -6 });
            } catch { callback({ error: -2 }); }
        });
    } catch (e: any) {
        console.warn('[ad-host] protocol register failed: ' + ((e && e.message) || e));
    }

    // 渲染层（主窗）→ 开广告窗：验签 → 校验 → 下载缓存 → 独立窗
    ipcMain.handle('qqqide:ad:open', async (e: any, opts: any) => {
        try {
            const cid = String((opts && opts.cid) || '').trim();
            const manifestUrl = String((opts && opts.manifest) || '').trim();
            const dur = Math.max(1, Math.min(300, Math.round(Number(opts && opts.dur) || 15)));
            const lang = String((opts && opts.lang) || 'zh');
            if (!cid || !manifestUrl) { return { ok: false, error: '参数不完整' }; }
            if (_active && !_active.win.isDestroyed()) {
                try { _active.win.focus(); } catch { /* ignore */ }
                return { ok: false, error: '广告窗口已打开' };
            }
            const m = await _loadManifest(manifestUrl, cid);
            const media = m.media[0];
            const file = await _ensureMedia(media);
            _mediaMap.set(media.sha256, file);
            const kind: 'video' | 'image' = media.mime.indexOf('video/') === 0 ? 'video' : 'image';
            _openWindow({
                cid,
                opener: e.sender,
                title: _pickText(m.text && (m.text.title || m.text), lang),
                sub: _pickText(m.text && (m.text.sub || m.text), lang),
                btn: _pickText(m.text && (m.text.btn || m.text), lang),
                kind,
                mediaSha: media.sha256,
                dur,
                landing: m.landing || '',
            });
            return { ok: true };
        } catch (err: any) {
            const why = String((err && err.message) || err || '');
            console.warn('[ad-host] open failed: ' + why);
            return { ok: false, error: '广告加载失败' };
        }
    });

    // 广告窗 → 主进程：info / play / ended / close / landing
    ipcMain.handle('qqqide:ad:info', (e: any) => {
        const s = _sessionOf(e.sender);
        if (!s) { return null; }
        return {
            cid: s.cid,
            kind: s.kind,
            media: AD_SCHEME + '://media/' + s.mediaSha,
            dur: s.dur,
            title: s.title,
            sub: s.sub,
            btn: s.btn,
            landing: s.landing ? 1 : 0,
        };
    });

    ipcMain.on('qqqide:ad:ev', (e: any, ev: any) => {
        const s = _sessionOf(e.sender);
        if (!s || !ev) { return; }
        const t = String(ev.ev || '');
        if (t === 'play') {
            if (!s.playAt) { s.playAt = Date.now(); }
            return;
        }
        if (t === 'ended') {
            // 页面自证：确实播够 dur（服务端时钟才是发奖判据）
            if (!s.playAt || Date.now() - s.playAt < s.dur * 1000 - 1500) { return; }
            _notify(s, { type: 'done', cid: s.cid });
            try { if (!s.win.isDestroyed()) { s.win.close(); } } catch { /* ignore */ }
            return;
        }
        if (t === 'close') {
            _notify(s, { type: 'close', cid: s.cid });
            try { if (!s.win.isDestroyed()) { s.win.close(); } } catch { /* ignore */ }
            return;
        }
        if (t === 'landing') {
            if (s.landing) { try { openUrl(s.landing, e.sender); } catch { /* ignore */ } }
        }
    });
}
