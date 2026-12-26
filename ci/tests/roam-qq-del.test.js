// ci/tests/roam-qq-del.test.js — Roam qq 区（侧栏左侧上下两区）行首悬浮 × 删历史记忆
// 守的是什么：
//   ① × 是**绝对定位的悬浮钮**：零布局占位 —— 底层行文字的排版与加钮前逐像素一致（禁把 × 塞进 flex 流里抢宽度）
//   ② × 紧贴左边界（left:0）、行悬停才显形（rest 态 pointer-events:none → 不挡点击文字）
//   ③ 点 × 只删这条历史记忆（_qqiq），不碰磁盘文件、不动置顶区；mousedown 断流（不触发打开/导航）
//   ④ 删完只重绘该条所属分区并还原滚动位置（另一区零抖动）；没这条 → 不写盘不重绘
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..', 'server-app', 'goods', 'file-explorer');
const JS = fs.readFileSync(path.join(ROOT, 'q2-roam.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'q2-roam.html'), 'utf8');

function grab(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.notStrictEqual(start, -1, '未找到函数 ' + name + '（被删或改名 → 调用面已断）');
  let depth = 0, opened = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '{') { depth++; opened = true; }
    else if (c === '}') { depth--; if (opened && depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error('函数 ' + name + ' 花括号不配平');
}

const cssRule = (sel) => {
  const i = HTML.indexOf(sel + ' {');
  assert.notStrictEqual(i, -1, 'CSS 缺规则 ' + sel);
  return HTML.slice(i, HTML.indexOf('}', i) + 1);
};

test('qq-del ①：绝对定位悬浮钮 = 零布局占位（禁进 flex 流抢宽度）', () => {
  const item = cssRule('.qq-item');
  assert.match(item, /position:\s*relative/, '.qq-item 必须是定位上下文（.qq-del 的 left:0 靠它）');
  const del = cssRule('.qq-del');
  assert.match(del, /position:\s*absolute/, '× 必须脱离文档流（否则会占掉行文字宽度）');
  assert.match(del, /left:\s*0/, '× 必须紧贴左边界');
  assert.match(del, /opacity:\s*0/, 'rest 态必须隐形（不能盖住行首文字）');
  assert.match(del, /pointer-events:\s*none/, 'rest 态必须穿透（否则行首文字点不开）');
  assert.doesNotMatch(del, /flex:\s*none|flex-shrink/, '× 不得参与 flex 分配');
});

test('qq-del ②：行悬停才显形 + 自身 hover 转红 + 暗色主题有配色', () => {
  const shown = cssRule('.qq-item:hover .qq-del');
  assert.match(shown, /opacity:\s*1/);
  assert.match(shown, /pointer-events:\s*auto/);
  assert.match(cssRule('.qq-del:hover'), /color:\s*var\(--red\)/, '钮自身 hover 必须转红（与全站删除钮同语义）');
  assert.match(HTML, /\[data-theme="dark"\]\s*\.qq-del\s*\{/, '暗色主题必须另给底色（禁一个颜色打两份工）');
});

test('qq-del ③：行高亮在指针落到 × 上时不许闪断（dir 行）', () => {
  const rule = cssRule('.qq-dir .qq-text:hover, .qq-dir .qq-del:hover ~ .qq-text');
  assert.match(rule, /background-color:\s*var\(--bg-highlight\)/);
  // ~ 兄弟选择器要求 × 排在 .qq-text 之前（buildQqiqItem 里 del 必须先 append）
  const fn = grab(JS, 'buildQqiqItem');
  assert.ok(fn.indexOf('el.appendChild(del)') < fn.indexOf("text.className = 'qq-text'"), '× 必须是 .qq-text 之前的兄弟');
});

test('qq-del ④：buildQqiqItem 建 × = 手绘 close 图标 + mousedown 断流 + click 走 removeQqItem', () => {
  const fn = grab(JS, 'buildQqiqItem');
  assert.match(fn, /del\.className = 'qq-del'/);
  assert.match(fn, /qqqIcons\.el\('close'\)/);
  assert.match(fn, /del\.addEventListener\('mousedown', function\(e\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); \}\)/);
  assert.match(fn, /del\.addEventListener\('click', function\(e\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); removeQqItem\(item\); \}\)/);
  // 禁 emoji 图标回潮（降级字形只能是 × 符号）
  assert.doesNotMatch(fn, /del\.textContent = '[^']*[\u{1F300}-\u{1FAFF}]/u);
});

test('qq-del ⑤：点 × 只删这一条（类型 + 路径精确匹配），只重绘该分区，还原滚动', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="qqDirsPane"></div><div id="qqFilesPane"></div></body></html>',
    { url: 'https://qqq.test/', runScripts: 'outside-only' });
  const ctx = dom.getInternalVMContext();
  const code = 'var _qqiq = ['
    + '{path:"E:/p/a.txt",type:"file"},{path:"E:/p",type:"dir"},{path:"E:/p/b.txt",type:"file"}]'
    + ';var _saved = 0, _rendered = [], _thumb = 0;'
    + 'function _qqiqKey(p){ return String(p || "").toLowerCase(); }'
    + 'function _qqiqSave(){ _saved++; }'
    + 'function _qqPaneEl(kind){ return document.getElementById(kind === "dirs" ? "qqDirsPane" : "qqFilesPane"); }'
    + 'function renderQqPane(kind){ _rendered.push(kind); }'
    + 'function _qqUpdateThumb(){ _thumb++; }'
    + grab(JS, 'removeQqItem');
  vm.runInContext(code, ctx);

  // 删文件区的一条（同名路径若另有 dir 条目不得被连坐）
  ctx._qqiq.push({ path: 'E:/p/b.txt', type: 'dir' });   // 极端：同路径两种类型
  vm.runInContext('removeQqItem({path:"E:/p/b.txt",type:"file"})', ctx);
  assert.deepStrictEqual(Array.from(ctx._qqiq).map((x) => x.type + ':' + x.path),
    ['file:E:/p/a.txt', 'dir:E:/p', 'dir:E:/p/b.txt'], '只删 type+path 精确匹配的那一条');
  assert.strictEqual(ctx._saved, 1, '删成功必须落盘');
  assert.deepStrictEqual(Array.from(ctx._rendered), ['files'], '只重绘所属分区');

  // 删目录区的一条 + 滚动位置还原
  const pane = dom.window.document.getElementById('qqDirsPane');
  pane.scrollTop = 40;
  vm.runInContext('removeQqItem({path:"E:/p",type:"dir"})', ctx);
  assert.deepStrictEqual(Array.from(ctx._qqiq).map((x) => x.type + ':' + x.path), ['file:E:/p/a.txt', 'dir:E:/p/b.txt']);
  assert.deepStrictEqual(Array.from(ctx._rendered), ['files', 'dirs']);
  assert.strictEqual(pane.scrollTop, 40, '删完必须还原滚动位置（禁把用户甩回顶部）');
  assert.strictEqual(ctx._thumb, 1, '还原滚动后必须刷新滚动块');

  // 删不存在的一条 → 不写盘、不重绘
  vm.runInContext('removeQqItem({path:"E:/nope.txt",type:"file"})', ctx);
  assert.strictEqual(ctx._saved, 2, '无变化不得写盘');
  assert.strictEqual(ctx._rendered.length, 2, '无变化不得重绘');
});

test('qq-del ⑥：buildQqiqItem 产出的行 = × + 文本，点 × 不触发行的打开动作', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
  const ctx = dom.getInternalVMContext();
  const code = 'var opened = 0, removed = 0;'
    + 'function escHtml(s){ return String(s == null ? "" : s); }'
    + 'function _kk(k, f){ return f; }'
    + 'function _vigBump(){}'
    + 'function performCodeAction(){ opened++; }'
    + 'function navigateTo(){ opened++; }'
    + 'function pinDirectory(){}'
    + 'function removeQqItem(it){ removed++; }'
    + 'window.qqqIcons = { el: function(){ return document.createElement("span"); } };'
    + grab(JS, '_escAttr') + '\n' + grab(JS, 'buildQqiqItem');
  vm.runInContext(code, ctx);

  const row = vm.runInContext('buildQqiqItem({path:"E:/p/a.txt",type:"file"})', ctx);
  assert.strictEqual(row.children[0].className, 'qq-del', '× 必须是行内第一个子节点（.qq-text 的前兄弟）');
  assert.strictEqual(row.querySelector('.qq-text').textContent, 'a.txt', '文本节点内容不变（× 无文本）');
  row.children[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.strictEqual(vm.runInContext('removed', ctx), 1, '点 × 走 removeQqItem');
  assert.strictEqual(vm.runInContext('opened', ctx), 0, '点 × 不得触发打开文件');

  const dirRow = vm.runInContext('buildQqiqItem({path:"E:/p",type:"dir"})', ctx);
  dirRow.children[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.strictEqual(vm.runInContext('removed', ctx), 2, '目录行 × 同样走 removeQqItem');
  assert.strictEqual(vm.runInContext('opened', ctx), 0, '点 × 不得触发 navigateTo');
});
