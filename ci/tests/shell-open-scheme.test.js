// ci/tests/shell-open-scheme.test.js — 外部移交 / 本地路径白名单（#13 第三项 · 唯一判定源）
//
// 语义：
//   · qqqide:shell:openExternal（主窗 + 播放器宿主）只放 http/https/mailto/tel；
//     file: / data: / 自定义 scheme 一律拒（cmd start 与 shell.openExternal 都是 ShellExecute 语义，
//     放行 file: 等于让渲染层任意 JS 直接执行本机程序）。
//   · qqqide:shell:openPath 只收本机绝对路径；URL scheme 一律拒。
//   · 判据唯一源 = shell/ext-scheme.ts（别处不得再留一份本地实现）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const ext = require('./.build/ext-scheme.cjs');

test('① isExternalSchemeAllowed：仅 http/https/mailto/tel', () => {
    for (const u of [
        'https://www.gh555.com/qd',
        'http://127.0.0.1:8090/',
        'HTTPS://WWW.GH555.COM/qd',
        '  https://www.gh555.com/qd',
        'mailto:29492511@qq.com',
        'tel:+8613800000000',
    ]) assert.strictEqual(ext.isExternalSchemeAllowed(u), true, u + ' 应放行');

    for (const u of [
        'file:///C:/Windows/System32/cmd.exe',
        'file://server/share/x.txt',
        'javascript:alert(1)',
        '  javascript:alert(1)',
        'java\tscript:alert(1)',
        'data:text/html,<script>1</script>',
        'vbscript:msgbox(1)',
        'qqqide://auth/?token=x',
        'shell:RecycleBinFolder',
        'ms-settings:defaultapps',
        '',
    ]) assert.strictEqual(ext.isExternalSchemeAllowed(u), false, JSON.stringify(u) + ' 应拒绝');

    assert.strictEqual(ext.isExternalSchemeAllowed(null), false);
    assert.strictEqual(ext.isExternalSchemeAllowed('not a url'), false);
});

test('② isOpenPathAllowed：只收本机绝对路径', () => {
    const isWin = process.platform === 'win32';
    if (isWin) assert.strictEqual(ext.isOpenPathAllowed('C:\\Users\\x\\note.txt'), true, 'Windows 盘符路径可放行');
    assert.strictEqual(ext.isOpenPathAllowed('/usr/bin/env'), true);
    assert.strictEqual(ext.isOpenPathAllowed('/tmp/a.png'), true);
    if (isWin) assert.strictEqual(ext.isOpenPathAllowed('\\\\server\\share\\a.txt'), true, 'UNC 路径可放行');

    for (const p of [
        'file:///C:/Windows/System32/cmd.exe',
        'https://www.gh555.com/qd',
        'javascript:alert(1)',
        'relative/path.txt',
        'note.txt',
        '',
    ]) assert.strictEqual(ext.isOpenPathAllowed(p), false, JSON.stringify(p) + ' 应拒绝');

    assert.strictEqual(ext.isOpenPathAllowed(null), false);
    assert.strictEqual(ext.isOpenPathAllowed(123), false);
});

test('③ 唯一源：shutdown.ts 不得再留一份本地实现', () => {
    const ts = read('shell/shutdown.ts');
    assert.ok(!/function isExternalSchemeAllowed\s*\(/.test(ts), 'shutdown.ts 不得再有本地 isExternalSchemeAllowed');
    assert.ok(/import \{ isExternalSchemeAllowed \} from '\.\/ext-scheme';/.test(ts), 'shutdown.ts 必须从 ext-scheme 引入');

    const dir = path.join(ROOT, 'shell');
    const files = fs.readdirSync(dir).filter((f) => /\.ts$/.test(f));
    const defs = files.filter((f) => /export function isExternalSchemeAllowed\s*\(/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    assert.deepStrictEqual(defs, ['ext-scheme.ts'], '判据定义只允许在 ext-scheme.ts 一处');
    const defs2 = files.filter((f) => /function isOpenPathAllowed\s*\(/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    assert.deepStrictEqual(defs2, ['ext-scheme.ts'], 'isOpenPathAllowed 只允许在 ext-scheme.ts 一处');
});

test('④ browser-launcher.ts：openUrl 进门即判（sink 唯一闸门）', () => {
    const ts = read('shell/browser-launcher.ts');
    const i = ts.indexOf('export function openUrl(');
    assert.ok(i > 0, '必须有 openUrl');
    const fn = ts.slice(i, i + 900);
    const iGate = fn.indexOf('if (!isExternalSchemeAllowed(url))');
    const iWin = fn.indexOf("process.platform === 'win32'");
    assert.ok(iGate > 0, 'openUrl 必须有 scheme 闸门');
    assert.ok(iWin > iGate, '闸门必须在任何平台分支之前');
    assert.ok(/return false;/.test(fn.slice(iGate, iWin)), '被拒时返回 false');
    assert.ok(/return true;/.test(fn), '放行时返回 true');
});

test('⑤ ipc-misc.ts：两条通道都过闸', () => {
    const ts = read('shell/ipc-misc.ts');
    const iP = ts.indexOf("ipcMain.handle('qqqide:shell:openPath'");
    assert.ok(iP > 0, '必须有 openPath handler');
    const seg = ts.slice(iP, iP + 600);
    assert.ok(/if \(!isOpenPathAllowed\(p\)\)/.test(seg), 'openPath 必须过 isOpenPathAllowed');
    assert.ok(seg.indexOf('isOpenPathAllowed(p)') < seg.indexOf("process.platform === 'win32'"), '闸门必须在 cmd relay 之前');

    const iE = ts.indexOf("ipcMain.handle('qqqide:shell:openExternal'");
    assert.ok(iE > 0, '必须有 openExternal handler');
    const line = ts.slice(iE, ts.indexOf('\n', iE) + 1);
    assert.ok(/openUrl\(url, _e\.sender\)/.test(line), 'openExternal 必须走 openUrl（闸门在 sink）');
});

test('⑥ player-host.ts：宿主进程两条通道同样过闸', () => {
    const ts = read('shell/player-host.ts');
    const iE = ts.indexOf("ipcMain.handle('qqqide:shell:openExternal'", ts.indexOf('registerHostShellIpc'));
    assert.ok(iE > 0, '宿主必须有 openExternal handler');
    assert.ok(/if \(!isExternalSchemeAllowed\(url\)\) \{ return \{ ok: false, error: 'scheme-not-allowed' \}; \}/.test(ts.slice(iE, iE + 400)), '宿主 openExternal 必须判 scheme');

    const iP = ts.indexOf("ipcMain.handle('qqqide:shell:openPath'", ts.indexOf('registerHostShellIpc'));
    assert.ok(iP > 0, '宿主必须有 openPath handler');
    assert.ok(/if \(!isOpenPathAllowed\(p\)\) \{ return \{ ok: false, error: 'path-not-allowed' \}; \}/.test(ts.slice(iP, iP + 400)), '宿主 openPath 必须判绝对路径');
});

test('⑦ SECURITY.md：写清两条出口的白名单', () => {
    const md = read('SECURITY.md');
    assert.ok(/### Opening links and files/.test(md), 'SECURITY.md 必须有 Opening links and files 一节');
    const sec = md.slice(md.indexOf('### Opening links and files'));
    for (const s of ['http', 'https', 'mailto', 'tel']) assert.ok(sec.includes(s), '写明 openExternal 的协议：' + s);
    assert.ok(/absolute local path/i.test(sec), '写明 openPath 只收绝对路径');
});
