// ci/tests/paste-plain-echo.test.js — 「纯文本回声」回归守卫（2026-12-20）
// 事故：从浏览器复制一段普通文字（剪贴板同时带 text/html + text/plain）粘进编辑器，
// 光标处凭空多出一个换行 —— 走的是块插入（光标前置换行 + 末尾补 '\n'）。纯文本必须原文直插。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

global.DOMParser = new JSDOM('').window.DOMParser;
const hp = require(path.join(__dirname, '..', '..', 'server-app', 'core', 'html-paste.js'));
const ROUTER_SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'server-app', 'core', 'paste-router.js'), 'utf8');

const conv = (html, plain) => hp.process(html, plain, {});

test('isPlainEcho：浏览器复制的普通文字（HTML 只是包裹）→ 真', () => {
    const cases = [
        ['<meta charset="utf-8"><span>hello world</span>', 'hello world'],
        ['<meta charset="utf-8"><p>hello world</p>', 'hello world'],
        ['<meta charset="utf-8"><p>line1</p><p>line2</p>', 'line1\nline2'],
        ['<meta charset="utf-8"><span>今天天气不错，去走走。</span>', '今天天气不错，去走走。'],
        ['<meta charset="utf-8"><p>a<br>b</p>', 'a\nb'],
    ];
    for (const [html, plain] of cases) {
        const c = conv(html, plain);
        assert.ok(c && c.blocks.length, 'blocks: ' + html);
        assert.strictEqual(hp.isPlainEcho(c, plain), true, html + ' → ' + JSON.stringify(c.blocks));
    }
});

test('isPlainEcho：真富文本（标题/粗体/代码/链接/媒体/列表）→ 假（仍走块插入）', () => {
    const cases = [
        ['<h1>Title</h1>', 'Title'],
        ['<p>hello <b>world</b></p>', 'hello world'],
        ['<pre><code>x = 1</code></pre>', 'x = 1'],
        ['<a href="https://e.com">text</a>', 'text'],
        ['<p>hello</p><img src="https://e.com/a.png">', 'hello'],
        ['<ul><li>a</li><li>b</li></ul>', 'a\nb'],
    ];
    for (const [html, plain] of cases) {
        const c = conv(html, plain);
        assert.ok(c && c.blocks.length, 'blocks: ' + html);
        assert.strictEqual(hp.isPlainEcho(c, plain), false, html + ' → ' + JSON.stringify(c.blocks));
    }
});

test('isPlainEcho：空入参/无 blocks → 假（不误开闸）', () => {
    assert.strictEqual(hp.isPlainEcho(null, 'x'), false);
    assert.strictEqual(hp.isPlainEcho({ blocks: [{ type: 'text', text: 'x' }] }, ''), false);
    assert.strictEqual(hp.isPlainEcho({ blocks: [{ type: 'text', text: '' }] }, ''), false);
});

test('源码闸：粘贴第 7 步与网页拖拽都先过纯文本回声闸（命中即原文直插）', () => {
    assert.strictEqual((ROUTER_SRC.match(/markdownDirect \|\| echoDirect/g) || []).length, 2, '粘贴 + 网页拖拽两处都要有 echo 闸');
    assert.strictEqual((ROUTER_SRC.match(/isPlainEcho\(conv, plainStr\)/g) || []).length, 2, '两处都要调 html-paste.isPlainEcho');
    const i = ROUTER_SRC.indexOf('isPlainEcho(conv, plainStr)');
    const tail = ROUTER_SRC.slice(i, i + 500);
    assert.ok(/_insertPlainAtCursor\(targetEd, plainStr, anchor\);[\s\S]*?return/.test(tail), '回声命中 → 原文直插（不经 _richPaste）');
});
