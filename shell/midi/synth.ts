// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell/midi/synth.ts — SMF 事件流 → 16bit PCM 立体声（离线渲染，唯一实现）
//
// 为什么离线渲染而不是实时合成：实时合成 = 第二条播放路径（进度条/拖动/倍速/
// 循环/A-B/播放列表/默认打开方式全部要另造一套）。离线渲染产物就是一条普通音轨，
// 后续一切能力由既有的播放器窗与缓存机器免费继承。
//
// 合成链：音符 → 键区（音色库 region）→ 采样（线性插值重采样）→
//         ADSR 包络 → 通道音量/表情/声像/弯音 → 主增益 → 归一化 → s16le
// 无音色库时用内置程序化波表兜底（电子音色，但一定有声音）。
// ============================================================================

import { SmfSong, SmfEvent } from './smf';
import { SoundBank, SbRegion, regionsFor } from './soundbank';

export interface RenderOpts {
    /** 输出采样率（缺省 44100） */
    sampleRate?: number;
    /** 硬上限秒数（防超长文件把内存/时间吃穿；缺省 900 = 15 分钟） */
    maxSeconds?: number;
    /** 尾音秒数（末事件后留给释放/混响；缺省 3） */
    tailSeconds?: number;
    onProgress?: (pct: number) => void;
    shouldAbort?: () => boolean;
}

export interface RenderResult {
    ok: boolean;
    error?: string;
    pcm?: Buffer;
    sampleRate: number;
    frames: number;
    /** 实际渲染时长（秒，含尾音） */
    duration: number;
    aborted: boolean;
    /** 峰值（归一化前，0..1+） */
    peak: number;
    /** 用过的最大并发声部数（诊断） */
    voices: number;
    bankKind: string;
}

interface Channel {
    program: number;
    /** cc7 */
    vol: number;
    /** cc11 */
    expr: number;
    /** -1..1 */
    pan: number;
    /** 弯音 -8192..8191 */
    bend: number;
    /** 延音踏板 */
    sus: boolean;
    /** drum kit（通道 9 的 bank MSB） */
    kit: number;
}

interface Voice {
    smp: Int16Array;
    len: number;
    pos: number;
    inc: number;
    loopS: number;
    loopE: number;
    gain: number;
    gl: number;
    gr: number;
    env: number;
    stage: number;      // 0 起音 1 持音 2 释音
    atk: number;
    rel: number;
    ch: number;
    key: number;
    /** 打击乐/一次性采样：忽略 note-off，播完为止 */
    ignoreOff: boolean;
    sustained: boolean;
    dead: boolean;
}

/** 主增益初值（低留头 → 事后归一化上行，绝不靠削波）；泛音密集的曲子会被降到下一档 */
const GAIN_LADDER = [0.08, 0.025, 0.008];
const BLOCK = 128;
const MAX_VOICES = 128;

/** 内置兜底：C4 单周期波表（族 = GM 音色段） */
function buildProcedural(bank: SoundBank, rate: number): void {
    const baseHz = 261.6255653;
    const len = Math.max(64, Math.round(rate / baseHz));
    const realHz = rate / len;
    const fineCents = 1200 * Math.log(realHz / baseHz) / Math.LN2;
    // 每族的谐波权重 + 噪声量
    const FAM: { h: number[]; noise: number }[] = [
        { h: [1, 0.55, 0.3, 0.16, 0.09, 0.05], noise: 0 },        // 0 钢琴
        { h: [1, 0.35, 0.12, 0.3, 0.1], noise: 0.05 },            // 1 色彩打击
        { h: [1, 0.5, 0.28, 0.28, 0.16, 0.16], noise: 0 },        // 2 风琴
        { h: [1, 0.42, 0.22, 0.12, 0.06], noise: 0.02 },          // 3 吉他
        { h: [1, 0.4, 0.14, 0.05], noise: 0 },                    // 4 贝斯
        { h: [1, 0.5, 0.34, 0.25, 0.2, 0.16, 0.12, 0.1], noise: 0.01 }, // 5 弦乐
        { h: [1, 0.45, 0.3, 0.22, 0.15, 0.11], noise: 0.01 },     // 6 合奏
        { h: [1, 0.62, 0.34, 0.22, 0.15, 0.1], noise: 0.01 },     // 7 铜管
        { h: [1, 0.2, 0.45, 0.1, 0.2, 0.05], noise: 0.02 },       // 8 簧管
        { h: [1, 0.16, 0.06, 0.03], noise: 0.02 },                // 9 管乐
        { h: [1, 0.52, 0.36, 0.27, 0.21, 0.17], noise: 0.01 },    // 10 合成主音
        { h: [1, 0.3, 0.12, 0.06], noise: 0.03 },                 // 11 合成铺底
        { h: [1, 0.4, 0.3, 0.2], noise: 0.35 },                   // 12 音效
        { h: [1, 0.45, 0.24, 0.12], noise: 0.04 },                // 13 民族
        { h: [1, 0.3, 0.2, 0.1], noise: 0.5 },                    // 14 打击
        { h: [1, 0.5, 0.3], noise: 0.6 },                         // 15 特效/鼓
    ];
    bank.samples = [];
    const famSample: number[] = [];
    for (let f = 0; f < FAM.length; f++) {
        const tab = new Int16Array(len);
        const w = FAM[f];
        for (let i = 0; i < len; i++) {
            let v = 0;
            const ph = (i / len) * Math.PI * 2;
            for (let k = 0; k < w.h.length; k++) { v += w.h[k] * Math.sin(ph * (k + 1)); }
            if (w.noise > 0) { v += w.noise * (Math.random() * 2 - 1); }
            const norm = 1 / 2.2;
            tab[i] = Math.max(-32767, Math.min(32767, Math.round(v * norm * 26000)));
        }
        bank.samples.push({ data: tab, sr: rate });
        famSample.push(bank.samples.length - 1);
    }
    const famOf = (prog: number): number => Math.min(FAM.length - 1, Math.floor(prog / 8));
    for (let p = 0; p < 128; p++) {
        bank.melodic[p] = [{
            keyLo: 0, keyHi: 127, velLo: 0, velHi: 127,
            sample: famSample[famOf(p)], rootKey: 60, fine: fineCents,
            gainDb: -7, loopStart: 0, loopEnd: len, pan: 0,
        }];
    }
    // 鼓：一族噪声波表，键号决定音高
    bank.drums = [{
        kit: 0,
        regions: [{
            keyLo: 0, keyHi: 127, velLo: 0, velHi: 127,
            sample: famSample[15], rootKey: 48, fine: fineCents,
            gainDb: -5, loopStart: -1, loopEnd: -1, pan: 0,
        }],
    }];
}

/** 键号+力度 → 最合适的键区（精确优先；否则取距离最近，永不返回空） */
function pickRegion(regions: SbRegion[], key: number, vel: number): SbRegion | null {
    if (!regions.length) { return null; }
    let exact: SbRegion | null = null;
    let best: SbRegion | null = null;
    let bestScore = Infinity;
    for (const r of regions) {
        const kIn = key >= r.keyLo && key <= r.keyHi;
        const vIn = vel >= r.velLo && vel <= r.velHi;
        if (kIn && vIn) {
            if (!exact) { exact = r; }
            continue;
        }
        const kd = kIn ? 0 : (key < r.keyLo ? r.keyLo - key : key - r.keyHi);
        const vd = vIn ? 0 : (vel < r.velLo ? r.velLo - vel : vel - r.velHi);
        const score = kd * 16 + vd;
        if (score < bestScore) { bestScore = score; best = r; }
    }
    return exact || best;
}

const RATE_DEFAULT = 44100;

/** 让出事件循环（主进程渲染不得把壳层 IPC 卡死：每 ~11ms 回声一次） */
function _yield(): Promise<void> {
    return new Promise<void>((resolve) => { setImmediate(resolve); });
}

/** 单趟渲染（含削波统计）——主入口内部可能重跑（增益过高时降档重来） */
async function renderOnce(song: SmfSong, bank: SoundBank, rate: number, totalFrames: number,
    masterGain: number, pcm: Buffer, opts: RenderOpts): Promise<{ frames: number; peak: number; clipped: number; voices: number; aborted: boolean }> {
    const chans: Channel[] = [];
    for (let i = 0; i < 16; i++) {
        chans.push({ program: 0, vol: 100, expr: 127, pan: 0, bend: 0, sus: false, kit: 0 });
    }
    let voices: Voice[] = [];
    let maxVoices = 0;
    const mixL = new Float32Array(BLOCK);
    const mixR = new Float32Array(BLOCK);
    const events = song.events;
    let ei = 0;
    let frames = 0;
    let written = 0;
    let peak = 0;
    let clipped = 0;
    let aborted = false;
    let lastPct = -1;
    const regionCache = new Map<string, SbRegion[]>();
    const atkStep = 1 / Math.max(1, rate * 0.004);
    const regionOf = (ch: Channel, isDrum: boolean): SbRegion[] => {
        const k = (isDrum ? 'd' : 'm') + (isDrum ? ch.kit : ch.program);
        let rs = regionCache.get(k);
        if (!rs) { rs = regionsFor(bank, ch.program, isDrum, ch.kit); regionCache.set(k, rs); }
        return rs;
    };
    const killVoice = (v: Voice): void => {
        v.dead = true;
    };
    const startRelease = (v: Voice, rapid: boolean): void => {
        if (v.stage === 2) { return; }
        v.stage = 2;
        v.rel = 1 / Math.max(1, rate * (rapid ? 0.06 : 0.24));
    };

    const noteOn = (ch: number, key: number, vel: number): void => {
        const c = chans[ch];
        const isDrum = ch === 9;
        const regions = regionOf(c, isDrum);
        const r = pickRegion(regions, key, vel);
        if (!r || r.sample < 0) { return; }
        const smp = bank.samples[r.sample];
        if (!smp || !smp.data.length) { return; }
        const oct = (key - r.rootKey) / 12 + (c.bend / 8192) * 2 / 12 + r.fine / 1200;
        const inc = (smp.sr / rate) * Math.pow(2, oct);
        if (!isFinite(inc) || inc <= 0) { return; }
        const oneShot = !(r.loopEnd > r.loopStart + 2);
        const pan = Math.max(-1, Math.min(1, c.pan + r.pan));
        const ang = (pan + 1) * Math.PI / 4;
        const velGain = Math.pow(Math.max(1, vel) / 127, 1.7);
        const amp = Math.pow(10, r.gainDb / 20);
        // 1/32768 = 采样幅度归一（Int16 域 → ±1.0；否则混音直接爆表）
        const gain = amp * velGain * (c.vol / 127) * (c.expr / 127) * masterGain / 32768;
        if (gain <= 0) { return; }
        // 声部上限：淘汰最老的（包络最低者优先）
        if (voices.length >= MAX_VOICES) {
            let victim = -1;
            let lowest = Infinity;
            for (let i = 0; i < voices.length; i++) {
                const cand = voices[i];
                if (cand.stage === 2) { victim = i; break; }
                if (cand.env < lowest) { lowest = cand.env; victim = i; }
            }
            if (victim >= 0) { voices[victim].dead = true; }
        }
        voices.push({
            smp: smp.data, len: smp.data.length, pos: 0, inc: inc,
            loopS: oneShot ? -1 : r.loopStart,
            loopE: oneShot ? -1 : r.loopEnd,
            gain: gain, gl: Math.cos(ang), gr: Math.sin(ang),
            env: 0, stage: 0, atk: atkStep, rel: 0,
            ch: ch, key: key,
            // 只打击乐忽略 note-off（鼓采样必须播完）；无循环的旋律采样仍需听 off（否则拖尾堆声部）
            ignoreOff: isDrum,
            sustained: false, dead: false,
        });
        if (voices.length > maxVoices) { maxVoices = voices.length; }
    };

    const noteOff = (ch: number, key: number): void => {
        const c = chans[ch];
        for (let i = voices.length - 1; i >= 0; i--) {
            const v = voices[i];
            if (v.ch !== ch || v.key !== key || v.stage === 2) { continue; }
            if (v.ignoreOff) { continue; }
            if (c.sus) { v.sustained = true; continue; }
            startRelease(v, false);
            return;      // 只释放最近一次触发（后触发的继续）
        }
    };

    const releaseSustained = (ch: number): void => {
        for (const v of voices) {
            if (v.ch !== ch || !v.sustained) { continue; }
            v.sustained = false;
            if (!v.ignoreOff) { startRelease(v, false); }
        }
    };

    while (written < totalFrames) {
        if ((written & (BLOCK * 63)) === 0) {
            if (opts.shouldAbort && opts.shouldAbort()) { aborted = true; break; }
            await _yield();
        }
        const n = Math.min(BLOCK, totalFrames - written);
        const blockEndSec = (written + n) / rate;
        // 事件推进（块粒度 ≈2.9ms，人耳不可辨）
        while (ei < events.length && events[ei].t < blockEndSec) {
            const e: SmfEvent = events[ei++];
            if (e.ch > 15) { continue; }
            const c = chans[e.ch];
            if (e.k === 'on') { noteOn(e.ch, e.a, e.b); }
            else if (e.k === 'off') { noteOff(e.ch, e.a); }
            else if (e.k === 'prog') { c.program = e.a & 0x7f; }
            else if (e.k === 'bend') { c.bend = e.a; }
            else if (e.k === 'cc') {
                if (e.a === 7) { c.vol = e.b; }
                else if (e.a === 11) { c.expr = e.b; }
                else if (e.a === 10) { c.pan = (e.b - 64) / 64; }
                else if (e.a === 64) { c.sus = e.b >= 64; if (!c.sus) { releaseSustained(e.ch); } }
                else if (e.a === 0) { c.kit = e.b; }
                else if (e.a === 121) { c.vol = 100; c.expr = 127; c.pan = 0; c.bend = 0; c.sus = false; releaseSustained(e.ch); }
                else if (e.a === 123) {
                    for (const v of voices) { if (v.ch === e.ch && v.stage !== 2 && !v.ignoreOff) { startRelease(v, true); } }
                }
            }
        }
        mixL.fill(0, 0, n);
        mixR.fill(0, 0, n);
        // 逐声部叠加（按声部走整块，缓存友好）
        for (let vi = 0; vi < voices.length; vi++) {
            const v = voices[vi];
            if (v.dead) { continue; }
            const a = v.smp;
            const len = v.len;
            const loopS = v.loopS;
            const loopE = v.loopE;
            const loopLen = loopE - loopS;
            let pos = v.pos;
            let env = v.env;
            let stage = v.stage;
            const inc = v.inc;
            const gain = v.gain;
            const gl = v.gl;
            const gr = v.gr;
            for (let i = 0; i < n; i++) {
                if (stage === 0) { env += v.atk; if (env >= 1) { env = 1; stage = 1; } }
                else if (stage === 2) { env -= v.rel; if (env <= 0) { v.dead = true; break; } }
                const ip = pos | 0;
                if (ip >= len) {
                    // 越界（增量大于循环长 / 坏采样）：循环档回落循环，一次性档收尾
                    if (loopLen > 2) { pos = loopS + ((pos - loopS) % loopLen); }
                    else { v.dead = true; break; }
                    continue;
                }
                const nxt = ip + 1 < len ? a[ip + 1] : a[ip];
                const s = a[ip] + (nxt - a[ip]) * (pos - ip);
                pos += inc;
                // 循环回绕（inc 常小于循环长：单 if 足够；越界才走取模兼底）
                if (loopLen > 2 && pos >= loopE) {
                    pos -= loopLen;
                    if (pos >= loopE) { pos = loopS + ((pos - loopS) % loopLen); }
                }
                const val = s * env * gain;
                mixL[i] += val * gl;
                mixR[i] += val * gr;
            }
            v.pos = pos; v.env = env; v.stage = stage;
        }
        // 压实声部表（死声部移出）
        if (voices.length && (written & 1023) === 0) {
            voices = voices.filter((v) => !v.dead);
        }
        // 写出（硬钳制 + 削波统计）
        let o = written * 4;
        for (let i = 0; i < n; i++) {
            let l = mixL[i];
            let r = mixR[i];
            if (l > peak) { peak = l; } else if (-l > peak) { peak = -l; }
            if (r > peak) { peak = r; } else if (-r > peak) { peak = -r; }
            let li = l * 32767;
            let ri = r * 32767;
            if (li > 32767) { li = 32767; clipped++; } else if (li < -32768) { li = -32768; clipped++; }
            if (ri > 32767) { ri = 32767; clipped++; } else if (ri < -32768) { ri = -32768; clipped++; }
            pcm[o++] = li & 0xff;
            pcm[o++] = (li >> 8) & 0xff;
            pcm[o++] = ri & 0xff;
            pcm[o++] = (ri >> 8) & 0xff;
        }
        written += n;
        frames += n;
        const pct = Math.floor((written / totalFrames) * 100);
        if (pct !== lastPct && opts.onProgress) { lastPct = pct; opts.onProgress(pct); }
    }
    return { frames: frames, peak: peak, clipped: clipped, voices: maxVoices, aborted: aborted };
}

/** 渲染入口（异步：全程可中断、可报进度、不霸占事件循环） */
export async function renderSong(song: SmfSong, bank: SoundBank, opts: RenderOpts): Promise<RenderResult> {
    const rate = Math.max(8000, Math.min(96000, opts.sampleRate || RATE_DEFAULT));
    if (bank.kind === 'builtin') { buildProcedural(bank, rate); }
    const tail = Math.max(0, opts.tailSeconds === undefined ? 3 : opts.tailSeconds);
    const maxSec = Math.max(1, opts.maxSeconds === undefined ? 900 : opts.maxSeconds);
    const totalSec = Math.min(song.duration + tail, maxSec);
    const totalFrames = Math.max(1, Math.ceil(totalSec * rate));
    const pcm = Buffer.allocUnsafe(totalFrames * 4);

    let best: { frames: number; peak: number; clipped: number; voices: number; aborted: boolean } | null = null;
    let usedGain = GAIN_LADDER[0];
    for (let attempt = 0; attempt < GAIN_LADDER.length; attempt++) {
        usedGain = GAIN_LADDER[attempt];
        const r = await renderOnce(song, bank, rate, totalFrames, usedGain, pcm, opts);
        best = r;
        if (r.aborted) { break; }
        // 削波样本占比 > 0.002% 判真过载 → 降档重跑（留头更大）
        if (r.clipped <= Math.max(64, Math.floor(r.frames * 2 * 0.00002))) { break; }
    }
    if (!best) { return { ok: false, error: 'render_failed', sampleRate: rate, frames: 0, duration: 0, aborted: false, peak: 0, voices: 0, bankKind: bank.kind }; }

    // 归一化：整体缩放到 0.89 峰值（相对动态不变；极静素材提上来，极响素材压下去）
    const nFrames = best.frames;
    const target = 0.89;
    let scale = 1;
    if (best.peak > 0.000001) {
        scale = target / best.peak;
        if (scale > 32) { scale = 32; }        // 最多补 30dB，防把底噪抬成主角
    }
    if (Math.abs(scale - 1) > 0.001 && !best.aborted) {
        for (let i = 0; i < nFrames * 2; i++) {
            const o = i * 2;
            let v = pcm.readInt16LE(o) * scale;
            if (v > 32767) { v = 32767; } else if (v < -32768) { v = -32768; }
            pcm.writeInt16LE(v | 0, o);
        }
    }
    const outLen = Math.min(pcm.length, nFrames * 4);
    return {
        ok: true,
        pcm: pcm.subarray(0, outLen),
        sampleRate: rate,
        frames: nFrames,
        duration: nFrames / rate,
        aborted: best.aborted,
        peak: best.peak,
        voices: best.voices,
        bankKind: bank.kind,
    };
}
