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
const BOOT = fs.readFileSync(path.join(ROOT, 'q2-roam-boot.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'q2-roam.html'), 'utf8');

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
  assert.ok(/filterInput\.addEventListener\('input',[\s\S]{0,300}?_filterPaint\(/.test(UI),
    'ui 输入事件必须进唯一重绘入口 _filterPaint');
  assert.ok(/function _filterPaint\([\s\S]{0,400}?qqqApplyFileListFilter\(\)/.test(UI),
    '_filterPaint 必须委托 qqqApplyFileListFilter（禁自写匹配）');
  assert.ok(/fileList\.replaceChildren\(frag\)[\s\S]{0,200}qqqApplyFileListFilter\(\)/.test(CORE),
    '目录重载后必须重放筛选（禁框里有字、列表却全显）');
});

// 2026-12-24 事故：历史下拉只在「侧栅 find」生效，地址栏筛选框的 history 节点根本不存在
//   （取不到节点直接 return → Enter 写入的词永远回显不出来）；且三个框各自复制了一套
//   「去重+截断 20+落盘」「closest('.history-dropdown-item')」「显示包装」。
//   现在：一张节点表 + 写入/显示/拾取各一个入口，三个框都必须接线。
test('三个历史框共用一台机器：节点表 + 写入 + 显示 + 拾取（缺一 = 历史永不回显）', () => {
  ['qqFilterHistoryDropdown', 'fileFilterHistoryDropdown', 'addressHistoryDropdown'].forEach((id) => {
    assert.ok(HTML.indexOf('id="' + id + '"') !== -1, 'q2-roam.html 缺 #' + id);
  });
  assert.ok(/var _HISTORY_BOXES = \{[\s\S]{0,400}?address:[\s\S]{0,200}?fileFilter:[\s\S]{0,200}?qqFilter:/.test(CORE),
    '三框必须同在一张节点表 _HISTORY_BOXES（缺一框 = 无 input/dd 可查）');
  assert.ok(/function _showHistoryDropdown\(/.test(CORE), '缺唯一渲染机 _showHistoryDropdown');
  assert.ok(/function _cmdHistoryPush\(key, val\)/.test(CORE) && /function showHistory\(key\)/.test(CORE)
    && /function _bindHistoryPick\(key, onPick\)/.test(CORE), '写入/显示/拾取各必须有且只有一个入口');
  assert.ok(/_bindHistoryPick\('address'/.test(CORE), '地址框历史未接线（节点在、逻辑不在 = 死元素）');
  assert.ok(/_bindHistoryPick\('fileFilter'/.test(UI), '文件筛选框历史未接线（Enter 记的词回显不出来）');
  assert.ok(/_bindHistoryPick\('qqFilter'/.test(CORE), 'find 框历史未接线');
  assert.ok(!/showFilterHistory|showAddressHistory/.test(CORE + UI), '旧的三份显示包装必须已退场');
  assert.ok(!/_cmdHistory\.(address|fileFilter|qqFilter)\s*=\s*arr/.test(CORE + UI), '写入只许走 _cmdHistoryPush（禁各框自写去重截断）');
  assert.ok(!/setTimeout\(hideAllDropdowns/.test(CORE + UI), 'blur 不需延时躲避（mousedown 已阻止默认）');
});

// 运行时钉子：三框共用的是**同一台**机器（不是长得像的三份）——写入去重/截断/落盘、
//   渲染前置（焦点）、拾取回填 + 收全部面板，全在真实 DOM 上验一遍。
const HIST_FNS = ['_histEl', 'hideAllDropdowns', '_showHistoryDropdown', 'showHistory', '_cmdHistoryPush', '_bindHistoryPick'];
function bootHistory() {
  const dom = new JSDOM('<!doctype html><html><body>'
    + '<input id="addressInput"><div id="addressHistoryDropdown" class="history-dropdown"></div>'
    + '<input id="fileFilterInput"><div id="fileFilterHistoryDropdown" class="history-dropdown"></div>'
    + '<input id="qqFilterInput"><div id="qqFilterHistoryDropdown" class="history-dropdown"></div>'
    + '</body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
  const ctx = dom.getInternalVMContext();
  const table = CORE.match(/var HISTORY_MAX = \d+;/)[0] + '\n' + CORE.match(/var _HISTORY_BOXES = \{[\s\S]*?\n\};/)[0];
  const state = '\nvar _cmdHistory = { address: [], fileFilter: [], qqFilter: [] }; var _saves = 0;'
    + '\nfunction _cmdHistorySave() { _saves++; }\n';
  vm.runInContext(table + state + HIST_FNS.map((n) => grab(CORE, n)).join('\n'), ctx);
  return { dom, ctx, doc: dom.window.document };
}

test('历史机器运行时：去重截断 + 焦点前置 + 拾取回填（三框同一实现）', () => {
  const { dom, ctx, doc } = bootHistory();

  ctx._cmdHistoryPush('address', '  E:\\aa  ');   // 首尾空白必须修掉（存进去就要能直接导航）
  ctx._cmdHistoryPush('address', 'E:\\bb');
  ctx._cmdHistoryPush('address', 'E:\\aa');        // 重输入 → 提到最前且不重复
  assert.deepStrictEqual(Array.from(ctx._cmdHistory.address), ['E:\\aa', 'E:\\bb']);
  for (let i = 0; i < 30; i++) ctx._cmdHistoryPush('qqFilter', 'k' + i);
  assert.strictEqual(ctx._cmdHistory.qqFilter.length, 20, '上限 20 必须生效');
  assert.strictEqual(ctx._cmdHistory.qqFilter[0], 'k29', '最近输入必须在最前');
  assert.strictEqual(ctx._saves, 33, '每次写入都必须落盘（禁忘了 save）');
  ctx._cmdHistoryPush('address', '   ');            // 空值不写
  ctx._cmdHistoryPush('nope', 'x');                // 未知框不写
  assert.strictEqual(ctx._cmdHistory.address.length, 2);
  assert.strictEqual(ctx._saves, 33);

  // 渲染前置：无焦点不弹（禁抢焦点）；拿到焦点且空 → 弹
  const qqIn = doc.getElementById('qqFilterInput'), dd = doc.getElementById('qqFilterHistoryDropdown');
  ctx.showHistory('qqFilter');
  assert.strictEqual(dd.style.display, 'none', '未聚焦不得弹层');
  qqIn.focus();
  assert.strictEqual(doc.activeElement, qqIn);
  ctx.showHistory('qqFilter');
  assert.strictEqual(dd.style.display, 'block');
  const items = dd.querySelectorAll('.history-dropdown-item');
  assert.strictEqual(items.length, 20);
  assert.strictEqual(items[0].getAttribute('data-value'), 'k29', '存值必须走 data-value（截断显示不得污染回填值）');

  // 拾取：点项 → 回填 + 三个面板全部收起（同一 hideAllDropdowns）
  const picked = [];
  ctx._bindHistoryPick('qqFilter', (v) => picked.push(v));
  const addrDd = doc.getElementById('addressHistoryDropdown');
  addrDd.style.display = 'block';
  items[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepStrictEqual(picked, ['k29']);
  assert.strictEqual(dd.style.display, 'none');
  assert.strictEqual(addrDd.style.display, 'none', '拾取后别框的面板也必须收');

  // 无历史 = 不弹空壳
  doc.getElementById('fileFilterInput').focus();
  ctx.showHistory('fileFilter');
  assert.strictEqual(doc.getElementById('fileFilterHistoryDropdown').style.display, 'none');
});

// 跨会话记忆的契约：写入（ui）与恢复（boot）必须成对，且恢复必须留可见痕迹——
//   否则筛选状态没提示地跟到下次启动，列表变短会被当成文件丢失。
test('筛选词跨会话记忆成对 + 恢复可见（金底 + Esc 清空）', () => {
  assert.ok(/_roamSet\('roam\.fileFilterText'/.test(UI), 'ui 未写入 roam.fileFilterText');
  assert.ok(/(?:_kv|_roamGet)\('roam\.fileFilterText'\)/.test(BOOT), 'boot 未恢复 roam.fileFilterText（读值入口：_kv 全量快照 / _roamGet 逐键回落）');
  assert.ok(/qqqRoamRestoreFilter\(_ffText\)/.test(BOOT), 'boot 必须走唯一恢复入口 qqqRoamRestoreFilter');
  assert.ok(/is-filtering/.test(UI) && /is-filtering/.test(HTML), '筛选活动态（金底）两半都要在');
  assert.ok(/e\.key === 'Escape'[\s\S]{0,200}?_filterPaint\(false\)/.test(UI), 'Esc 必须一键清空并重放全量');
});
