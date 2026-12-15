// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell/midi/soundbank.ts — 音色库解析（DLS Level 1 / SoundFont 2）+ 寻址阶梯
//
// 为什么自己解析：本机 ffmpeg 构建没有 MIDI 解复用器（实测 .mid → Invalid data），
// 也没有 fluidsynth/wildmidi；MIDI 是「乐谱」不是音频，必须有采样音色库才能出声。
// 这里把「音色库 → 键区/采样/循环点」这一层做成唯一实现，合成器（midi/synth.ts）只消费。
//
// 寻址顺序（首命中即用，结果进程内缓存）：
//   ① {Data}/soundfonts/*.sf2|*.dls   用户自备（高保真档；Data = 绿色包自带，解压即用）
//   ② 平台自带：
//        win   %SystemRoot%\System32\drivers\gm.dls      （系统 GS 合成器音色库）
//        mac   CoreAudio 组件内 gs_instruments.dls
//        linux /usr/share/sounds/sf2/FluidR3_GM.sf2 等
//   ③ 兜底 = 内置程序化音源（builtin）：无任何音色库也能出声，只是音色电子化
// 零分发体积：一颗二进制都不带、一个字节都不下载（授权零风险）。
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface SbSample {
    /** 16bit PCM 单声道（DLS/SF2 原始采样率的帧视图） */
    data: Int16Array;
    sr: number;
}

export interface SbRegion {
    keyLo: number;
    keyHi: number;
    velLo: number;
    velHi: number;
    /** samples 下标；-1 = 程序化（内置兜底音源） */
    sample: number;
    /** 采样原始音高（键号） */
    rootKey: number;
    /** 音分微调 */
    fine: number;
    /** 衰减（≤0 dB） */
    gainDb: number;
    /** 循环起止帧；-1 = 无循环（一次性采样） */
    loopStart: number;
    loopEnd: number;
    /** -1..1 */
    pan: number;
}

export interface SoundBank {
    kind: 'dls' | 'sf2' | 'builtin';
    /** 展示名（只放文件名，禁绝对路径上屏） */
    label: string;
    samples: SbSample[];
    /** 128 个 GM 音色槽（null = 该音色缺，合成器回落 0 号或程序化） */
    melodic: (SbRegion[] | null)[];
    /** 打击乐组（kit = 鼓组号，GM 里由通道 9 的 bank MSB 选择） */
    drums: { kit: number; regions: SbRegion[] }[];
}

// ── RIFF 通用遍历（DLS 与 SF2 共用）────────────────────────────────────────
interface Chunk { id: string; off: number; size: number; data: number; type?: string; inn?: number; }

function chunks(buf: Buffer, from: number, to: number, limit: number): Chunk[] {
    const out: Chunk[] = [];
    let p = from;
    while (p + 8 <= to && out.length < limit) {
        const id = buf.toString('ascii', p, p + 4);
        if (!/^[\x20-\x7e]{4}$/.test(id)) { break; }
        const size = buf.readUInt32LE(p + 4);
        const c: Chunk = { id: id, off: p, size: size, data: p + 8 };
        if (id === 'LIST') {
            c.type = buf.toString('ascii', c.data, c.data + 4);
            c.inn = c.data + 4;
        }
        out.push(c);
        p += 8 + size + (size & 1);
    }
    return out;
}

function findChunk(list: Chunk[], id: string, type?: string): Chunk | null {
    for (const c of list) {
        if (c.id !== id) { continue; }
        if (type !== undefined && c.type !== type) { continue; }
        return c;
    }
    return null;
}

/** PCM 字节 → Int16Array 视图（8bit 无符号 PCM 现场升级成 16bit） */
function pcmView(buf: Buffer, start: number, endP: number, bits: number, chans: number): Int16Array {
    const n = Math.max(0, endP - start);
    if (bits === 16) {
        const frames = Math.floor(n / 2 / (chans || 1));
        if (!chans || chans === 1) {
            const byteOff = buf.byteOffset + start;
            // Buffer 池可能奇数对齐——奇数时退回拷贝
            if ((byteOff & 1) === 0) { return new Int16Array(buf.buffer, byteOff, frames); }
            const copy = Buffer.from(buf.subarray(start, start + frames * 2));
            return new Int16Array(copy.buffer, copy.byteOffset, frames);
        }
        const out = new Int16Array(frames);
        for (let i = 0; i < frames; i++) {
            let acc = 0;
            for (let c = 0; c < chans; c++) { acc += buf.readInt16LE(start + (i * chans + c) * 2); }
            out[i] = (acc / chans) | 0;
        }
        return out;
    }
    if (bits === 8) {
        const frames = Math.floor(n / (chans || 1));
        const out = new Int16Array(frames);
        for (let i = 0; i < frames; i++) {
            let acc = 0;
            for (let c = 0; c < chans; c++) { acc += buf[start + i * chans + c] - 128; }
            out[i] = ((acc / chans) | 0) << 8;
        }
        return out;
    }
    return new Int16Array(0);
}

/** attenuation 字段（16.16 定点，整数部分以「百分之一分贝」计）→ dB，钳 [-24,0] */
function attenuDb(fixed: number): number {
    const db = fixed / 6553600;
    if (!isFinite(db) || db > 0) { return 0; }
    return db < -24 ? -24 : db;
}

// ══════════════════════════════════════════════════════════════════════════
// DLS Level 1（Windows 系统音色库 gm.dls 即此格式）
//   结构：RIFF(DLS ) → colh / ptbl(采样池偏移表) / lins(乐器) / wvpl(采样池)
//   ptbl 的偏移基准 = wvpl LIST 载荷起点（本机 gm.dls 实测 495/495 命中）
// ══════════════════════════════════════════════════════════════════════════
function parseDls(buf: Buffer, label: string): SoundBank | null {
    if (buf.length < 20 || buf.toString('ascii', 0, 4) !== 'RIFF') { return null; }
    if (buf.toString('ascii', 8, 12) !== 'DLS ') { return null; }
    const top = chunks(buf, 12, buf.length, 64);
    const wvpl = findChunk(top, 'LIST', 'wvpl');
    const lins = findChunk(top, 'LIST', 'lins');
    const ptbl = findChunk(top, 'ptbl');
    if (!wvpl || !lins) { return null; }

    // ── 采样池 ──
    const waveChunks: { fmt: Chunk | null; data: Chunk | null; wsmp: Chunk | null }[] = [];
    const wlist = chunks(buf, wvpl.inn!, wvpl.data + wvpl.size, 4096);
    for (const w of wlist) {
        if (w.id !== 'LIST' || w.type !== 'wave') { continue; }
        const subs = chunks(buf, w.inn!, w.data + w.size, 16);
        waveChunks.push({
            fmt: findChunk(subs, 'fmt '),
            data: findChunk(subs, 'data'),
            wsmp: findChunk(subs, 'wsmp'),
        });
    }
    if (!waveChunks.length) { return null; }

    // 采样池顺序：优先 ptbl 偏移表（权威），坏表退回顺序
    let order: number[] = [];
    if (ptbl && ptbl.size >= 8) {
        const n = buf.readUInt32LE(ptbl.data + 4);
        if (n > 0 && n * 4 + 8 <= ptbl.size + 8) {
            const rawList = wlist.filter((c) => c.id === 'LIST' && c.type === 'wave');
            const byOff = new Map<number, number>();
            for (let i = 0; i < rawList.length; i++) { byOff.set(rawList[i].off - wvpl.inn!, i); }
            for (let i = 0; i < n; i++) {
                const cue = buf.readUInt32LE(ptbl.data + 8 + i * 4);
                const idx = byOff.get(cue);
                order.push(idx === undefined ? -1 : idx);
            }
            if (order.some((o) => o < 0)) { order = []; }
        }
    }
    if (!order.length) { order = waveChunks.map((_, i) => i); }

    const samples: SbSample[] = [];
    /** 池下标 → samples 下标（波形不可用 = -1） */
    const poolMap: number[] = [];
    for (const srcIdx of order) {
        const w = waveChunks[srcIdx];
        if (!w || !w.fmt || !w.data) { poolMap.push(-1); continue; }
        const tag = buf.readUInt16LE(w.fmt.data);
        const chans = buf.readUInt16LE(w.fmt.data + 2);
        const sr = buf.readUInt32LE(w.fmt.data + 4);
        const bits = w.fmt.size >= 16 ? buf.readUInt16LE(w.fmt.data + 14) : 8;
        if (tag !== 1 || !sr || sr < 1000 || sr > 192000) { poolMap.push(-1); continue; }   // 只吃 PCM
        const data = pcmView(buf, w.data.data, w.data.data + w.data.size, bits, chans);
        if (data.length < 4) { poolMap.push(-1); continue; }
        poolMap.push(samples.length);
        samples.push({ data: data, sr: sr });
    }
    if (!samples.length) { return null; }

    // ── 乐器 ──
    const melodic: (SbRegion[] | null)[] = new Array(128).fill(null);
    const melodicBank: number[] = new Array(128).fill(0x7fffffff);
    const drums: { kit: number; regions: SbRegion[] }[] = [];

    const insList = chunks(buf, lins.inn!, lins.data + lins.size, 4096).filter((c) => c.id === 'LIST');
    for (const ins of insList) {
        const subs = chunks(buf, ins.inn!, ins.data + ins.size, 32);
        const insh = findChunk(subs, 'insh');
        if (!insh || insh.size < 12) { continue; }
        const dws = Math.floor(insh.size / 4);
        const h: number[] = [];
        for (let k = 0; k < Math.min(dws, 4); k++) { h.push(buf.readUInt32LE(insh.data + k * 4)); }
        const bank = h[1] || 0;
        const program = (h.length > 2 ? h[2] : 0) & 0xff;
        const isKit = (bank & 0x80000000) !== 0;
        const bankNum = bank & 0x7fffffff;

        const lrgn = findChunk(subs, 'LIST', 'lrgn');
        if (!lrgn) { continue; }
        const regs: SbRegion[] = [];
        for (const r of chunks(buf, lrgn.inn!, lrgn.data + lrgn.size, 1024)) {
            if (r.id !== 'LIST' || r.type !== 'rgn ') { continue; }
            const rs = chunks(buf, r.inn!, r.data + r.size, 16);
            const rgnh = findChunk(rs, 'rgnh');
            const wsmp = findChunk(rs, 'wsmp');
            const wlnk = findChunk(rs, 'wlnk');
            if (!rgnh || !wlnk || rgnh.size < 8 || wlnk.size < 12) { continue; }
            const pool = buf.readUInt32LE(wlnk.data + 8);
            const sIdx = pool < poolMap.length ? poolMap[pool] : -1;
            if (sIdx < 0) { continue; }
            const smp = samples[sIdx];
            let rootKey = 60;
            let fine = 0;
            let gainDb = 0;
            let loopStart = -1;
            let loopEnd = -1;
            if (wsmp && wsmp.size >= 20) {
                rootKey = buf.readUInt16LE(wsmp.data + 4) & 0x7f;
                fine = buf.readInt16LE(wsmp.data + 6);
                gainDb = attenuDb(buf.readInt32LE(wsmp.data + 8));
                const nLoops = buf.readUInt32LE(wsmp.data + 16);
                if (nLoops > 0 && wsmp.size >= 20 + 16) {
                    const b = wsmp.data + 20;
                    const start = buf.readUInt32LE(b + 8);
                    const len = buf.readUInt32LE(b + 12);
                    if (len > 8 && start + len <= smp.data.length) { loopStart = start; loopEnd = start + len; }
                }
            }
            // 无 wsmp：unity/fine/attenuation 全取缺省（rootKey 60 = 中央 C）
            regs.push({
                keyLo: Math.min(127, buf.readUInt16LE(rgnh.data)),
                keyHi: Math.min(127, buf.readUInt16LE(rgnh.data + 2)),
                velLo: Math.min(127, buf.readUInt16LE(rgnh.data + 4)),
                velHi: Math.min(127, buf.readUInt16LE(rgnh.data + 6)),
                sample: sIdx,
                rootKey: rootKey,
                fine: fine,
                gainDb: gainDb,
                loopStart: loopStart,
                loopEnd: loopEnd,
                pan: 0,
            });
        }
        if (!regs.length) { continue; }
        if (isKit) {
            drums.push({ kit: program, regions: regs });
        } else {
            // 同 program 多条乐器：bank 0 优先（GM 标准音色），否则取最小 bank
            const cur = melodic[program];
            if (!cur || bankNum < melodicBank[program]) {
                melodic[program] = regs;
                melodicBank[program] = bankNum;
            }
        }
    }

    return { kind: 'dls', label: label, samples: samples, melodic: melodic, drums: drums };
}

// ══════════════════════════════════════════════════════════════════════════
// SoundFont 2（用户自备高保真档）
//   sfbk → LIST pdta{phdr,pbag,pgen,inst,ibag,igen,shdr} + LIST sdta{smpl}
// ══════════════════════════════════════════════════════════════════════════
function parseSf2(buf: Buffer, label: string): SoundBank | null {
    if (buf.length < 20 || buf.toString('ascii', 0, 4) !== 'RIFF') { return null; }
    if (buf.toString('ascii', 8, 12) !== 'sfbk') { return null; }
    const top = chunks(buf, 12, buf.length, 32);
    const pdta = findChunk(top, 'LIST', 'pdta');
    const sdta = findChunk(top, 'LIST', 'sdta');
    if (!pdta || !sdta) { return null; }
    const pd = chunks(buf, pdta.inn!, pdta.data + pdta.size, 32);
    const sd = chunks(buf, sdta.inn!, sdta.data + sdta.size, 8);
    const phdr = findChunk(pd, 'phdr');
    const pbag = findChunk(pd, 'pbag');
    const pgen = findChunk(pd, 'pgen');
    const inst = findChunk(pd, 'inst');
    const ibag = findChunk(pd, 'ibag');
    const igen = findChunk(pd, 'igen');
    const shdr = findChunk(pd, 'shdr');
    const smpl = findChunk(sd, 'smpl');
    if (!phdr || !pbag || !pgen || !inst || !ibag || !igen || !shdr || !smpl) { return null; }

    const smplBase = smpl.data;
    const nSh = Math.floor(shdr.size / 46);
    const nPh = Math.floor(phdr.size / 38);
    if (nSh < 2 || nPh < 1) { return null; }

    const readGen = (c: Chunk, i: number): { g: number; v: number } => {
        const o = c.data + i * 4;
        return { g: buf.readUInt16LE(o), v: buf.readInt16LE(o + 2) };
    };
    /** bag 记录的 gen 区间 = [本包记录的 genNdx, 下一条记录的 genNdx)。
     *  ★ 第二个字段是 modNdx（调制器索引），拿它当结束下标 = 区间恒空（预设全部丢光且不报错）；
     *  终止记录恒存在，故下一条恒可读。 */
    const bagGenRange = (c: Chunk, i: number): [number, number] => {
        const from = buf.readUInt16LE(c.data + i * 4);
        const to = buf.readUInt16LE(c.data + (i + 1) * 4);
        return [from, to];
    };
    const rangeOf = (c: Chunk, i: number): [number, number] => {
        const o = c.data + i * 4;
        return [buf.readUInt8(o + 2), buf.readUInt8(o + 3)];
    };

    const shdrInfo = (i: number) => {
        const o = shdr.data + i * 46;
        return {
            start: buf.readUInt32LE(o + 20),
            end: buf.readUInt32LE(o + 24),
            startLoop: buf.readUInt32LE(o + 28),
            endLoop: buf.readUInt32LE(o + 32),
            sr: buf.readUInt32LE(o + 36),
            root: buf.readUInt8(o + 40),
            correction: buf.readInt8(o + 41),
        };
    };

    const samples: SbSample[] = [];
    const shdrSample: number[] = new Array(nSh).fill(-1);

    interface ZoneGens {
        keyLo: number; keyHi: number; velLo: number; velHi: number;
        root: number; coarse: number; fine: number; atten: number; pan: number; loop: boolean;
    }
    const defGens = (): ZoneGens => ({ keyLo: 0, keyHi: 127, velLo: 0, velHi: 127, root: -1, coarse: 0, fine: 0, atten: 0, pan: 0, loop: false });

    /** 把一个 gen 区间累积到 ZoneGens（越界一律忽略——坏文件不得把合成器带崩） */
    const applyGens = (z: ZoneGens, c: Chunk, from: number, to: number): number => {
        let sampleGen = -1;
        for (let i = from; i < to; i++) {
            const g = readGen(c, i);
            switch (g.g) {
                case 43: { const r = rangeOf(c, i); z.keyLo = r[0]; z.keyHi = r[1]; break; }
                case 44: { const r = rangeOf(c, i); z.velLo = r[0]; z.velHi = r[1]; break; }
                case 51: z.coarse = g.v; break;
                case 52: z.fine = g.v; break;
                case 48: z.atten = g.v; break;
                case 17: z.pan = g.v; break;
                case 54: z.loop = (g.v & 1) === 1; break;
                case 58: z.root = g.v; break;
                case 53: sampleGen = g.v; break;
                default: break;
            }
        }
        return sampleGen;
    };

    const melodic: (SbRegion[] | null)[] = new Array(128).fill(null);
    const melodicBank: number[] = new Array(128).fill(0x7fffffff);
    const drums: { kit: number; regions: SbRegion[] }[] = [];

    for (let pi = 0; pi < nPh - 1; pi++) {
        const o = phdr.data + pi * 38;
        const preset = buf.readUInt16LE(o + 20);
        const bank = buf.readUInt16LE(o + 22);
        const bagNdx = buf.readUInt16LE(o + 24);
        const bagEnd = buf.readUInt16LE(phdr.data + (pi + 1) * 38 + 24);
        const presetGens = defGens();
        const instZones: { inst: number; gens: ZoneGens }[] = [];
        for (let bi = bagNdx; bi < bagEnd; bi++) {
            const [gFrom, gTo] = bagGenRange(pbag, bi);
            const local = defGens();
            let instIdx = -1;
            for (let i = gFrom; i < gTo; i++) {
                const g = readGen(pgen, i);
                if (g.g === 41) { instIdx = g.v; continue; }
                if (g.g === 43) { const r = rangeOf(pgen, i); local.keyLo = r[0]; local.keyHi = r[1]; }
                else if (g.g === 44) { const r = rangeOf(pgen, i); local.velLo = r[0]; local.velHi = r[1]; }
                else if (g.g === 51) { local.coarse = g.v; }
                else if (g.g === 52) { local.fine = g.v; }
                else if (g.g === 48) { local.atten = g.v; }
                else if (g.g === 17) { local.pan = g.v; }
                else if (g.g === 54) { local.loop = (g.v & 1) === 1; }
                else if (g.g === 58) { local.root = g.v; }
            }
            if (instIdx < 0) {
                // 全局 zone：并入预设级参数
                presetGens.coarse += local.coarse; presetGens.fine += local.fine;
                presetGens.atten += local.atten; presetGens.pan += local.pan;
                presetGens.loop = presetGens.loop || local.loop;
            } else {
                instZones.push({ inst: instIdx, gens: local });
            }
        }
        if (!instZones.length) { continue; }

        const regions: SbRegion[] = [];
        for (const iz of instZones) {
            if (iz.inst < 0 || (iz.inst + 1) * 22 > inst.size) { continue; }
            const io = inst.data + iz.inst * 22;
            const nInstRec = Math.floor(inst.size / 22);
            const ibFrom = buf.readUInt16LE(io + 20);
            // 终止记录恒为最后一条（其 bagNdx 即上一条的真实结束）
            const ibTo = (iz.inst + 1 < nInstRec)
                ? buf.readUInt16LE(inst.data + (iz.inst + 1) * 22 + 20)
                : Math.floor(ibag.size / 4) - 1;
            for (let bi = ibFrom; bi < ibTo; bi++) {
                const [gFrom, gTo] = bagGenRange(ibag, bi);
                const z = defGens();
                // 合并：预设级 → 乐器级全局 → 本 zone
                z.coarse = presetGens.coarse + iz.gens.coarse;
                z.fine = presetGens.fine + iz.gens.fine;
                z.atten = presetGens.atten + iz.gens.atten;
                z.pan = presetGens.pan + iz.gens.pan;
                z.loop = presetGens.loop || iz.gens.loop;
                z.keyLo = iz.gens.keyLo; z.keyHi = iz.gens.keyHi;
                z.velLo = iz.gens.velLo; z.velHi = iz.gens.velHi;
                z.root = iz.gens.root;
                const sIdx = applyGens(z, igen, gFrom, gTo);
                if (sIdx < 0 || sIdx >= nSh - 1) { continue; }
                const sh = shdrInfo(sIdx);
                if (!sh.sr || sh.end <= sh.start) { continue; }
                let smpIdx = shdrSample[sIdx];
                if (smpIdx < 0) {
                    const startB = smplBase + sh.start * 2;
                    const endB = Math.min(smplBase + sh.end * 2, smplBase + smpl.size);
                    const frames = Math.floor((endB - startB) / 2);
                    if (frames < 4) { shdrSample[sIdx] = -2; continue; }
                    const byteOff = buf.byteOffset + startB;
                    let view: Int16Array;
                    if ((byteOff & 1) === 0) { view = new Int16Array(buf.buffer, byteOff, frames); }
                    else { const copy = Buffer.from(buf.subarray(startB, startB + frames * 2)); view = new Int16Array(copy.buffer, copy.byteOffset, frames); }
                    smpIdx = samples.length;
                    shdrSample[sIdx] = smpIdx;
                    samples.push({ data: view, sr: sh.sr });
                }
                if (smpIdx < 0) { continue; }
                const smp = samples[smpIdx];
                let loopStart = -1; let loopEnd = -1;
                if (z.loop) {
                    const ls = sh.startLoop - sh.start;
                    const le = sh.endLoop - sh.start;
                    if (le > ls + 8 && le <= smp.data.length) { loopStart = ls; loopEnd = le; }
                }
                const root = z.root >= 0 ? z.root : (sh.root & 0x7f);
                regions.push({
                    keyLo: Math.min(127, z.keyLo), keyHi: Math.min(127, z.keyHi),
                    velLo: Math.min(127, z.velLo), velHi: Math.min(127, z.velHi),
                    sample: smpIdx,
                    rootKey: root,
                    fine: z.coarse * 100 + z.fine + sh.correction,
                    gainDb: Math.max(-60, -z.atten / 10),
                    loopStart: loopStart, loopEnd: loopEnd,
                    pan: Math.max(-1, Math.min(1, z.pan / 500)),
                });
            }
        }
        if (!regions.length) { continue; }
        if (bank === 128) { drums.push({ kit: preset, regions: regions }); }
        else if (preset < 128) {
            // 同 program 多库：bank 0 优先（GM 标准），否则取更小 bank
            if (!melodic[preset] || bank < melodicBank[preset]) { melodic[preset] = regions; melodicBank[preset] = bank; }
        }
    }

    if (!samples.length) { return null; }
    return { kind: 'sf2', label: label, samples: samples, melodic: melodic, drums: drums };
}

// ══════════════════════════════════════════════════════════════════════════
// 寻址阶梯 + 进程内缓存
// ══════════════════════════════════════════════════════════════════════════
export interface SoundbankPick {
    bank: SoundBank;
    /** 命中来源（展示/诊断用） */
    source: string;
}

let _cached: SoundbankPick | null = null;

function userDirs(dataDir: string): string[] {
    const out: string[] = [];
    if (dataDir) { out.push(path.join(dataDir, 'soundfonts')); }
    return out;
}

function platformCandidates(): string[] {
    const out: string[] = [];
    if (process.platform === 'win32') {
        const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
        out.push(path.join(root, 'System32', 'drivers', 'gm.dls'));
        out.push(path.join(root, 'SysWOW64', 'drivers', 'gm.dls'));
    } else if (process.platform === 'darwin') {
        out.push('/System/Library/Components/CoreAudio.component/Contents/Resources/gs_instruments.dls');
        out.push('/System/Library/Components/DLSMusicDevice.component/Contents/Resources/gs_instruments.dls');
        out.push('/Library/Audio/Sounds/Banks/gs_instruments.dls');
    } else {
        out.push('/usr/share/sounds/sf2/FluidR3_GM.sf2');
        out.push('/usr/share/sounds/sf2/default-GM.sf2');
        out.push('/usr/share/soundfonts/default.sf2');
        out.push('/usr/share/soundfonts/FluidR3_GM.sf2');
        out.push('/usr/share/timidity/timidity.cfg');   // 占位（不是音色库，会被 loadBank 拒）
    }
    return out;
}

function loadBank(file: string): SoundBank | null {
    let buf: Buffer;
    try {
        const st = fs.statSync(file);
        if (!st.isFile() || st.size < 512 || st.size > 512 * 1048576) { return null; }
        buf = fs.readFileSync(file);
    } catch (e) {
        return null;
    }
    const base = path.basename(file);
    const bank = (buf.toString('ascii', 8, 12) === 'DLS ') ? parseDls(buf, base)
        : (buf.toString('ascii', 8, 12) === 'sfbk') ? parseSf2(buf, base)
            : null;
    return bank;
}

/** 内置兜底音源（无任何音色库时也能出声） */
export function builtinBank(): SoundBank {
    return { kind: 'builtin', label: 'builtin', samples: [], melodic: new Array(128).fill(null), drums: [] };
}

/**
 * 取音色库（进程内缓存）。force = 忽略缓存重新寻址。
 * 全程零网络、零下载；找不到任何库 → builtin（永不失败）。
 */
export function getSoundbank(dataDir: string, force?: boolean): SoundbankPick {
    if (_cached && !force) { return _cached; }
    const tried: string[] = [];
    for (const dir of userDirs(dataDir)) {
        let names: string[] = [];
        try { names = fs.readdirSync(dir); } catch (e) { continue; }
        names.sort();
        for (const n of names) {
            if (!/\.(sf2|dls)$/i.test(n)) { continue; }
            const full = path.join(dir, n);
            const b = loadBank(full);
            if (b) { _cached = { bank: b, source: 'user:' + n }; return _cached; }
            tried.push('user:' + n);
        }
    }
    for (const cand of platformCandidates()) {
        try { if (!fs.existsSync(cand)) { continue; } } catch (e) { continue; }
        const b = loadBank(cand);
        if (b) { _cached = { bank: b, source: 'system:' + path.basename(cand) }; return _cached; }
        tried.push(path.basename(cand));
    }
    _cached = { bank: builtinBank(), source: 'builtin' };
    return _cached;
}

/** 单测入口（ci/tests/midi-render.test.js）：直喂 Buffer，不走寻址阶梯 */
export function parseDlsForTest(buf: Buffer, label: string): SoundBank | null { return parseDls(buf, label); }
export function parseSf2ForTest(buf: Buffer, label: string): SoundBank | null { return parseSf2(buf, label); }

/** 该音色库是否真的能出「采样音」（builtin = 程序化） */
export function hasSamples(bank: SoundBank): boolean {
    return bank.kind !== 'builtin' && bank.samples.length > 0;
}

/** 取一个音色/鼓组的键区集合（缺 = 空数组，由合成器决定回落） */
export function regionsFor(bank: SoundBank, program: number, isDrum: boolean, kit: number): SbRegion[] {
    if (isDrum) {
        if (!bank.drums.length) { return []; }
        for (const d of bank.drums) { if (d.kit === kit) { return d.regions; } }
        for (const d of bank.drums) { if (d.kit === 0) { return d.regions; } }
        return bank.drums[0].regions;
    }
    const p = Math.max(0, Math.min(127, program | 0));
    const hit = bank.melodic[p];
    if (hit) { return hit; }
    const p0 = bank.melodic[0];
    return p0 || [];
}
