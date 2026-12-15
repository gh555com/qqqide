// ci/tests/roam-terminal.test.js — Roam 终端入口（m / p）与空白区菜单方向标注的接线守卫。
//
// 守的是什么：
//   ① 终端只有一台机器：键盘 m/p 与空白区右键都走 _roamOpenTerminal —— 壳层返回诚实体
//      { ok, terminal?, error? }，起不来必须上屏；任何地方直调 bridge.shell.openTerminal = 第二套实现。
//   ② 平台语义：m 全平台（Windows 管理员 CMD / mac+Linux 系统终端·普通权限），p 仅 Windows。
//      旧实现 mac 走 `sudo -s`（给我们看不见的 root 壳）、Linux 分支 spawn 前就置成功（xterm 兜底
//      永远走不到）且没有 'error' 监听（主进程未捕获异常）。
//   ③ 菜单方向只表达一次：文案恒不带方向字符，方向只由 qqq-icons 的 arrow-left / arrow-right 表达，
//      且空白区「喂给 AI」与文件项「AI」两处菜单共用这一对（禁文字箭头 = 第二套形态；禁尖括号当方向标）。
//      旧写法有二：feedAiR 文案自带箭头再叠图标（同一行两个方向标，右撩机多一道横杠）/ 尖括号当方向标。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FE = path.join(ROOT, 'server-app', 'goods', 'file-explorer');
const CORE = fs.readFileSync(path.join(FE, 'q2-roam.js'), 'utf8');
const UI = fs.readFileSync(path.join(FE, 'q2-roam-ui.js'), 'utf8');
const SHELL = fs.readFileSync(path.join(ROOT, 'shell', 'ipc-misc.ts'), 'utf8');
const LOCALES = path.join(ROOT, 'server-app', 'locales');
const LANGS = ['zh', 'zh-tw', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'ru', 'ar', 'hi', 'vi', 'pt-BR'];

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

const TERM_FN = grab(CORE, '_roamOpenTerminal');

test('① 终端唯一入口：openTerminal 只被 _roamOpenTerminal 调一次', () => {
  const hits = (CORE + '\n' + UI).match(/bridge\.shell\.openTerminal\s*\(/g) || [];
  assert.strictEqual(hits.length, 1,
    'bridge.shell.openTerminal 必须只有一处调用（实际 ' + hits.length + '）——键、右键菜单共用 _roamOpenTerminal，禁第二套');
  assert.ok(TERM_FN.indexOf('bridge.shell.openTerminal') >= 0, '唯一调用点必须在 _roamOpenTerminal 内');
});

test('② 终端失败必须上屏：壳层诚实体 + 渲染层 qoast', () => {
  assert.ok(/r\.ok === false/.test(TERM_FN), '_roamOpenTerminal 必须检查 r.ok === false');
  assert.ok(TERM_FN.indexOf('_roamQoast') >= 0 || CORE.indexOf('function _roamTermFail') >= 0,
    '失败必须走 qoast（禁静默失败）');
  assert.ok(/error: 'no-terminal'/.test(SHELL), "壳层起不来时必须返回 { ok: false, error: 'no-terminal' }");
  assert.ok(/err\.openFail/.test(CORE) && /err\.noTerminal/.test(CORE),
    '失败文案必须走 goods.roam.err.openFail / err.noTerminal');
});

test('③ m 全平台可用、p 仍只属于 Windows', () => {
  const at = UI.indexOf("if (k === 'm') {");
  assert.ok(at > 0, "找不到 m 键分派（q2-roam-ui.js）");
  const ptAt = UI.indexOf("if (k === 'p') {", at);
  assert.ok(ptAt > at, "找不到 p 键分派（q2-roam-ui.js）");
  const mBlock = UI.slice(at, ptAt);
  assert.ok(mBlock.indexOf('_RUI_POSIX) return') < 0, 'm 键不得再被平台门拦（mac/Linux 要能开系统终端）');
  assert.ok(mBlock.indexOf('_roamOpenTerminal') >= 0, 'm 键必须走 _roamOpenTerminal');

  const pBlock = UI.slice(ptAt, ptAt + 320);
  assert.ok(pBlock.indexOf('_RUI_POSIX) return') >= 0, 'p（PowerShell）在非 Windows 必须是空键');
});

test('④ 平台语义：mac 不提权、Linux 逐个探测且必须收 error', () => {
  assert.ok(SHELL.indexOf('sudo -s') < 0, 'mac 分支禁回潮 sudo -s（终端不该是我们看不见的 root 壳）');
  assert.ok(/_spawnProbe/.test(SHELL), '终端启动必须走 _spawnProbe（异步 error 才算失败）');
  const fn = SHELL.slice(SHELL.indexOf('function _spawnProbe'), SHELL.indexOf("ipcMain.handle('qqqide:shell:openTerminal'"));
  assert.ok(fn.indexOf("child.once('error'") >= 0, "必须有 'error' 监听（ENOENT 是异步事件，try/catch 抓不到）");
  assert.ok(fn.indexOf("child.once('spawn'") >= 0, "只有 'spawn' 才算真起来（禁提前置成功 → xterm 兜底走不到)");
  const posixFN = SHELL.slice(SHELL.indexOf("// linux / 其它 POSIX"));
  assert.ok(posixFN.indexOf("await _spawnProbe(t.cmd") >= 0, 'Linux 候选终端必须逐个 await 探测');
});

test('⑤ 空白区菜单行集在点击时裁定（禁 load 期拆行）', () => {
  assert.ok(/function _syncEmptyCtxPlatform\(/.test(CORE), '缺 _syncEmptyCtxPlatform（平台行集唯一入口）');
  const at = CORE.indexOf('fl.addEventListener(\'contextmenu\'');
  assert.ok(at > 0, '找不到空白区 contextmenu 处理器');
  const block = CORE.slice(at, CORE.indexOf('_placeFixedMenu(em,', at) + 24);
  assert.ok(block.indexOf('_syncEmptyCtxPlatform()') >= 0, '必须在摆放菜单前裁定行集');
  assert.ok(block.indexOf('_placeFixedMenu') > block.indexOf('_syncEmptyCtxPlatform()'),
    '裁定必须在 _placeFixedMenu 之前（量高度要用最终行集）');
  assert.ok(/openAdminCmd.*Terminal/s.test(CORE), '非 Windows 上那一行必须显示为「Terminal」');
});

test('⑥ 方向只表达一次：feedAiL / feedAiR 已退出历史（禁回潮双横杠）', () => {
  assert.ok(CORE.indexOf('goods.roam.feedAiL') < 0 && CORE.indexOf('goods.roam.feedAiR') < 0,
    '代码禁再引用 feedAiL / feedAiR（文案带箭头 + 图标 = 同一行两个方向标）');
  assert.ok(/goods\.roam\.feedAi'/.test(CORE), '文案必须用 goods.roam.feedAi');
  // ★ 2026-12-10 用户定案：方向标 = 左右箭头（不是尖括号）；两侧都只放箭头。
  assert.ok(/qqi-arrow-left/.test(CORE) && /qqi-arrow-right/.test(CORE),
    '方向必须由箭头图标表达（arrow-left / arrow-right）');
  assert.ok(!/qqi-chevron-(left|right)/.test(CORE),
    '尖括号当方向标已废（禁回潮）——方向只用 qqi-arrow-left / qqi-arrow-right');
  // 图标名写错 = 一个空白 span，不报错、不抛异常（静默失败）——所以必须去唯一真源点名
  const ICONS = fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8');
  for (const nm of ['arrow-left', 'arrow-right']) {
    assert.ok(new RegExp("'" + nm + "':\\s*'").test(ICONS), 'qqq-icons.js 缺 ' + nm + '（方向标会渲染成空白）');
  }
  // 两处菜单共用同一对箭头：文件项菜单禁把方向再嵌回文字（同一语义只准一套形态）
  const AI_LABEL_FN = grab(CORE, '_updateAiMenuItem');
  assert.ok(AI_LABEL_FN.indexOf('qqi-arrow-left') >= 0 && AI_LABEL_FN.indexOf('qqi-arrow-right') >= 0,
    '文件项「AI」行必须与空白区共用同一对箭头图标');
  for (const lang of LANGS) {
    const f = JSON.parse(fs.readFileSync(path.join(LOCALES, lang + '.json'), 'utf8'));
    const roam = (f.goods && f.goods.roam) || {};
    assert.strictEqual(roam.feedAiL, undefined, '[' + lang + '] feedAiL 是死键（唯一匹配机已不用它）');
    assert.strictEqual(roam.feedAiR, undefined, '[' + lang + '] feedAiR 是死键（自带箭头 = 双方向标根因）');
    assert.ok(typeof roam.feedAi === 'string' && roam.feedAi.length > 0, '[' + lang + '] 缺 goods.roam.feedAi');
  }
});

test('⑦ 终端失败文案键在 13 语言里都在（禁中文回退）', () => {
  for (const lang of LANGS) {
    const f = JSON.parse(fs.readFileSync(path.join(LOCALES, lang + '.json'), 'utf8'));
    const err = (f.goods && f.goods.roam && f.goods.roam.err) || {};
    assert.ok(typeof err.noTerminal === 'string' && err.noTerminal.length > 0,
      '[' + lang + '] 缺 goods.roam.err.noTerminal');
    assert.ok(typeof err.openFail === 'string' && err.openFail.indexOf('{0}') >= 0,
      '[' + lang + '] err.openFail 必须保留 {0} 占位');
  }
});
