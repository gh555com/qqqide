// ci/tests/tts-mix.test.js — 朗读：语种切段 / 英文段净化 / 响度归一 / wav 合并（shell/tts.ts 纯函数）
// 语义锚：
//   ① langRuns：汉字 → zh，拉丁 → en，数字标点跟随所在段；假名/谚文 → 整段 ja/ko（走未支持判定）
//   ② normEn：词法前端 OOV = 整段报错（实测）；数字转英文词、驼峰拆词、生词逐字母
//   ③ boostLoudness：有效语音 RMS 抬到目标附近、峰值守上限（不削穿）
//   ④ mergeWavs：异采样率（zh 22050 / en 16000）合并 → 看齐最高率、长度 = 两段之和
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tts = require(path.join(__dirname, '.build', 'tts.cjs'));

test('langRuns: 中英混排切段（数字标点跟随所在段）', () => {
    const r = tts.langRuns('我们用 qqqide 开发，这个 API 很快。');
    assert.deepStrictEqual(r.map((s) => s.lang), ['zh', 'en', 'zh', 'en', 'zh']);
    assert.strictEqual(r[0].text, '我们用 ');
    assert.strictEqual(r[1].text, 'qqqide ');
    assert.strictEqual(r[2].text, '开发，这个 ');
    assert.strictEqual(r[3].text, 'API ');
    assert.strictEqual(r[4].text, '很快。');
});

test('langRuns: 纯数字 / 纯标点 → 无段（上层回落提示语种）；假名 → 整段未支持', () => {
    assert.deepStrictEqual(tts.langRuns('2026'), []);
    assert.deepStrictEqual(tts.langRuns('…… ！'), []);
    const ja = tts.langRuns('これは test です');
    assert.strictEqual(ja.length, 1);
    assert.strictEqual(ja[0].lang, 'ja');
    // 数字夹在汉字里 → 仍是一段 zh（中文包自带数字规则 FST）
    const n = tts.langRuns('2026 年 12 月');
    assert.strictEqual(n.length, 1);
    assert.strictEqual(n[0].lang, 'zh');
});

test('normEn: 数字转英文词 / 小数 / 千分位', () => {
    assert.strictEqual(tts.normEn('240', null), 'two hundred forty');
    assert.strictEqual(tts.normEn('2026', null), 'two thousand twenty six');
    assert.strictEqual(tts.normEn('3.14', null), 'three point one four');
    assert.strictEqual(tts.normEn('1,234', null), 'one thousand two hundred thirty four');
});

test('normEn: 驼峰拆词 / 生词逐字母 / 收词原样', () => {
    const lex = new Set(['use', 'effect', 'state', 'panel', 'speak', 'hello', 'q', 'i', 'd', 'e', 'j', 's', 'o', 'n']);
    assert.strictEqual(tts.normEn('useEffect', lex), 'use Effect');
    assert.strictEqual(tts.normEn('hello', lex), 'hello');
    assert.strictEqual(tts.normEn('qqqide', lex), 'q q q i d e');
    assert.strictEqual(tts.normEn('js', lex), 'j s');
    // 词典为 null（没装 lexicon）→ 原样，不瞎拆
    assert.strictEqual(tts.normEn('useEffect', null), 'useEffect');
    // 非词字符原样保留（前端自己按非字母数字断词）
    assert.strictEqual(tts.normEn('panel-speak.js', lex), 'panel-speak.j s');
});

test('boostLoudness: 有效语音 RMS 抬到目标附近，峰值守上限', () => {
    const sr = 22050;
    const n = sr;                        // 1 秒正弦（幅值 2000 ≈ -24 dBFS）
    const s = new Int16Array(n);
    for (let i = 0; i < n; i++) s[i] = Math.round(Math.sin(i / sr * 2 * Math.PI * 220) * 2000);
    const rms0 = Math.sqrt(s.reduce((a, v) => a + v * v, 0) / n);
    tts.boostLoudness(s, sr);
    let peak = 0, sq = 0;
    for (let i = 0; i < n; i++) { const a = Math.abs(s[i]); if (a > peak) peak = a; sq += s[i] * s[i]; }
    const rms1 = Math.sqrt(sq / n);
    assert.ok(rms1 > rms0 * 2.5, '有效语音应显著抬升：' + rms0 + ' → ' + rms1);
    assert.ok(peak <= Math.round(32768 * Math.pow(10, -0.59 / 20)), '峰值不得超过上限：' + peak);
    assert.ok(rms1 > 32768 * Math.pow(10, -14 / 20), '抬升后 RMS 应达 −14 dBFS 以上：' + rms1);
});

test('readWav / writeWav16 往返 + mergeWavs 异采样率拼接', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqq-tts-'));
    try {
        const mk = (sr, secs) => {
            const s = new Int16Array(Math.round(sr * secs));
            for (let i = 0; i < s.length; i++) s[i] = Math.round(Math.sin(i / sr * 2 * Math.PI * 300) * 6000);
            const f = path.join(dir, 'p' + sr + '.wav');
            tts.writeWav16(f, sr, s);
            return f;
        };
        const a = mk(22050, 0.5), b = mk(16000, 0.5);
        const wa = tts.readWav(a), wb = tts.readWav(b);
        assert.strictEqual(wa.sr, 22050);
        assert.strictEqual(wa.samples.length, Math.round(22050 * 0.5));
        assert.strictEqual(wb.sr, 16000);

        const out = path.join(dir, 'm.wav');
        assert.strictEqual(tts.mergeWavs([a, b], out), true);
        const w = tts.readWav(out);
        assert.strictEqual(w.sr, 22050, '合并采样率看齐最高');
        assert.strictEqual(w.samples.length, wa.samples.length + Math.round(16000 * 0.5 * 22050 / 16000), '长度 = 两段（重采样后）之和');
        let peak = 0;
        for (let i = 0; i < w.samples.length; i++) peak = Math.max(peak, Math.abs(w.samples[i]));
        assert.ok(peak > 0, '合并结果不得是静音');
    } finally {
        for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch (_) { } }
        try { fs.rmdirSync(dir); } catch (_) { }
    }
});
