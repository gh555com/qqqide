// ci/tests/media-exts-sync.test.js — 媒体扩展名「四处同口径」回归守卫（2026-12-10 格式扩容时立）
// 语义锚：
//   ① 可播表必须逐字同集：core/media-kinds.js AUDIO = shell/ipc-player.ts _AUDIO_EXTS
//      = core/media-engine.js _AUDIO_EXTS = core/frame-renderer.js AUDIO_EXTS
//      （四处任一处漏一个 = 某条入口看不到该格式：Roam 不亮、图标错、引擎当视频）
//   ② 文件关联表MEDIA_ASSOC_EXTS 恒 ⊆ 可播全谱（子集契约）——
//      故意不进的是 tracker/模块音乐（.mod/.xm/.it…）：可播但不夺系统默认（现实竞争归属）
//   ③ MIDI 全族必须在场；.mdl 必须缺席（与 Simulink 模型撞名，误吞 = 双击模型开成播放器）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function keysOfObjectLiteral(src, varName) {
    // 取 `var X = { ... };` 区块，再抽所有 '\.ext': 1
    const re = new RegExp('var\\s+' + varName + '\\s*=\\s*\\{([\\s\\S]*?)\\n\\s*\\};');
    const m = re.exec(src);
    assert.ok(m, '未找到 ' + varName + ' 对象字面量');
    return new Set((m[1].match(/'(\.[a-z0-9]+)'\s*:\s*1/g) || []).map((s) => s.split("'")[1]));
}

function keysOfTsRecord(src, varName) {
    const re = new RegExp('const\\s+' + varName + '\\s*:\\s*Record<string,\\s*1>\\s*=\\s*\\{([\\s\\S]*?)\\n\\};');
    const m = re.exec(src);
    assert.ok(m, '未找到 ' + varName + '（ipc-player）');
    return new Set((m[1].match(/'(\.[a-z0-9]+)'\s*:\s*1/g) || []).map((s) => s.split("'")[1]));
}

function assocList() {
    const src = read('shell/ipc-fileassoc.ts');
    const m = /export const MEDIA_ASSOC_EXTS: string\[\] = \[([\s\S]*?)\n\];/.exec(src);
    assert.ok(m, 'MEDIA_ASSOC_EXTS 未找到');
    return new Set((m[1].match(/'(\.[a-z0-9]+)'/g) || []).map((s) => s.slice(1, -1).toLowerCase()));
}

const mk = require(path.join(ROOT, 'server-app', 'core', 'media-kinds.js'));
const kindsAudio = new Set(Object.keys(mk.AUDIO));
const engineSrc = read('server-app/core/media-engine.js');
const engineAudio = keysOfObjectLiteral(engineSrc, '_AUDIO_EXTS');
const engineTxFirst = keysOfObjectLiteral(engineSrc, '_OV_TX_FIRST_EXTS');
const frameAudio = keysOfObjectLiteral(read('server-app/core/frame-renderer.js'), 'AUDIO_EXTS');
const playerAudio = keysOfTsRecord(read('shell/ipc-player.ts'), '_AUDIO_EXTS');
const assoc = assocList();

const diff = (a, b) => [...a].filter((x) => !b.has(x)).sort();

test('可播音频四表逐字同集（media-kinds / ipc-player / media-engine / frame-renderer）', () => {
    assert.deepEqual(diff(kindsAudio, playerAudio), [], 'media-kinds 有、ipc-player 缺：' + diff(kindsAudio, playerAudio).join(','));
    assert.deepEqual(diff(playerAudio, kindsAudio), [], 'ipc-player 有、media-kinds 缺：' + diff(playerAudio, kindsAudio).join(','));
    assert.deepEqual(diff(kindsAudio, engineAudio), [], 'media-kinds 有、media-engine 缺：' + diff(kindsAudio, engineAudio).join(','));
    assert.deepEqual(diff(engineAudio, kindsAudio), [], 'media-engine 有、media-kinds 缺：' + diff(engineAudio, kindsAudio).join(','));
    assert.deepEqual(diff(kindsAudio, frameAudio), [], 'media-kinds 有、frame-renderer 缺：' + diff(kindsAudio, frameAudio).join(','));
    assert.deepEqual(diff(frameAudio, kindsAudio), [], 'frame-renderer 有、media-kinds 缺：' + diff(frameAudio, kindsAudio).join(','));
});

test('文件关联表 恒 ⊆ 可播全谱（子集契约；禁把不可播格式塞进系统默认）', () => {
    const playable = new Set([...kindsAudio, ...Object.keys(mk.VIDEO)]);
    const extra = diff(assoc, playable);
    assert.deepEqual(extra, [], '关联表里有不可播格式（双击会打不开）：' + extra.join(','));
    assert.ok(assoc.size > 40, '关联表规模异常（现在应 ≈59）：' + assoc.size);
});

test('MIDI 全族在场（.mid/.midi/.rmi/.kar/.smf）+ 必须抢默认（双击即听）', () => {
    for (const e of ['.mid', '.midi', '.rmi', '.kar', '.smf']) {
        assert.ok(kindsAudio.has(e), '可播表缺 MIDI：' + e);
        assert.ok(assoc.has(e), '关联表缺 MIDI（双击打不开）：' + e);
        assert.ok(engineTxFirst.has(e), 'MIDI 必须进「直转码」组（Chromium 恒无 MIDI 解码器）：' + e);
    }
});

test('tracker 可播但不夺默认（.mod/.xm/.it/.s3m 在可播表、不在关联表）', () => {
    for (const e of ['.mod', '.xm', '.it', '.s3m', '.mtm', '.mo3']) {
        assert.ok(kindsAudio.has(e), '可播表缺 tracker：' + e);
        assert.ok(!assoc.has(e), 'tracker 不得进系统默认关联表：' + e);
        assert.ok(engineTxFirst.has(e), 'tracker 必须进直转码组：' + e);
    }
});

test('.mdl 全表缺席（与 Simulink 模型文件撞名）', () => {
    assert.ok(!kindsAudio.has('.mdl'), 'media-kinds 不该有 .mdl');
    assert.ok(!engineAudio.has('.mdl'), 'media-engine 不该有 .mdl');
    assert.ok(!assoc.has('.mdl'), '关联表不该有 .mdl');
    assert.strictEqual(mk.kindOf('C:/p/engine.mdl'), '', '.mdl 必须落空串（交系统默认）');
});

test('新增容器格式同位对齐（wv/voc/dsf/dts/tta/mpc/caf/w64…）与 .ts 恒不入视频', () => {
    for (const e of ['.wv', '.voc', '.dsf', '.dts', '.dtshd', '.mlp', '.thd', '.truehd', '.tta', '.mpc', '.mpp', '.shn', '.caf', '.w64']) {
        assert.ok(kindsAudio.has(e), '可播表缺：' + e);
        assert.ok(engineTxFirst.has(e) || e === '.mp2', '除原生可解者外必须进直转码组：' + e);
    }
    assert.ok(!mk.VIDEO['.ts'], '.ts 恒归 TypeScript（禁视频表）');
});

test('MIDI_EXTS（壳层唯一表）与可播表同集且一一对应', () => {
    const src = read('shell/midi/index.ts');
    const m = /export const MIDI_EXTS = \[([^\]]*)\]/.exec(src);
    assert.ok(m, 'shell/midi/index.ts 缺 MIDI_EXTS');
    const list = new Set((m[1].match(/'(\.[a-z0-9]+)'/g) || []).map((s) => s.slice(1, -1)));
    assert.deepEqual([...list].sort(), ['.kar', '.mid', '.midi', '.rmi', '.smf']);
    for (const e of list) { assert.ok(kindsAudio.has(e), 'MIDI_EXTS 与可播表脱节：' + e); }
});

test('MIDI 不走 MSE 渐进通道（无源流可切）：媒体引擎显式绕开 playableStream', () => {
    const m = /var _OV_MIDI_EXTS = \{([^}]*)\}/.exec(engineSrc);
    assert.ok(m, 'media-engine 缺 _OV_MIDI_EXTS');
    const set = new Set((m[1].match(/'\.[a-z]+'/g) || []).map((s) => s.slice(1, -1)));
    assert.deepEqual([...set].sort(), ['.kar', '.mid', '.midi', '.rmi', '.smf']);
    assert.ok(/!_OV_MIDI_EXTS\[_ovTxExt\(_file\)\]/.test(engineSrc), '渐进通道未绕开 MIDI');
});

test('转码方案版本机在位：MIDI 产物与其它音轨共用 PLAY_PLAN_VER 缓存命名', () => {
    const src = read('shell/media-service.ts');
    assert.ok(/PLAY_PLAN_VER = '_p\d+'/.test(src), 'PLAY_PLAN_VER 常量丢失');
    assert.ok(/_playableMidi\(/.test(src), 'media-service 缺 MIDI 渲染分支');
    assert.ok(/isMidiExt\(path\.extname\(opts\.src\)\)/.test(src), 'playable() 未接 MIDI 分支');
    assert.ok(/stdinData: rendered\.pcm/.test(src), 'PCM 必须经 stdin 直灌 ffmpeg（禁落 WAV 中间物）');
    assert.ok(!/\.part\.wav/.test(src), '禁出 WAV 中间物的写法');
});
