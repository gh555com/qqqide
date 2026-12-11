// ci/tests/roam-selection.test.js — Roam「选中真相机」回归守卫（删不动文件的根因）。
// 守的是什么：
//   `reloadCurrentDir()` 旧实现号称「Reload preserving selection」，但它只把 `.selected` 类补回 DOM，
//   机器态 selectedItem / selectedItems 早被 loadFileList 清零 → 行看着是选中的，机器以为没选中
//   → 按 d / Shift+Delete 撞上 `if (!selectedItem) return;` 静默无效（用户报障「roam 删不动文件」，
//   而文件根本没被任何进程占用——资源管理器随手就能删）。列表后台重建（watcher 刷新）触发得越频繁，
//   这个假选中出现得越频繁，所以症状是「经常」。
// 这条钉子钉五件事：
//   ① 重建后的选中复原 = 外观 + 机器态同批（禁只补 .selected 类）
//   ② 动作前按 DOM 回读（qqqRoamSyncSelection）：机器态空、DOM 有选中 → 复原
//   ③ 全选只认看得见的行（筛选框隐藏的行不得被 Ctrl+A 卷进删除）
//   ④ Shift 区间选只在可见行上切片
//   ⑤ 接线守卫：快捷键分派前回读 / reloadCurrentDir 等列表真正换入再复原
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

const FN = [
  '_roamSelOfEl', '_roamVisibleItems', 'cancelSelection', 'selectAllFiles', 'selectFileItem',
  'findItemByPath', '_roamSelFromDom', 'qqqRoamSyncSelection', '_roamApplySelection',
];

function boot() {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="fileList">'
    + '<div class="file-item" data-name=".." data-type="folder" data-path="E:/d/.."></div>'
    + '<div class="file-item" data-name="a.mp4" data-type="file" data-path="E:/d/a.mp4"></div>'
    + '<div class="file-item" data-name="b.txt" data-type="file" data-path="E:/d/b.txt"></div>'
    + '<div class="file-item" data-name="c.log" data-type="file" data-path="E:/d/c.log"></div>'
    + '<div class="file-item" data-name="d.bin" data-type="file" data-path="E:/d/d.bin"></div>'
    + '</div></body></html>',
    { url: 'https://qqq.test/', runScripts: 'outside-only' }
  );
  const ctx = dom.getInternalVMContext();
  const code = 'var selectedItems = [], selectedItem = null, lastSelectedItem = null;\n'
    + FN.map((n) => grab(CORE, n)).join('\n');
  vm.runInContext(code, ctx);
  return { dom, ctx };
}

const el = (dom, name) => dom.window.document.querySelector('.file-item[data-name="' + name + '"]');
const selNames = (ctx) => Array.from(ctx.selectedItems).map((s) => s.name);

test('复原选中 = 外观 + 机器态同批（旧实现只补 .selected 类 → 假选中 → d 键静默无效）', () => {
  const { dom, ctx } = boot();
  // 模拟 loadFileList：DOM 全部换新（无 .selected），机器态被清零
  ctx.cancelSelection();
  el(dom, 'a.mp4').classList.remove('selected');
  // 复原
  ctx._roamApplySelection(['E:/d/a.mp4', 'E:/d/b.txt'], 'E:/d/b.txt');
  assert.strictEqual(el(dom, 'a.mp4').classList.contains('selected'), true, '外观必须复原');
  assert.strictEqual(el(dom, 'b.txt').classList.contains('selected'), true, '外观必须复原');
  assert.deepStrictEqual(selNames(ctx), ['a.mp4', 'b.txt'], '机器态必须同批复原（这是删不动的根因）');
  assert.strictEqual(ctx.selectedItem && ctx.selectedItem.name, 'b.txt', '选中锚点 = 最后点击项');
  assert.strictEqual(ctx.lastSelectedItem, el(dom, 'b.txt'), 'Shift 区间锚点必须是真实 DOM 行');
});

test('路径已消失的项不复活；全消失 = 干净清空（禁留幽灵选中）', () => {
  const { dom, ctx } = boot();
  ctx.cancelSelection();
  ctx._roamApplySelection(['E:/d/gone.zip'], 'E:/d/gone.zip');
  assert.deepStrictEqual(selNames(ctx), [], '磁盘上已不存在的项不得留在机器态');
  assert.strictEqual(ctx.selectedItem, null);
  assert.strictEqual(el(dom, 'a.mp4').classList.contains('selected'), false);
});

test('动作前回读：机器态空但 DOM 有选中 → qqqRoamSyncSelection 复原（防任何漏网写法）', () => {
  const { dom, ctx } = boot();
  ctx.cancelSelection();
  el(dom, 'c.log').classList.add('selected');   // 只有外观（旧实现留下的假选中现场）
  assert.strictEqual(ctx.selectedItem, null, '前置：机器态确实是空的');
  const picked = ctx.qqqRoamSyncSelection();
  assert.strictEqual(picked && picked.name, 'c.log', '回读必须把用户看得见的选中交回来');
  assert.deepStrictEqual(selNames(ctx), ['c.log']);
  // 机器态已就绪时不得反复重建（性能与语义都要求幂等）
  const before = ctx.selectedItems;
  ctx.qqqRoamSyncSelection();
  assert.strictEqual(ctx.selectedItems, before, '机器态非空时走常路，零改动');
});

test('全选只认看得见的行（筛选框隐藏的行不得被 Ctrl+A 卷进删除）', () => {
  const { dom, ctx } = boot();
  el(dom, 'b.txt').style.display = 'none';   // 被筛选框隐藏
  ctx.selectAllFiles();
  assert.deepStrictEqual(selNames(ctx), ['a.mp4', 'c.log', 'd.bin'], '隐藏行不得被选中；「..」永不参与');
  assert.strictEqual(el(dom, 'b.txt').classList.contains('selected'), false);
});

test('Shift 区间选只在可见行上切片（隐藏行不得混进批量删除）', () => {
  const { dom, ctx } = boot();
  el(dom, 'b.txt').style.display = 'none';
  ctx.selectFileItem(el(dom, 'a.mp4'), false);
  ctx.selectFileItem(el(dom, 'd.bin'), true);   // 视觉上 a.mp4 → d.bin 连续三段
  assert.deepStrictEqual(selNames(ctx), ['a.mp4', 'c.log', 'd.bin'], '区间只含可见行');
});

test('接线守卫：快捷键分派前回读 + reloadCurrentDir 等列表真换入再复原', () => {
  assert.ok(/qqqRoamSyncSelection\(\);/.test(UI), '快捷键处理器必须调用 qqqRoamSyncSelection（唯一入口）');
  assert.ok(/var k = \(e\.key \|\| ''\)\.toLowerCase\(\);[\s\S]{0,400}qqqRoamSyncSelection\(\);/.test(UI),
    '回读必须发生在分派之前（否则 d / Shift+Delete 仍会撞上空选中）');
  assert.ok(/Promise\.resolve\(loadFileList\(currentPath\)\)\.then\(/.test(CORE),
    'reloadCurrentDir 必须等 loadFileList 真正换入再复原（固定 setTimeout 50ms 在慢盘/大目录会落空）');
  assert.ok(/_roamApplySelection\(selPaths, lastPath\)/.test(CORE), '复原必须走 _roamApplySelection 唯一入口');
  assert.ok(!/setTimeout\(function\(\) \{\s*var restored = false/.test(CORE),
    '禁回潮：只补 .selected 类的旧复原写法（外观与机器态分家 = 假选中）');
});
