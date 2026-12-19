// ci/tests/powermode.test.js — 编辑器打字爆炸（Power Mode · particles 预设移植）守卫。
// 口径：六项偏好默认值 = 原版 particles 预设（10 / 1 / 400 / 3 / 25）；
//   模块内嵌 10 张原版 GIF + mask 模式（currentColor = 编辑器文字色）+ 原版几何；
//   index.html 在 editor.js 之前直引且进预缓存；每个编辑器在 openInPane 挂载；
//   每次按键都爆、闲置 1 秒复位、超出最大数丢最老；jsdom 实跑一遍行为。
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

const KEYS = ['powerMode', 'powerModeSize', 'powerModeFrequency', 'powerModeDuration', 'powerModeMax', 'powerModeOffset'];
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

function defOf(key) {
  const re = new RegExp("'" + key + "':\\s*\\{([\\s\\S]*?)\\}");
  const m = re.exec(PREFS);
  return m ? m[1] : '';
}

test('powermode：六个偏好键都在注册表，默认值 = 原版 particles 预设', () => {
  for (const k of KEYS) {
    assert.ok(new RegExp("'" + k + "':\\s*\\{").test(PREFS), 'qqq-prefs 注册表缺 ' + k);
  }
  assert.ok(/type:\s*'bool',\s*default:\s*true/.test(defOf('powerMode')), 'powerMode 默认开（bool true）');
  assert.ok(/default:\s*10\b/.test(defOf('powerModeSize')), 'powerModeSize 默认 10');
  assert.ok(/default:\s*1\b/.test(defOf('powerModeFrequency')), 'powerModeFrequency 默认 1（每次按键都爆）');
  assert.ok(/default:\s*400\b/.test(defOf('powerModeDuration')), 'powerModeDuration 默认 400');
  assert.ok(/default:\s*3\b/.test(defOf('powerModeMax')), 'powerModeMax 默认 3');
  assert.ok(/default:\s*25\b/.test(defOf('powerModeOffset')), 'powerModeOffset 默认 25（= 0.25）');
});

test('powermode：设置中心分组含全部六项且带回退文案', () => {
  for (const k of KEYS) {
    assert.ok(CENTER.indexOf("{ k: '" + k + "'") >= 0, '设置中心分组缺 ' + k);
    assert.ok(new RegExp('\\b' + k + ":\\s*'").test(CENTER), '设置中心缺 ' + k + ' 的回退文案');
  }
});

test('powermode：模块内嵌 10 张原版 GIF + mask 模式（文字色）+ 原版几何', () => {
  const gifs = PM.match(/data:image\/gif;base64,/g) || [];
  assert.strictEqual(gifs.length, 10, '必须内嵌原版 10 张爆炸 GIF（实际 ' + gifs.length + '）');
  assert.ok(/var GIFS = \[/.test(PM), 'GIF 表必须叫 GIFS');
  const code = PM.replace(/"(?:data:image\/gif;base64,)[^"]*"/g, '""');
  assert.ok(/background-color:\s*currentColor/.test(code), 'mask 模式必须 background-color: currentColor');
  assert.ok(/-webkit-mask-image/.test(code), '必须用 -webkit-mask-image 做蒙版');
  assert.ok(/-webkit-mask-size:\s*contain/.test(code), '蒙版 size 必须 contain');
  assert.ok(/-webkit-mask-position:\s*0 0/.test(code), '蒙版定位必须钉死 0 0（爆炸落在盒子上半部 = 光标上方）');
  assert.ok(/saturate\(150%\)/.test(code), '必须 filter: saturate(150%)');
  assert.ok(/--vscode-editor-foreground/.test(code), '颜色必须取编辑器文字色（--vscode-editor-foreground）');
  assert.ok(/'width:' \+ size \+ 'ch'/.test(code), '盒子宽 = size ch');
  assert.ok(/'height:' \+ size \+ 'rem'/.test(code), '盒子高 = size rem');
  assert.ok(/Math\.floor\(\(size - 1\) \/ 2\)/.test(code), '左移 floor((size-1)/2) ch');
  assert.ok(/size \* offset \/ 100/.test(code), '上抬 size × offset% rem');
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

test('powermode：闲置零开销（无 setInterval / 无 rAF 常驻；定时器只在按键后存在）', () => {
  const code = PM.replace(/"(?:data:image\/gif;base64,)[^"]*"/g, '""').replace(/\/\/.*$/gm, '');
  assert.ok(!/setInterval\s*\(/.test(code), '不得用 setInterval（闲置开销）');
  assert.ok(!/requestAnimationFrame/.test(code), 'GIF/CSS 动画自走，不需要 rAF 循环');
});

// ── jsdom 实跑：用一个假编辑器驱动模块 ──────────────────────────────────────
function harness(prefsOverride) {
  const vc = new VirtualConsole();   // 吞掉 jsdom 的 canvas-not-implemented 噪声
  const dom = new JSDOM('<!doctype html><html><head></head><body><div class="monaco-editor"><div class="overflow-guard"></div></div></body></html>', {
    url: 'https://qqq.test/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  const win = dom.window;
  const doc = win.document;
  const vals = Object.assign({
    powerMode: true, powerModeSize: 10, powerModeFrequency: 1,
    powerModeDuration: 60, powerModeMax: 3, powerModeOffset: 25,
  }, prefsOverride || {});
  win.qqqPrefs = { get: (k) => (k in vals ? vals[k] : undefined) };
  win.eval(PM);

  const root = doc.querySelector('.monaco-editor');
  const guard = doc.querySelector('.overflow-guard');
  const cb = {};
  const seen = { pos: null, vp: null };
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
    getOption: () => ({ fontSize: 13, fontFamily: 'monospace', typicalHalfwidthCharacterWidth: 7, lineHeight: 19 }),
    onDidChangeModelContent: (f) => { cb.change = f; },
    onDidScrollChange: (f) => { cb.scroll = f; },
    onDidLayoutChange: (f) => { cb.layout = f; },
    onDidDispose: (f) => { cb.dispose = f; },
  };
  win.qqqPowerMode.attach(ed, { editor: { EditorOption: { fontInfo: 46 } } });
  const change = (text) => cb.change({ changes: [{ text: text }] });
  const explosions = () => Array.from(guard.querySelectorAll('.qqq-pm-explosion'));
  return { win, doc, ed, cb, state, seen, change, explosions };
}

test('powermode/jsdom：按键即爆（frequency 1），几何与样式 = 原版公式', () => {
  const h = harness();
  h.change('a');
  const els = h.explosions();
  assert.strictEqual(els.length, 1, '一次按键必须爆一朵（默认 frequency 1）');
  const el = els[0];
  assert.ok(el.parentNode.classList.contains('qqq-pm-layer'), '爆炸元素必须挂在层里');
  assert.ok(el.parentNode.parentNode === h.doc.querySelector('.overflow-guard'), '层必须在 .overflow-guard 内');
  assert.ok(/qqq-pm-gif-\d+/.test(el.className), '必须随机挂一张 GIF 类');
  const css = el.getAttribute('style') || '';
  assert.ok(/width:\s*10ch/.test(css), '宽 = 10ch: ' + css);
  assert.ok(/height:\s*10rem/.test(css), '高 = 10rem: ' + css);
  assert.ok(/margin-left:\s*-4ch/.test(css), '左移 floor((10-1)/2) = 4ch: ' + css);
  assert.ok(/margin-top:\s*-2\.5rem/.test(css), '上抬 10×0.25 = 2.5rem: ' + css);
  assert.strictEqual(el.style.left, '100px', '横向锚点 = 光标列左边');
  assert.strictEqual(el.style.top, '23px', '纵向锚点 = 行顶 + 半行距（(19-13)/2 = 3）');
  assert.ok(h.doc.getElementById('qqq-pm-gif-css'), 'GIF 样式表（整页一份）必须注入');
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

test('powermode/jsdom：超过最大同时数丢最老；到时长自动消失', async () => {
  const h = harness({ powerModeMax: 2 });
  h.change('a'); h.change('b'); h.change('c');
  assert.strictEqual(h.explosions().length, 2, '最多 2 朵（丢最老）');
  await tick(120);
  assert.strictEqual(h.explosions().length, 0, 'duration 60ms 后必须全部移除');
});

test('powermode/jsdom：frequency 2 → 第 1、3 次爆；闲置 1 秒复位计数', async () => {
  const h = harness({ powerModeFrequency: 2 });
  h.change('a');
  assert.strictEqual(h.explosions().length, 1, '第 1 次必爆（计数从 -1 起，0 % 2 = 0）');
  h.change('b');
  assert.strictEqual(h.explosions().length, 1, '第 2 次不爆');
  h.change('c');
  assert.strictEqual(h.explosions().length, 2, '第 3 次再爆');
  await tick(1100);
  assert.strictEqual(h.explosions().length, 0, '旧爆炸到时长已消失');
  h.change('d');
  assert.strictEqual(h.explosions().length, 1, '闲置 1 秒后计数复位（下一次重新算第 1 次，必须爆）');
});

test('powermode/jsdom：闸门（关闭 / 无焦点 / 程序化刷新 / isFlush）一律不爆', () => {
  const off = harness({ powerMode: false });
  off.change('a');
  assert.strictEqual(off.explosions().length, 0, 'powerMode=false 不得爆炸');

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
