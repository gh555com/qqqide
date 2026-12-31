// ci/tests/build-bundles.js — 单测用 bundle 构建器。
// shell/*.ts（TS + electron 依赖）→ esbuild bundle（CJS，electron 以 stub 插件替换）→
// ci/tests/.build/*.cjs，供 *.test.js 直接 require。
// 纯 JS 的 server-app 文件（除 browser 全局守卫外无依赖）不经此步，测试里直接 require。
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(__dirname, '.build');
const STUB = path.join(__dirname, 'stubs', 'electron.js');

const ENTRIES = [
  { name: 'file-encoding', src: path.join(ROOT, 'shell', 'file-encoding.ts') },
  { name: 'player-info', src: path.join(ROOT, 'shell', 'player-info.ts') },
  { name: 'squad-manager', src: path.join(ROOT, 'shell', 'squad-manager.ts') },
  { name: 'search-proto', src: path.join(ROOT, 'shell', 'search-proto.ts') },
  { name: 'transcode-hw', src: path.join(ROOT, 'shell', 'transcode-hw.ts') },
  { name: 'player-prefs', src: path.join(ROOT, 'shell', 'player-prefs.ts') },
  { name: 'player-reveal', src: path.join(ROOT, 'shell', 'player-reveal.ts') },
  { name: 'paste-fetch', src: path.join(ROOT, 'shell', 'paste-fetch.ts') },
  { name: 'tmp-machine', src: path.join(ROOT, 'shell', 'tmp-machine.ts') },
  { name: 'timeline-store', src: path.join(ROOT, 'shell', 'timeline-store.ts') },
  { name: 'desktop-shortcut', src: path.join(ROOT, 'shell', 'desktop-shortcut.ts') },
  { name: 'task-ops', src: path.join(ROOT, 'shell', 'task-ops.ts') },
  { name: 'state-sqlite', src: path.join(ROOT, 'shell', 'state-sqlite.ts') },
  { name: 'midi', src: path.join(ROOT, 'shell', 'midi', 'index.ts') },
  { name: 'cache-store', src: path.join(ROOT, 'shell', 'cache-store.ts') },
  { name: 'hash-service', src: path.join(ROOT, 'shell', 'hash-service.ts') },
  { name: 'media-service', src: path.join(ROOT, 'shell', 'media-service.ts') },
  { name: 'storage-report', src: path.join(ROOT, 'shell', 'storage-report.ts') },
  { name: 'bin-resolve', src: path.join(ROOT, 'shell', 'bin-resolve.ts') },
  { name: 'portable-paths', src: path.join(ROOT, 'shell', 'portable-paths.ts') },
  { name: 'qz-spawn', src: path.join(ROOT, 'shell', 'qz-spawn.ts') },
  { name: 'zip-read', src: path.join(ROOT, 'shell', 'zip-read.ts') },
  { name: 'cap-matrix', src: path.join(ROOT, 'shell', 'cap-matrix.ts') },
  { name: 'download-service', src: path.join(ROOT, 'shell', 'download-service.ts') },
  { name: 'ext-scheme', src: path.join(ROOT, 'shell', 'ext-scheme.ts') },
  { name: 'asset-allow', src: path.join(ROOT, 'shell', 'asset-allow.ts') },
  { name: 'tts', src: path.join(ROOT, 'shell', 'tts.ts') },
];

async function buildAll() {
  const esbuild = require('esbuild');
  fs.mkdirSync(OUT, { recursive: true });
  for (const e of ENTRIES) {
    await esbuild.build({
      entryPoints: [e.src],
      outfile: path.join(OUT, e.name + '.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node16',
      logLevel: 'warning',
      external: ['sql.js'],      // wasm 入口不可打包——运行时从 node_modules 解析
      plugins: [{
        name: 'stub-electron',
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({ path: STUB }));
        },
      }],
    });
  }
  return true;
}

module.exports = { buildAll, OUT, ROOT };

if (require.main === module) {
  buildAll()
    .then(() => console.log('[build-bundles] ok →', OUT))
    .catch((e) => { console.error('[build-bundles] failed:', (e && e.message) || e); process.exit(1); });
}
