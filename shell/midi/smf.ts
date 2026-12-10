// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell/midi/smf.ts — 标准 MIDI 文件（SMF）解析（唯一实现；禁第二套）
//
// 覆盖：format 0/1/2 · PPQ 与 SMPTE 两种 division · running status · 多轨合并 ·
//       tempo map（meta 0x51，全轨收集后统一 tick→秒）· RMID（RIFF 包一层）·
//       尾随垃圾/截断文件容错（解析到哪算哪，出错不抛、只回 ok:false）。
// 只产出「事实」：按时间排序的事件流（on/off/cc/prog/bend）。合成在 midi/synth.ts。
//
// 事件语义（消费方契约）：
//   k='on'  a=键号 b=力度      k='off' a=键号 b=0
//   k='cc'  a=控制器号 b=值    k='prog' a=音色号（0..127） b=0
//   k='bend' a=-8192..8191（居中 0） b=0
// ============================================================================

export type SmfKind = 'on' | 'off' | 'cc' | 'prog' | 'bend';

export interface SmfEvent {
    /** 绝对秒（多轨共享同一 tempo map） */
    t: number;
    /** 通道 0..15（9 = 打击乐） */
    ch: number;
    k: SmfKind;
    a: number;
    b: number;
}

export interface SmfSong {
    format: number;
    /** PPQ（每四分音符 tick 数）；SMPTE 时为 0 */
    division: number;
    /** SMPTE：每 tick 的秒数（PPQ 时为 0） */
    smpteSecPerTick: number;
    tracks: number;
    events: SmfEvent[];
    /** 末事件时刻（秒）——真实发声尾音由合成器另行收尾 */
    duration: number;
    noteOns: number;
    tempoCount: number;
    /** 超上限被截断（防畸形/炸弹文件把内存吃穿） */
    truncated: boolean;
}

export interface SmfResult {
    ok: boolean;
    song?: SmfSong;
    error?: string;
}

/** 事件硬上限：超过即截断（1200 万事件 ≈ 数百 MB，正常曲目连零头都用不到） */
const MAX_EVENTS = 400_000;
/** 轨道数硬上限 */
const MAX_TRACKS = 512;

/** 大端读工具（SMF 全用大端） */
function u16(b: Buffer, p: number): number { return (b[p] << 8) | b[p + 1]; }
function u32(b: Buffer, p: number): number { return ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]; }

/** 变长量（每字节 7 位，最高位为续位）；最多 4 字节防暴走 */
function varInt(b: Buffer, p: number, end: number): { v: number; n: number } {
    let v = 0;
    let n = 0;
    while (p + n < end && n < 4) {
        const c = b[p + n];
        v = (v << 7) | (c & 0x7f);
        n++;
        if ((c & 0x80) === 0) { break; }
    }
    return { v: v, n: n };
}

/** 定位 MThd：常规文件在 0；RMID（RIFF 包一层）与带前导垃圾的文件向后搜（限首 64KB） */
function locateMThd(buf: Buffer): number {
    if (buf.length >= 14 && buf.toString('ascii', 0, 4) === 'MThd') { return 0; }
    const lim = Math.min(buf.length - 14, 65536);
    for (let i = 1; i <= lim; i++) {
        if (buf[i] === 0x4d && buf[i + 1] === 0x54 && buf[i + 2] === 0x68 && buf[i + 3] === 0x64) { return i; }
    }
    return -1;
}

interface RawEv { tick: number; ch: number; k: SmfKind; a: number; b: number; }

/** 解析一条 MTrk 到 raw 事件数组（running status 按通道消息语义维护） */
function parseTrack(buf: Buffer, start: number, end: number, raw: RawEv[], tempos: { tick: number; us: number }[]): number {
    let p = start;
    let tick = 0;
    let running = 0;      // 上一个通道状态字节（0 = 无）
    let noteOns = 0;
    while (p < end) {
        const d = varInt(buf, p, end);
        if (d.n === 0) { break; }
        p += d.n;
        tick += d.v;
        if (p >= end) { break; }
        let status = buf[p];
        if (status === 0xff) {
            // meta：类型 + 变长长度 + 数据
            p++;
            if (p >= end) { break; }
            const type = buf[p];
            p++;
            const len = varInt(buf, p, end);
            p += len.n;
            const dEnd = Math.min(p + len.v, end);
            if (type === 0x51 && len.v >= 3) {
                // tempo：3 字节 µs/四分音符
                const us = (buf[p] << 16) | (buf[p + 1] << 8) | buf[p + 2];
                if (us > 0) { tempos.push({ tick: tick, us: us }); }
            }
            if (type === 0x2f) { break; }   // end of track
            p = dEnd;
            continue;
        }
        if (status === 0xf0 || status === 0xf7) {
            // sysex / escape：整块跳过
            p++;
            const len = varInt(buf, p, end);
            p += len.n + len.v;
            continue;
        }
        if (status & 0x80) { running = status; p++; } else { if (!running) { break; } status = running; }
        const hi = status & 0xf0;
        const ch = status & 0x0f;
        if (hi === 0xc0 || hi === 0xd0) {
            if (p >= end) { break; }
            const v = buf[p]; p++;
            if (hi === 0xc0) { raw.push({ tick: tick, ch: ch, k: 'prog', a: v & 0x7f, b: 0 }); }
        } else if (hi === 0x80 || hi === 0x90 || hi === 0xa0 || hi === 0xb0 || hi === 0xe0) {
            if (p + 1 >= end) { break; }
            const b1 = buf[p]; const b2 = buf[p + 1]; p += 2;
            if (hi === 0x90 && b2 > 0) { raw.push({ tick: tick, ch: ch, k: 'on', a: b1 & 0x7f, b: b2 & 0x7f }); noteOns++; }
            else if (hi === 0x90 || hi === 0x80) { raw.push({ tick: tick, ch: ch, k: 'off', a: b1 & 0x7f, b: 0 }); }
            else if (hi === 0xb0) { raw.push({ tick: tick, ch: ch, k: 'cc', a: b1 & 0x7f, b: b2 & 0x7f }); }
            else if (hi === 0xe0) { raw.push({ tick: tick, ch: ch, k: 'bend', a: ((b2 << 7) | b1) - 8192, b: 0 }); }
            // 0xa0（复音触后）不参与合成，直接丢弃
        } else {
            // 未知状态：防死循环，强制前移
            p++;
        }
        if (raw.length > MAX_EVENTS) { return noteOns; }
    }
    return noteOns;
}

export function parseSmf(buf: Buffer): SmfResult {
    if (!buf || buf.length < 14) { return { ok: false, error: 'file_too_small' }; }
    const h = locateMThd(buf);
    if (h < 0) { return { ok: false, error: 'not_midi' }; }
    const hlen = u32(buf, h + 4);
    if (hlen < 6) { return { ok: false, error: 'bad_header' }; }
    const format = u16(buf, h + 8);
    const ntrks = Math.min(u16(buf, h + 10), MAX_TRACKS);
    const division = u16(buf, h + 12);
    let ppq = 0;
    let smpte = 0;
    if (division & 0x8000) {
        // SMPTE：高字节 = 负帧率，低字节 = 每帧 tick 数
        const fps = 256 - ((division >> 8) & 0xff);
        const tpf = division & 0xff;
        if (fps <= 0 || tpf <= 0) { return { ok: false, error: 'bad_division' }; }
        smpte = 1 / (fps * tpf);
    } else {
        ppq = division;
        if (!ppq) { return { ok: false, error: 'bad_division' }; }
    }

    // 逐轨解析（raw 事件 + tempo 全量收集）
    const raw: RawEv[] = [];
    const tempos: { tick: number; us: number }[] = [];
    let noteOns = 0;
    let p = h + 8 + hlen;
    let seen = 0;
    let truncated = false;
    while (p + 8 <= buf.length && seen < ntrks) {
        const id = buf.toString('ascii', p, p + 4);
        const sz = u32(buf, p + 4);
        if (id === 'MTrk') {
            const start = p + 8;
            const end = Math.min(start + sz, buf.length);
            noteOns += parseTrack(buf, start, end, raw, tempos);
            seen++;
        }
        // ★ SMF 没有 RIFF 的偶字节对齐补齐（本机实测：多轨文件带 sz&1 会越位一字节 → 后续轨道全丢）
        p += 8 + sz;
        if (raw.length > MAX_EVENTS) { truncated = true; break; }
    }
    if (!raw.length) { return { ok: false, error: 'no_events' }; }

    // tempo map：去重按 tick 排序（同 tick 取最后一条——后到覆盖）
    tempos.sort((a, b) => a.tick - b.tick);
    const seg: { tick: number; sec: number; spt: number }[] = [];
    if (smpte) {
        seg.push({ tick: 0, sec: 0, spt: smpte });
    } else {
        let lastTick = 0;
        let lastSec = 0;
        let us = 500000;   // 缺省 120 BPM
        for (const t of tempos) {
            if (t.tick > lastTick) {
                lastSec += (t.tick - lastTick) * (us / 1e6 / ppq);
                lastTick = t.tick;
            }
            us = t.us;
            const spt = us / 1e6 / ppq;
            const tail = seg[seg.length - 1];
            if (tail && tail.tick === lastTick) { tail.spt = spt; } else { seg.push({ tick: lastTick, sec: lastSec, spt: spt }); }
        }
        if (!seg.length || seg[0].tick !== 0) { seg.unshift({ tick: 0, sec: 0, spt: 500000 / 1e6 / ppq }); }
    }

    const secOf = (tick: number): number => {
        let lo = 0; let hi = seg.length - 1; let best = seg[0];
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (seg[mid].tick <= tick) { best = seg[mid]; lo = mid + 1; } else { hi = mid - 1; }
        }
        return best.sec + (tick - best.tick) * best.spt;
    };

    // 转秒 + 稳定排序（同刻保持原轨顺序 → 确定性输出）
    const events: SmfEvent[] = new Array(raw.length);
    let maxT = 0;
    for (let i = 0; i < raw.length; i++) {
        const r = raw[i];
        const t = secOf(r.tick);
        if (t > maxT) { maxT = t; }
        events[i] = { t: t, ch: r.ch, k: r.k, a: r.a, b: r.b };
    }
    // 事件带 _seq 做稳定排序不方便（对象污染）—— 用索引排序后重排
    const idx: number[] = new Array(events.length);
    for (let i = 0; i < idx.length; i++) { idx[i] = i; }
    idx.sort((x, y) => (events[x].t - events[y].t) || (x - y));
    const sorted: SmfEvent[] = new Array(events.length);
    for (let i = 0; i < idx.length; i++) { sorted[i] = events[idx[i]]; }

    return {
        ok: true,
        song: {
            format: format,
            division: ppq,
            smpteSecPerTick: smpte,
            tracks: seen,
            events: sorted,
            duration: maxT,
            noteOns: noteOns,
            tempoCount: tempos.length,
            truncated: truncated,
        },
    };
}
