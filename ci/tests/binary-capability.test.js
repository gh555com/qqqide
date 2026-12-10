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
  const run = async (cmd, args, timeoutMs) => {
    if (cmd === 'powershell' || cmd === 'pwsh') { return { ok: false, ms: timeoutMs, detail: 'deadline' }; }
    return { ok: true, ms: 40, detail: '' };
  };
  const prof = await capMatrix.runProbes(run, { appVersion: 'test' });
  assert.strictEqual(prof.items.powershell.ok, false);
  assert.strictEqual(prof.items.cmd.ok, true);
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

test('源码闸：qz.spawn 三闸齐备（能力闸 / 毒名单闸 / 记账）', () => {
  const t = fs.readFileSync(path.join(ROOT, 'shell', 'qz-spawn.ts'), 'utf8');
  assert.ok(/interpreterVerdict\(trustedProfile\(\)/.test(t), '缺能力闸');
  assert.ok(/recordOutcome\(/.test(t), '缺记账');
  assert.ok(/effectiveDeadline\(/.test(t), '缺毒名单收紧');
  assert.ok(/killReason: 'unavailable'/.test(t), '缺 unavailable 结局');
  // 内存体检不得再用 PowerShell 做（被诊断对象是坏的）
  assert.ok(!/Get-WmiObject/.test(t), '内存体检仍在用 PowerShell（用被诊断对象给自己做体检）');
});
