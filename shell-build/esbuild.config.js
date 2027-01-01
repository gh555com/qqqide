// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// esbuild.config.js - bundle shell/*.ts -> shell-out/*.js for electron main.
// CommonJS output, target node16 (electron 22 ships node 16.17).
// ============================================================================

const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'shell');
const OUT = path.join(ROOT, 'shell-out');

const isWatch = process.argv.includes('--watch');

// ★ 构建前清理旧产物：shell-out/ 只保留本次构建产出的文件，
// 历史遗留孤儿（engines.js/boot.js/qz-spawn.js 等旧独立编译产物）自动消亡，不再残留。
// watch 模式只清一次（启动时），增量写不反复清。
function cleanOutDir() {
  if (!fs.existsSync(OUT)) return;
  for (const f of fs.readdirSync(OUT)) {
    if (f === '__pycache__') continue;
    const fp = path.join(OUT, f);
    try { fs.rmSync(fp, { recursive: true, force: true }); } catch (_) { }
  }
}

const entries = [
  path.join(SRC, 'main.ts'),
  path.join(SRC, 'preload.ts'),
  path.join(SRC, 'login-preload.ts'),
  path.join(SRC, 'tray-popup-preload.ts'),
  path.join(SRC, 'ad-preload.ts'),
  path.join(SRC, 'doc-preload.ts'),
];

// ★ 可选网络部件（源在则单独出一份 bundle，由 shell/net-link.ts 运行期按需装载）。
//   源不在（发布树里没有这个文件）→ 不出产物，net-link 自动降级为「只有域名档」。
//   禁并入 entries 常量：entries 是「恒存在的入口」，这里是「有才编」。
function entryPointsWithOptional() {
  const list = entries.slice();
  const optSrc = path.join(SRC, 'net-origin.ts');
  if (fs.existsSync(optSrc)) { list.push(optSrc); }
  else { console.log('[esbuild] optional part absent -> skip (net-link degrades to domain tier)'); }
  return list;
}

const baseOpts = {
  bundle: true,
  platform: 'node',
  target: 'node16',
  format: 'cjs',
  outdir: OUT,
  outExtension: { '.js': '.js' },
  sourcemap: true,
  external: ['electron', 'sql.js'],
  logLevel: 'info',
};

async function build() {
  fs.mkdirSync(OUT, { recursive: true });
  cleanOutDir();
  console.log('[esbuild] cleaned stale outputs from', OUT);

  // Copy bootstrap.js (plain JS, not bundled — needs independent require('./main.js'))
  var bootstrapSrc = path.join(SRC, 'bootstrap.js');
  var bootstrapDst = path.join(OUT, 'bootstrap.js');
  if (fs.existsSync(bootstrapSrc)) {
    fs.copyFileSync(bootstrapSrc, bootstrapDst);
    console.log('[esbuild] copied bootstrap.js ->', OUT);
  }

  // Copy py-broker.py (Python broker, not bundled)
  var brokerSrc = path.join(SRC, 'py-broker.py');
  var brokerDst = path.join(OUT, 'py-broker.py');
  if (fs.existsSync(brokerSrc)) {
    fs.copyFileSync(brokerSrc, brokerDst);
    console.log('[esbuild] copied py-broker.py ->', OUT);
  }

  // Copy mac-pasteboard.py (macOS clipboard file reader, not bundled)
  var pasteSrc = path.join(SRC, 'mac-pasteboard.py');
  var pasteDst = path.join(OUT, 'mac-pasteboard.py');
  if (fs.existsSync(pasteSrc)) {
    fs.copyFileSync(pasteSrc, pasteDst);
    console.log('[esbuild] copied mac-pasteboard.py ->', OUT);
  }

  // Copy win-pasteboard.py (Windows clipboard file-list writer, not bundled —
  //   klipzap writeFiles 快路径：ctypes 原子写 CF_HDROP+FileNameW+FileName)
  var winPasteSrc = path.join(SRC, 'win-pasteboard.py');
  var winPasteDst = path.join(OUT, 'win-pasteboard.py');
  if (fs.existsSync(winPasteSrc)) {
    fs.copyFileSync(winPasteSrc, winPasteDst);
    console.log('[esbuild] copied win-pasteboard.py ->', OUT);
  }

  // Copy qqqide_evdev.py (Linux 内核级按键源，py-broker / window-there 共用，not bundled)
  var evdevSrc = path.join(SRC, 'qqqide_evdev.py');
  var evdevDst = path.join(OUT, 'qqqide_evdev.py');
  if (fs.existsSync(evdevSrc)) {
    fs.copyFileSync(evdevSrc, evdevDst);
    console.log('[esbuild] copied qqqide_evdev.py ->', OUT);
  }

  // Copy qmd-pty.py (ConPTY bridge for goods qmd, not bundled)
  var qmdPtySrc = path.join(SRC, 'qmd-pty.py');
  var qmdPtyDst = path.join(OUT, 'qmd-pty.py');
  if (fs.existsSync(qmdPtySrc)) {
    fs.copyFileSync(qmdPtySrc, qmdPtyDst);
    console.log('[esbuild] copied qmd-pty.py ->', OUT);
  }

  const eps = entryPointsWithOptional();

  if (isWatch) {
    const ctx = await esbuild.context({ ...baseOpts, entryPoints: eps });
    await ctx.watch();
    console.log('[esbuild] watching shell/...');
  } else {
    await esbuild.build({ ...baseOpts, entryPoints: eps });
    console.log('[esbuild] built ->', OUT);
  }
}

build().catch(e => { console.error(e); process.exit(1); });
