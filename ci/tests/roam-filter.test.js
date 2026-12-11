// ci/tests/roam-filter.test.js — Roam 筛选框「空格 = AND」模糊匹配回归守卫。
// 守的是什么：
//   地址栏右侧筛选框旧实现把用户输入的整串文本直接 name.includes(val) —— 输入「m p4」时
//   它找的是连续子串 "m p4"，而文件名里永远不会有这个空格 → 恒零命中（用户报障：搜不出 .mp4）。
//   产品约定（网站文档 + 视口案说明书同口径）：多词之间按与逻辑组合，词序无关、大小写不敏感。
//   这条钉子钉四件事：
//   ① qqqFilterTerms/qqqFilterHit 语义（空白分词 → 逐词 AND；NBSP/全角空格同样是分界）
//   ② qqqApplyFileListFilter 真的按该语义改 display
//   ③ 文件区 find 框（_qqMarkFileMatches）共用同一台匹配机 —— 禁第二套实现
//   ④ 目录重载后重放筛选（禁「框里有字、列表却全显」）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..', 'server-app', 'goods', 'file-explorer');
const CORE = fs.readFileSync(path.join(ROOT, 'q2-roam.js'), 'utf8');
const UI = fs.readFileSync(path.join(ROOT, 'q2-roam-ui.js'), 'utf8');

// 从源码按花括号配平抽出函数本体（函数被删/改名 → 这里直接炸，测试不会静默通过）
function grab(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.notStrictEqual(start, -1, '未找到函数 ' + name + '（被删或改名 → 依赖它的调用面已断）');
  let depth = 0, opened = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '{') { depth++; opened = true; }
    else if (c === '}') { depth--; if (opened && depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error('函数 ' + name + ' 花括号不配平');
}

function boot() {
  const dom = new JSDOM(
    '<!doctype html><html><body>'
    + '<input id="fileFilterInput" type="text">'
    + '<div id="fileList">'
    + '<div class="file-item" data-name="holiday.mp4"></div>'
    + '<div class="file-item" data-name="moon.mp4"></div>'
    + '<div class="file-item" data-name="notes.txt"></div>'
    + '<div class="file-item" data-name="m p4 weird.txt"></div>'
    + '<div class="file-item" data-name=".."></div>'
    + '</div></body></html>',
    { url: 'https://qqq.test/', runScripts: 'outside-only' }
  );
  const ctx = dom.getInternalVMContext();
  const code = ['qqqFilterTerms', 'qqqFilterHit', 'qqqApplyFileListFilter']
    .map((n) => grab(CORE, n)).join('\n');
  vm.runInContext(code, ctx);
  return { dom, ctx };
}

const vis = (dom, name) => {
  const el = dom.window.document.querySelector('.file-item[data-name="' + name + '"]');
  assert.ok(el, '缺测试行 ' + name);
  return el.style.display !== 'none';
};

test('分词：任何视觉空白都是分界（半角/NBSP/全角空格），空输入 = 零词', () => {
  const { ctx } = boot();
  assert.deepStrictEqual(Array.from(ctx.qqqFilterTerms('m p4')), ['m', 'p4']);
  assert.deepStrictEqual(Array.from(ctx.qqqFilterTerms('  m\u00a0p4  ')), ['m', 'p4']);
  assert.deepStrictEqual(Array.from(ctx.qqqFilterTerms('m\u3000p4')), ['m', 'p4']);
  assert.deepStrictEqual(Array.from(ctx.qqqFilterTerms('   ')), []);
  assert.deepStrictEqual(Array.from(ctx.qqqFilterTerms(null)), []);
});

test('匹配：逐词 AND、词序无关、大小写不敏感（「m p4」命中 holiday.mp4）', () => {
  const { ctx } = boot();
  const hit = (q, name) => ctx.qqqFilterHit(name, ctx.qqqFilterTerms(q));
  assert.strictEqual(hit('m p4', 'holiday.mp4'), true);
  assert.strictEqual(hit('p4 m', 'holiday.mp4'), true);
  assert.strictEqual(hit('MP4', 'holiday.mp4'), true);
  assert.strictEqual(hit('m p4', 'notes.txt'), false);
  assert.strictEqual(hit('p4 m', 'm.txt'), false, '缺一个词就必须不命中');
  assert.strictEqual(hit('', 'notes.txt'), true);
  // 旧实现口径对照：整串 includes 会命中这一行（名字里真有「m p4」空格）→ 新语义必须也支持
  assert.strictEqual(hit('m p4', 'm p4 weird.txt'), true);
});

test('文件列表筛选真的按语义改 display（含空输入全显）', () => {
  const { dom, ctx } = boot();
  const input = dom.window.document.getElementById('fileFilterInput');
  input.value = 'm p4';
  ctx.qqqApplyFileListFilter();
  assert.strictEqual(vis(dom, 'holiday.mp4'), true);
  assert.strictEqual(vis(dom, 'moon.mp4'), true);
  assert.strictEqual(vis(dom, 'notes.txt'), false);
  assert.strictEqual(vis(dom, '..'), false);

	input.value = '';
  ctx.qqqApplyFileListFilter();
  assert.strictEqual(vis(dom, 'notes.txt'), true, '清空筛选必须全显');
  assert.strictEqual(vis(dom, '..'), true);
});

test('唯一实现：find 框与 ui 事件都走同一台匹配机，目录重载后重放', () => {
  assert.ok(/qqqFilterHit\(hay, terms\)/.test(CORE), 'find 框（_qqMarkFileMatches）必须共用 qqqFilterHit');
  assert.ok(!/terms\[t\]|hay\.indexOf\(terms/.test(CORE), '禁在别处自写第二套逐词匹配');
  assert.ok(/qqqFilterHit\(items\[i\]\.dataset\.name/.test(CORE), '文件列表筛选必须共用 qqqFilterHit');
  assert.ok(/addEventListener\('input', function\(\) \{ qqqApplyFileListFilter\(\); \}\)/.test(UI),
    'ui 输入事件必须委托 qqqApplyFileListFilter（禁自写匹配）');
  assert.ok(/fileList\.replaceChildren\(frag\)[\s\S]{0,200}qqqApplyFileListFilter\(\)/.test(CORE),
    '目录重载后必须重放筛选（禁框里有字、列表却全显）');
});
