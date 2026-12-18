// ci/tests/window-hardening.test.js — 导航闸门与调试口默认关闭（#14 file:// / #8 CDP）
//
// 语义：
//   · will-navigate 不得再放行任意 file://（放行 = 任意本地文件可以在主帧拿到全量 bridge）。
//     唯一例外：同一 URL 的重载（离线兜底页的「重试」= location.reload）。
//   · 打包版默认不开 CDP 调试口（127.0.0.1 上对本机任意进程开放）。
//     未打包（开发态）自动开；打包版只有显式 QQQIDE_CDP=1 才开，端口由系统分配。
//   · 无调试口时 _setupCdpConsoleCapture 直接跳过（禁回落到 8315）。
//   · 策略写在 SECURITY.md「Debug port」一节。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('① shutdown.ts：will-navigate 不再放行 file://（只允许同 URL 重载）', () => {
    const ts = read('shell/shutdown.ts');
    const fn = ts.slice(ts.indexOf('export function hardenWebContents'));
    assert.ok(fn.length > 0, '必须有 hardenWebContents');
    assert.ok(!/!url\.startsWith\('file:\/\/'\)/.test(fn), '禁回 file:// 放行');
    assert.ok(/contents\.getURL\(\)\) === url/.test(fn), '必须有同 URL 重载判据（离线兜底页 location.reload）');
    assert.ok(/e\.preventDefault\(\)/.test(fn), '非白名单导航必须 preventDefault');
});

test('② main.ts：打包版默认不开调试口', () => {
    const ts = read('shell/main.ts');
    assert.ok(/QQQIDE_CDP/.test(ts), '必须支持显式 QQQIDE_CDP 开关');
    assert.ok(/app\.isPackaged/.test(ts), '必须有 isPackaged 判断');
    assert.ok(/if \(_cdpPort\) \{ app\.commandLine\.appendSwitch\('remote-debugging-port', _cdpPort\); \}/.test(ts),
        'appendSwitch 必须受 _cdpPort 闸门（空串 = 不开）');
    assert.ok(!/^app\.commandLine\.appendSwitch\('remote-debugging-port'/m.test(ts), '禁无条件 appendSwitch');
    assert.ok(/app\.isPackaged\) \{/.test(ts) || /!app\.isPackaged\) \{/.test(ts), '开发态与打包态必须分叉');
});

test('③ window-manager.ts：无调试口时跳过 CDP 捕获（不得回落 8315）', () => {
    const ts = read('shell/window-manager.ts');
    const i = ts.indexOf('async function _setupCdpConsoleCapture');
    assert.ok(i > 0, '必须有 _setupCdpConsoleCapture');
    const fn = ts.slice(i);
    assert.ok(!/__qqqCdpPort \|\| 8315/.test(fn), '禁回落 8315');
    assert.ok(/const PORT = String\(\(global as any\)\.__qqqCdpPort \|\| ''\);/.test(fn), '必须从 global 取单点端口（空串=无调试口）');
    const iPort = fn.indexOf('const PORT =');
    const iRet = fn.indexOf('if (!PORT) return;');
    assert.ok(iPort > 0 && iRet > iPort, '无端口必须直接 return');
});

test('④ SECURITY.md：写清调试口的默认策略', () => {
    const md = read('SECURITY.md');
    assert.ok(/### Debug port/.test(md), 'SECURITY.md 必须有 Debug port 一节');
    const sec = md.slice(md.indexOf('### Debug port'));
    assert.ok(/QQQIDE_CDP/.test(sec), '写明显式开关');
    assert.ok(/DevToolsActivePort/.test(sec), '写明端口发现方式');
    assert.ok(/off in packaged builds/i.test(sec), '写明打包版默认关闭');
});
