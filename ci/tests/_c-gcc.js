// ci/tests/_c-gcc.js — C 编译器探测的唯一入口（compare-version / launcher-c 共用）
//
// 为什么需要它：PATH 里可能同时存在 32 位 mingw32 与 64 位 mingw64——32 位的头默认
// _WIN32_WINNT 更老（QueryFullProcessImageNameW 之类的 Vista+ API 直接不声明），
// 会以「implicit declaration」把启动器源码判死。所以：先探项目自带 64 位工具链，
// 并优先选 -dumpmachine 为 x86_64 的那一个。
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');

function candidates() {
  if (process.platform !== 'win32') return ['cc', 'gcc'];
  return [
    path.join(ROOT, '..', '..', '..', 'd', 'gw', 'mingw64', 'bin', 'gcc.exe'),
    'gcc',
    'cc',
    'C:/msys64/mingw64/bin/gcc.exe',
    'C:/msys64/usr/bin/gcc.exe',
    'C:/mingw64/bin/gcc.exe',
    'C:/ProgramData/chocolatey/bin/gcc.exe',
  ];
}

function probe(bin) {
  const v = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000 });
  if (v.status !== 0 || !/gcc|clang/i.test(String(v.stdout || ''))) return null;
  const m = spawnSync(bin, ['-dumpmachine'], { encoding: 'utf8', timeout: 20000 });
  const machine = String(m.stdout || '').trim();
  return { bin, machine, x64: /x86_64|amd64|aarch64|arm64/i.test(machine) };
}

/** 返回可用的编译器路径；找不到返回 null（调用方必须显式 skip，绝不假装通过）。 */
function findCompiler() {
  const list = candidates();
  const probed = [];
  for (const c of list) {
    const r = probe(c);
    if (r) probed.push(r);
  }
  if (!probed.length) return null;
  if (process.platform === 'win32') {
    const x64 = probed.filter((r) => r.x64);
    if (x64.length) return x64[0].bin;
  }
  return probed[0].bin;
}

module.exports = { ROOT, findCompiler };
