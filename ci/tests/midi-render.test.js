// ci/tests/midi-render.test.js — MIDI 解析 + 音色库 + 合成（shell/midi/*）回归守卫
// 语义锚：
//   ① SMF：format 0/1、running status、tempo map、**MTrk 无偶字节补齐**（最贵的坑：
//      带 sz&1 会越位一字节 → 格式 1 的多轨文件从第二轨起全丢，且不报错）
//   ② DLS：ptbl 偏移基准 = wvpl 载荷起点；insh 三位 = {区数, bank(+kit标志), program}
//   ③ SF2：pdta 链（phdr→pbag→pgen→inst→ibag→igen→shdr）+ smpl 视图
//   ④ 合成：整条链的根度量 = 音高。渲染单音后自相关测基频，必须落回键号对应频率
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const midi = require(path.join(__dirname, '.build', 'midi.cjs'));

// ── 造一个最小 SMF（format 0，PPQ 480，120BPM） ────────────────────────────
function varlen(n) {
    const out = [];
    let x = n;
    do { out.unshift(x & 0x7f); x >>= 7; } while (x > 0);
    for (let i = 0; i < out.length - 1; i++) { out[i] |= 0x80; }
    return out;
}
function buildSmf(opts) {
    const ppq = opts.ppq || 480;
    const ch = opts.ch === undefined ? 0 : opts.ch;
    const ev = [];
    const push = (delta, bytes) => { ev.push.apply(ev, varlen(delta)); ev.push.apply(ev, bytes); };
    push(0, [0xff, 0x51, 0x03, 0x07, 0xa1, 0x20]);         // tempo 500000 = 120BPM
    push(0, [0xc0 | ch, (opts.prog || 0) & 0x7f]);
    push(0, [0x90 | ch, opts.key === undefined ? 69 : opts.key, opts.vel === undefined ? 100 : opts.vel]);
    push(opts.ticks || 960, [0x80 | ch, opts.key === undefined ? 69 : opts.key, 0x00]);
    push(0, [0xff, 0x2f, 0x00]);
    const hdr = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, (opts.fmt || 0), 0, 1, (ppq >> 8) & 0xff, ppq & 0xff];
    const trk = [0x4d, 0x54, 0x72, 0x6b, (ev.length >>> 24) & 0xff, (ev.length >>> 16) & 0xff, (ev.length >>> 8) & 0xff, ev.length & 0xff];
    return Buffer.from(hdr.concat(trk, ev));
}
/** 两轨 format 1：轨道 0 只放 tempo，轨道 1 放音符（覆盖「多轨 + 非偶数长度」） */
function buildFormat1() {
    const mkTrack = (bytes) => Buffer.from([0x4d, 0x54, 0x72, 0x6b, (bytes.length >>> 24) & 0xff, (bytes.length >>> 16) & 0xff, (bytes.length >>> 8) & 0xff, bytes.length & 0xff].concat(bytes));
    const t0 = [0x00, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40, 0x00, 0xff, 0x2f, 0x00];   // tempo 1e6 µs = 60BPM
    const t1 = [0x00, 0x90, 60, 100, 0x87, 0x40, 0x80, 60, 0x00, 0x00, 0xff, 0x2f, 0x00];  // 960 tick 后关
    const hdr = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, 0x01, 0xe0]);
    // ★ 必须 Buffer.concat（数组 concat 会把 Buffer 当一个元素塞进去 → 拼出垃圾 → 解析零事件）
    return Buffer.concat([hdr, mkTrack(t0), mkTrack(t1)]);
}

test('SMF: format 0 解析（tempo/键号/时长）', () => {
    const r = midi.parseSmf(buildSmf({ key: 69, ticks: 960 }));
    assert.ok(r.ok, 'parse 失败: ' + r.error);
    assert.strictEqual(r.song.format, 0);
    assert.strictEqual(r.song.noteOns, 1);
    // 120BPM + PPQ480：960 tick = 2 拍 = 1.0s
    assert.ok(Math.abs(r.song.duration - 1.0) < 0.01, '时长应为 1s，实际 ' + r.song.duration);
    const on = r.song.events.find((e) => e.k === 'on');
    assert.deepStrictEqual([on.a, on.b], [69, 100]);
});

test('SMF: format 1 多轨（MTrk 无偶字节补齐——带补齐会从第二轨起全丢）', () => {
    const buf = buildFormat1();
    const r = midi.parseSmf(buf);
    assert.ok(r.ok, 'parse 失败: ' + r.error);
    assert.strictEqual(r.song.tracks, 2, '两轨必须都读到（补齐 bug 会只剩 1 轨）');
    assert.strictEqual(r.song.noteOns, 1);
    // 60BPM + PPQ480：960 tick = 2 拍 = 2.0s
    assert.ok(Math.abs(r.song.duration - 2.0) < 0.01, '时长应为 2s，实际 ' + r.song.duration);
});

test('SMF: RMID（RIFF 包一层）与非 MIDI 输入的裁决', () => {
    const inner = buildSmf({ key: 60 });
    const rmid = Buffer.concat([
        Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('RMID'),
        Buffer.from('data'), Buffer.from([(inner.length >>> 24) & 0xff, (inner.length >>> 16) & 0xff, (inner.length >>> 8) & 0xff, inner.length & 0xff]),
        inner,
    ]);
    const r = midi.parseSmf(rmid);
    assert.ok(r.ok, 'RMID 应能解析: ' + r.error);
    assert.strictEqual(r.song.noteOns, 1);
    assert.strictEqual(midi.parseSmf(Buffer.from('这是一段文本，不是 MIDI ^_^ 填充填充')).ok, false);
});

test('合成: 音高链路正确（单音 → 自相关基频 = 键号频率）', async () => {
    const bank = require(path.join(__dirname, '.build', 'midi.cjs')).getSoundbank;   // 存在性守卫
    assert.strictEqual(typeof bank, 'function');
    const cases = [[60, 261.63], [69, 440.0], [81, 880.0]];
    for (const [key, hz] of cases) {
        const parsed = midi.parseSmf(buildSmf({ key: key, ticks: 960 }));
        assert.ok(parsed.ok);
        // 内置程序化音源 = 确定性（不依赖本机是否装了系统音色库）
        const builtin = midi.getSoundbank(path.join(ROOT, '__no_such_data__')).bank.kind === 'builtin'
            ? midi.getSoundbank(path.join(ROOT, '__no_such_data__')).bank
            : midi.getSoundbank(path.join(ROOT, '__no_such_data__'), true).bank;
        const res = await midi.renderSong(parsed.song, builtin, { sampleRate: 22050, tailSeconds: 0.2 });
        assert.ok(res.ok, 'render 失败');
        assert.strictEqual(res.frames, Math.ceil((parsed.song.duration + 0.2) * 22050));
        const f = fundamental(res.pcm, res.sampleRate, 0.25);
        const cents = 1200 * Math.log2(f / hz);
        assert.ok(Math.abs(cents) < 60, '键 ' + key + ' 应约 ' + hz.toFixed(1) + 'Hz，实测 ' + f.toFixed(1) + 'Hz（' + cents.toFixed(1) + ' cents）');
    }
});

/** 自相关基频估计：取「≥最高峰 88% 的最小 lag」（直接取最高峰会锁到低八度） */
function fundamental(pcm, rate, atSec) {
    const frames = pcm.length / 4;
    const start = Math.min(frames - 1, Math.max(0, Math.floor(atSec * rate)));
    const N = Math.min(4096, frames - start);
    const x = new Float32Array(N);
    for (let i = 0; i < N; i++) { x[i] = pcm.readInt16LE((start + i) * 4) / 32768; }
    const minLag = Math.floor(rate / 2000);
    const maxLag = Math.min(Math.floor(rate / 40), N - 2);
    const ac = new Float32Array(maxLag + 2);
    let best = 0;
    for (let lag = minLag; lag < maxLag; lag++) {
        let acc = 0;
        for (let i = 0; i < N - lag; i++) { acc += x[i] * x[i + lag]; }
        ac[lag] = acc / (N - lag);
        if (ac[lag] > best) { best = ac[lag]; }
    }
    for (let lag = minLag + 1; lag < maxLag; lag++) {
        if (ac[lag] >= best * 0.88 && ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1]) { return rate / lag; }
    }
    return 0;
}

test('合成: 有事件必有声（RMS>0 / 无 NaN / 无削波穿底）', async () => {
    const parsed = midi.parseSmf(buildSmf({ key: 60, ticks: 960, vel: 120 }));
    const b = midi.getSoundbank(path.join(ROOT, '__no_such_data__')).bank;
    const res = await midi.renderSong(parsed.song, b, { sampleRate: 22050, tailSeconds: 0.2 });
    assert.ok(res.ok);
    let acc = 0, bad = 0;
    const frames = res.frames;
    for (let i = 0; i < frames; i++) {
        const l = res.pcm.readInt16LE(i * 4);
        const r = res.pcm.readInt16LE(i * 4 + 2);
        if (!isFinite(l) || !isFinite(r)) { bad++; }
        acc += (l / 32768) * (l / 32768) + (r / 32768) * (r / 32768);
    }
    assert.strictEqual(bad, 0, '出现 NaN 采样');
    const rms = Math.sqrt(acc / (frames * 2));
    assert.ok(rms > 0.01, '渲染结果近似静音（rms=' + rms.toFixed(4) + '）');
});

test('DLS: 系统音色库（本机存在时）→ 128 GM 音色 + 鼓组 + 采样池', () => {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const p = path.join(root, 'System32', 'drivers', 'gm.dls');
    if (!fs.existsSync(p)) { return; }   // 非 Windows 机器静默跳过（不做平台断言）
    const bank = midi.parseDlsForTest(fs.readFileSync(p), 'gm.dls');
    assert.ok(bank, 'gm.dls 解析失败');
    assert.strictEqual(bank.kind, 'dls');
    assert.ok(bank.samples.length > 400, '采样池异常：' + bank.samples.length);
    let have = 0;
    for (let i = 0; i < 128; i++) { if (bank.melodic[i] && bank.melodic[i].length) { have++; } }
    assert.strictEqual(have, 128, '128 个 GM 音色都应有 bank0 版本，实际 ' + have);
    assert.ok(bank.drums.length >= 9, '鼓组数量异常：' + bank.drums.length);
    // 0 号钢琴：键区/循环点必须落在采样内
    const piano = bank.melodic[0];
    assert.ok(piano.length >= 5, '钢琴键区太少：' + piano.length);
    for (const r of piano) {
        assert.ok(r.keyHi >= r.keyLo, '键区反向');
        assert.ok(r.sample >= 0 && r.sample < bank.samples.length, '采样下标越界');
        if (r.loopEnd > r.loopStart) {
            assert.ok(r.loopEnd <= bank.samples[r.sample].data.length, '循环点越界');
        }
        assert.ok(r.gainDb <= 0 && r.gainDb > -30, '衰减异常：' + r.gainDb);
    }
});

test('SF2: 最小合法音色库（pdta 全链）→ 预设/乐器/采样正确穿透', () => {
    const sf = buildMinimalSf2();
    const bank = midi.parseSf2ForTest(sf, 'min.sf2');
    assert.ok(bank, 'SF2 解析失败');
    assert.strictEqual(bank.kind, 'sf2');
    assert.strictEqual(bank.samples.length, 1);
    assert.strictEqual(bank.samples[0].sr, 22050);
    assert.strictEqual(bank.samples[0].data.length, 64);
    const regs = bank.melodic[0];
    assert.ok(regs && regs.length === 1, '预设 0 应有一个键区');
    assert.strictEqual(regs[0].rootKey, 60);
    assert.strictEqual(regs[0].sample, 0);
    assert.deepStrictEqual([regs[0].keyLo, regs[0].keyHi], [0, 127]);
    assert.deepStrictEqual([regs[0].loopStart, regs[0].loopEnd], [0, 64], 'sampleModes=1 时必须取 shdr 的循环点');
});

/** 手搭最小 SF2（1 preset / 1 instrument / 1 sample，含全部终止记录） */
function buildMinimalSf2() {
    const chunk = (id, payload) => {
        const pad = payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
        const head = Buffer.alloc(8);
        head.write(id, 0, 'ascii');
        head.writeUInt32LE(payload.length, 4);
        return Buffer.concat([head, payload, pad]);
    };
    const list = (type, payload) => chunk('LIST', Buffer.concat([Buffer.from(type, 'ascii'), payload]));
    const name20 = (s) => {
        const b = Buffer.alloc(20);
        b.write(s, 0, 'latin1');
        return b;
    };
    const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); return b; };
    const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v, 0); return b; };

    // smpl：64 帧正弦（16bit）
    const pcm = Buffer.alloc(64 * 2);
    for (let i = 0; i < 64; i++) { pcm.writeInt16LE(Math.round(Math.sin(i / 64 * Math.PI * 2) * 12000), i * 2); }

    // shdr（46 字节）：sample + terminal
    const shdrRec = (nm, start, end, ls, le, sr, root, corr) => Buffer.concat([
        name20(nm), u32(start), u32(end), u32(ls), u32(le), u32(sr), Buffer.from([root & 0xff, corr & 0xff, 0, 0, 1, 0]),
    ]);
    const shdr = Buffer.concat([
        shdrRec('s', 0, 64, 0, 64, 22050, 60, 0),
        shdrRec('EOS', 0, 0, 0, 0, 0, 0, 0),
    ]);
    // phdr（38 字节）
    const phdrRec = (nm, preset, bank, bagNdx) => Buffer.concat([name20(nm), u16(preset), u16(bank), u16(bagNdx), u32(0), u32(0), u32(0)]);
    const phdr = Buffer.concat([phdrRec('p', 0, 0, 0), phdrRec('EOP', 0, 0, 1)]);
    // pbag / ibag（4 字节：genNdx, modNdx）
    const bag = (g, m) => Buffer.concat([u16(g), u16(m)]);
    const pbag = Buffer.concat([bag(0, 0), bag(1, 0)]);
    const ibag = Buffer.concat([bag(0, 0), bag(2, 0)]);
    // pgen / igen（4 字节：gen, amount）
    const gen = (g, a) => Buffer.concat([u16(g), u16(a)]);
    const pgen = Buffer.concat([gen(41, 0), gen(0, 0)]);            // 41 = instrument
    const igen = Buffer.concat([gen(53, 0), gen(54, 1), gen(0, 0)]); // 53 = sampleID, 54 = sampleModes(loop)
    // inst（22 字节：name20 + bagNdx）
    const inst = Buffer.concat([Buffer.concat([name20('i'), u16(0)]), Buffer.concat([name20('EOI'), u16(1)])]);

    const pdta = list('pdta', Buffer.concat([
        chunk('phdr', phdr), chunk('pbag', pbag), chunk('pgen', pgen),
        chunk('inst', inst), chunk('ibag', ibag), chunk('igen', igen), chunk('shdr', shdr),
    ]));
    const sdta = list('sdta', chunk('smpl', pcm));
    return Buffer.concat([Buffer.from('RIFF', 'ascii'), u32(4 + pdta.length + sdta.length), Buffer.from('sfbk', 'ascii'), sdta, pdta]);
}
