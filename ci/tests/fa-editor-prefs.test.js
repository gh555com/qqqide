// ci/tests/fa-editor-prefs.test.js — 编辑器域文件关联族 + 偏好存储位置（源级契约测试）
// 对象: shell/fa-editor.ts（族定义唯一真理源 / 偏好目录）· shell/ipc-fileassoc.ts（媒体族）· locales/zh.json
// 语义锚:
//   ① 族 = 67 类文本/代码，五组；网页族（.html/.htm 及其族亲）永不入族（归属=浏览器，夺来 = 用户上不了网）；
//      解释器族（.py/.pyw/.js/.mjs/.cjs）永不入族（静态归系统解释器域；两域零交集——旧 skip 探测链已删）
//   ② 与媒体族零交集（两域同写 PlayerCapabilities\FileAssociations，交集会让一域归还另一域）
//   ③ 偏好/状态存 OS 级共享目录（getOsBaseDir()/qqqide）——放实例 Data 会分裂成两份真值
//      （dev 实例读不到绿色包的「不参与」勾选 → 把用户关掉的类型重新注册回候选面）
// 结构契约破坏（数组消失/分组改名/路径回潮）→ 测试红，不许静默。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FA_EDITOR = path.join(ROOT, 'shell', 'fa-editor.ts');
const FA_MEDIA = path.join(ROOT, 'shell', 'ipc-fileassoc.ts');
const SYSPY = path.join(ROOT, 'shell', 'ipc-syspy.ts');
const SETTINGS = path.join(ROOT, 'server-app', 'core', 'settings.js');
const PACK = path.join(ROOT, 'shell-build', 'pack.js');
const ZH = path.join(ROOT, 'server-app', 'locales', 'zh.json');

function readSrc(p) {
  if (!fs.existsSync(p)) throw new Error(p + ' missing — structure contract broken');
  return fs.readFileSync(p, 'utf8');
}

function groupsOf(src) {
  const m = /export const EDITOR_ASSOC_GROUPS[^=]*=\s*\[([\s\S]*?)\n\];/.exec(src);
  if (!m) throw new Error('EDITOR_ASSOC_GROUPS not found in shell/fa-editor.ts');
  const out = [];
  const re = /\{\s*id:\s*'([^']+)',\s*exts:\s*\[([^\]]*)\]/g;
  let g;
  while ((g = re.exec(m[1]))) {
    const exts = (g[2].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1));
    out.push({ id: g[1], exts });
  }
  return out;
}

function mediaOf(src) {
  const m = /export const MEDIA_ASSOC_EXTS: string\[\] = \[([\s\S]*?)\n\];/.exec(src);
  if (!m) throw new Error('MEDIA_ASSOC_EXTS not found in shell/ipc-fileassoc.ts');
  return (m[1].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1).toLowerCase());
}

test('fa-editor 族: 五组 67 类 · 无重复 · 全小写点号', () => {
  const groups = groupsOf(readSrc(FA_EDITOR));
  assert.deepEqual(groups.map((g) => g.id), ['text', 'config', 'web', 'lang', 'misc'], '分组 id/顺序是 UI 契约（1 by 1 面板按此渲染）');
  const all = [];
  for (const g of groups) {
    assert.ok(g.exts.length > 0, 'group ' + g.id + ' 空族');
    for (const e of g.exts) {
      assert.match(e, /^\.[a-z0-9]+$/, '扩展名必须小写点号开头: ' + e + '（组 ' + g.id + '）');
      all.push(e);
    }
  }
  assert.equal(all.length, 67, '族总数变了 → 同步 pack.js textExts / settings.js _FA_TOTAL / arch 文档');
  const dup = all.filter((e, i) => all.indexOf(e) !== i);
  assert.deepEqual(dup, [], '重复扩展名（会重复计数/重复注册）: ' + dup.join(','));
});

test('fa-editor 族: 网页族永不入族（夺来 = 用户上不了网）', () => {
  const all = groupsOf(readSrc(FA_EDITOR)).reduce((a, g) => a.concat(g.exts), []);
  for (const web of ['.html', '.htm', '.xhtml', '.shtml', '.mht', '.mhtml']) {
    assert.equal(all.indexOf(web), -1, web + ' 不该在编辑器族（浏览器归属）');
  }
});

test('fa-editor 族: 解释器族 5 类永不入族（两域零交集 = 静态不变量，不再靠 skip 探测）', () => {
  const all = groupsOf(readSrc(FA_EDITOR)).reduce((a, g) => a.concat(g.exts), []);
  for (const e of ['.py', '.pyw', '.js', '.mjs', '.cjs']) {
    assert.equal(all.indexOf(e), -1, e + ' 不该在编辑器族（归系统解释器域）');
  }
  // 唯一源 = shell/ipc-syspy 的 SYSPY_* 常量；fa-editor 加载期断言交集为空
  const sp = readSrc(SYSPY);
  assert.match(sp, /export const SYSPY_PY_EXTS: string\[\] = \['\.py', '\.pyw'\];/, 'SYSPY_PY_EXTS 常量丢失');
  assert.match(sp, /export const SYSPY_NODE_EXTS: string\[\] = \['\.js', '\.mjs', '\.cjs'\];/, 'SYSPY_NODE_EXTS 常量丢失');
  const ed = readSrc(FA_EDITOR);
  assert.match(ed, /from '\.\/ipc-syspy'/, 'fa-editor 必须从 ipc-syspy 取解释器族常量');
  assert.match(ed, /INVARIANT BROKEN/, '加载期不变量断言丢失（交集非空必须大声报错）');
});

test('fa-editor 族与 mac 打包 textExts 逐项一致（禁一方改了另一方忘改）', () => {
  const all = groupsOf(readSrc(FA_EDITOR)).reduce((a, g) => a.concat(g.exts), []).map((e) => e.slice(1));
  const m = /const textExts = \[([^\]]*)\];/.exec(readSrc(PACK));
  assert.ok(m, 'pack.js textExts not found');
  const packed = (m[1].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1));
  assert.deepEqual(packed, all, 'pack.js textExts 与 EDITOR_ASSOC_EXTS 漂移 → mac Info.plist 会多/少声明扩展');
});

test('旧 skip 链与跨域互斥已拆（零探测 · 零跨域 disable）', () => {
  const set = readSrc(SETTINGS);
  assert.equal(set.indexOf('_FA_INTERP_FAMILIES'), -1, 'settings.js 仍残留 _FA_INTERP_FAMILIES（skip 链应已删除）');
  assert.equal(set.indexOf('_faTryCheck'), -1, 'settings.js 仍残留 _faTryCheck（skip 链应已删除）');
  assert.equal(readSrc(FA_EDITOR).indexOf('opts.skip'), -1, 'fa-editor 仍残留 opts.skip');
  assert.equal(readSrc(FA_EDITOR).indexOf('skipped'), -1, 'fa-editor 仍残留 skipped 字段');
  assert.equal(/_interpState\.(python|node)\.busy/.test(set), false, 'settings.js 仍用解释器 busy 做跨域互斥（两域槽位零交集，互斥是死耦合）');
  assert.equal(set.indexOf('_faBusy ||') >= 0, false, 'settings.js 仍把 _faBusy 当跨域互斥用');
});

test('fa-editor 族 与 媒体族 零交集（两域共写同一 Capabilities 表）', () => {
  const editor = groupsOf(readSrc(FA_EDITOR)).reduce((a, g) => a.concat(g.exts), []);
  const media = mediaOf(readSrc(FA_MEDIA));
  assert.ok(media.length > 0, '媒体族解析为空——结构契约破坏');
  const both = editor.filter((e) => media.indexOf(e) >= 0);
  assert.deepEqual(both, [], '同一扩展名同属两域（一域归还会拆掉另一域候选面）: ' + both.join(','));
});

test('fa-editor 偏好: 存 OS 级共享目录（禁回潮到实例 Data）', () => {
  const src = readSrc(FA_EDITOR);
  assert.match(src, /function _faStoreDir\(\): string \{[\s\S]*?getOsBaseDir\(\)/, '_faStoreDir 必须基于 getOsBaseDir()（跨实例唯一）');
  assert.match(src, /function _prefsFile\(\): string \{ return path\.join\(_faStoreDir\(\)/, 'prefs 必须落 _faStoreDir()');
  assert.match(src, /const stateFile = path\.join\(_faStoreDir\(\), 'fa-editor-state\.json'\)/, 'state 必须落 _faStoreDir()');
  assert.match(src, /_faMigrateOnce\(\)/, '旧位置一次性迁移必须保留（丢偏好 = 用户关掉的类型被重新注册）');
});

test('fa-editor 自愈: 开发态不自动写系统关联（防把 .txt 指向 electron.exe）', () => {
  const src = readSrc(FA_EDITOR);
  const m = /export function startEditorAssocHeal\(\): void \{([\s\S]*?)\n\}/.exec(src);
  assert.ok(m, 'startEditorAssocHeal not found');
  assert.match(m[1], /if \(!app\.isPackaged\) \{ return; \}/, 'startEditorAssocHeal 必须拦开发态（否则每次开发启动都会重写用户系统关联）');
});

test('fa-editor 1 by 1 分组名: zh.json 覆盖全部五组', () => {
  const j = JSON.parse(fs.readFileSync(ZH, 'utf8'));
  const g = j.settings && j.settings.faEditor && j.settings.faEditor.group;
  assert.ok(g && typeof g === 'object', 'settings.faEditor.group 缺失');
  for (const id of ['text', 'config', 'web', 'lang', 'misc']) {
    assert.ok(typeof g[id] === 'string' && g[id].length > 0, 'zh.json 缺组名: ' + id);
  }
});
