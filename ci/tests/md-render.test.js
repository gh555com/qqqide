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

// ── 表格：GFM 宽松行语义（2026-12-09 q517 实锤）──────────────────────────────
// 守的是什么：旧实现要求每行都以 | 开头且以 | 结尾。AI 写「文件名 | 说明」（只有内部竖线）时
// body 零匹配 → 渲染出只有表头的空表格（th=2 td=0），正文被甩成表格下方的普通段落。
// GFM 明文规定 leading/trailing pipe 可选，所以这里钉三件事：
//   ① 只有内部竖线的行必须是合法表格行 ② 无前导/尾随竖线的表头也成立
//   ③ 纯分隔线 --- / :---: 永不能被吞成表格（这是宽松化最容易撞的副作用）
test('表格：GFM 宽松行（只有内部竖线 / 无首尾竖线）必须渲染成真表格', () => {
  const render = load();

  const buggy = [
    '| 文件 | 改动 |',
    '|---|---|',
    '`a.js` | 说明 A',
    '`b.js` | 说明 B',
  ].join('\n');
  let html = render(buggy);
  assert.strictEqual((html.match(/<th>/g) || []).length, 2, '表头两列');
  assert.strictEqual((html.match(/<td>/g) || []).length, 4, '两行 body 共 4 个单元格（旧实现为 0）');
  assert.ok(plain(html).includes('说明 B'), 'body 正文不得被甩到表格外');

  const looseHeader = '文件 | 改动\n--- | ---\n`a.js` | 说明 A';
  html = render(looseHeader);
  assert.strictEqual((html.match(/<th>/g) || []).length, 2, '无首尾竖线的表头也成立');
  assert.strictEqual((html.match(/<td>/g) || []).length, 2, '无首尾竖线的 body 也成立');

  // 标准全竖线形态行为不变
  html = render('| A | B |\n|---|---|\n| 1 | 2 |');
  assert.strictEqual((html.match(/<th>/g) || []).length, 2);
  assert.strictEqual((html.match(/<td>/g) || []).length, 2);
});

// ── 行内代码不跨行（q520 实锤）──────────────────────────────────────
// 守的是什么：手写扫描器遇到漏写闭合的反引号时，会向后跨行找等长游程 —— 表格行的 | 被一并
// 吞进 <code>，表格在中途截断，其后整段正文被一正一反的 code 交替吞掉（一张 7 行表只剩
// 2 个 tbody 行，表外段落里的 `x` 全变 <code>/</code> 交错）。行内代码不跨行后，损坏范围
// 收敛到漏写那一行（只多一个可见反引号），表格结构与后续正文永不塌。
test('行内代码不跨行：漏写闭合反引号不得撕裂表格', () => {
  const render = load();
  const md = [
    '| 项 | 做法 |',
    '|---|---|',
    '| 一 | 正常 `code` |',
    '| 二 | 漏了闭合 `X 区（flex:1）当场吃满 |',
    '| 三 | 后面还有一行 `y` |',
    '',
    '表格之后的段落 `z` 必须还在。',
  ].join('\n');
  const html = render(md);
  assert.strictEqual((html.match(/<th>/g) || []).length, 2, '表头两列');
  assert.strictEqual((html.match(/<td>/g) || []).length, 6, '三行 body × 2 列，一行都不能丢');
  const text = plain(html);
  assert.ok(text.includes('后面还有一行'), '漏写反引号的那行之后的内容不得被吞进 <code>');
  assert.ok(text.includes('表格之后的段落'), '表格之后的段落不得被吞进 <code>');
  assert.ok(!/<code>[^<]*\n/.test(html), '不得出现跨行的 <code>');
});

test('行内代码不跨行：正文里漏写反引号只影响那一行', () => {
  const render = load();
  const html = render('第一行漏写 `abc\n第二行 `ok` 正常');
  assert.strictEqual((html.match(/<code>/g) || []).length, 1, '只应有第二行那个正常行内代码');
  const text = plain(html);
  assert.ok(text.includes('第一行漏写'), '漏写行的正文必须照样显示');
  assert.ok(text.includes('abc'), '漏写行的正文必须照样显示');
});

// ── 有意偏离 CommonMark：多行 code span 不再成立（q520 定案）──────────────────
// 规范允许 `…` 内的换行（渲染成空格），但我们取「宁坏一行、不坏全篇」：多行行内代码在聊天 /
// 文档写作里几乎不存在，而它一旦成立，扫描器就必须跨行 ➔ 漏写闭合时整篇被吞。这条钉住
// 取舍本身（防日后有人“顺手补回跨行”又带回老 bug）。
test('行内代码不跨行：多行 code span 按字面显示（有意取舍）', () => {
  const render = load();
  const html = render('`foo\nbar`');
  assert.strictEqual((html.match(/<code>/g) || []).length, 0, '不得产出跨行 <code>');
  const text = plain(html);
  assert.ok(text.includes('foo') && text.includes('bar'), '两行内容都必须原样可见');
});

test('表格：分隔行判定不误吞分隔线 / 尊重 \\| 转义', () => {
  const render = load();

  assert.ok(!/<table>/.test(render('上。\n\n---\n\n下。')), '纯 --- 是分隔线，不是表格');
  assert.ok(/<hr>/.test(render('上。\n\n---\n\n下。')), '纯 --- 必须仍是 <hr>');
  assert.ok(!/<table>/.test(render('上。\n\n:---:\n\n下。')), '居中分隔线也不得变表格');

  // 转义竖线：一个单元格内的 \| 不得拆列
  const html = render('| a | b |\n| --- | --- |\n| x \\| y | z |');
  assert.strictEqual((html.match(/<td>/g) || []).length, 2, '\\| 是字面竖线，不增加列数');
  assert.ok(plain(html).includes('x | y'), '转义竖线内容必须保留');
});
