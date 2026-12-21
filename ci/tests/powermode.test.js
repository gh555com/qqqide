// ci/tests/powermode.test.js — 编辑器打字爆炸（Power Mode · particles 预设移植 · 原厂内置）守卫。
// 口径：零设置项（qqq-prefs 无 powerMode* 键、设置中心无该分组）；
//   参数固定 = 原版 particles 预设（size 10 / offset 25 / duration 400 / max 3，每次按键都爆）；
//   模块内嵌 10 张原版 GIF + mask 模式（currentColor = 编辑器文字色）+ 原版几何；
//   index.html 在 editor.js 之前直引且进预缓存；每个编辑器在 openInPane 挂载；
//   每次按键都爆、超出最大数丢最老；jsdom 实跑一遍行为。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const R = path.join(__dirname, '..', '..');
const APP = path.join(R, 'server-app');
const PREFS = fs.readFileSync(path.join(APP, 'core', 'qqq-prefs.js'), 'utf8');
const CENTER = fs.readFileSync(path.join(APP, 'core', 'qqq-center.js'), 'utf8');
const PM = fs.readFileSync(path.join(APP, 'core', 'qqq-powermode.js'), 'utf8');
const EDITOR = fs.readFileSync(path.join(APP, 'core', 'editor.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
const SW = fs.readFileSync(path.join(APP, 'service-worker.js'), 'utf8');

const CODE = PM.replace(/"(?:data:image\/gif;base64,)[^"]*"/g, '""');
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('powermode：零设置项——偏好注册表与设置中心都没有它', () => {
  assert.ok(!/powerMode/i.test(PREFS), 'qqq-prefs 不得再注册 powerMode* 键');
  assert.ok(!/powerMode/i.test(CENTER), '设置中心不得再出现 powerMode 分组与文案');
  assert.ok(!/qqqPrefs/.test(CODE), '模块不得读偏好机（参数固定）');
});

test('powermode：参数固定为原版 particles 预设（10 / 25 / 400 / 3）', () => {
  assert.ok(/var SIZE = 10;/.test(CODE), 'SIZE 必须固定 10');
  assert.ok(/var OFFSET = 25;/.test(CODE), 'OFFSET 必须固定 25');
  assert.ok(/var DURATION = 400;/.test(CODE), 'DURATION 必须固定 400');
  assert.ok(/var MAX = 3;/.test(CODE), 'MAX 必须固定 3');
});

test('powermode：模块内嵌 10 张原版 GIF + mask 模式（文字色）+ 原版几何', () => {
  const gifs = PM.match(/data:image\/gif;base64,/g) || [];
  assert.strictEqual(gifs.length, 10, '必须内嵌原版 10 张爆炸 GIF（实际 ' + gifs.length + '）');
  assert.ok(/var GIFS = \[/.test(PM), 'GIF 表必须叫 GIFS');
  assert.ok(/background-color:\s*currentColor/.test(CODE), 'mask 模式必须 background-color: currentColor');
  assert.ok(/-webkit-mask-image/.test(CODE), '必须用 -webkit-mask-image 做蒙版');
  assert.ok(/-webkit-mask-size:\s*contain/.test(CODE), '蒙版 size 必须 contain');
  assert.ok(/-webkit-mask-position:\s*0 0/.test(CODE), '蒙版定位必须钉死 0 0（爆炸落在盒子上半部 = 光标上方）');
  assert.ok(/saturate\(150%\)/.test(CODE), '必须 filter: saturate(150%)');
  assert.ok(/--vscode-editor-foreground/.test(CODE), '颜色必须取编辑器文字色（--vscode-editor-foreground）');
  assert.ok(/'width:' \+ SIZE \+ 'ch;height:' \+ SIZE \+ 'rem;'/.test(CODE), '盒子宽高 = SIZE ch × SIZE rem');
  assert.ok(/Math\.floor\(\(SIZE - 1\) \/ 2\)/.test(CODE), '左移 floor((SIZE-1)/2) ch');
  assert.ok(/SIZE \* OFFSET \/ 100/.test(CODE), '上抬 SIZE × OFFSET% rem');
});

test('powermode：模块在编辑器之前加载且进预缓存', () => {
  const pm = INDEX.indexOf('core/qqq-powermode.js');
  const ed = INDEX.indexOf('core/editor.js');
  assert.ok(pm > 0 && ed > 0 && pm < ed, 'index.html 必须在 editor.js 之前引 qqq-powermode.js');
  assert.ok(SW.indexOf("'./core/qqq-powermode.js'") >= 0, 'service-worker 预缓存缺 qqq-powermode.js');
});

test('powermode：每个编辑器在 openInPane 里挂载', () => {
  assert.ok(/window\.qqqPowerMode\s*&&\s*window\.qqqPowerMode\.attach/.test(EDITOR), 'editor.js 未调 qqqPowerMode.attach');
  assert.ok(/ed\.onDidChangeModelContent\(onChange\)/.test(PM), '模块未监听内容变更');
  assert.ok(/__qqqGlobalRefreshLock/.test(PM), '模块未避让程序化刷新锁');
});

test('powermode：闲置零开销（无 setInterval / 无 rAF / 无每元素定时器）', () => {
  const code = CODE.replace(/\/\/.*$/gm, '');
  assert.ok(!/setInterval\s*\(/.test(code), '不得用 setInterval（闲置开销）');
  assert.ok(!/requestAnimationFrame/.test(code), 'GIF/CSS 动画自走，不需要 rAF 循环');
  assert.ok(!/idleTimer/.test(code), '无频率设置后不得保留闲置复位定时器');
  const timers = code.match(/setTimeout\s*\(/g) || [];
  assert.strictEqual(timers.length, 1, '全模块只允许一处 setTimeout（单一到期定时器，不在每元素上各挂一个）');
  assert.ok(/st\.pool\.pop\(\)/.test(code), '元素必须走池复用（不每次 createElement）');
});

// ── jsdom 实跑：用一个假编辑器驱动模块（不提供 qqqPrefs —— 证明零设置项） ──────
function harness() {
  const vc = new VirtualConsole();   // 吞掉 jsdom 的 canvas-not-implemented 噪声
  const dom = new JSDOM('<!doctype html><html><head></head><body><div class="monaco-editor"><div class="overflow-guard"></div></div></body></html>', {
    url: 'https://qqq.test/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  const win = dom.window;
  const doc = win.document;
  win.eval(PM);

  const root = doc.querySelector('.monaco-editor');
  const guard = doc.querySelector('.overflow-guard');
  const cb = {};
  const seen = { pos: null, vp: null };
  const opt = { n: 0 };   // getOption 调用计数（度量取数守卫）
  const state = {
    pos: { lineNumber: 3, column: 5 },
    vp: { top: 20, left: 100, height: 19 },
    focused: true,
  };
  const ed = {
    _isRefreshing: false,
    getDomNode: () => root,
    getPosition: () => state.pos,
    getScrolledVisiblePosition: (p) => { seen.pos = p; return state.vp; },
    hasWidgetFocus: () => state.focused,
    getOption: () => { opt.n++; return { fontSize: 13, fontFamily: 'monospace', typicalHalfwidthCharacterWidth: 7, lineHeight: 19 }; },
    onDidChangeModelContent: (f) => { cb.change = f; },
    onDidScrollChange: (f) => { cb.scroll = f; },
    onDidLayoutChange: (f) => { cb.layout = f; },
    onDidDispose: (f) => { cb.dispose = f; },
  };
  win.qqqPowerMode.attach(ed, { editor: { EditorOption: { fontInfo: 46 } } });
  const change = (text) => cb.change({ changes: [{ text: text }] });
  const explosions = () => Array.from(guard.querySelectorAll('.qqq-pm-explosion'));
  return { win, doc, ed, cb, state, seen, opt, change, explosions };
}

test('powermode/jsdom：每次按键都爆，几何与样式 = 原版公式', () => {
  const h = harness();
  h.change('a');
  h.change('b');
  const els = h.explosions();
  assert.strictEqual(els.length, 2, '每次按键都必须爆一朵（无频率门槛）');
  const el = els[0];
  assert.ok(el.parentNode.classList.contains('qqq-pm-layer'), '爆炸元素必须挂在层里');
  assert.ok(el.parentNode.parentNode === h.doc.querySelector('.overflow-guard'), '层必须在 .overflow-guard 内');
  assert.ok(/qqq-pm-gif-\d+/.test(el.className), '必须随机挂一张 GIF 类');
  const sheet = h.doc.getElementById('qqq-pm-gif-css');
  assert.ok(sheet, '样式表（整页一份）必须注入');
  const css = sheet.textContent;
  assert.ok(/\.qqq-pm-explosion\{[^}]*width:10ch/.test(css), '静态样式必须在类里：宽 = 10ch');
  assert.ok(/\.qqq-pm-explosion\{[^}]*height:10rem/.test(css), '静态样式必须在类里：高 = 10rem');
  assert.ok(/\.qqq-pm-explosion\{[^}]*margin-left:-4ch/.test(css), '左移 floor((10-1)/2) = 4ch 在类里');
  assert.ok(/\.qqq-pm-explosion\{[^}]*margin-top:-2\.5rem/.test(css), '上抬 10×0.25 = 2.5rem 在类里');
  assert.strictEqual(el.style.width, '', '元素内联不得再写宽高（静态样式全走类）');
  assert.strictEqual(el.style.marginLeft, '', '元素内联不得再写 margin（静态样式全走类）');
  assert.strictEqual(el.style.left, '100px', '横向锚点 = 光标列左边');
  assert.strictEqual(el.style.top, '23px', '纵向锚点 = 行顶 + 半行距（(19-13)/2 = 3）');
  const layer = el.parentNode;
  assert.strictEqual(layer.style.fontSize, '13px', '层带字体：ch 继承生效，元素不再写字体');
  assert.ok(layer.style.contain.length > 0, '层开 contain（样式重算不溢出）');
});

test('powermode/jsdom：度量只取一次，后续按键零 getOption', () => {
  const h = harness();
  h.change('a');
  const after1 = h.opt.n;
  assert.ok(after1 <= 1, '度量最多取一次（首次建层），实际 ' + after1);
  h.change('b'); h.change('c'); h.change('d');
  assert.strictEqual(h.opt.n, after1, '后续按键不得再读 EditorOption');
});

test('powermode/jsdom：删除时锚点往左 2 字符（原版 delta = -2）', () => {
  const h = harness();
  h.change('');
  assert.strictEqual(h.seen.pos.lineNumber, 3, '删除锚点行不变');
  assert.strictEqual(h.seen.pos.column, 3, '删除锚点必须取 column - 2（5 - 2）');
  h.state.pos = { lineNumber: 1, column: 1 };
  h.change('');
  assert.strictEqual(h.seen.pos.column, 1, '行首不得取到 0 列以下');
});

test('powermode/jsdom：最多同时 3 朵（丢最老）；400ms 后自动消失；元素复用', async () => {
  const h = harness();
  h.change('a'); h.change('b'); h.change('c'); h.change('d');
  assert.strictEqual(h.explosions().length, 3, '最多 3 朵（丢最老）');
  const first = h.explosions();
  await tick(500);
  assert.strictEqual(h.explosions().length, 0, '400ms 后必须全部移除');
  h.change('e');
  const again = h.explosions()[0];
  assert.ok(first.indexOf(again) >= 0, '释放的元素必须被池复用（同一个 DOM 节点）');
});

test('powermode/jsdom：闸门（无焦点 / 程序化刷新 / isFlush）一律不爆', () => {
  const h = harness();
  h.state.focused = false;
  h.change('a');
  assert.strictEqual(h.explosions().length, 0, '无键盘焦点不得爆炸（split 共享 model 的另一格）');
  h.state.focused = true;
  h.ed._isRefreshing = true;
  h.change('a');
  assert.strictEqual(h.explosions().length, 0, '程序化刷新（_isRefreshing）不得爆炸');
  h.ed._isRefreshing = false;
  h.win.__qqqGlobalRefreshLock = true;
  h.change('a');
  assert.strictEqual(h.explosions().length, 0, '全局刷新锁不得爆炸');
  h.win.__qqqGlobalRefreshLock = false;
  h.cb.change({ changes: [{ text: 'a' }], isFlush: true });
  assert.strictEqual(h.explosions().length, 0, 'isFlush 不得爆炸');
  h.change('a');
  assert.strictEqual(h.explosions().length, 1, '闸门放开后应正常爆炸');
});

test('powermode/jsdom：滚动/布局变化按模型位置重算；dispose 清干净', () => {
  const h = harness();
  h.change('a');
  const el = h.explosions()[0];
  h.state.vp = { top: 120, left: 40, height: 19 };
  h.cb.scroll();
  assert.strictEqual(el.style.left, '40px', '滚动后横向重算');
  assert.strictEqual(el.style.top, '123px', '滚动后纵向重算');
  h.state.vp = { top: 200, left: 60, height: 19 };
  h.cb.layout();
  assert.strictEqual(el.style.top, '203px', '布局变化后重算');
  h.cb.dispose();
  assert.strictEqual(h.doc.querySelector('.qqq-pm-layer'), null, 'dispose 后层必须移除');
  assert.strictEqual(h.doc.querySelectorAll('.qqq-pm-explosion').length, 0, 'dispose 后爆炸必须清空');
  h.change('a');
  assert.strictEqual(h.doc.querySelectorAll('.qqq-pm-explosion').length, 0, 'dispose 后不得再爆炸');
});
