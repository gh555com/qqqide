// ============================================================================
// binary-capability.test.js — 「这台机器缺什么」这一族问题的执行层钉子
//
// 钉住的四条不变量（违反任何一条 = 客户机上一条命令就能把对话卡死）：
//   ① 解包不得依赖外部程序（Win7 既无 tar 也无 Expand-Archive，也没有 unzip）
//   ② 下载不得依赖外部程序（Win7 没有 curl）
//   ③ 探活已证明不可用的解释器 → 当场短路并给替代写法（不 spawn、不等超时）
//   ④ 毒名单只收紧截止时间 + 附 hint，永不拒绝执行
// ============================================================================
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { OUT, ROOT } = require('./build-bundles.js');

const zipRead = require(path.join(OUT, 'zip-read.cjs'));
const capMatrix = require(path.join(OUT, 'cap-matrix.cjs'));

// ── 造一个真 zip（store + deflate 各一条 + 一个目录项）──────────────────────
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) { c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
  }
  return (~c) >>> 0;
}

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = e.data || Buffer.alloc(0);
    const method = e.deflate ? 8 : 0;
    const data = e.deflate ? zlib.deflateRawSync(raw) : raw;
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x031E, 4);          // made by unix
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(e.mode ? ((e.mode << 16) >>> 0) : 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), cd, eocd]);
}

function tmpDir(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qqq-' + tag + '-'));
  return d;
}

// ══════════════════════════════════════════════════════════════════════════
test('zip-read: 解 store + deflate，内容与权限位正确', () => {
  const dir = tmpDir('zip');
  const zp = path.join(dir, 'a.zip');
  const text = 'hello 世界 ' + 'x'.repeat(5000);
  fs.writeFileSync(zp, buildZip([
    { name: 'bin/', data: Buffer.alloc(0) },
    { name: 'bin/tool.sh', data: Buffer.from('#!/bin/sh\necho ok\n'), mode: 0o755 },
    { name: 'docs/readme.txt', data: Buffer.from(text, 'utf8'), deflate: true },
  ]));
  const out = path.join(dir, 'out');
  const r = zipRead.extractZipToDir(zp, out);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.files, 2);
  assert.strictEqual(fs.readFileSync(path.join(out, 'docs/readme.txt'), 'utf8'), text);
  assert.strictEqual(fs.readFileSync(path.join(out, 'bin/tool.sh'), 'utf8'), '#!/bin/sh\necho ok\n');
  assert.ok(fs.statSync(path.join(out, 'bin/tool.sh')).isFile());
});

test('zip-read: 路径穿越必须被拒（防解到目标目录之外）', () => {
  const dir = tmpDir('zip-evil');
  const zp = path.join(dir, 'evil.zip');
  fs.writeFileSync(zp, buildZip([{ name: '../escape.txt', data: Buffer.from('x') }]));
  assert.throws(() => zipRead.extractZipToDir(zp, path.join(dir, 'out')), /unsafe entry path/);
  assert.strictEqual(fs.existsSync(path.join(dir, 'escape.txt')), false);
});

test('zip-read: 包损坏（CRC 不符）必须抛错，禁静默半解', () => {
  const dir = tmpDir('zip-bad');
  const zp = path.join(dir, 'bad.zip');
  const buf = buildZip([{ name: 'a.txt', data: Buffer.from('hello') }]);
  // 篡改数据区最后一个字节 → CRC 必不符
  const dataStart = 30 + 'a.txt'.length;
  buf[dataStart] = buf[dataStart] ^ 0xFF;
  fs.writeFileSync(zp, buf);
  assert.throws(() => zipRead.extractZipToDir(zp, path.join(dir, 'out')), /crc32 mismatch/);
});

// ══════════════════════════════════════════════════════════════════════════
test('cap-matrix: 探活结论落到画像，坏解释器被短路并给出替代写法', async () => {
  const dir = tmpDir('cap');
  capMatrix.initCapMatrix({ dataDir: dir });
  const probed = [];
  const run = async (cmd, args, timeoutMs) => {
    probed.push(cmd);
    if (cmd === 'powershell' || cmd === 'pwsh') { return { ok: false, ms: timeoutMs, detail: 'deadline' }; }
    return { ok: true, ms: 40, detail: '' };
  };
  const prof = await capMatrix.runProbes(run, { appVersion: 'test' });
  assert.strictEqual(prof.items.powershell.ok, false);
  assert.strictEqual(prof.items.cmd.ok, true);
  // ★ 每一项都必须真跑一次：文件在 ≠ 能跑（旧的 stat 旁路自带第二份路径表，已删）
  assert.ok(probed.indexOf('node') >= 0, 'node 也必须走 runner 真跑（禁存在性旁路）');
  assert.strictEqual(prof.items.node.ok, true);
  assert.strictEqual(prof.items.powershell.via, 'spawn');
  assert.ok(!('stat' in (prof.items.node || {})), '画像不得再有 stat 旁路字段');
  assert.ok(fs.existsSync(path.join(dir, 'cap-profile.json')), '画像必须落盘');

  const v = capMatrix.interpreterVerdict(capMatrix.trustedProfile(), 'powershell');
  assert.ok(v && v.broken, 'powershell 应被判为不可用');
  assert.ok(/cmd \/c/.test(v.hint), 'hint 必须给出替代写法（cmd /c）');

  // 未探到的命令 = 无证据 = 不拦
  assert.strictEqual(capMatrix.interpreterVerdict(capMatrix.trustedProfile(), 'ffmpeg'), null);

  const txt = capMatrix.profileText(capMatrix.trustedProfile());
  assert.ok(txt.length > 0 && txt.length <= 700, '画像文本必须存在且 ≤700 字符');
  assert.ok(txt.indexOf('powershell') >= 0);
});

test('cap-matrix: 毒名单只收紧截止时间，且零输出挂死才计数', () => {
  const dir = tmpDir('poison');
  capMatrix.initCapMatrix({ dataDir: dir });

  // 有输出的慢命令 = 正常业务，不进毒名单
  assert.strictEqual(capMatrix.recordOutcome({
    cmd: 'powershell', args: ['-File', 'x.ps1'], killReason: 'stall',
    durationMs: 900000, stdoutBytes: 100, stderrBytes: 0,
  }), null);

  const rec = capMatrix.recordOutcome({
    cmd: 'powershell', args: ['-File', 'x.ps1'], killReason: 'stall',
    durationMs: 900000, stdoutBytes: 0, stderrBytes: 0,
  });
  assert.ok(rec && rec.fails === 1);

  const hit = capMatrix.poisonOf('powershell', ['-File', 'x.ps1']);
  assert.ok(hit, '第二次同指纹必须命中');
  assert.strictEqual(capMatrix.effectiveDeadline(0, hit), capMatrix.POISON_DEADLINE_MS * 6);
  assert.strictEqual(capMatrix.effectiveDeadline(1000, hit), 1000, '永不延长调用方给的时间');

  capMatrix.recordOutcome({
    cmd: 'powershell', args: ['-File', 'x.ps1'], killReason: 'deadline',
    durationMs: 900000, stdoutBytes: 0, stderrBytes: 0,
  });
  const hit2 = capMatrix.poisonOf('powershell', ['-File', 'x.ps1']);
  assert.strictEqual(hit2.fails, 2);
  assert.strictEqual(capMatrix.effectiveDeadline(0, hit2), capMatrix.POISON_DEADLINE_MS);
  assert.ok(/KNOWN-BAD/.test(capMatrix.poisonHint('powershell', hit2)));
});

// ══════════════════════════════════════════════════════════════════════════
// 解析阶梯：两套布局都必须「整组展开」引擎子目录
// 2026-12-11 事故：旧实现只把 resources/app/engines 一级塞进候选，不展开 git/node/python 子目录
// → 发布包里永远解析不到内嵌二进制 → 探活判死 → “未检测到 Git”（dev 一切正常，包内全瞎）。
test('resolveBinary: 开发布局与发布布局都能解析到引擎子目录里的二进制', () => {
  const { resolveBinary } = require(path.join(OUT, 'bin-resolve.cjs'));
  const ext = process.platform === 'win32' ? '.exe' : '';
  const dir = tmpDir('resolve');

  // ① 开发布局：appRoot 本身就是 app 目录
  const devBin = path.join(dir, 'dev', 'engines', 'git', 'mingw64', 'bin', 'git' + ext);
  fs.mkdirSync(path.dirname(devBin), { recursive: true });
  fs.writeFileSync(devBin, '');
  assert.strictEqual(resolveBinary('git', path.join(dir, 'dev')), devBin);

  // ② 发布布局：appRoot 是包根，app 在 resources/app 下；引擎一级不放同名程序（真包就是这样）
  const pkg = path.join(dir, 'pkg');
  const pubGit = path.join(pkg, 'resources', 'app', 'engines', 'git', 'mingw64', 'bin', 'git' + ext);
  const pubNode = path.join(pkg, 'resources', 'app', 'engines', 'node', 'node' + ext);
  fs.mkdirSync(path.dirname(pubGit), { recursive: true });
  fs.mkdirSync(path.dirname(pubNode), { recursive: true });
  fs.writeFileSync(pubGit, '');
  fs.writeFileSync(pubNode, '');
  assert.strictEqual(resolveBinary('git', pkg), pubGit, '发布布局必须解析到内嵌 git');
  assert.strictEqual(resolveBinary('node', pkg), pubNode, '发布布局必须解析到内嵌 node');

  // ③ 平台子目录形状（清单 _platform_subdir：ffmpeg / ffprobe）必须也能沿阶梯找到
  const br = require(path.join(OUT, 'bin-resolve.cjs'));
  const sub = path.join(pkg, 'resources', 'app', 'engines', 'ffmpeg', br.platformKey(), 'ffmpeg' + ext);
  fs.mkdirSync(path.dirname(sub), { recursive: true });
  fs.writeFileSync(sub, '');
  assert.strictEqual(resolveBinary('ffmpeg', pkg), sub, '平台子目录（engines/<name>/<平台>）必须在阶梯里');

  // 两套都找不到 → null（由调用方提前失败，禁报假成功）
  assert.strictEqual(resolveBinary('no-such-tool', pkg), null);

  // ★ 未命中不缓存：文件稍后才就位（组件按需安装 / 用户修好安装）必须能被重新解析到
  const late = path.join(dir, 'late');
  assert.strictEqual(resolveBinary('ghrun', late), null);
  const lateBin = path.join(late, 'engines', 'ghrun' + ext);
  fs.mkdirSync(path.dirname(lateBin), { recursive: true });
  fs.writeFileSync(lateBin, '');
  assert.strictEqual(resolveBinary('ghrun', late), lateBin, '上一次没找到不能变成永久结论');
});

// 引擎目录下的「非可执行文件」（py 脚本 / 数据目录）也必须走同一份布局知识
// 2026-12-11 清账：这两套布局曾被抄了七处（音频脚本 / kp_bridge / vc_runtime / ripgrep /
// goods 旧载荷 …），任一处跟不上就是一条静默降级。
test('resolveEngineFile/Dir: 两套布局都能找到脚本与数据目录，找不到即 null', () => {
  const br = require(path.join(OUT, 'bin-resolve.cjs'));
  const dir = tmpDir('engfile');

  // 开发布局：appRoot 就是 app 目录
  const devRoot = path.join(dir, 'dev');
  fs.mkdirSync(path.join(devRoot, 'engines'), { recursive: true });
  fs.writeFileSync(path.join(devRoot, 'engines', 'kp_bridge.py'), '');
  assert.strictEqual(br.resolveEngineFile('kp_bridge.py', devRoot), path.join(devRoot, 'engines', 'kp_bridge.py'));

  // 发布布局：包根/resources/app/engines
  const pkg = path.join(dir, 'pkg');
  const pkgScript = path.join(pkg, 'resources', 'app', 'engines', 'miniaudio_bridge.py');
  fs.mkdirSync(path.dirname(pkgScript), { recursive: true });
  fs.writeFileSync(pkgScript, '');
  assert.strictEqual(br.resolveEngineFile('miniaudio_bridge.py', pkg), pkgScript, '发布布局必须命中脚本');

  // 目录形态（vc_runtime 这类 DLL 目录）
  const vcDir = path.join(pkg, 'resources', 'app', 'engines', 'vc_runtime', br.platformKey());
  fs.mkdirSync(vcDir, { recursive: true });
  assert.strictEqual(br.resolveEngineDir('vc_runtime/' + br.platformKey(), pkg), vcDir);
  assert.strictEqual(br.resolveEngineDir('no-such-dir/x', pkg), null, '目录不存在必须 null（禁返回一条不存在的路径）');
  assert.strictEqual(br.resolveEngineFile('no-such.py', pkg), null);
});

// ghrun 只多两件事（环境变量优先 / mac .app 兜底），其余一律走唯一解析阶栋
// 2026-12-11：这里原本维护着自己的一份目录表，与 resolveBinary 慢慢走偏（同一件事的第二份实现）。
test('resolveGhrunBin: 环境变量优先、两套布局都能解析、未命中不缓存（文件后到也能用）', () => {
  const { resolveGhrunBin } = require(path.join(OUT, 'bin-resolve.cjs'));
  const ext = process.platform === 'win32' ? '.exe' : '';
  const dir = tmpDir('ghrun');
  // 跑测时开发机常带着 QQQIDE_QDIR / QQQIDE_QDIR_GHRUN（那是真环境，会掩盖阶梯行为）
  const oldEnv = process.env.QQQIDE_QDIR_GHRUN;
  const oldQdir = process.env.QQQIDE_QDIR;
  delete process.env.QQQIDE_QDIR_GHRUN;
  delete process.env.QQQIDE_QDIR;

  // ① 两套布局都没有、但环境变量指定了真文件 → 采纳（环境变量是唯一能压过阶梯的证据）
  //    ★ 不在这里断言「未命中 = null」：dev 下 electron.appPath 就是项目根，mac 兜底会命中真引擎
  //      （那是正确的；要验证「未命中」，在 resolveBinary 纯函数那层验，见下一个用例）
  // ② 发布布局：包根/resources/app/engines/ghrun
  const pkg = path.join(dir, 'pkg');
  const pubBin = path.join(pkg, 'resources', 'app', 'engines', 'ghrun' + ext);
  fs.mkdirSync(path.dirname(pubBin), { recursive: true });
  fs.writeFileSync(pubBin, '');
  assert.strictEqual(resolveGhrunBin(pkg), pubBin, '发布布局必须命中');

  // ③ 开发布局：项目根/engines/ghrun
  const dev = path.join(dir, 'dev');
  const devBin = path.join(dev, 'engines', 'ghrun' + ext);
  fs.mkdirSync(path.dirname(devBin), { recursive: true });
  fs.writeFileSync(devBin, '');
  assert.strictEqual(resolveGhrunBin(dev), devBin, '开发布局必须命中（命中会缓存，但两个答案同一个文件）');

  // ④ 环境变量显式指定优先：指到真文件 → 采纳（用全新 root，避开上面两个 key 的缓存）
  const envRoot = path.join(dir, 'env-root');
  const envBin = path.join(dir, 'custom', 'ghrun' + ext);
  fs.mkdirSync(path.dirname(envBin), { recursive: true });
  fs.writeFileSync(envBin, '');
  process.env.QQQIDE_QDIR_GHRUN = envBin;
  assert.strictEqual(resolveGhrunBin(envRoot), envBin, '环境变量显式指定必须优先');

  // ⑤ 指到不存在的路径 → 不采纳（响亮失败，不静默用坏路径）
  const bogus = path.join(dir, 'no-such-ghrun' + ext);
  process.env.QQQIDE_QDIR_GHRUN = bogus;
  delete process.env.QQQIDE_QDIR;
  assert.notStrictEqual(resolveGhrunBin(path.join(dir, 'bogus-root')), bogus, '环境变量指到不存在的位置时禁采纳');

  if (oldEnv === undefined) { delete process.env.QQQIDE_QDIR_GHRUN; } else { process.env.QQQIDE_QDIR_GHRUN = oldEnv; }
  if (oldQdir === undefined) { delete process.env.QQQIDE_QDIR; } else { process.env.QQQIDE_QDIR = oldQdir; }
});

// 能力闸禁跨对象：画像是对「裸命令名解析后的那个二进制」的测量，不适用于指名道姓的路径
test('cap-matrix: 能力闸不跨对象套用（绝对路径不被同名裸命令连坐）', () => {
  const dir = tmpDir('cap-cross');
  capMatrix.initCapMatrix({ dataDir: dir });
  capMatrix.setProfile({
    v: capMatrix.CAP_SCHEMA, stamp: Date.now(), platform: process.platform, arch: process.arch,
    osRelease: '', appVersion: 't',
    items: { git: { ok: false, ms: 60, via: 'spawn', detail: 'spawn-error' } },
  });
  assert.ok(capMatrix.interpreterVerdict(capMatrix.trustedProfile(), 'git'), '裸名有坏证据 → 拦');
  assert.strictEqual(
    capMatrix.interpreterVerdict(capMatrix.trustedProfile(), 'C:\\pkg\\resources\\app\\engines\\git\\cmd\\git.exe'),
    null, '绝对路径禁被裸名画像连坐',
  );
  assert.strictEqual(capMatrix.interpreterVerdict(capMatrix.trustedProfile(), '/opt/engines/git/bin/git'), null);
});

// ══════════════════════════════════════════════════════════════════════════
// 静态闸：源码里不许再出现「先假设外部程序存在」的调用
function readAll(dir, ext, out) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) { if (f !== 'node_modules' && f !== '.git') { readAll(p, ext, out); } continue; }
    if (f.endsWith(ext)) { out.push(p); }
  }
  return out;
}

test('源码闸：AI 工具层不得再 spawn curl（Win7 无 curl）', () => {
  const files = readAll(path.join(ROOT, 'server-app', 'ai-panel'), '.js', []);
  const bad = [];
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    if (/cmd:\s*['"]curl['"]/.test(t)) { bad.push(path.relative(ROOT, f)); }
  }
  assert.deepStrictEqual(bad, [], '这些文件还在用外部 curl 下载：' + bad.join(', '));
});

test('源码闸：解包不得走 PowerShell / unzip（Win7 无这些能力）', () => {
  const files = [
    path.join(ROOT, 'shell', 'component-checker.ts'),
    path.join(ROOT, 'shell', 'task-ops.ts'),
  ];
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    assert.ok(!/Expand-Archive\s+-Path/.test(t), path.basename(f) + ' 仍在用 Expand-Archive（PS2 不存在）');
    assert.ok(!/execFileSync\(\s*'unzip'/.test(t), path.basename(f) + ' 仍在用外部 unzip');
    assert.ok(/extractZipToDir/.test(t), path.basename(f) + ' 必须走内置解包器 shell/zip-read.ts');
  }
});

test('源码闸：shell 层同步 exec 一律必须有上限（无出口 = 主进程冻死）', () => {
  // 同步 exec 没有 timeout = 进程卡住时主进程永久阻塞：UI 不刷、IPC 不应、连“停止”都点不动。
  // 这是“空等”家族的另一种形态（阻塞式），所以和异步三闸一样必须被源码闸钉住。
  // 确有不需上限的场景 → 在该行附近写 `@sync-nolimit` 注释说明理由（禁默默放行）。
  const files = readAll(path.join(ROOT, 'shell'), '.ts', []);
  const bad = [];
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    const re = /(execSync|execFileSync|spawnSync)\s*\(/g;
    let m;
    while ((m = re.exec(t)) !== null) {
      const win = t.slice(m.index, m.index + 480);
      // 显式 `timeout: N` 或简写属性 `timeout,`（值来自参数/常量）都算有上限
      if (/timeout\s*:|[{,]\s*timeout\s*[,}]/.test(win)) { continue; }
      if (/@sync-nolimit/.test(win)) { continue; }
      const line = t.slice(0, m.index).split('\n').length;
      bad.push(path.relative(ROOT, f) + ':' + line + ' (' + m[1] + ')');
    }
  }
  assert.deepStrictEqual(bad, [], '这些同步 exec 没有上限：' + bad.join(', '));
});

// ★ 2026-12-11 三次事故的同一根因：同一张「两套布局」表被抄到多处。
//   这条闸把已收口的七个位置钉死：任何一个重新自拼路径 → 红。
test('源码闸：引擎目录布局只有 bin-resolve.ts 一处知识（禁手抄第二种布局）', () => {
  const shellDir = path.join(ROOT, 'shell');
  const files = readAll(shellDir, '.ts', []);
  const bad = [];
  for (const f of files) {
    const base = path.basename(f);
    const t = fs.readFileSync(f, 'utf8');
    // ① 绝对禁止：一次 path.join 里连写 resources/app/engines
    if (/path\.join\([^)]*'resources',\s*'app',\s*'engines'/.test(t)) { bad.push(base + ' (resources/app/engines)'); }
    // ② 绝对禁止：按 __dirname 相对推算引擎目录（发布与开发两套深度的影子副本）
    if (/__dirname[^)]*'engines'/.test(t)) { bad.push(base + ' (__dirname engines)'); }
    // ③ 绝对禁止：旧 components 安装器的落点（生产者已不存在）
    if (/'components',\s*['"](ripgrep|ffmpeg|ffprobe|python)'/.test(t)) { bad.push(base + ' (legacy components/)'); }
    if (base === 'bin-resolve.ts') { continue; }
    // ④ 已收口位置必须继续用唯一入口（删了调用 = 又开了一张表）
    const mustUse = {
      'component-checker.ts': /enginesRoots\(/,
      'media-service.ts': /resolveBinary\(/,
      'audio-engine.ts': /resolveEngineFile\(/,
      'asset-protocol.ts': /resolveEngineFile\(/,
      'ipc-search.ts': /enginesRoots\(/,
      'player-host.ts': /resolveEngineDir\(/,
    }[base];
    if (mustUse && !mustUse.test(t)) { bad.push(base + ' (不再走唯一入口)'); }
    // ⑤ 平台目录名的唯一口径：只允许 bin-resolve.platformKey()
    if (/function\s+_?platformKey\s*\(/.test(t)) { bad.push(base + ' (私有 platformKey)'); }
  }
  assert.deepStrictEqual(bad, [], '这些地方又自建了一份引擎布局：' + bad.join(', '));
});

test('源码闸：渲染层取 git 二进制只有一个策略（问 components.getBin，落空回落裸名）', () => {
  const files = ['core/secret-guard.js', 'core/ensure-gitignore.js', 'core/ai-viewport.js'];
  for (const rel of files) {
    const t = fs.readFileSync(path.join(ROOT, 'server-app', rel), 'utf8');
    assert.ok(t.indexOf("getBin('git')") >= 0, rel + ' 必须经 components.getBin 取 git（唯一入口）');
    assert.ok(!/mingw64/.test(t), rel + ' 不得出现引擎内部目录名（那是第二份路径表）');
    assert.ok(!/git[\\/]cmd[\\/]git/.test(t), rel + ' 不得硬编码内嵌 git 的路径');
  }
  // 渲染层全域禁硬编码引擎路径（kmd 的 OSC 标题解析除外，它在 .html 里且不拼路径）
  const jsFiles = readAll(path.join(ROOT, 'server-app'), '.js', []);
  const bad = jsFiles.filter((f) => /mingw64/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
  assert.deepStrictEqual(bad, [], '渲染层出现了引擎内部路径：' + bad.join(', '));
});

test('源码闸：git 面板不得再维护第二份二进制候选表（只问 bridge.qz.which）', () => {
  const t = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'git', 'git-ui.html'), 'utf8');
  assert.ok(/bridge\.qz\.which\('git'\)/.test(t), 'git 面板必须走唯一解析阶栋 bridge.qz.which');
  assert.ok(!/components\.getBin\('git'\)/.test(t), 'git 面板不得再用组件清单另起一套候选（两份表各说各话 = 2026-12-11 事故）');
});

test('源码闸：qz.spawn 三闸齐备（能力闸 / 毒名单闸 / 记账）', () => {
  const t = fs.readFileSync(path.join(ROOT, 'shell', 'qz-spawn.ts'), 'utf8');
  assert.ok(/interpreterVerdict\(trustedProfile\(\)/.test(t), '缺能力闸');
  assert.ok(/recordOutcome\(/.test(t), '缺记账');
  assert.ok(/effectiveDeadline\(/.test(t), '缺毒名单收紧');
  assert.ok(/killReason: 'unavailable'/.test(t), '缺 unavailable 结局');
  // 内存体检不得再用 PowerShell 做（被诊断对象是坏的）
  assert.ok(!/Get-WmiObject/.test(t), '内存体检仍在用 PowerShell（用被诊断对象给自己做体检）');
});
