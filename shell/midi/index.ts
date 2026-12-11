// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// shell/midi/index.ts — MIDI 渲染对外唯一入口
//   调用方（shell/media-service.ts）只认 renderMidiFile()：读文件 → 解析 → 音色库 → 合成 PCM。
//   产物 = 16bit PCM 立体声，直接喂 ffmpeg 编码成 m4a（**全程不落 WAV**，杜绝中间大文件）。
// ============================================================================

import * as fs from 'fs';
import { parseSmf, SmfSong } from './smf';
import { getSoundbank, hasSamples, builtinBank, SoundBank } from './soundbank';
import { renderSong, RenderOpts } from './synth';

export interface MidiRenderOpts extends RenderOpts {
    /** Data 根（用户自备音色库 = {Data}/soundfonts） */
    dataDir: string;
}

export interface MidiRenderResult {
    ok: boolean;
    error?: string;
    pcm?: Buffer;
    sampleRate: number;
    duration: number;
    aborted: boolean;
    /** 音色库种类：dls / sf2 / builtin */
    bankKind: string;
    /** 音色库展示名（仅文件名） */
    bankLabel: string;
    /** 解析出的曲目信息（诊断/媒体信息用） */
    song?: { duration: number; noteOns: number; tracks: number; format: number; truncated: boolean };
    peak: number;
    voices: number;
}

/** 可播放的 MIDI 扩展名（唯一表；文件关联/白名单同源消费） */
export const MIDI_EXTS = ['.mid', '.midi', '.rmi', '.kar', '.smf'];

export function isMidiExt(ext: string): boolean {
    return MIDI_EXTS.indexOf(String(ext || '').toLowerCase()) >= 0;
}

/** 文件大小上限（32MB：正常 MIDI 连 1MB 都少见；超过基本是畸形/炸弹） */
const MAX_FILE = 32 * 1024 * 1024;

/**
 * 渲染一个 MIDI 文件为 PCM。
 * 失败如实返回 error（不抛）——调用方据此上屏，禁假成功。
 */
export async function renderMidiFile(src: string, opts: MidiRenderOpts): Promise<MidiRenderResult> {
    const rate = opts.sampleRate || 44100;
    const base: MidiRenderResult = {
        ok: false, sampleRate: rate, duration: 0, aborted: false,
        bankKind: '', bankLabel: '', peak: 0, voices: 0,
    };
    let buf: Buffer;
    try {
        const st = fs.statSync(src);
        if (!st.isFile()) { return Object.assign(base, { error: 'src_missing' }); }
        if (st.size > MAX_FILE) { return Object.assign(base, { error: 'file_too_large' }); }
        buf = fs.readFileSync(src);
    } catch (e) {
        return Object.assign(base, { error: 'src_missing' });
    }
    const parsed = parseSmf(buf);
    if (!parsed.ok || !parsed.song) { return Object.assign(base, { error: parsed.error || 'parse_failed' }); }
    const song: SmfSong = parsed.song;
    if (!song.noteOns) { return Object.assign(base, { error: 'empty_midi' }); }

    let bank: SoundBank;
    let label = '';
    let kind = '';
    try {
        const pick = getSoundbank(opts.dataDir);
        bank = pick.bank;
        label = pick.source;
        kind = pick.bank.kind;
    } catch (e) {
        // 寻址失败不致命：兜底程序化音源保证有声
        bank = builtinBank();
        label = 'builtin';
        kind = 'builtin';
    }
    const rendered = await renderSong(song, bank, {
        sampleRate: rate,
        maxSeconds: opts.maxSeconds,
        tailSeconds: opts.tailSeconds,
        onProgress: opts.onProgress,
        shouldAbort: opts.shouldAbort,
    });
    if (!rendered.ok || !rendered.pcm) {
        return Object.assign(base, { error: rendered.error || 'render_failed', bankKind: kind, bankLabel: label });
    }
    return {
        ok: true,
        pcm: rendered.pcm,
        sampleRate: rendered.sampleRate,
        duration: rendered.duration,
        aborted: rendered.aborted,
        bankKind: kind,
        bankLabel: label,
        peak: rendered.peak,
        voices: rendered.voices,
        song: {
            duration: song.duration,
            noteOns: song.noteOns,
            tracks: song.tracks,
            format: song.format,
            truncated: song.truncated,
        },
    };
}

/** 音色库是否真的带采样（诊断/上屏用：false = 走程序化兜底音色） */
export function soundbankHasSamples(dataDir: string): boolean {
    return hasSamples(getSoundbank(dataDir).bank);
}

export { parseSmf } from './smf';
export { getSoundbank, regionsFor, parseDlsForTest, parseSf2ForTest } from './soundbank';
export { renderSong } from './synth';
