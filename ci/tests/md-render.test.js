// ci/tests/md-render.test.js — 渲染机「块级元素禁进 <p>」回归守卫（2026-11-29）。
// 守的是什么：
//   旧装配 '<p>' + s + '</p>' 会把标题 / 表格 / 代码 / 引用 / 图片 / 分隔线全塞进段落；
//   浏览器解析 <p><h2>…</h2></p> 时先隐式闭合 <p>，再遇到那个孤立 </p> 就地生成一个空段落 ——
//   每出现一个块级元素，阅读页就凭空多一段空白（一条 6 段分享实测 48 个空 <p>、整页多 466px）。
//   这条钉子钉三件事：① 块不进 <p> ② 不出空段落 ③ 正文一个字都不能少。
// 消费面：AI 面板答案渲染 / md 预览 / 网页文档中心 / 分享阅读页（同一渲染语义，禁漂移）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'server-app', 'core', 'md-render.js'), 'utf8');

function load() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(SRC + '\n;__out = renderMarkdown;', sandbox);
  return sandbox.__out;
}

const BLOCK_OPEN = '<(?:h[1-6]|div|pre|ul|ol|blockquote|table|hr)\\b';
const BLOCK_CLOSE = '<\\/(?:h[1-6]|div|pre|ul|ol|blockquote|table)>';

function plain(html) {
  return html.replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
}

function assertClean(html, label) {
  assert.ok(!new RegExp('<p>[^<]*(?:' + BLOCK_OPEN + ')').test(html), label + '：<p> 里不得出现块级标签');
  assert.ok(!new RegExp('(?:' + BLOCK_CLOSE + ')<\\/p>').test(html), label + '：块级闭合后不得跟孤立 </p>（浏览器会生成空段落）');
  assert.ok(!/<p>\s*<\/p>/.test(html), label + '：不得产出空段落');
}

const CASES = [
  ['段落', '第一段。\n\n第二段。', ['第一段。', '第二段。']],
  ['标题夹在段落之间', '引言一句。\n\n## 小标题\n\n正文一段。', ['引言一句。', '小标题', '正文一段。']],
  ['标题紧跟正文（无空行）', '引言一句。\n## 紧跟小标题\n正文。', ['引言一句。', '紧跟小标题', '正文。']],
  ['表格', '前面。\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n后面。', ['前面。', 'A', 'B', '后面。']],
  ['代码块', '前面。\n\n```js\nconst a = 1;\n```\n\n后面。', ['前面。', 'const a = 1;', '后面。']],
  ['无序列表', '前面：\n\n- 一\n- 二\n\n后面。', ['前面：', '一', '二', '后面。']],
  ['有序列表', '1. 一\n2. 二\n\n末段。', ['一', '二', '末段。']],
  ['引用', '> 引用一句\n\n正文。', ['引用一句', '正文。']],
  ['分隔线', '上。\n\n---\n\n下。', ['上。', '下。']],
  ['图片', '看图：![](https://example.com/a.png) 完。', ['看图：', '完。']],
  ['行内代码与链接', '行内 `code` 与 [链](https://a.b)。', ['行内', 'code', '链']],
  ['长混合', '## 标题\n\n段落一\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n- a\n- b\n\n```py\nprint(1)\n```\n\n> 引用\n\n收尾段落。',
    ['标题', '段落一', 'print(1)', '引用', '收尾段落。']],
];

test('块级元素不进 <p>，且不产生空段落', () => {
  const render = load();
  for (const [label, md] of CASES) {
    const html = render(md);
    assertClean(html, label);
  }
});

test('正文一个字都不少', () => {
  const render = load();
  for (const [label, md, wants] of CASES) {
    const text = plain(render(md));
    for (const w of wants) {
      assert.ok(text.includes(w), label + '：丢失内容「' + w + '」→ ' + text);
    }
  }
});

test('代码块内的 markdown 不被行内规则误转', () => {
  const render = load();
  const html = render('```\n[x](https://y) **b**\n```');
  assert.ok(!/<a\s/.test(html), '代码块里的链接语法不得变成真链接');
  assert.ok(!/<strong>/.test(html), '代码块里的加粗语法不得变成真加粗');
  assert.ok(html.includes('[x](https://y)'), '代码块内容必须原样保留');
});

test('单段落与多段落结构正确', () => {
  const render = load();
  assert.strictEqual(render('一句话。'), '<p>一句话。</p>');
  assert.strictEqual(render('a\n\nb'), '<p>a</p><p>b</p>');
  // 段内单换行仍是 <br>，不得变成两个段落
  assert.strictEqual(render('a\nb'), '<p>a<br>b</p>');
});

test('空输入与纯空白不出任何段落', () => {
  const render = load();
  assert.strictEqual(render(''), '');
  assert.ok(!/<p>/.test(render('   \n\n  ')));
});
