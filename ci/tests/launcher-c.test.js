// ci/tests/launcher-c.test.js — 启动器换装判定 C 回归台（真编译 + 真跑，不是静态断言）
//
// 对象: launcher/*.c（源列表 = launcher/sources.txt）+ launcher/test/test_launcher.c
// 语义锚: 换装四条不变量（暂存原子成型 / 延迟换名冻结 / 换装前内容自证 / 启动自证+就地修复）
//   与防降级守卫、同版本修复放行——这些判定只在开机跑一次，必须有台子。
//
// 诚实边界: launcher/ 属私有部件（公开仓无此目录）→ 跳过并显式报 skip；
//   非 Windows（Win32 API）或无 C 编译器 → 同样跳过。台子红了 = 行为变了，先查改动。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { ROOT, findCompiler } = require('./_c-gcc');
const DIR = path.join(ROOT, 'launcher');
const LIST = path.join(DIR, 'sources.txt');
const BENCH = path.join(DIR, 'test', 'test_launcher.c');
const OUT = path.join(__dirname, '.build');

// ── 源列表（唯一真理源；新增 .c 只改 sources.txt）──
function launcherSources() {
  return fs.readFileSync(LIST, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .map((f) => path.join(DIR, f));
}

const haveSrc = fs.existsSync(LIST) && fs.existsSync(BENCH);
const compiler = haveSrc ? findCompiler() : null;
let skip = false;
if (!haveSrc) skip = 'launcher sources not in this checkout (private component)';
else if (process.platform !== 'win32') skip = 'launcher is Win32-only';
else if (!compiler) skip = 'no C compiler found on this machine';

test('launcher: 换装判定 C 回归台（防降级 / 自证 / 同号修复 / 错配 / 空操作）', { skip }, () => {
  fs.mkdirSync(OUT, { recursive: true });
  const exe = path.join(OUT, 'launcher-bench.exe');
  const srcs = launcherSources();
  assert.ok(srcs.length >= 5, 'launcher sources list looks empty: ' + srcs.length);

  const args = ['-O1', '-I', DIR, '-o', exe, ...srcs, BENCH,
    '-lcomctl32', '-lwinhttp', '-lrstrtmgr', '-lgdi32', '-luser32'];
  const cc = spawnSync(compiler, args, { encoding: 'utf8', timeout: 240000 });
  if (cc.status !== 0) {
    assert.fail('launcher bench compile failed:\n' + String(cc.stderr || cc.stdout || ''));
  }

  const r = spawnSync(exe, [], { encoding: 'utf8', timeout: 120000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const m = /===\s*(\d+)\s*passed,\s*(\d+)\s*failed\s*===/.exec(out);
  assert.ok(m, 'bench summary line missing:\n' + out);
  assert.equal(Number(m[2]), 0, 'bench reported failures:\n' + out);
  assert.ok(Number(m[1]) >= 20, 'bench assertion count dropped below floor (' + m[1] + '):\n' + out);
  assert.equal(r.status, 0, 'bench exit code != 0:\n' + out);
});
