// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// sd-host.ts — SD 系统（独立沙箱窗 · 多窗 · 通用能力桥 · 不自动关窗）
//
// 一份验签过的签名文档（qqqide-doc://run/<sha>）在一扇**独立沙箱窗**里跑。
// 文档窗与主进程只有一个接触面（doc-preload.ts）：
//   qqqideDoc.info()         → {winId, id, sha, kind}（sid 不暴露：只活在主窗 / 壳层）
//   qqqideDoc.cap(op, args)  → 通用能力桥（白名单见下；关窗也是 cap('close')）
//
// 能力桥 ops（一次做全，之后客户端不再为「新需求」发版）：
//   api         {op,data} → 主窗转发 POST /api/qqqide/sd/act（登录态只在主窗；本窗永远拿不到 token）
//   pick        {accept?} → 原生选文件 → 字节交主窗上传 /api/qqqide/sd/upload → {id,name,size,mime,sha256}
//   host        {act}     → 主窗动作（slot / notice / card / tier / dline / z / byok / url / toast / copy / login / cmds）
//   cam         {video?,audio?} → 本窗用户点头一次后，本窗的 media 权限请求（getUserMedia）才放行；关窗即失效
//   clip.read（需窗口聚焦 + 每次用户确认）· clip.write · notify · url ·
//   store.get · store.set（按文档 rev 分桶，16KB）· win.{title,size,close,focus,top} · close
//
// 永恒约束：sandbox:true · contextIsolation · nodeIntegration:false · webSecurity:true ·
//   内存 session（partition=qqqide-doc，关窗即毁）· 零网络（CSP default-src 'none'）·
//   禁导航 / 禁 window.open / 权限默认一律拒（仅本窗 cap('cam') 确认过的那一项 media）·
//   无文件系统 · 无登录态。
// ============================================================================

import { BrowserWindow, clipboard, dialog, ipcMain, Notification, session } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { DOC_SCHEME, loadDocForRun, registerDocSchemes } from './ad-host';
import { openUrl } from './browser-launcher';
import { noSquad, releaseSquad } from './squad-manager';

interface SdWin {
    win: BrowserWindow;
    winId: number;
    id: string;
    rev: number;
    sha: string;
    sid: string;
    kind: string;
    opener: Electron.WebContents | null;
    // 本窗已获用户点头的 media 权限（cap('cam') 才有；关窗即销毁）
    media?: { video: boolean; audio: boolean } | null;
}

interface Pending {
    resolve: (v: any) => void;
    timer: any;
}

const MAX_SD_WINS = 3;
const MAX_PICK_BYTES = 8 * 1024 * 1024;
const STORE_MAX_BYTES = 16 * 1024;
const PENDING_TIMEOUT_MS = 60000;
const SD_OP_RE = /^[a-z0-9][a-z0-9._-]{0,40}$/;
const PICK_MIME: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', pdf: 'application/pdf',
};

const _wins = new Map<number, SdWin>();
const _pending = new Map<number, Pending>();
let _rid = 0;
let _cacheRoot = '';
let _registered = false;

// ── 小工具 ──────────────────────────────────────────────────────────────────

function _bySender(wc: Electron.WebContents): SdWin | null {
    for (const s of _wins.values()) {
        try { if (s.win.webContents.id === wc.id) { return s; } } catch { /* 已销毁 */ }
    }
    return null;
}

// 本窗是否被用户放行过 media（cap('cam') 的结果；没有 = 拒）
function _mediaAllowed(wc: Electron.WebContents): boolean {
    const s = _bySender(wc);
    return !!(s && s.media);
}

// 主窗往返：发一条 qqqide:ad:event 给发起窗，等它用 qqqide:sd:res 回执（带超时）
function _ask(s: SdWin, payload: any): Promise<any> {
    return new Promise((resolve) => {
        const rid = ++_rid;
        const timer = setTimeout(() => {
            _pending.delete(rid);
            resolve({ ok: false, error: 'timeout' });
        }, PENDING_TIMEOUT_MS);
        _pending.set(rid, { resolve, timer });
        try {
            if (s.opener && !s.opener.isDestroyed()) {
                s.opener.send('qqqide:ad:event', Object.assign({ rid, winId: s.winId }, payload));
            } else {
                clearTimeout(timer);
                _pending.delete(rid);
                resolve({ ok: false, error: 'no opener' });
            }
        } catch {
            clearTimeout(timer);
            _pending.delete(rid);
            resolve({ ok: false, error: 'send failed' });
        }
    });
}

function _resolvePending(rid: number, result: any): void {
    const p = _pending.get(rid);
    if (!p) { return; }
    _pending.delete(rid);
    clearTimeout(p.timer);
    try { p.resolve(result); } catch { /* ignore */ }
}

// 文档按 id 分区的本地小 kv（配额 16KB；只存文档自己的状态，不碰任何主窗数据）。
// 按 rev 分桶：文档换了版本（rev 变）旧数据自动作废，不会串给下一版文档。
function _storePath(id: string): string {
    return path.join(_cacheRoot, 'sd', String(id).replace(/[^A-Za-z0-9._-]/g, '_') + '.json');
}
function _storeRead(id: string, rev: number): Record<string, any> {
    try {
        const o = JSON.parse(fs.readFileSync(_storePath(id), 'utf8'));
        if (!o || typeof o !== 'object' || o.rev !== rev) { return {}; }
        return (o.kv && typeof o.kv === 'object') ? o.kv : {};
    } catch { return {}; }
}
function _storeWrite(id: string, rev: number, kv: Record<string, any>): boolean {
    const s = JSON.stringify({ rev, kv });
    if (Buffer.byteLength(s) > STORE_MAX_BYTES) { return false; }
    try {
        const p = _storePath(id);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const tmp = p + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, s, 'utf8');
        fs.renameSync(tmp, p);
        return true;
    } catch { return false; }
}

// ── 开窗（多窗：最多 MAX_SD_WINS 扇；同一份文档可重开）─────────────────────

async function _openSdWin(opts: any, opener: Electron.WebContents | null): Promise<{ ok: boolean; winId?: number; error?: string }> {
    const url = String((opts && opts.url) || '').trim();
    const id = String((opts && opts.id) || '').trim();
    if (!url) { return { ok: false, error: '参数不完整' }; }
    if (_wins.size >= MAX_SD_WINS) { return { ok: false, error: '窗口已打开' }; }
    const d = await loadDocForRun(url, id);

    const ses = session.fromPartition(DOC_SCHEME);   // 非 persist: → 内存 session，零盘上残留
    // ★ 自定义协议不跨 session 共享（Electron 硬约束）：分区 session 自己注册，否则 loadURL 失败 → 窗口停在 about:blank
    registerDocSchemes(ses);
    // 权限默认一律拒：请求面（getUserMedia 等）与检查面（Notification.permission 等）两道都要挂；
    // 唯一例外 = 本窗用户调过 cap('cam') 点头后的 media（摄像头 / 麦克风），关窗即失效
    try {
        ses.setPermissionRequestHandler((wc: any, p: any, cb: any) => cb(p === 'media' && _mediaAllowed(wc)));
    } catch { /* ignore */ }
    try { ses.setPermissionCheckHandler((wc: any, p: any) => p === 'media' && _mediaAllowed(wc)); } catch { /* ignore */ }

    const w = Math.max(260, Math.min(1400, Number(opts && opts.w) || d.w || 460));
    const h = Math.max(200, Math.min(1600, Number(opts && opts.h) || d.h || 420));
    const dark = String((opts && opts.theme) || '') === 'dark';
    const lang = String((opts && opts.lang) || '').replace(/[^A-Za-z-]/g, '').slice(0, 12);
    const title = String((opts && opts.title) || 'qd (qqqide)').slice(0, 80);

    const win = new BrowserWindow({
        width: w, height: h, show: true, autoHideMenuBar: true,
        backgroundColor: dark ? '#11131a' : '#fdf6e3', title,
        webPreferences: {
            preload: path.join(__dirname, 'doc-preload.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
            spellcheck: false, partition: DOC_SCHEME,
        },
    });
    noSquad(win);   // 不进编队：这类窗是主窗里一张卡片的延伸，不占 1 2 q w a s z x
    const rec: SdWin = {
        win, winId: win.id, id: d.id, rev: d.rev, sha: d.sha,
        sid: String((opts && opts.sid) || ''), kind: String((opts && opts.kind) || ''), opener,
    };
    _wins.set(rec.winId, rec);

    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch { /* ignore */ }
    try { win.webContents.on('will-navigate', (ev: any) => { ev.preventDefault(); }); } catch { /* ignore */ }
    win.on('closed', () => {
        _wins.delete(rec.winId);
        releaseSquad(rec.winId);   // 不进编队，只清 noSquad 标记
        try {
            if (opener && !opener.isDestroyed()) {
                opener.send('qqqide:ad:event', { type: 'sd-close', winId: rec.winId, id: rec.id, sid: rec.sid, kind: rec.kind });
            }
        } catch { /* 发起窗已关 */ }
    });

    let q = DOC_SCHEME + '://run/' + d.sha;
    const qs: string[] = [];
    if (lang) { qs.push('lang=' + encodeURIComponent(lang)); }
    if (dark) { qs.push('th=dark'); }
    if (qs.length) { q += '?' + qs.join('&'); }
    try { win.loadURL(q); } catch { /* ignore */ }
    try { win.focus(); } catch { /* ignore */ }   // 阻塞式会话（如年龄申报）必须落在用户眼前
    return { ok: true, winId: rec.winId };
}

// ── 能力桥（唯一出口，逐 op 白名单）─────────────────────────────────────────

async function _cap(s: SdWin, op: string, args: any): Promise<any> {
    if (!SD_OP_RE.test(op)) { return { ok: false, error: 'bad op' }; }
    const a = (args && typeof args === 'object') ? args : {};
    switch (op) {
        case 'api': {
            const sub = String(a.op || '');
            if (!SD_OP_RE.test(sub)) { return { ok: false, error: 'bad op' }; }
            const data = (a.data && typeof a.data === 'object') ? a.data : {};
            const r = await _ask(s, { type: 'sd-api', op: sub, data });
            if (r && r.close && !s.win.isDestroyed()) {
                try { s.win.close(); } catch { /* ignore */ }
            }
            return r || { ok: false, error: 'no result' };
        }
        case 'host': {
            const act = a.act;
            if (!act || typeof act !== 'object') { return { ok: false, error: 'bad act' }; }
            const r = await _ask(s, { type: 'sd-host', act });
            return r || { ok: true };
        }
        case 'pick': {
            try {
                const acc = Array.isArray(a.accept) ? a.accept : [];
                const exts = acc.map((x: any) => String(x).replace(/^\./, '')).filter((x: string) => /^[A-Za-z0-9]{1,8}$/.test(x)).slice(0, 8);
                const filters = exts.length ? [{ name: 'files', extensions: exts }] : [];
                const r = await dialog.showOpenDialog({ properties: ['openFile'], filters });
                if (r.canceled || !r.filePaths || !r.filePaths.length) { return { ok: false, canceled: true }; }
                const fp = r.filePaths[0];
                const st = fs.statSync(fp);
                if (!(st.size > 0) || st.size > MAX_PICK_BYTES) { return { ok: false, error: '文件过大' }; }
                const ext = path.extname(fp).toLowerCase().replace('.', '');
                const mime = PICK_MIME[ext] || '';
                if (!mime) { return { ok: false, error: '不支持的文件类型' }; }
                const buf = fs.readFileSync(fp);
                // 字节直接走结构化克隆（不走 base64：省 33% 体积、免主窗解码循环）
                const res = await _ask(s, {
                    type: 'sd-pick', name: path.basename(fp), size: buf.length, mime, bytes: buf,
                });
                return res || { ok: false, error: '上传失败' };
            } catch { return { ok: false, error: 'pick failed' }; }
        }
        case 'cam': {
            // 摄像头 / 麦克风：本窗用户点头一次，之后本窗的 media 权限请求才放行（关窗即失效）
            try {
                if (!s.win.isFocused()) { return { ok: false, error: '窗口未聚焦' }; }
                const wantVideo = a.video !== false;
                const wantAudio = !!a.audio;
                const what = (wantVideo ? '摄像头' : '') + (wantVideo && wantAudio ? '与' : '') + (wantAudio ? '麦克风' : '');
                if (!what) { return { ok: false, error: '参数错误' }; }
                const r = await dialog.showMessageBox(s.win, {
                    type: 'question', buttons: ['允许', '取消'], defaultId: 1, cancelId: 1, noLink: true,
                    title: 'qd (qqqide)',
                    message: '此文档要使用' + what,
                    detail: '文档 ' + s.id + ' 申请访问本机' + what + '。关窗即失效。',
                });
                if (!r || r.response !== 0) { return { ok: false, canceled: true }; }
                s.media = { video: wantVideo, audio: wantAudio };
                return { ok: true };
            } catch { return { ok: false, error: 'cam failed' }; }
        }
        case 'clip.read': {
            // 剪贴板里可能是密码 / 验证码：只允许用户正看着的这扇窗读，且每次都要用户点头
            try {
                if (!s.win.isFocused()) { return { ok: false, error: '窗口未聚焦' }; }
                const r = await dialog.showMessageBox(s.win, {
                    type: 'question', buttons: ['允许', '取消'], defaultId: 1, cancelId: 1, noLink: true,
                    title: 'qd (qqqide)',
                    message: '此文档要读取剪贴板',
                    detail: '文档 ' + s.id + ' 申请读取系统剪贴板内容。',
                });
                if (!r || r.response !== 0) { return { ok: false, canceled: true }; }
                return { ok: true, text: clipboard.readText() };
            } catch { return { ok: false, error: 'clip failed' }; }
        }
        case 'clip.write': clipboard.writeText(String(a.text || '')); return { ok: true };
        case 'notify': {
            try {
                if (Notification.isSupported()) {
                    new Notification({ title: String(a.title || 'qd (qqqide)').slice(0, 80), body: String(a.body || '').slice(0, 300) }).show();
                    return { ok: true };
                }
            } catch { /* ignore */ }
            return { ok: false, error: 'not supported' };
        }
        case 'url': {
            const u = String(a.url || '');
            if (!/^https:\/\//i.test(u)) { return { ok: false, error: 'bad url' }; }
            try { openUrl(u, s.win.webContents); return { ok: true }; } catch { return { ok: false }; }
        }
        case 'store.get': {
            const o = _storeRead(s.id, s.rev);
            const k = String(a.key || '');
            return { ok: true, value: Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null };
        }
        case 'store.set': {
            const k = String(a.key || '');
            if (!k || k.length > 64) { return { ok: false, error: 'bad key' }; }
            const o = _storeRead(s.id, s.rev);
            if (a.value === null || a.value === undefined) { delete o[k]; } else { o[k] = a.value; }
            return _storeWrite(s.id, s.rev, o) ? { ok: true } : { ok: false, error: 'quota' };
        }
        case 'win': {
            const act = String(a.act || '');
            if (act === 'title') {
                try { s.win.setTitle(String(a.v || 'qd (qqqide)').slice(0, 80)); return { ok: true }; } catch { return { ok: false }; }
            }
            if (act === 'size') {
                const w = Math.max(240, Math.min(1400, Number(a.w) || 0));
                const h = Math.max(180, Math.min(1600, Number(a.h) || 0));
                if (w > 0 && h > 0) { try { s.win.setContentSize(w, h); return { ok: true }; } catch { /* ignore */ } }
                return { ok: false };
            }
            if (act === 'close') { try { s.win.close(); } catch { /* ignore */ } return { ok: true }; }
            if (act === 'focus') { try { s.win.focus(); return { ok: true }; } catch { return { ok: false }; } }
            if (act === 'top') { try { s.win.setAlwaysOnTop(!!a.v); return { ok: true }; } catch { return { ok: false }; } }
            return { ok: false, error: 'bad win act' };
        }
        case 'close': { try { s.win.close(); } catch { /* ignore */ } return { ok: true }; }
    }
    return { ok: false, error: 'unknown op' };
}

// ── IPC 注册 ────────────────────────────────────────────────────────────────

export function registerSdIpc(_appRoot: string, cacheRoot: string): void {
    _cacheRoot = cacheRoot;
    if (_registered) { return; }
    _registered = true;

    // 开 SD 窗（多窗）；opts = {url, id, sid?, kind?, w?, h?, lang?, theme?}
    ipcMain.handle('qqqide:sd:open', async (e: any, opts: any) => {
        try {
            return await _openSdWin(opts || {}, e.sender);
        } catch (err: any) {
            console.warn('[sd-host] open failed: ' + String((err && err.message) || err || ''));
            return { ok: false, error: '内容加载失败' };
        }
    });


    // 主窗回执：{rid, result}
    ipcMain.handle('qqqide:sd:res', async (_e: any, p: any) => {
        if (!p || typeof p.rid !== 'number') { return { ok: false }; }
        _resolvePending(p.rid, (p.result === undefined || p.result === null) ? { ok: false } : p.result);
        return { ok: true };
    });

    // 文档只需要知道「自己是谁」；sid 不暴露（只活在主窗与壳层内存里）
    ipcMain.handle('qqqide:doc:info', (e: any) => {
        const s = _bySender(e.sender);
        if (!s) { return null; }
        return { winId: s.winId, id: s.id, sha: s.sha, kind: s.kind };
    });

    ipcMain.handle('qqqide:doc:cap', async (e: any, op: any, args: any) => {
        const s = _bySender(e.sender);
        if (!s) { return { ok: false, error: 'no session' }; }
        try {
            return await _cap(s, String(op || ''), args);
        } catch (err: any) {
            console.warn('[sd-host] cap failed: ' + String((err && err.message) || err || ''));
            return { ok: false, error: 'cap failed' };
        }
    });

}
