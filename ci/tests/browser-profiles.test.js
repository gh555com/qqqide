// ============================================================================
// browser-profiles.test.js — 受控浏览器档案「禁落交换域」的执行层钉子
//
// 钉住的两条不变量（违反任何一条 = 用户重启多少次都升不了级 / 或登录态静默丢失）：
//   ① 档案根恒在交换域之外（绿色包 {包根}/profiles，dev/mac/linux {Data 父}/profiles）——
//      内核把 Cache / Local Storage / Crashpad 压在 --user-data-dir 里，窗口一开就长期持柄，
//      落 Data 则升级换装第一步 Data→Data.backup rename 恒 err=5。
//   ② 旧布局（{Data}/browser-host、{Data}/browser-profiles/*）一次性搬进档案根：搬迁失败要
//      响亮失败（绝不静默新建空档案 —— 那是登录态丢失最坏的错法）。
// ============================================================================
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { OUT, ROOT } = require('./build-bundles.js');

const portable = require(path.join(OUT, 'portable-paths.cjs'));

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qdp-' + tag + '-'));
}

// ── ① 壳层：档案根推导（纯函数，两套布局各自整组展开）─────────────────────
test('portable-paths: 档案根恒在交换域之外（绿色包升一级 / dev·mac·linux 挂在数据根下）', () => {
  const greenHost = path.join('E:', 'w', 'qqqide-win-x64', 'gh555.com');
  assert.strictEqual(
    portable.resolveProfilesRoot(greenHost, true),
    path.join('E:', 'w', 'qqqide-win-x64', 'profiles'),
    '绿色包：档案根必须是 gh555.com 的兄弟目录（整树换装只重命名 gh555.com）',
  );
  assert.ok(!portable.resolveProfilesRoot(greenHost, true).replace(/\\/g, '/').includes('/gh555.com/'),
    '档案根禁落在交换域内');

  const devHost = path.join('E:', 's', 'wol', 'py', 'qqq-shell-v2');
  assert.strictEqual(
    portable.resolveProfilesRoot(devHost, false),
    path.join(devHost, 'profiles'),
    'dev / mac / linux：档案根挂数据根下（无整树交换）',
  );

  const real = portable.getBrowserProfilesRoot();
  assert.ok(path.isAbsolute(real) && path.basename(real) === 'profiles', '真实档案根必须以 profiles 结尾：' + real);
  assert.notStrictEqual(path.resolve(real), path.resolve(portable.getDataDir()),
    '档案根禁等于 Data 本身');
});

test('portable-paths: 交换域安全临时根与档案根同源（同一套绿色包判定）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'shell', 'portable-paths.ts'), 'utf8');
  assert.ok(/export function isSwappedPack\(/.test(src), '必须只有一份绿色包判定');
  assert.strictEqual((src.match(/fs\.existsSync\(path\.join\(path\.dirname\(getHostDir\(\)\), 'qqqide\.exe'\)\)/g) || []).length, 1,
    'qqqide.exe 探针只允许出现在 isSwappedPack 里（第二份 = 迟早走岔）');
  assert.ok(/path\.join\(getSwapSafeRoot\(\), 'tmp'\)/.test(src), '临时根必须与档案根同源（getSwapSafeRoot）');
});

// ── ② 工具链：档案根 + 一次性迁移（真跑 python，不是读源码猜测）──────────
function pythonExe() {
  const cands = [];
  if (process.env.QQQIDE_PYTHON_DIR) {
    cands.push(path.join(process.env.QQQIDE_PYTHON_DIR, process.platform === 'win32' ? 'python.exe' : 'bin/python3'));
  }
  cands.push('python', 'python3');
  for (const c of cands) {
    const r = spawnSync(c, ['-c', 'print(1)'], { encoding: 'utf8', timeout: 20000 });
    if (!r.error && r.status === 0 && String(r.stdout).trim() === '1') { return c; }
  }
  return null;
}

function runKit(py, code, args) {
  const kit = path.join(ROOT, 'server-app', 'ai-panel', 'webtools', 'kit');
  const pre = 'import sys; sys.path.insert(0, r"' + kit + '"); import qdbrowser; ';
  return spawnSync(py, ['-c', pre + code].concat(args || []), { encoding: 'utf8', timeout: 60000 });
}

test('qdbrowser: 绿色包档案根 = {包根}/profiles，且旧布局整体搬出 Data', (t) => {
  const py = pythonExe();
  if (!py) { t.skip('本机无 python —— 跳过工具链功能闸'); return; }

  const base = tmpDir('green');
  const pack = path.join(base, 'pack');
  const host = path.join(pack, 'gh555.com');
  const dr = path.join(host, 'Data');
  fs.mkdirSync(pack, { recursive: true });
  fs.writeFileSync(path.join(pack, 'qqqide.exe'), '');            // 绿色包标记
  fs.mkdirSync(path.join(dr, 'browser-host'), { recursive: true });
  fs.writeFileSync(path.join(dr, 'browser-host', 'host.json'), '{}');
  fs.mkdirSync(path.join(dr, 'browser-profiles', 'demo', 'builtin'), { recursive: true });
  fs.writeFileSync(path.join(dr, 'browser-profiles', 'demo', 'builtin', 'cookie.bin'), 'x');

  const r = runKit(py,
    'dr = sys.argv[1];'
    + 'print(qdbrowser.profiles_root(dr));'
    + 'print(qdbrowser.profile_dir("default", "builtin", dr));'
    + 'print(qdbrowser.profile_dir("demo", "builtin", dr))', [dr]);
  assert.strictEqual(r.status, 0, 'python 失败: ' + (r.stderr || ''));
  const [root, defDir, demoDir] = String(r.stdout).trim().split(/\r?\n/);

  assert.strictEqual(path.resolve(root), path.resolve(path.join(pack, 'profiles')),
    '绿色包档案根必须是 {包根}/profiles');
  assert.ok(!path.resolve(root).toLowerCase().startsWith(path.resolve(host).toLowerCase() + path.sep),
    '档案根禁落在交换域（gh555.com）内');
  assert.strictEqual(path.resolve(defDir), path.resolve(path.join(pack, 'profiles', 'browser-host')));
  assert.strictEqual(path.resolve(demoDir), path.resolve(path.join(pack, 'profiles', 'demo', 'builtin')));

  assert.ok(fs.existsSync(path.join(pack, 'profiles', 'browser-host', 'host.json')), '默认槽档案必须整体搬走');
  assert.ok(fs.existsSync(path.join(pack, 'profiles', 'demo', 'builtin', 'cookie.bin')), '具名槽档案必须整体搬走');
  assert.ok(!fs.existsSync(path.join(dr, 'browser-host')), 'Data 内旧档案目录必须消失（否则仍是交换域句柄）');
  assert.ok(!fs.existsSync(path.join(dr, 'browser-profiles')), 'Data 内旧档案根必须消失');

  fs.rmSync(base, { recursive: true, force: true });
});

test('qdbrowser: 两侧副本冲突 → 整体归档（不合并、不覆盖、不丢数据）', (t) => {
  const py = pythonExe();
  if (!py) { t.skip('本机无 python —— 跳过工具链功能闸'); return; }

  const base = tmpDir('conflict');
  const pack = path.join(base, 'pack2');
  const dr = path.join(pack, 'gh555.com', 'Data');
  fs.mkdirSync(pack, { recursive: true });
  fs.writeFileSync(path.join(pack, 'qqqide.exe'), '');
  fs.mkdirSync(path.join(pack, 'profiles', 'demo', 'builtin'), { recursive: true });
  fs.writeFileSync(path.join(pack, 'profiles', 'demo', 'builtin', 'new.bin'), 'new');
  fs.mkdirSync(path.join(dr, 'browser-profiles', 'demo', 'builtin'), { recursive: true });
  fs.writeFileSync(path.join(dr, 'browser-profiles', 'demo', 'builtin', 'old.bin'), 'old');

  const r = runKit(py, 'print(qdbrowser.profiles_root(sys.argv[1]))', [dr]);
  assert.strictEqual(r.status, 0, 'python 失败: ' + (r.stderr || ''));
  assert.ok(fs.existsSync(path.join(pack, 'profiles', 'demo', 'builtin', 'new.bin')), '目标侧档案禁被覆盖');
  assert.ok(fs.existsSync(path.join(pack, 'profiles', 'demo.legacy', 'builtin', 'old.bin')),
    '旧侧必须整体归档到档案根内（数据一个字节都不许丢）');
  assert.ok(!fs.existsSync(path.join(dr, 'browser-profiles')), 'Data 内旧档案根必须清空');

  fs.rmSync(base, { recursive: true, force: true });
});

test('qdbrowser: 开发树（无 qqqide.exe）档案根挂 <根>/profiles，同样搬出 Data', (t) => {
  const py = pythonExe();
  if (!py) { t.skip('本机无 python —— 跳过工具链功能闸'); return; }

  const base = tmpDir('dev');
  const root = path.join(base, 'qqq-shell-v2');
  const dr = path.join(root, 'Data');
  fs.mkdirSync(path.join(dr, 'browser-host'), { recursive: true });
  fs.writeFileSync(path.join(dr, 'browser-host', 'host.json'), '{}');

  const r = runKit(py, 'print(qdbrowser.profiles_root(sys.argv[1]))', [dr]);
  assert.strictEqual(r.status, 0, 'python 失败: ' + (r.stderr || ''));
  assert.strictEqual(path.resolve(String(r.stdout).trim()), path.resolve(path.join(root, 'profiles')));
  assert.ok(fs.existsSync(path.join(root, 'profiles', 'browser-host', 'host.json')));
  assert.ok(!fs.existsSync(path.join(dr, 'browser-host')));

  fs.rmSync(base, { recursive: true, force: true });
});

// ── ③ 静态闸：禁再出现「第二份档案路径推导」───────────────────────────────
test('源码闸：受控浏览器档案禁落 Data（唯一入口 profiles_root / getBrowserProfilesRoot）', () => {
  const main = fs.readFileSync(path.join(ROOT, 'shell', 'main.ts'), 'utf8');
  assert.ok(/getBrowserProfilesRoot/.test(main), '壳层必须用唯一入口 getBrowserProfilesRoot()');
  assert.ok(!/sessionDir:\s*_browserProfile/.test(main), '壳层禁再把档案当 Data 下的会话目录');

  const kit = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'webtools', 'kit', 'qdbrowser.py'), 'utf8');
  assert.ok(/def profiles_root\(/.test(kit), '工具链必须只有一份 profiles_root()');
  const pd = kit.slice(kit.indexOf('def profile_dir('), kit.indexOf('def _slot_meta_path('));
  assert.ok(pd.indexOf('profiles_root(') !== -1, 'profile_dir 必须走 profiles_root()');
  assert.ok(!/os\.path\.join\(dr,/.test(pd), 'profile_dir 禁自行拼 Data 路径');
  const lock = kit.slice(kit.indexOf('class _LaunchLock'), kit.indexOf('def _dispatch_navigate'));
  assert.ok(lock.indexOf('profiles_root(') !== -1, '启动锁也必须落在档案根（交换域外）');
  assert.deepStrictEqual((kit.match(/def _migrate_legacy_profiles\(/g) || []).length, 1,
    '旧布局迁移只允许一份实现');
});
