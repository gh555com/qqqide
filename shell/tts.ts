// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// tts.ts — 朗读（离线 TTS）
//   · 引擎 = sherpa-onnx 离线命令行（按需下载，落在 {engines}/tts/）
//   · 声音 = 按语种模型包（tar.bz2，按需下载 → {engines}/tts/models/<id>/）
//   · 合成 = qz.spawn 调 sherpa-onnx-offline-tts → 写出 wav → 回报时长（渲染层据此接续播放）
//   · 混读 = 一段文字按语种切段 → 各段走本语种声音包 → 合并成一条 wav（中英混排不丢英文）
//   · 响度 = 合成后统一归一 + 限幅（朗读音量固定，不跟设置主音量）
//   · 渲染层永远只看到一个按钮：下载 / 语种 / 选音色全部在壳层内部完成
// ============================================================================

import { ipcMain, BrowserWindow, net } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { enginesRoot, getComponentBin } from './component-checker';
import { QzSpawn } from './qz-spawn';

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const SHERPA_VER = '2.0.4';
const ENGINE_ARCHIVE = `sherpa-onnx-v${SHERPA_VER}-win-x64-shared-MD-Release.tar.bz2`;
const ENGINE_URLS = [`${RELEASE}/v${SHERPA_VER}/${ENGINE_ARCHIVE}`];
const ENGINE_BINARIES = ['sherpa-onnx-offline-tts.exe', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll'];
const MODEL_BASE = `${RELEASE}/tts-models`;

interface TtsVoiceDef {
    id: string;
    lang: string;
    archive: string;
    urls: string[];
    extras?: { name: string; url: string }[];
}

// 语种 → 声音包。新增语种只加一条：下载、解包、参数推导全部自动。
const VOICES: TtsVoiceDef[] = [
    {
        id: 'zh',
        lang: 'zh',
        archive: 'vits-piper-zh_CN-chaowen-medium-int8',
        urls: [`${MODEL_BASE}/vits-piper-zh_CN-chaowen-medium-int8.tar.bz2`],
    },
    {
        id: 'en',
        lang: 'en',
        archive: 'vits-piper-en_US-amy-low',
        urls: [`${MODEL_BASE}/vits-piper-en_US-amy-low.tar.bz2`],
        extras: [{ name: 'lexicon.txt', url: `${MODEL_BASE}/lexicon-en-us.txt` }],
    },
];

interface ModelFiles { model: string; tokens: string; lexicon?: string; fsts: string[]; }

function _broadcast(channel: string, payload: any): void {
    try {
        for (const w of BrowserWindow.getAllWindows()) {
            if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
                try { w.webContents.send(channel, payload); } catch { /* ignore */ }
            }
        }
    } catch { /* ignore */ }
}

function _rmrf(p: string): void {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
}

function _walkFiles(dir: string, depth: number, out: string[]): void {
    if (depth > 3) return;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) _walkFiles(p, depth + 1, out);
        else out.push(p);
    }
}

function _scanModel(dir: string): ModelFiles | null {
    if (!fs.existsSync(dir)) return null;
    const files: string[] = [];
    _walkFiles(dir, 0, files);
    let model = '', tokens = '', lexicon = '', biggest = -1;
    const fsts: string[] = [];
    for (const p of files) {
        const n = path.basename(p).toLowerCase();
        if (n.endsWith('.onnx')) {
            let sz = 0;
            try { sz = fs.statSync(p).size; } catch { /* ignore */ }
            if (sz > biggest) { biggest = sz; model = p; }
        } else if (n === 'tokens.txt' && !tokens) {
            tokens = p;
        } else if (n.startsWith('lexicon') && n.endsWith('.txt') && !lexicon) {
            lexicon = p;
        } else if (n.endsWith('.fst')) {
            fsts.push(p);
        }
    }
    if (!model || !tokens) return null;
    // 规则 FST 顺序：phone → date → number（其余按名追加）
    const rank = (p: string): number => {
        const n = path.basename(p).toLowerCase();
        return n.indexOf('phone') === 0 ? 0 : n.indexOf('date') === 0 ? 1 : n.indexOf('number') === 0 ? 2 : 3;
    };
    fsts.sort((a, b) => rank(a) - rank(b));
    return { model, tokens, lexicon: lexicon || undefined, fsts };
}

function _wavDurationMs(file: string): number {
    try {
        const size = fs.statSync(file).size;
        const fd = fs.openSync(file, 'r');
        const hdr = Buffer.alloc(16);
        fs.readSync(fd, hdr, 0, 12, 0);
        if (hdr.toString('ascii', 0, 4) !== 'RIFF') { fs.closeSync(fd); return 0; }
        let pos = 12, sampleRate = 0, channels = 0, bits = 0, dataBytes = 0;
        while (pos + 8 <= size) {
            fs.readSync(fd, hdr, 0, 8, pos);
            const id = hdr.toString('ascii', 0, 4);
            const sz = hdr.readUInt32LE(4);
            if (id === 'fmt ') {
                const fmt = Buffer.alloc(Math.min(Math.max(sz, 16), 40));
                fs.readSync(fd, fmt, 0, fmt.length, pos + 8);
                channels = fmt.readUInt16LE(2);
                sampleRate = fmt.readUInt32LE(4);
                bits = fmt.readUInt16LE(14);
            } else if (id === 'data') {
                dataBytes = Math.min(sz, size - (pos + 8));
                break;
            }
            pos += 8 + sz + (sz & 1);
        }
        fs.closeSync(fd);
        if (!sampleRate || !channels || !bits) return 0;
        return Math.round(dataBytes / (sampleRate * channels * (bits / 8)) * 1000);
    } catch { return 0; }
}

// 并发上限：一段文字可能切出十几段，不能一口气起十几个进程（每个都要真加载模型）
async function _mapLimit<T, R>(items: T[], limit: number, fn: (it: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        for (;;) {
            const i = next++;
            if (i >= items.length) return;
            out[i] = await fn(items[i]);
        }
    };
    const ws: Promise<void>[] = [];
    for (let k = 0; k < Math.min(limit, items.length); k++) ws.push(worker());
    await Promise.all(ws);
    return out;
}

// ── 混读：按语种切段（汉字 → zh；拉丁字母 → en；数字与标点跟随所在段） ──
export interface LangSeg { lang: string; text: string }

function _isHan(c: number): boolean { return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff); }
function _isLatin(c: number): boolean { return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a); }

export function langRuns(text: string): LangSeg[] {
    let kana = 0, hangul = 0;
    for (const ch of text) {
        const c = ch.codePointAt(0) || 0;
        if (c >= 0x3040 && c <= 0x30ff) kana++;
        else if (c >= 0xac00 && c <= 0xd7af) hangul++;
    }
    if (kana || hangul) return [{ lang: kana ? 'ja' : 'ko', text }];
    const out: LangSeg[] = [];
    let cur = '', lang = '', lead = '';
    for (const ch of text) {
        const c = ch.codePointAt(0) || 0;
        const k = _isHan(c) ? 'zh' : _isLatin(c) ? 'en' : '';
        if (!k) { if (lang) cur += ch; else lead += ch; continue; }
        if (!lang) { lang = k; cur = lead + ch; lead = ''; continue; }
        if (k !== lang) { out.push({ lang: lang, text: cur }); cur = ch; lang = k; }
        else cur += ch;
    }
    if (lang && cur) out.push({ lang: lang, text: cur });
    return out.filter(s => !!s.text.trim());
}

const _EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
    'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const _EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function _enInt(n: number): string {
    if (n < 20) return _EN_ONES[n];
    if (n < 100) return _EN_TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + _EN_ONES[n % 10] : '');
    if (n < 1000) return _EN_ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + _enInt(n % 100) : '');
    const scales: [number, string][] = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
    for (const sc of scales) {
        if (n >= sc[0]) {
            const q = Math.floor(n / sc[0]);
            const r = n % sc[0];
            return _enInt(q) + ' ' + sc[1] + (r ? ' ' + _enInt(r) : '');
        }
    }
    return String(n);
}

function _enNum(tok: string): string {
    const s = tok.replace(/,/g, '');
    const dot = s.indexOf('.');
    const a = dot < 0 ? s : s.slice(0, dot);
    const b = dot < 0 ? '' : s.slice(dot + 1);
    if (a.length > 12) return a.split('').map(c => _EN_ONES[Number(c)] || '').join(' ').trim();
    let out = _enInt(Number(a) || 0);
    if (b) {
        out += ' point';
        for (const c of b) out += ' ' + (_EN_ONES[Number(c)] || '');
    }
    return out;
}

function _enSpell(tok: string): string {
    const out: string[] = [];
    for (const ch of tok) {
        if (ch >= 'A' && ch <= 'Z') out.push(ch.toLowerCase());
        else if (ch >= 'a' && ch <= 'z') out.push(ch);
        else if (ch >= '0' && ch <= '9') out.push(_EN_ONES[Number(ch)]);
    }
    return out.join(' ');
}

// ★ 英文段净化：词法前端遇纯生词 = 「OOV word skipped」→ 整段报错（实测 qqqide / 2026 都炸）。
//   按词典逐词判：收录 → 原样；驼峰可拆 → 拆词；生词 → 逐字母拼读；数字 → 英文词。
export function normEn(text: string, lex: Set<string> | null): string {
    return text.replace(/[A-Za-z]+(?:['\u2019][A-Za-z]+)?|\d+(?:[.,]\d+)*/g, (tok: string) => {
        if (/^\d/.test(tok)) return _enNum(tok);
        if (!lex) return tok;
        if (lex.has(tok.toLowerCase())) return tok;
        const parts = tok.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/\s+/).filter(Boolean);
        if (parts.length > 1 && parts.every(pp => lex.has(pp.toLowerCase()))) return parts.join(' ');
        return _enSpell(tok);
    });
}

// ── wav 读写 / 重采样 / 响度归一（一切 16bit 单声道 PCM） ──
export interface Pcm { sr: number; samples: Int16Array }

export function readWav(file: string): Pcm | null {
    try {
        const buf = fs.readFileSync(file);
        if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
        let pos = 12, sr = 0, ch = 0, bits = 0, dataOff = -1, dataLen = 0;
        while (pos + 8 <= buf.length) {
            const id = buf.toString('ascii', pos, pos + 4);
            const sz = buf.readUInt32LE(pos + 4);
            if (id === 'fmt ') {
                ch = buf.readUInt16LE(pos + 10);
                sr = buf.readUInt32LE(pos + 12);
                bits = buf.readUInt16LE(pos + 22);
            } else if (id === 'data') {
                dataOff = pos + 8;
                dataLen = Math.min(sz, buf.length - dataOff);
                break;
            }
            pos += 8 + sz + (sz & 1);
        }
        if (!sr || !ch || bits !== 16 || dataOff < 0) return null;
        const n = Math.floor(dataLen / 2);
        const raw = new Int16Array(n);
        for (let i = 0; i < n; i++) raw[i] = buf.readInt16LE(dataOff + i * 2);
        if (ch === 1) return { sr: sr, samples: raw };
        const m = Math.floor(n / ch);
        const mono = new Int16Array(m);
        for (let i = 0; i < m; i++) {
            let acc = 0;
            for (let c = 0; c < ch; c++) acc += raw[i * ch + c];
            mono[i] = Math.round(acc / ch);
        }
        return { sr: sr, samples: mono };
    } catch { return null; }
}

export function writeWav16(file: string, sr: number, samples: Int16Array): void {
    const dataBytes = samples.length * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sr, 24);
    buf.writeUInt32LE(sr * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
    for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
}

export function resamplePcm(src: Int16Array, from: number, to: number): Int16Array {
    if (from === to || !src.length) return src;
    const n = Math.max(1, Math.round(src.length * to / from));
    const out = new Int16Array(n);
    const step = from / to;
    const last = src.length - 1;
    for (let i = 0; i < n; i++) {
        const p = i * step;
        const i0 = Math.floor(p);
        if (i0 >= last) { out[i] = src[last]; continue; }
        const f = p - i0;
        out[i] = Math.round(src[i0] + (src[i0 + 1] - src[i0]) * f);
    }
    return out;
}

// ★ 响度归一 + 限幅：目标 = 有效语音 RMS −9.5 dBFS，峰值上限 −0.6 dBFS（瞬时压 / 60ms 放）。
//   原样输出峰值只到 −4~−6 dBFS、RMS −19 dBFS（音量拉杆又默认 25% → 合计 −31 dB），所以听感「很小」。
const LOUD_TARGET_DB = -9.5;
const LOUD_CEIL_DB = -0.6;

export function boostLoudness(samples: Int16Array, sr: number): void {
    const fl = Math.max(1, Math.round(sr * 0.02));
    let sum = 0, cnt = 0;
    for (let i = 0; i + fl <= samples.length; i += fl) {
        let sq = 0;
        for (let j = i; j < i + fl; j++) { const v = samples[j]; sq += v * v; }
        if (sq > 250 * 250 * fl) { sum += sq; cnt += fl; }
    }
    if (!cnt) return;
    const arms = Math.sqrt(sum / cnt);
    if (!(arms > 0)) return;
    let gain = (32768 * Math.pow(10, LOUD_TARGET_DB / 20)) / arms;
    if (!isFinite(gain) || gain < 1) gain = 1;
    if (gain > 8) gain = 8;
    const ceil = 32768 * Math.pow(10, LOUD_CEIL_DB / 20);
    const rel = 1 - Math.exp(-1 / (0.06 * sr));
    let env = 1;
    for (let i = 0; i < samples.length; i++) {
        const v = samples[i] * gain;
        const av = v < 0 ? -v : v;
        const need = av > ceil ? ceil / av : 1;
        if (need < env) env = need; else env += (1 - env) * rel;
        let y = Math.round(v * env);
        if (y > 32767) y = 32767; else if (y < -32768) y = -32768;
        samples[i] = y;
    }
}

// 多段合并：重采样到最高采样率（zh 22050 / en 16000）→ 拼接 → 整段响度归一
export function mergeWavs(paths: string[], out: string): boolean {
    const parts: Pcm[] = [];
    let sr = 0;
    for (const p of paths) {
        const w = readWav(p);
        if (!w) return false;
        parts.push(w);
        if (w.sr > sr) sr = w.sr;
    }
    let total = 0;
    const res: Int16Array[] = [];
    for (const p of parts) {
        const a = resamplePcm(p.samples, p.sr, sr);
        res.push(a);
        total += a.length;
    }
    const all = new Int16Array(total);
    let off = 0;
    for (const a of res) { all.set(a, off); off += a.length; }
    boostLoudness(all, sr);
    writeWav16(out, sr, all);
    return true;
}

// 空闲看门狗：建连/下数据任一阶段超过 IDLE_MS 无进展即断掉重试
const IDLE_MS = 45000;

// ★ 下载走 Electron net（Chromium 网络栈）：认系统代理（实测系统代理开着时 Node https.get 直连 = ETIMEDOUT）
function _httpGet(url: string, dest: string, onProgress?: (got: number, total: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
        let dead = false;
        let tm: NodeJS.Timeout | null = null;
        let req: any = null;
        let ws: fs.WriteStream | null = null;
        const fail = (e: any): void => {
            if (dead) return;
            dead = true;
            if (tm) clearTimeout(tm);
            try { req && req.abort && req.abort(); } catch { /* ignore */ }
            try { ws && ws.destroy(); } catch { /* ignore */ }
            reject(e);
        };
        const touch = (): void => {
            if (tm) clearTimeout(tm);
            tm = setTimeout(() => fail(new Error('idle_timeout')), IDLE_MS);
        };
        touch();
        try {
            req = net.request({ method: 'GET', url, redirect: 'follow' });
        } catch (e: any) { fail(e); return; }
        req.setHeader('User-Agent', 'qd-tts');
        req.on('response', (res: any) => {
            const sc = Number(res.statusCode || 0);
            if (sc !== 200) { try { res.resume(); } catch { /* ignore */ } fail(new Error('http_' + sc)); return; }
            const total = parseInt(String((res.headers && (res.headers as any)['content-length']) || '0'), 10) || 0;
            let got = 0, last = 0;
            ws = fs.createWriteStream(dest);
            ws.on('error', fail);
            res.on('data', (c: Buffer) => {
                got += c.length;
                touch();
                const now = Date.now();
                if (onProgress && now - last >= 200) { last = now; onProgress(got, total); }
                try { ws!.write(c); } catch (e) { fail(e); }
            });
            res.on('error', fail);
            res.on('end', () => {
                if (dead) return;
                try { onProgress && onProgress(got, total || got); } catch { /* ignore */ }
                ws!.end(() => {
                    if (dead) return;
                    dead = true;
                    if (tm) clearTimeout(tm);
                    resolve();
                });
            });
        });
        req.on('error', fail);
        req.end();
    });
}

export class TtsService {
    private _inflight = new Map<string, Promise<void>>();
    private _seq = 0;
    private _wavDir: string;
    private _lexCache = new Map<string, Set<string>>();
    private _readyCache: { at: number; ok: boolean } = { at: 0, ok: false };

    constructor(private portableRoot: string, cacheDir: string, private qz: QzSpawn) {
        this._wavDir = path.join(cacheDir, 'tts');
        this._sweepWavs();
    }

    // ── 路径 ──
    private _root(): string { return path.join(enginesRoot(this.portableRoot), 'engines', 'tts'); }
    private _binDir(): string { return path.join(this._root(), 'bin'); }
    private _exe(): string { return path.join(this._binDir(), 'sherpa-onnx-offline-tts.exe'); }
    private _modelDir(id: string): string { return path.join(this._root(), 'models', id); }
    private _cacheDir(): string { return path.join(this._root(), 'cache'); }

    private _sweepWavs(): void {
        try {
            if (!fs.existsSync(this._wavDir)) return;
            const now = Date.now();
            for (const n of fs.readdirSync(this._wavDir)) {
                const p = path.join(this._wavDir, n);
                try { if (now - fs.statSync(p).mtimeMs > 3600 * 1000) fs.unlinkSync(p); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
    }

    engineReady(): boolean {
        try {
            for (const f of ENGINE_BINARIES) {
                if (!fs.existsSync(path.join(this._binDir(), f))) return false;
            }
            return true;
        } catch { return false; }
    }

    private _voiceFor(lang: string): TtsVoiceDef | null {
        const l = String(lang || '').toLowerCase();
        const base = l.split(/[-_]/)[0];
        for (const v of VOICES) { if (v.lang === base) return v; }
        return null;
    }

    // 词典集（英文段净化用）：只读一次，常驻内存
    private _lexiconFor(lang: string): Set<string> | null {
        const v = this._voiceFor(lang);
        if (!v) return null;
        const hit = this._lexCache.get(v.id);
        if (hit) return hit;
        const files = _scanModel(this._modelDir(v.id));
        if (!files || !files.lexicon) return null;
        const set = new Set<string>();
        try {
            const raw = fs.readFileSync(files.lexicon, 'utf8');
            for (const line of raw.split('\n')) {
                const w = line.split(' ')[0].trim().toLowerCase();
                if (w) set.add(w);
            }
        } catch { return null; }
        this._lexCache.set(v.id, set);
        return set;
    }

    // ── 对外：状态 ──
    async status(): Promise<any> {
        const voices: any = {};
        for (const v of VOICES) voices[v.id] = { installed: !!_scanModel(this._modelDir(v.id)) };
        return { ok: true, engine: this.engineReady(), platform: process.platform, arch: process.arch, voices };
    }

    // ── 对外：准备（下载引擎 + 文本用得上的声音包）──
    //   req.text 给定 → 按切段结果把中/英声音包一并备齐；req.lang / req.langs 兼容旧调用
    async prepare(req: any): Promise<any> {
        const langs: string[] = [];
        const add = (l: any): void => {
            const k = String(l || '').toLowerCase().split(/[-_]/)[0];
            if (k && langs.indexOf(k) < 0) langs.push(k);
        };
        const text = String((req && req.text) || '').trim();
        if (text) for (const s of langRuns(text)) add(s.lang);
        if (req && Array.isArray(req.langs)) for (const l of req.langs) add(l);
        if (req && req.lang) add(req.lang);
        if (!langs.length) add('zh');
        for (const l of langs) {
            if (!this._voiceFor(l)) return { ok: false, code: 'unsupported_lang', lang: l };
        }
        try {
            await this._ensureEngine();
            for (const l of langs) await this._ensureVoice(this._voiceFor(l)!);
            return { ok: true, langs };
        } catch (e: any) {
            return { ok: false, code: 'prepare_failed', error: String((e && e.message) || e) };
        }
    }

    // ── 合成一段（单一语种）→ wav ──
    private async _synthPart(lang: string, text: string, speed: number, threads: number): Promise<any> {
        const v = this._voiceFor(lang);
        if (!v) return { ok: false, code: 'unsupported_lang', lang };
        const files = _scanModel(this._modelDir(v.id));
        if (!files) return { ok: false, code: 'need_voice', lang, voice: v.id };
        fs.mkdirSync(this._wavDir, { recursive: true });
        const out = path.join(this._wavDir, `${process.pid}-${++this._seq}.wav`);
        const args = [
            `--vits-model=${files.model}`,
            `--vits-tokens=${files.tokens}`,
        ];
        if (files.lexicon) args.push(`--vits-lexicon=${files.lexicon}`);
        if (files.fsts.length) args.push(`--tts-rule-fsts=${files.fsts.join(',')}`);
        args.push(`--output-filename=${out}`, `--speed=${speed}`, `--num-threads=${threads}`, text);
        const r = await this.qz.spawn({
            cmd: this._exe(),
            args,
            cwd: this._binDir(),
            timeout: 180000,
            stallMs: 120000,
            noCapGate: true,
        });
        if (r.exitCode !== 0 || !fs.existsSync(out)) {
            _rmrf(out);
            return { ok: false, code: 'synth_failed', error: String(r.stderr || r.stdout || ('exit ' + r.exitCode)).slice(0, 400) };
        }
        return { ok: true, wav: out, voice: v.id };
    }

    // ── 对外：合成 → 一条 wav（中英混排：切段 → 并行合成 → 合并 → 响度归一）──
    async synth(req: any): Promise<any> {
        const raw = String((req && req.text) || '').trim();
        if (!raw) return { ok: false, code: 'empty' };
        const hint = String((req && req.lang) || 'zh');
        const rawSpeed = Number(req && req.speed);
        const speed = Math.max(0.5, Math.min(3, isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 1));

        let segs = langRuns(raw);
        if (!segs.length) segs = [{ lang: hint, text: raw }];   // 纯数字 / 纯标点 → 按提示语种
        for (const s of segs) {
            if (!this._voiceFor(s.lang)) return { ok: false, code: 'unsupported_lang', lang: s.lang };
        }
        if (!this.engineReady()) return { ok: false, code: 'need_engine', lang: segs[0].lang };
        for (const s of segs) {
            const v = this._voiceFor(s.lang)!;
            if (!_scanModel(this._modelDir(v.id))) return { ok: false, code: 'need_voice', lang: s.lang, voice: v.id };
        }
        const langs: string[] = [];
        for (const s of segs) if (langs.indexOf(s.lang) < 0) langs.push(s.lang);

        fs.mkdirSync(this._wavDir, { recursive: true });
        const cores = (os.cpus() || []).length || 2;
        const threads = segs.length > 1 ? 1 : Math.max(1, Math.min(4, cores - 1));
        const parts = await _mapLimit(segs, 4, s => {
            const t = s.lang === 'en' ? normEn(s.text, this._lexiconFor(s.lang)) : s.text;
            return this._synthPart(s.lang, t, speed, threads);
        });
        const bad = parts.find(p => !p.ok);
        if (bad) {
            for (const p of parts) if (p.wav) _rmrf(p.wav);
            return bad;
        }
        const wavs = parts.map(p => p.wav as string);
        let out = wavs[0];
        if (wavs.length === 1) {
            const w = readWav(out);
            if (w) { boostLoudness(w.samples, w.sr); writeWav16(out, w.sr, w.samples); }
        } else {
            out = path.join(this._wavDir, `${process.pid}-${++this._seq}.wav`);
            const ok = mergeWavs(wavs, out);
            for (const p of wavs) _rmrf(p);
            if (!ok) { _rmrf(out); return { ok: false, code: 'merge_failed' }; }
        }
        const durMs = _wavDurationMs(out);
        return {
            ok: true, wav: out, durMs,
            lang: wavs.length === 1 ? segs[0].lang : 'mix',
            langs,
            voice: wavs.length === 1 ? this._voiceFor(segs[0].lang)!.id : 'mix',
        };
    }

    // ── 下载 / 解包 ──
    private _once(key: string, fn: () => Promise<void>): Promise<void> {
        const cur = this._inflight.get(key);
        if (cur) return cur;
        const p = fn().finally(() => { this._inflight.delete(key); });
        this._inflight.set(key, p);
        return p;
    }

    private _emit(evt: any): void { _broadcast('qqqide:tts:event', evt); }

    private _ensureEngine(): Promise<void> {
        if (this.engineReady()) return Promise.resolve();
        return this._once('engine', async () => {
            const cache = this._cacheDir();
            fs.mkdirSync(cache, { recursive: true });
            const arc = path.join(cache, ENGINE_ARCHIVE);
            await this._fetch(ENGINE_URLS, arc, (got, total) => this._emit({ type: 'progress', phase: 'engine', id: 'engine', got, total }));
            const tmp = path.join(cache, '_engine_x');
            _rmrf(tmp);
            fs.mkdirSync(tmp, { recursive: true });
            try {
                await this._extract(arc, tmp);
                const all: string[] = [];
                _walkFiles(tmp, 0, all);
                const bin = this._binDir();
                fs.mkdirSync(bin, { recursive: true });
                for (const name of ENGINE_BINARIES) {
                    const hit = all.find(p => path.basename(p).toLowerCase() === name.toLowerCase());
                    if (!hit) throw new Error('engine_missing_' + name);
                    fs.copyFileSync(hit, path.join(bin, name));
                }
            } finally {
                _rmrf(tmp);
                _rmrf(arc);
            }
            if (!this.engineReady()) throw new Error('engine_verify_failed');
        });
    }

    private _ensureVoice(v: TtsVoiceDef): Promise<void> {
        if (_scanModel(this._modelDir(v.id))) return Promise.resolve();
        return this._once('voice:' + v.id, async () => {
            const cache = this._cacheDir();
            fs.mkdirSync(cache, { recursive: true });
            const arc = path.join(cache, v.archive + '.tar.bz2');
            await this._fetch(v.urls, arc, (got, total) => this._emit({ type: 'progress', phase: 'voice', id: v.id, got, total }));
            const dst = this._modelDir(v.id);
            _rmrf(dst);
            fs.mkdirSync(dst, { recursive: true });
            try {
                await this._extract(arc, dst);
                for (const ex of (v.extras || [])) {
                    const p = path.join(dst, ex.name);
                    await this._fetch([ex.url], p, () => { /* 小文件不报进度 */ });
                }
            } finally {
                _rmrf(arc);
            }
            if (!_scanModel(dst)) throw new Error('voice_verify_failed');
        });
    }

    private async _fetch(urls: string[], dest: string, onProgress?: (got: number, total: number) => void): Promise<void> {
        const part = dest + '.part';
        let lastErr: any = new Error('no_source');
        for (const u of urls) {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    try { fs.unlinkSync(part); } catch { /* ignore */ }
                    await _httpGet(u, part, onProgress);
                    if (fs.existsSync(dest)) { try { fs.unlinkSync(dest); } catch { /* ignore */ } }
                    fs.renameSync(part, dest);
                    return;
                } catch (e: any) {
                    lastErr = e;
                    try { fs.unlinkSync(part); } catch { /* ignore */ }
                }
            }
        }
        try { fs.unlinkSync(part); } catch { /* ignore */ }
        throw lastErr;
    }

    private async _extract(archive: string, destDir: string): Promise<void> {
        const py = getComponentBin(this.portableRoot, 'python');
        if (!py) throw new Error('python_missing');
        const script = 'import sys,tarfile;tarfile.open(sys.argv[1]).extractall(sys.argv[2])';
        const r = await this.qz.spawn({
            cmd: py,
            args: ['-c', script, archive, destDir],
            timeout: 600000,
            stallMs: 600000,
            noCapGate: true,
        });
        if (r.exitCode !== 0) throw new Error('extract_failed ' + String(r.stderr || '').slice(0, 200));
    }
}

export function registerTtsIpc(svc: TtsService): void {
    ipcMain.handle('qqqide:tts:status', () => svc.status());
    ipcMain.handle('qqqide:tts:prepare', (_e, req) => svc.prepare(req));
    ipcMain.handle('qqqide:tts:synth', (_e, req) => svc.synth(req));
}
