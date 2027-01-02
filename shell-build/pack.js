// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// pack.js - cross-platform portable build orchestrator
//
// Strategy:
//   * Always run electron-builder with --dir to produce the unpacked layout.
//   * On Windows host, building for non-windows targets, electron-builder may
//     fail to inject the prebuilt electron binary (known cross-build glitch).
//     Detect that case and fall back to: download official prebuilt zip
//     (electron-vX.Y.Z-<plat>-<arch>.zip) and merge with our app/.
//   * Final compress with system zip / tar.
//
//   node shell-build/pack.js --target=win-x64
//   node shell-build/pack.js --target=linux-x64
// ============================================================================

const path = require('path');
const fs = require('fs');
const cp = require('child_process');
const https = require('https');
const os = require('os');
const crypto = require('crypto');

// ★ 打包进程内剥离代理环境变量：Electron 二进制统一走国内 npmmirror 直连，
// 环境代理（如 127.0.0.1:10808）若未运行 → electron-builder 下载 proxyconnect 被拒（2026-08-09 F17 事故）。
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
                  'http_proxy', 'https_proxy', 'all_proxy',
                  'HTTP_PROXYQ', 'HTTPS_PROXYQ']) {
  delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..');
const ELECTRON_VERSION = '22.3.27';

// ★ Electron 二进制下载镜像：GitHub 直连在国内不稳定（EOF 中断），
// 统一走 npmmirror（@electron/get 拼接为 .../v22.3.27/electron-v22.3.27-<plat>-<arch>.zip，该路径存在）。
if (!process.env.ELECTRON_MIRROR) {
  process.env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/';
}

// Read APP_VERSION from shell/version.ts (single source of truth)
const versionTs = fs.readFileSync(path.join(ROOT, 'shell', 'version.ts'), 'utf8');
const vm = versionTs.match(/export const APP_VERSION\s*=\s*'(\d+\.\d+\.\d+)'/);
const APP_VERSION = vm ? vm[1] : '0.0.0';

const args = process.argv.slice(2);
function getArg(name) {
  const a = args.find(s => s.startsWith('--' + name + '='));
  return a ? a.slice(name.length + 3) : null;
}

const target = getArg('target') || 'win-x64';
const doSfx = args.includes('--sfx');
const doFlat = args.includes('--flat');

const TARGET_MAP = {
  // unpackedDir = electron-builder's output sub-directory name
  // ebPlat = electron prebuilt name segment
  // tarExt: .zip works on win; mac .app bundles need tar.gz on win host to preserve symlinks
  'win-x64': { plat: '--win', arch: '--x64', tarExt: '.zip', unpackedDir: 'win-unpacked', ebPlat: 'win32-x64' },
  'win-arm64': { plat: '--win', arch: '--arm64', tarExt: '.zip', unpackedDir: 'win-arm64-unpacked', ebPlat: 'win32-arm64' },
  'linux-x64': { plat: '--linux', arch: '--x64', tarExt: '.tar.gz', unpackedDir: 'linux-unpacked', ebPlat: 'linux-x64' },
  'linux-arm64': { plat: '--linux', arch: '--arm64', tarExt: '.tar.gz', unpackedDir: 'linux-arm64-unpacked', ebPlat: 'linux-arm64' },
  'mac-x64': { plat: '--mac', arch: '--x64', tarExt: '.tar.gz', unpackedDir: 'mac', ebPlat: 'darwin-x64' },
  'mac-arm64': { plat: '--mac', arch: '--arm64', tarExt: '.tar.gz', unpackedDir: 'mac-arm64', ebPlat: 'darwin-arm64' },
};

// resolve target — supports win-x64-sfx shorthand
const isSfx = doSfx || target.endsWith('-sfx');
const baseTarget = isSfx ? target.replace(/-sfx$/, '') : target;
const baseCfg = TARGET_MAP[baseTarget];
if (!baseCfg) {
  console.error('unknown target:', target);
  console.error('valid:', Object.keys(TARGET_MAP).join(', ') + (isSfx ? '' : ', win-x64-sfx, win-arm64-sfx'));
  process.exit(1);
}
const cfg = baseCfg; // unified — cfg always refers to the base platform config
const isWin = baseTarget.startsWith('win-');

console.log('[pack] target =', target, isSfx ? '(SFX self-extracting exe)' : '');

function run(cmd, args, opts = {}) {
  console.log('>', cmd, args.join(' '));
  const r = cp.spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: true, ...opts });
  if (r.status !== 0) { throw new Error(`command failed: ${cmd}`); }
}
function tryRun(cmd, args, opts = {}) {
  console.log('>', cmd, args.join(' '));
  const r = cp.spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: true, ...opts });
  return r.status === 0;
}

// ★ electron-builder 工具缓存钉定（2026-08-10）：C 启动器便携层把 LOCALAPPDATA
// 重定向到绿色包 Data → app-builder 去绿色包缓存找 winCodeSign 缺失 → GitHub
// 直连超时 → 打包失败。钉定 ELECTRON_BUILDER_CACHE 到项目 Data（预置完整
// winCodeSign-2.6.0，rcedit 改图标/版本信息必需）→ 零下载确定性；mirror 兜底 npmmirror。
function ebEnv() {
  const cacheDir = path.join(ROOT, 'Data', 'LocalAppData', 'electron-builder', 'Cache');
  try { fs.mkdirSync(cacheDir, { recursive: true }); } catch (_) { }
  return {
    ...process.env,
    ELECTRON_BUILDER_CACHE: cacheDir,
    ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
  };
}

// ── mac bundle identity pass ─────────────────────────────────────────────
// Rename the Electron main binary + 4 helper apps and patch their Info.plist
// (executable/name/identifier/version). Mirrors electron-builder's rename
// semantics — Electron resolves helpers by the main bundle name, so main +
// helpers must be renamed consistently. Idempotent.
function setPlistValue(text, key, value) {
  const re = new RegExp('(<key>' + key + '</key>\\s*<string>)[^<]*(</string>)');
  if (re.test(text)) { return text.replace(re, '$1' + value + '$2'); }
  return text;
}

function fixMacBundle(unpacked) {
  const appDir = path.join(unpacked, 'qqqide.app');
  if (!fs.existsSync(appDir)) { return; }
  const contents = path.join(appDir, 'Contents');
  const newName = 'qqqide';
  const display = 'qd (qqqide)';

  // ── 1) main binary + plist ──
  const binOld = path.join(contents, 'MacOS', 'Electron');
  const binNew = path.join(contents, 'MacOS', newName);
  if (fs.existsSync(binOld) && !fs.existsSync(binNew)) {
    fs.renameSync(binOld, binNew);
    console.log('[pack] mac: renamed MacOS/Electron -> MacOS/' + newName);
  }
  const mainPlist = path.join(contents, 'Info.plist');
  if (fs.existsSync(mainPlist)) {
    let t = fs.readFileSync(mainPlist, 'utf8');
    t = setPlistValue(t, 'CFBundleExecutable', newName);
    t = setPlistValue(t, 'CFBundleName', newName);
    t = setPlistValue(t, 'CFBundleDisplayName', display);
    t = setPlistValue(t, 'CFBundleIdentifier', 'com.gh555.qqqide');
    t = setPlistValue(t, 'CFBundleShortVersionString', APP_VERSION);
    t = setPlistValue(t, 'CFBundleVersion', APP_VERSION);
    if (target.endsWith('arm64')) { t = setPlistValue(t, 'LSMinimumSystemVersion', '11.0'); }
    fs.writeFileSync(mainPlist, t, 'utf8');
    console.log('[pack] mac: patched main Info.plist (exe/name/id/version)');
  }

  // ── 2) helper apps (plain / (Renderer) / (GPU) / (Plugin)) ──
  const fw = path.join(contents, 'Frameworks');
  if (fs.existsSync(fw)) {
    for (const d of fs.readdirSync(fw)) {
      if (!/^Electron Helper.*\.app$/.test(d)) { continue; }
      const suffix = d.replace(/^Electron Helper/, '').replace(/\.app$/, '');
      const newBase = 'qqqide Helper' + suffix;
      const dst = path.join(fw, newBase + '.app');
      fs.renameSync(path.join(fw, d), dst);
      const hBin = path.join(dst, 'Contents', 'MacOS', 'Electron Helper' + suffix);
      if (fs.existsSync(hBin)) { fs.renameSync(hBin, path.join(dst, 'Contents', 'MacOS', newBase)); }
      const hPl = path.join(dst, 'Contents', 'Info.plist');
      if (fs.existsSync(hPl)) {
        let t = fs.readFileSync(hPl, 'utf8');
        t = setPlistValue(t, 'CFBundleName', newBase);
        t = setPlistValue(t, 'CFBundleDisplayName', newBase);
        const idSuffix = suffix === ' (GPU)' ? '.GPU' : suffix === ' (Plugin)' ? '.plugin' : suffix === ' (Renderer)' ? '.Renderer' : '';
        t = setPlistValue(t, 'CFBundleIdentifier', 'com.gh555.qqqide.helper' + idSuffix);
        fs.writeFileSync(hPl, t, 'utf8');
      }
      console.log('[pack] mac: helper ->', newBase + '.app');
    }
  }

  // ── 3) 自定义应用图标（2026-09-19）: shell/icon.icns → 主 app + helpers ──
  //   默认 Electron 图标必须替换为 qqq 自己的图标（Finder/Dock/快捷方式全部生效）。
  //   electron.icns 覆盖 + qqqide.icns 双写 + CFBundleIconFile upsert（三重保险）。
  try {
    const icnsSrc = path.join(ROOT, 'shell', 'icon.icns');
    if (fs.existsSync(icnsSrc)) {
      const mainRes = path.join(contents, 'Resources');
      fs.copyFileSync(icnsSrc, path.join(mainRes, 'qqqide.icns'));
      fs.copyFileSync(icnsSrc, path.join(mainRes, 'electron.icns'));
      let t = fs.readFileSync(mainPlist, 'utf8');
      const reIcon = /(<key>CFBundleIconFile<\/key>\s*<string>)[^<]*(<\/string>)/;
      if (reIcon.test(t)) {
        t = t.replace(reIcon, '$1qqqide.icns$2');
      } else {
        t = t.replace(/<\/dict>\s*<\/plist>/,
          '<key>CFBundleIconFile</key><string>qqqide.icns</string></dict></plist>');
      }
      fs.writeFileSync(mainPlist, t, 'utf8');
      if (fs.existsSync(fw)) {
        for (const d of fs.readdirSync(fw)) {
          if (!/^qqqide Helper.*\.app$/.test(d)) { continue; }
          const hr = path.join(fw, d, 'Contents', 'Resources');
          if (fs.existsSync(hr)) { fs.copyFileSync(icnsSrc, path.join(hr, 'electron.icns')); }
        }
      }
      console.log('[pack] mac: custom icon applied (qqqide.icns,' + fs.statSync(icnsSrc).size + 'B)');
    } else {
      console.warn('[pack] mac: shell/icon.icns missing, keeping default Electron icon');
    }
  } catch (e) { console.warn('[pack] mac: icon apply failed:', e.message); }

  // ── 4) mac 文件关联申报（2026-10-03 播放器 / 2026-10-07 编辑器域）:
  //   CFBundleDocumentTypes = 媒体全谱 + 文本/代码族两档（双击文档的「打开方式」资格声明 = 
  //   Finder 呈现 + LaunchServices 关联基础）；实际默认切换 = 运行期 LaunchServices（shell/fa-mac.ts）。
  //   LSHandlerRank=Alternate: 仅进候选列表，绝不自动抢夺系统默认；双击链另一端 = main.ts 的
  //   open-file 机器（按扩展分流：文本/代码 → 编辑器域 / 媒体 → 播放器域）。
  //   ★ 扩展名清单须与 shell/ipc-fileassoc.MEDIA_ASSOC_EXTS + shell/fa-editor.EDITOR_ASSOC_EXTS 同改。
  try {
    let t = fs.readFileSync(mainPlist, 'utf8');
    if (t.indexOf('<key>CFBundleDocumentTypes</key>') >= 0) {
      console.log('[pack] mac: CFBundleDocumentTypes already present');
    } else {
      const mediaExts = ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'ogv', 'avi', 'wmv', 'flv', 'rmvb', 'rm', 'mpg', 'mpeg', 'm2ts', 'mts', '3gp', 'vob', 'asf', 'f4v', 'ogm', 'mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'weba', 'wma', 'aiff', 'aif', 'ape', 'ac3', 'mka', 'amr', 'au'];
      // 67 类 = shell/fa-editor.EDITOR_ASSOC_EXTS 逐项一致（不含 html/htm：浏览器归属；
      // 不含 py/pyw/js/mjs/cjs：系统解释器域——见 ci/tests/fa-editor-prefs.test.js 的断言）。
      const textExts = ['md', 'markdown', 'mdx', 'txt', 'text', 'rst', 'org', 'tex', 'adoc', 'log', 'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'csv', 'tsv', 'xml', 'css', 'scss', 'sass', 'less', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'astro', 'php', 'go', 'rs', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hxx', 'cs', 'java', 'kt', 'kts', 'swift', 'm', 'dart', 'lua', 'rb', 'pl', 'r', 'jl', 'scala', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'sql', 'graphql', 'gql', 'proto', 'tf', 'svg'];
      const extXml = (arr) => arr.map((e) => '<string>' + e + '</string>').join('');
      const docTypes =
        '<key>CFBundleDocumentTypes</key><array>' +
        '<dict>' +
        '<key>CFBundleTypeName</key><string>Media</string>' +
        '<key>CFBundleTypeRole</key><string>Viewer</string>' +
        '<key>LSHandlerRank</key><string>Alternate</string>' +
        '<key>LSItemContentTypes</key><array><string>public.movie</string><string>public.audio</string><string>public.audiovisual-content</string></array>' +
        '<key>CFBundleTypeExtensions</key><array>' + extXml(mediaExts) + '</array>' +
        '</dict>' +
        '<dict>' +
        '<key>CFBundleTypeName</key><string>Text</string>' +
        '<key>CFBundleTypeRole</key><string>Editor</string>' +
        '<key>LSHandlerRank</key><string>Alternate</string>' +
        '<key>LSItemContentTypes</key><array><string>public.text</string><string>public.plain-text</string><string>public.source-code</string><string>public.json</string><string>public.xml</string></array>' +
        '<key>CFBundleTypeExtensions</key><array>' + extXml(textExts) + '</array>' +
        '</dict>' +
        '</array>';
      if (/<\/dict>\s*<\/plist>/.test(t)) {
        t = t.replace(/<\/dict>\s*<\/plist>/, docTypes + '</dict></plist>');
        fs.writeFileSync(mainPlist, t, 'utf8');
        console.log('[pack] mac: CFBundleDocumentTypes applied (' + mediaExts.length + ' media + ' + textExts.length + ' text exts)');
      } else {
        console.warn('[pack] mac: plist tail not found, skip CFBundleDocumentTypes');
      }
    }
  } catch (e) { console.warn('[pack] mac: doc types apply failed:', e.message); }
}

// Manual pure-prebuilt path: skip electron-builder entirely and assemble from
// the prebuilt electron zip + a fresh copy of our app sources. Used when
// electron-builder refuses to cross-build (e.g. mac on win host).
async function manualAssemble() {
  const distRoot = path.join(ROOT, 'dist-pack');
  const unpacked = path.join(distRoot, cfg.unpackedDir);
  fs.mkdirSync(distRoot, { recursive: true });
  if (fs.existsSync(unpacked)) { fs.rmSync(unpacked, { recursive: true, force: true }); }
  const zip = await fetchElectronPrebuilt();
  unzipTo(zip, unpacked);

  // strip default_app.asar and rename binary
  const defaultAsar = path.join(unpacked, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultAsar)) { fs.rmSync(defaultAsar); }
  if (target.startsWith('mac-')) {
    const apps = fs.readdirSync(unpacked).filter(n => n.endsWith('.app'));
    for (const a of apps) {
      const macAsar = path.join(unpacked, a, 'Contents', 'Resources', 'default_app.asar');
      if (fs.existsSync(macAsar)) { fs.rmSync(macAsar); }
      if (a !== 'qqqide.app') {
        fs.renameSync(path.join(unpacked, a), path.join(unpacked, 'qqqide.app'));
      }
    }
    fixMacBundle(unpacked);
  } else if (target.startsWith('linux-')) {
    const src = path.join(unpacked, 'electron');
    const dst = path.join(unpacked, 'qqqide');
    if (fs.existsSync(src)) { fs.renameSync(src, dst); }
  }

  // copy our app payload (minimal: shell-out + engines + boot-fallback + monaco + package.json)
  const appDst = appResourcesDir(unpacked);
  fs.mkdirSync(appDst, { recursive: true });
  function cpFile(rel) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) { return; }
    const dst = path.join(appDst, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }
  cpFile('shell-out');
  cpFile('shell/boot-fallback.html');
  // ★ 托盘图标（与 exe 图标同源）：托盘按帧取像读它（shell/tray.ts 的 _icoPath）
  cpFile('shell/icon.ico');
  // ★ mac/linux target: skip win python/git bulk here — swapEnginesFor*
  //   replaces them with the cross trees anyway (saves ~450MB of pointless copying).
  if (target.startsWith('mac-') || target.startsWith('linux-')) {
    const engSrc = path.join(ROOT, 'engines');
    const engDst = path.join(appDst, 'engines');
    fs.mkdirSync(engDst, { recursive: true });
    for (const item of fs.readdirSync(engSrc)) {
      if (item === 'python' || item === 'git') { continue; }
      fs.cpSync(path.join(engSrc, item), path.join(engDst, item), { recursive: true });
    }
  } else {
    cpFile('engines');
  }
  cpFile('node_modules/monaco-editor/min');
  // ★ sql.js — shell-out 运行时硬依赖（state-sqlite/ipc-*.ts → require('sql.js')）。
  //   require('sql.js') → package.json main = ./dist/sql-wasm.js（wasm 与 js 必须同目录）。
  //   漏拷 = 启动即崩（Cannot find module 'sql.js'）——mac/linux 手动装配实测事故。
  cpFile('node_modules/sql.js');
  {
    const sqlDist = path.join(appDst, 'node_modules', 'sql.js', 'dist');
    if (fs.existsSync(sqlDist)) {
      const keepSql = new Set(['sql-wasm.js', 'sql-wasm.wasm', 'worker.sql-wasm.js']);
      let sqlSaved = 0;
      for (const f of fs.readdirSync(sqlDist)) {
        const fp = path.join(sqlDist, f);
        if (fs.statSync(fp).isFile() && !keepSql.has(f)) { sqlSaved += fs.statSync(fp).size; fs.rmSync(fp); }
      }
      console.log('[pack] bundled node_modules/sql.js (pruned ' + Math.round(sqlSaved / 1048576) + 'MB)')
    } else {
      console.warn('[pack] WARN: node_modules/sql.js missing — shell will fail to boot!');
    }
  }
  cpFile('package.json');
  // ★ webapp: bundle server-app/ so first boot is instant + offline-capable
  {
    const src = path.join(ROOT, 'server-app');
    const dst = path.join(appDst, 'webapp');
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true });
      console.log('[pack] bundled webapp/ (server-app) for offline first boot');
    } else {
      console.warn('[pack] server-app/ not found, skipping webapp bundle');
    }
  }
  console.log('[pack] manual assemble complete:', unpacked);
  return unpacked;
}

// 3) detect missing electron binary; fall back to manual prebuilt fetch
function findUnpackedDir() {
  const distRoot = path.join(ROOT, 'dist-pack');
  if (!fs.existsSync(distRoot)) { return null; }
  // exact name first
  const direct = path.join(distRoot, cfg.unpackedDir);
  if (fs.existsSync(direct)) { return direct; }
  // fuzzy
  const subs = fs.readdirSync(distRoot).filter(n =>
    fs.statSync(path.join(distRoot, n)).isDirectory()
  );
  // look for an *unpacked* dir that matches plat hints
  const hint = target.startsWith('win-') ? 'win' :
    target.startsWith('linux-') ? 'linux' :
      'mac';
  const match = subs.find(n => n.includes('unpacked') && n.includes(hint))
    || subs.find(n => n.includes('unpacked'));
  return match ? path.join(distRoot, match) : null;
}

function appResourcesDir(unpacked) {
  // electron-builder layout:
  //   linux/win:  unpacked/core/resources/app/ (after injectLauncher)
  //               unpacked/resources/app/     (before injectLauncher)
  //   mac:        unpacked/<ProductName>.app/Contents/Resources/app/
  if (target.startsWith('mac-')) {
    const candidates = fs.readdirSync(unpacked).filter(n => n.endsWith('.app'));
    if (candidates.length === 0) { return null; }
    return path.join(unpacked, candidates[0], 'Contents', 'Resources', 'app');
  }
  // check post-move path first
  const corePath = path.join(unpacked, 'gh555.com', 'resources', 'app');
  if (fs.existsSync(corePath)) { return corePath; }
  return path.join(unpacked, 'resources', 'app');
}

function isUnpackedComplete(unpacked) {
  // a complete unpacked tree has the electron binary at the root
  if (target.startsWith('win-')) {
    return fs.existsSync(path.join(unpacked, 'qqqide.exe')) ||
      fs.existsSync(path.join(unpacked, 'qqqide-core.exe')) ||
      fs.existsSync(path.join(unpacked, 'electron.exe'));
  }
  if (target.startsWith('linux-')) {
    return fs.existsSync(path.join(unpacked, 'qqqide')) ||
      fs.existsSync(path.join(unpacked, 'electron'));
  }
  if (target.startsWith('mac-')) {
    const apps = fs.readdirSync(unpacked).filter(n => n.endsWith('.app'));
    return apps.length > 0;
  }
  return false;
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    console.log('[pack] download', url);
    const file = fs.createWriteStream(dest);
    let timer = null;
    const cleanup = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const get = (u, hops = 0) => {
      if (hops > 8) { cleanup(); file.close(); fs.unlink(dest, () => { }); return reject(new Error('too many redirects')); }
      const req = https.get(u, { timeout: 30000 }, res => {
        if ([301, 302, 307, 308].includes(res.statusCode)) {
          res.resume();
          return get(res.headers.location, hops + 1);
        }
        if (res.statusCode !== 200) {
          cleanup(); file.close(); fs.unlink(dest, () => { });
          return reject(new Error('http ' + res.statusCode + ' for ' + u));
        }
        res.pipe(file);
        file.on('finish', () => { cleanup(); file.close(resolve); });
      });
      req.on('timeout', () => { req.destroy(new Error('connect/read timeout')); });
      req.on('error', err => { cleanup(); file.close(); fs.unlink(dest, () => { }); reject(err); });
    };
    get(url);
  });
}

// ★ Electron 发行版缓存目录 — 与 @electron/get 同款（%LOCALAPPDATA%/electron/Cache），
// electron-builder 装配时直接命中，manualAssemble/repair 也读同一缓存，零重复下载。
function electronCacheDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'electron', 'Cache');
}

// ★ 本机 npm 安装的 Electron 发行版（node_modules/electron/dist）→ electron-builder
// 直接用 electronDist 装配 → 打包零下载零网络。仅当目标平台与本机发行版一致时可用。
function localElectronDist() {
  if (process.platform !== 'win32' || baseTarget !== 'win-x64') { return null; }
  const dist = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (fs.existsSync(path.join(dist, 'electron.exe')) &&
      fs.existsSync(path.join(dist, 'version')) &&
      fs.existsSync(path.join(dist, 'resources', 'default_app.asar'))) {
    return dist;
  }
  return null;
}

// ★ 预热 @electron/get 缓存：缓存缺失时从国内镜像直连下载（进程内已剥离代理）。
async function warmElectronCache() {
  const fname = `electron-v${ELECTRON_VERSION}-${cfg.ebPlat}.zip`;
  const dest = path.join(electronCacheDir(), fname);
  fs.mkdirSync(electronCacheDir(), { recursive: true });
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1024 * 1024) {
    console.log('[pack] electron cache hit:', dest);
    return dest;
  }
  // try multiple mirrors (npmmirror first — GitHub 直连 EOF 不稳定，仅兜底)
  const mirrors = [
    `https://npmmirror.com/mirrors/electron/${ELECTRON_VERSION}/${fname}`,
    `https://registry.npmmirror.com/-/binary/electron/${ELECTRON_VERSION}/${fname}`,
    `https://cdn.npmmirror.com/binaries/electron/${ELECTRON_VERSION}/${fname}`,
    `https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/${fname}`,
  ];
  let lastErr = null;
  for (const url of mirrors) {
    try {
      await downloadFile(url, dest);
      console.log('[pack] electron cache warmed:', dest);
      return dest;
    } catch (err) {
      console.warn('[pack] mirror failed:', url, '->', err.message);
      lastErr = err;
      try { fs.unlinkSync(dest); } catch (_) { }
    }
  }
  throw lastErr || new Error('all mirrors failed');
}

async function fetchElectronPrebuilt() {
  const local = await warmElectronCache();
  return local;
}

function unzipTo(zipPath, dest) {
  fs.mkdirSync(dest, { recursive: true });
  // ★ mac bundles (2026-09-14): MUST extract symlink-aware — PowerShell
  //   Expand-Archive materializes unix symlinks (Electron Framework
  //   Versions/Current, top-level framework links...) as tiny text files →
  //   the .app is dead on macOS. Python worker recreates real symlinks.
  // ★ linux（2026-10-05）: Electron linux zip 同含 unix 符号链接 + 可执行位——
  //   与 mac 同走 symlink 感知解压器（Expand-Archive 拍扁符号链接 → 库链断）。
  if (target.startsWith('mac-') || target.startsWith('linux-')) {
    run('python', [path.join(ROOT, 'shell-build', '_unzip_mac.py'), zipPath, dest]);
    return;
  }
  // try powershell on win, unzip elsewhere
  if (process.platform === 'win32') {
    run('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -Path '${zipPath}' -DestinationPath '${dest}' -Force`]);
  } else {
    run('unzip', ['-q', '-o', zipPath, '-d', dest]);
  }
}

async function repairUnpacked(unpacked) {
  console.log('[pack] unpacked tree missing electron binary, repairing manually');
  const zip = await fetchElectronPrebuilt();

  // capture our app/ before electron unzip overwrites resources/
  const appSrc = appResourcesDir(unpacked);
  const appBackup = path.join(ROOT, 'dist-pack', '_app_backup_' + target);
  if (fs.existsSync(appBackup)) { fs.rmSync(appBackup, { recursive: true, force: true }); }
  if (appSrc && fs.existsSync(appSrc)) {
    fs.cpSync(appSrc, appBackup, { recursive: true });
    console.log('[pack] backed up app resources ->', appBackup);
  }

  // wipe existing partial unpacked, replace with prebuilt extraction
  fs.rmSync(unpacked, { recursive: true, force: true });
  unzipTo(zip, unpacked);

  // strip default_app.asar to force loading our app/ instead
  const defaultAsar = path.join(unpacked, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar);
    console.log('[pack] removed default_app.asar');
  }
  // mac path
  if (target.startsWith('mac-')) {
    const apps = fs.readdirSync(unpacked).filter(n => n.endsWith('.app'));
    for (const a of apps) {
      const macAsar = path.join(unpacked, a, 'Contents', 'Resources', 'default_app.asar');
      if (fs.existsSync(macAsar)) { fs.rmSync(macAsar); console.log('[pack] removed', macAsar); }
    }
  }

  // rename binary to qqqide-core
  if (target.startsWith('win-')) {
    const src = path.join(unpacked, 'electron.exe');
    const dst = path.join(unpacked, 'qqqide-core.exe');
    if (fs.existsSync(src)) { fs.renameSync(src, dst); console.log('[pack] renamed electron.exe -> qqqide-core.exe'); }
  } else if (target.startsWith('linux-')) {
    const src = path.join(unpacked, 'electron');
    const dst = path.join(unpacked, 'qqqide');
    if (fs.existsSync(src)) { fs.renameSync(src, dst); console.log('[pack] renamed electron -> qqqide'); }
  } else if (target.startsWith('mac-')) {
    // electron prebuilt mac comes as Electron.app; rename to qqqide.app
    const apps = fs.readdirSync(unpacked).filter(n => n.endsWith('.app'));
    for (const a of apps) {
      if (a === 'qqqide.app') { continue; }
      const src = path.join(unpacked, a);
      const dst = path.join(unpacked, 'qqqide.app');
      fs.renameSync(src, dst);
      console.log('[pack] renamed', a, '-> qqqide.app');
    }
  }

  // restore app resources
  if (fs.existsSync(appBackup)) {
    const dstApp = appResourcesDir(unpacked);
    fs.mkdirSync(path.dirname(dstApp), { recursive: true });
    if (fs.existsSync(dstApp)) { fs.rmSync(dstApp, { recursive: true, force: true }); }
    fs.cpSync(appBackup, dstApp, { recursive: true });
    fs.rmSync(appBackup, { recursive: true, force: true });
    console.log('[pack] restored app resources ->', dstApp);
  }
}

// 3.5) inject root-level config files into unpacked // 3.6) inject native launcher (win only) — moves all Electron runtime to core/, places C splash as qqqide.exe
function injectLauncher(unpacked) {
  if (!target.startsWith('win-')) { return; }

  // ★ 运行时状态文件禁入 r（2026-08-10）: engines/.versions.json + .downloads.json 是
  //   开发机组件安装状态（含 verified_at），打进 r 会与 versions.json 清单错配。
  //   新 r 组件版本由清单唯一决定，component-checker 首启全量重建（bundled 跳过下载）。
  const _engRuntime = path.join(appResourcesDir(unpacked) || '', 'engines');
  for (const _f of ['.versions.json', '.downloads.json']) {
    const _fp = path.join(_engRuntime, _f);
    if (fs.existsSync(_fp)) {
      fs.rmSync(_fp, { force: true });
      console.log('[pack] pruned runtime state: engines/' + _f);
    }
  }
  const launcherSrc = path.join(ROOT, 'launcher', 'qqqide.exe');
  if (!fs.existsSync(launcherSrc)) {
    console.warn('[pack] launcher binary not found, skipping:', launcherSrc);
    return;
  }
  const coreDir = path.join(unpacked, 'gh555.com');
  fs.mkdirSync(coreDir, { recursive: true });

  // ── 搬 Electron 运行时文件到 gh555.com/ ──
  const electronFiles = [
    // binary
    'electron.exe', 'qqqide.exe',
    // DLLs
    'd3dcompiler_47.dll', 'ffmpeg.dll', 'libEGL.dll', 'libGLESv2.dll',
    // Chromium resources
    'chrome_100_percent.pak', 'chrome_200_percent.pak', 'resources.pak',
    'snapshot_blob.bin', 'v8_context_snapshot.bin', 'icudtl.dat',
    // directories
    'locales', 'resources',
  ];
  for (const name of electronFiles) {
    const src = path.join(unpacked, name);
    const dst = path.join(coreDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.renameSync(src, dst);
    }
  }
  // rename whatever binary ended up in gh555.com/ to joker.exe
  const coreExe = path.join(coreDir, 'joker.exe');
  for (const candidate of ['electron.exe', 'qqqide.exe']) {
    const bin = path.join(coreDir, candidate);
    if (fs.existsSync(bin) && !fs.existsSync(coreExe)) {
      fs.renameSync(bin, coreExe);
      console.log('[pack] renamed ' + candidate + ' -> joker.exe');
      break;
    }
  }
  // ★ joker.exe 图标（2026-09-19）: 与 launcher/启动器同一图标资产（shell/icon.ico）。
  //   electron-builder 已给主 exe 应用 icon，但 manual assembly / 重命名路径需 rcedit 兜底。
  if (fs.existsSync(coreExe)) {
    const _rcedit = path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');
    const _icon = path.join(ROOT, 'shell', 'icon.ico');
    if (fs.existsSync(_rcedit) && fs.existsSync(_icon)) {
      const rj = cp.spawnSync(_rcedit, [coreExe, '--set-icon', _icon], { stdio: 'inherit' });
      console.log('[pack] joker.exe icon ' + (rj.status === 0 ? 'set' : 'FAILED'));
    }
  }
  console.log('[pack] moved Electron runtime -> gh555.com/');

  // ★ 唯一版本权威 = versions.json（2026-08-10 重构）
  //   版本 = 精确组件矩阵：id(清单编号) + launcher + shell + webapp + rank 快照。
  //   任何组件版本变更（含降级）只能通过发新 r（新 versions.json）完成。
  const versions = buildVersionsJson();
  const manifestJson = JSON.stringify(versions);
  fs.writeFileSync(path.join(coreDir, 'versions.json'), manifestJson, 'utf8');
  console.log('[pack] wrote versions.json =', manifestJson);

  // ★ 过渡兼容（2026-08-10 至客户端全量 ≥ 本版本）: 旧启动器残缺判定要求 next/.version 存在，
  //   新 r 必须双写 .version（旧启动器可交换）→ 新启动器不再读它。全量铺开后删除此行。
  fs.writeFileSync(path.join(coreDir, '.version'), APP_VERSION, 'utf8');
  console.log('[pack] wrote .version (transition compat) =', APP_VERSION);

  // ── 复制 C 启动器为根 qqqide.exe ──
  const launcherDst = path.join(unpacked, 'qqqide.exe');
  fs.cpSync(launcherSrc, launcherDst, { force: true });
  console.log('[pack] injected launcher -> qqqide.exe (' + fs.statSync(launcherSrc).size + 'B)');

  // ★ Bootstrap Config — 隐藏在 gh555.com/Data/ 下，不污染根目录
  const cfgSrc = path.join(ROOT, 'launcher', 'launcher-config.json');
  if (fs.existsSync(cfgSrc)) {
    const dataDir = path.join(coreDir, 'Data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.cpSync(cfgSrc, path.join(dataDir, 'launcher-config.json'), { force: true });
    console.log('[pack] injected launcher-config.json -> gh555.com/Data/');
  }

  // ★ 本地单元状态预注入 r（gh555.com/Data/units.json）: 全新安装首启即有本地状态
  //   → 第一次更新即可走增量（不必先全量 r 建立状态）。Data 不参与任何单元，随交换保留。
  //   必须在此注入（打包 payload 之前）—— buildUnits 在 r 组装之后才执行，届时已太迟。
  try {
    const luPath = path.join(coreDir, 'Data', 'units.json');
    fs.mkdirSync(path.dirname(luPath), { recursive: true });
    const lu = { id: APP_VERSION, units: {
      launcher: versions.launcher,
      core: ELECTRON_VERSION,
      app: versions.shell,
      'shell-out': versions.shell,
      webapp: versions.webapp,
    } };
    fs.writeFileSync(luPath, JSON.stringify(lu));
    console.log('[pack] injected Data/units.json (fresh-install unit state)');
  } catch (e) {
    console.warn('[pack] Data/units.json inject failed:', e.message);
  }

  // ★ factory_version — 出厂版本唯一注入点（wq-ping 读 userData/alphal/factory_version）
  //   保险库 = gh555.com/Data（交换守卫自动备份恢复）；升级时新包 Data 被用户 Data 覆盖
  //   → 已装用户保留首装版本（符合"首次上报后永不改"），全新安装拿到本包版本。
  //   2026-08-10：以 versions.json 的 id 为准（与左下角/启动器同一权威）。
  try {
    const fvDir = path.join(coreDir, 'Data', 'alphal');
    fs.mkdirSync(fvDir, { recursive: true });
    fs.writeFileSync(path.join(fvDir, 'factory_version'), APP_VERSION, 'utf8');
    console.log('[pack] injected factory_version =', APP_VERSION, '-> gh555.com/Data/alphal/');
  } catch (e) {
    console.warn('[pack] factory_version inject failed:', e.message);
  }
}

// ★ 唯一版本权威数据（2026-08-10）: versions.json 与单元清单共用同一对象，保证逐字一致
function buildVersionsJson() {
  let launcherVersion = 'unknown';
  try {
    // ★ 编译常量位 = launcher/launcher.h（启动器已拆成多 TU，版本与公钥都在共享头）
    const lc = fs.readFileSync(path.join(ROOT, 'launcher', 'launcher.h'), 'utf8');
    const lv = require('./launcher-meta').readLauncherVersion(lc);
    if (lv) launcherVersion = lv;
  } catch { }
  const rankSnapshot = {};
  try {
    const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'engines', 'manifest.json'), 'utf8'));
    if (man && man.components) {
      for (const [name, def] of Object.entries(man.components)) {
        if (def && typeof def.version === 'string') rankSnapshot[name] = def.version;
      }
    }
  } catch { }
  return {
    id: APP_VERSION,
    launcher: launcherVersion,
    shell: APP_VERSION,
    webapp: APP_VERSION,
    rank: rankSnapshot,
  };
}

function copyTreeExcluding(src, dst, excludes) {
  // excludes 支持多段路径（'resources/app'）→ 精确匹配相对路径，父目录递归、命中段整枝跳过
  const ex = (excludes || []).map(p => p.split('/').filter(Boolean).join('/'));
  function walk(s, d, rel) {
    fs.mkdirSync(d, { recursive: true });
    for (const ent of fs.readdirSync(s, { withFileTypes: true })) {
      const r = rel ? rel + '/' + ent.name : ent.name;
      if (ex.includes(r)) continue;
      const sp = path.join(s, ent.name);
      const dp = path.join(d, ent.name);
      if (ent.isDirectory()) walk(sp, dp, r);
      else fs.copyFileSync(sp, dp);
    }
  }
  walk(src, dst, '');
}

// ★ 单元增量传输产物（2026-08-10 B 方案）
//   哲学: 增量 = 纯传输优化，正确性零责任；版本权威仍是 versions.json（F33）。
//   单元 = 架构层目录（launcher/core/app/shell-out/webapp 固定 5 个），单元数不随
//   项目复杂度增长——新文件自动落入 core（gh555.com 根补集）或 app（resources/app 补集）。
//   engines/* 不参与增量（component-checker 独立按 manifest 管理，防覆盖组件升级）。
//   每个单元 = 7zCon.sfx + 7z（与 r 同机制），路径相对 gh555.com 根，解压进 gh555.com-next。
//   产物: dist-pack/qqqide-up/units.json + dist-pack/qqqide-up/u/{id}/*.7z（版本不可变，CDN 可缓存）
function buildUnits(unpacked, rFile) {
  if (!target.startsWith('win-')) return;
  const sz7 = find7z();
  if (!sz7) {
    // ★ 2026-08-11 早退清陈旧清单: find7z 失败静默返回时，旧 units.json (id≠当前版)
    //   残留 dist-pack/qqqide-up → 后续 q.py 发布读到旧清单但 u/{旧id}/ 已被重建清掉
    //   → 上传 WinError 3 半程 FATAL (0.2.360 发布事故)。清掉后 q.py 自动跳过增量。
    try {
      const staleU = path.join(ROOT, 'dist-pack', 'qqqide-up', 'units.json');
      if (fs.existsSync(staleU)) {
        const m = JSON.parse(fs.readFileSync(staleU, 'utf8'));
        if (m.id !== APP_VERSION) fs.rmSync(staleU, { force: true });
      }
    } catch (_) { }
    return;
  }
  const sfx = path.join(path.dirname(sz7), '7zCon.sfx');
  if (!fs.existsSync(sfx)) throw new Error('7zCon.sfx not found');

  const distRoot = path.join(ROOT, 'dist-pack');
  const upRoot = path.join(distRoot, 'qqqide-up');
  const unitDir = path.join(upRoot, 'u', APP_VERSION);
  const stageRoot = path.join(upRoot, '_stage');
  // ★ 2026-10-14 双平台发布互不侵犯: 整树清 upRoot 会连 mac 发布在途产物一起删——
  //   mac 发布（q.py --cli-mac）在 tarball 上传窗口（~30 分钟）之后才读 mac-units 上传，
  //   期间一次 Windows pack 即致 mac 发布 WinError 3 半程 FATAL（实锤：mac-units 被清）。
  //   Windows pack 只清 Windows 自产条目（u/_stage/units.*），保留 mac-units/mac.json*。
  const KEEP_ON_WIN_PACK = new Set(['mac-units', 'mac.json', 'mac.json.sig']);
  if (fs.existsSync(upRoot)) {
    for (const ent of fs.readdirSync(upRoot)) {
      if (KEEP_ON_WIN_PACK.has(ent)) continue;
      fs.rmSync(path.join(upRoot, ent), { recursive: true, force: true });
    }
  }
  fs.mkdirSync(unitDir, { recursive: true });

  const coreDir = path.join(unpacked, 'gh555.com');
  const appDir = path.join(coreDir, 'resources', 'app');
  const versions = buildVersionsJson();

  const units = [
    { name: 'launcher', rel: 'launcher-next.exe', version: versions.launcher,
      src: path.join(ROOT, 'launcher', 'qqqide.exe'), single: true, exclude: [] },
    { name: 'core', rel: '', version: ELECTRON_VERSION,
      src: coreDir, single: false, exclude: ['Data', 'versions.json', '.version', 'launcher-next.exe', 'resources/app'] },
    { name: 'app', rel: 'resources/app', version: versions.shell,
      src: appDir, single: false, exclude: ['shell-out', 'server-app', 'webapp', 'engines'] },
    { name: 'shell-out', rel: 'resources/app/shell-out', version: versions.shell,
      src: path.join(appDir, 'shell-out'), single: false, exclude: [] },
    { name: 'webapp', rel: 'resources/app/server-app', version: versions.webapp,
      src: path.join(appDir, 'server-app'), single: false, exclude: [] },
  ];

  const manifestUnits = [];
  const hashUnits = [];
  for (const u of units) {
    if (!fs.existsSync(u.src)) {
      console.warn('[pack] unit source missing, skipping:', u.name, u.src);
      continue;
    }
    const stage = path.join(stageRoot, u.name);
    const dstRoot = u.rel ? path.join(stage, ...u.rel.split('/').filter(Boolean)) : stage;
    if (u.single) {
      fs.mkdirSync(path.dirname(dstRoot), { recursive: true });
      fs.copyFileSync(u.src, dstRoot);
    } else {
      copyTreeExcluding(u.src, dstRoot, u.exclude);
      // ★ engines/node 门面例外同步（2026-09-26）：引擎树整体不参与增量（防覆盖组件升级
      //   静默回退），但 Node 门面是壳层配套静态资产、不由 component-checker 管理——
      //   不随 app 单元下发则存量增量用户永远缺失（0.3.398 实证：「内置 Node 未就绪」）。
      //   仅同步 node/ 目录；node-target.txt 运行时痕迹排除（开发机 Electron 路径禁入包）。
      if (u.name === 'app') {
        const ndSrc = path.join(appDir, 'engines', 'node');
        if (fs.existsSync(ndSrc)) {
          const ndDst = path.join(dstRoot, 'engines', 'node');
          fs.mkdirSync(ndDst, { recursive: true });
          let ndN = 0;
          for (const f of fs.readdirSync(ndSrc)) {
            if (f === 'node-target.txt') continue;
            fs.cpSync(path.join(ndSrc, f), path.join(ndDst, f));
            ndN++;
          }
          if (ndN) console.log('[pack] unit app: + engines/node facade (' + ndN + ' files)');
        }
      }
    }
    const arc = path.join(unitDir, u.name + '.7z');
    const r = cp.spawnSync(sz7, ['a', '-t7z', '-mx=9', '-md=64m', '-mmt=on', arc, '.'],
      { stdio: 'inherit', cwd: stage });
    if (r.status !== 0) throw new Error('unit 7z failed: ' + u.name);
    const sfxBlob = arc + '.sfx';
    cp.spawnSync('cmd', ['/c', 'copy', '/b', sfx, '+', arc, sfxBlob], { stdio: 'inherit' });
    fs.rmSync(arc);
    fs.renameSync(sfxBlob, arc);
    // ★ sha512 hex（2026-08-27 安全）: 客户端按已验签清单逐单元校验内容。
    //   ★ 2026-08-28 移出 units.json → units.hash.json sidecar: 128 字符 hash 撑爆
    //   C 解析器 127 字符上限（parseJsonString outSize-1）→ parseUnitObject 断流 →
    //   units manifest parse FAIL → 全量 178MB 死循环（全启动器受影响实锤）。
    //   units.json 内禁止任何 >127 字符字符串。
    const hash = crypto.createHash('sha512').update(fs.readFileSync(arc)).digest('hex');
    manifestUnits.push({
      name: u.name, rel: u.rel, version: u.version,
      bytes: fs.statSync(arc).size,
      file: `u/${APP_VERSION}/${u.name}.7z`,
    });
    hashUnits.push({ name: u.name, hash });
    console.log('[pack] unit:', u.name, '(' + (u.rel || '(root)') + ')',
      Math.round(fs.statSync(arc).size / 1024), 'KB');
  }
  fs.rmSync(stageRoot, { recursive: true, force: true });

  const manifest = { id: APP_VERSION, r_bytes: fs.statSync(rFile).size, versions, units: manifestUnits };
  fs.writeFileSync(path.join(upRoot, 'units.json'), JSON.stringify(manifest));
  // ★ 单元哈希 sidecar（2026-08-28）: 独立文件独立签名，新启动器验签后 overlay；
  //   老启动器无视此文件（其 units.json 解析恢复兼容）。
  fs.writeFileSync(path.join(upRoot, 'units.hash.json'),
    JSON.stringify({ id: APP_VERSION, units: hashUnits }));

  // ★ units 兼容性自检（2026-08-31，F26 hash 事故发布闸门）:
  //   模拟最老在野启动器（20260816.1，无 hash 分支）解析器——parseJsonString
  //   127 字符硬上限（i < outSize-1）：任何字符串 >127 字符 → 断流 → parse FAIL →
  //   全域回退全量 178MB 死循环。任何字段变更/加长必须过此闸门才能发布。
  {
    const bad = [];
    const walk = (o, kp) => {
      if (typeof o === 'string') {
        if (o.length > 127) bad.push((kp || '?') + '=' + o.length + ' chars');
      } else if (Array.isArray(o)) {
        o.forEach((v, i) => walk(v, kp + '[' + i + ']'));
      } else if (o && typeof o === 'object') {
        for (const k of Object.keys(o)) walk(o[k], kp ? kp + '.' + k : k);
      }
    };
    walk(manifest, '');
    if (bad.length) {
      console.error('[pack] FATAL: units.json 兼容性自检失败——老启动器 (20260816.1) 无法解析:');
      bad.forEach(b => console.error('  ', b));
      console.error('[pack] units.json 内禁任何 >127 字符字符串（铁律 §2.1，F26 hash 事故）');
      process.exit(1);
    }
    const hp = path.join(upRoot, 'units.hash.json');
    if (!fs.existsSync(hp)) {
      console.error('[pack] FATAL: units.hash.json sidecar 缺失');
      process.exit(1);
    }
    const h = JSON.parse(fs.readFileSync(hp, 'utf8'));
    for (const k of Object.keys(h)) {
      const hv = h[k];
      if (typeof hv === 'object' && hv.units) {
        for (const u of hv.units) {
          if (typeof u.hash !== 'string' || u.hash.length !== 128) {
            console.error('[pack] FATAL: sidecar hash ' + u.name + ' 非法 (' + String(u.hash).length + ' chars, 需 128)');
            process.exit(1);
          }
        }
      }
    }
    console.log('[pack] units 兼容性自检通过: 全部字符串 ≤127 字符, sidecar hash 128 字符');
  }

  console.log('[pack] units manifest:', manifest.id, manifestUnits.length, 'units, r_bytes =', manifest.r_bytes);
  console.log('[pack] units.hash.json sidecar:', hashUnits.length, 'hashes');
}

// 3.6b) inject VC runtime (app-local deployment) — assets/runtimes/win32-x64 → engines/vc_runtime/win32-x64
function injectVcRuntime(unpacked) {
  if (!target.startsWith('win-')) return;
  const src = path.join(ROOT, 'assets', 'runtimes', 'win32-x64');
  if (!fs.existsSync(src)) { console.warn('[pack] assets/runtimes/win32-x64 not found, skipping vc_runtime'); return; }
  const appDir = appResourcesDir(unpacked);
  if (!appDir || !fs.existsSync(appDir)) return;
  const dst = path.join(appDir, 'engines', 'vc_runtime', 'win32-x64');
  fs.mkdirSync(dst, { recursive: true });
  let n = 0;
  for (const f of fs.readdirSync(src)) {
    if (!/\.dll$/i.test(f)) continue;
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
    n++;
  }
  console.log('[pack] injected vc_runtime (' + n + ' DLLs, app-local deployment)');
}

// 3.6c) build vc_runtime CDN zip (disaster recovery source for component download)
function buildVcRuntimeZip() {
  if (!target.startsWith('win-')) return;
  const src = path.join(ROOT, 'assets', 'runtimes', 'win32-x64');
  if (!fs.existsSync(src)) return;
  const sz7 = find7z();
  if (!sz7) return;
  const out = path.join(path.join(ROOT, 'dist-pack'), 'vc_runtime-win32-x64.zip');
  if (fs.existsSync(out)) fs.rmSync(out);
  const r = cp.spawnSync(sz7, ['a', '-tzip', '-mx=9', '-mmt=on', out, '.'], { stdio: 'inherit', cwd: src });
  if (r.status !== 0) throw new Error('vc_runtime zip failed');
  console.log('[pack] vc_runtime zip:', path.basename(out), '(' + Math.round(fs.statSync(out).size / 1024 / 1024 * 10) / 10 + 'MB)');
}

// 3.7) prune unnecessary Electron baggage — slim the unpacked tree
function pruneElectron(unpacked) {
  if (!target.startsWith('win-')) { return; }

  // ── 法律文件（可删除或替换） ──
  const legalFiles = [
    'LICENSES.chromium.html',   // 6.5MB — Chromium 第三方许可，对最终用户无用
    'LICENSE.electron.txt',     // 1KB — Electron 许可，应被自有许可替代
  ];
  for (const f of legalFiles) {
    const p = path.join(unpacked, f);
    if (fs.existsSync(p)) {
      fs.rmSync(p);
      console.log('[pack] pruned', f);
    }
  }

  // 替换为项目自有许可
  const projLicense = path.join(ROOT, 'LICENSE');
  if (fs.existsSync(projLicense) && fs.statSync(projLicense).size > 100) {
    fs.cpSync(projLicense, path.join(unpacked, 'LICENSE'), { force: true });
    console.log('[pack] injected LICENSE');
  }

  // ── 只保留中英文语言包（55→2，省~25MB） ──
  // ★ injectLauncher 已把 locales/ 搬进 gh555.com/，修剪必须跟进去
  const locDir = path.join(unpacked, 'gh555.com', 'locales');
  if (fs.existsSync(locDir)) {
    const keep = new Set(['en-US.pak', 'zh-CN.pak']);
    for (const f of fs.readdirSync(locDir)) {
      if (!keep.has(f)) {
        fs.rmSync(path.join(locDir, f));
      }
    }
    console.log('[pack] pruned locales -> en-US + zh-CN only');
  }

  // ── 不必要 DLL ──
  // vk_swiftshader* : 软件 Vulkan 回退，有 D3D/ANGLE 兜底，安全删除省 5MB
  // vulkan-1.dll    : Vulkan Loader，非必要
  const delDlls = [
    'vk_swiftshader.dll',
    'vk_swiftshader_icd.json',
    'vulkan-1.dll',
  ];
  for (const f of delDlls) {
    const p = path.join(unpacked, f);
    if (fs.existsSync(p)) {
      const sz = fs.statSync(p).size;
      fs.rmSync(p);
      console.log('[pack] pruned', f, '(' + Math.round(sz / 1024) + 'KB)');
    }
  }
}

// 3.8) prune node_modules in the app — remove dev-only / unused subdirectories
function pruneNodeModules(unpacked) {
  if (!target.startsWith('win-')) { return; }
  const appDir = appResourcesDir(unpacked);
  if (!appDir || !fs.existsSync(appDir)) { return; }
  const nmDir = path.join(appDir, 'node_modules');

  // monaco-editor/dev/ — development build, never used at runtime
  const monacoDev = path.join(nmDir, 'monaco-editor', 'dev');
  if (fs.existsSync(monacoDev)) {
    fs.rmSync(monacoDev, { recursive: true, force: true });
    console.log('[pack] pruned monaco-editor/dev/');
  }
  // monaco-editor/esm/ — ESM source (~18MB), never used at runtime
  const monacoEsm = path.join(nmDir, 'monaco-editor', 'esm');
  if (fs.existsSync(monacoEsm)) {
    fs.rmSync(monacoEsm, { recursive: true, force: true });
    console.log('[pack] pruned monaco-editor/esm/ (18MB)');
  }
  // monaco-editor/min-maps/ — source maps (~12MB), never used at runtime
  const monacoMaps = path.join(nmDir, 'monaco-editor', 'min-maps');
  if (fs.existsSync(monacoMaps)) {
    fs.rmSync(monacoMaps, { recursive: true, force: true });
    console.log('[pack] pruned monaco-editor/min-maps/ (12MB)');
  }

  // sql.js — keep only sql-wasm.js + worker.sql-wasm.js + sql-wasm.wasm (~2MB);
  // drop debug builds + asm fallback + zipped archives (~17MB)
  const sqlDist = path.join(nmDir, 'sql.js', 'dist');
  if (fs.existsSync(sqlDist)) {
    const keepSql = new Set(['sql-wasm.js', 'sql-wasm.wasm', 'worker.sql-wasm.js', 'package.json']);
    let sqlBytes = 0;
    for (const f of fs.readdirSync(sqlDist)) {
      if (!keepSql.has(f)) {
        const fp = path.join(sqlDist, f);
        if (fs.statSync(fp).isFile()) { sqlBytes += fs.statSync(fp).size; }
        fs.rmSync(fp, { recursive: true, force: true });
      }
    }
    console.log('[pack] pruned sql.js (kept 3 files, saved ' + Math.round(sqlBytes / 1024 / 1024) + 'MB)');
  }

  // rcedit — dev-only Windows resource editor, never used at runtime (~2.2MB)
  const rceditDir = path.join(nmDir, 'rcedit');
  if (fs.existsSync(rceditDir)) {
    fs.rmSync(rceditDir, { recursive: true, force: true });
    console.log('[pack] pruned rcedit/ (dev-only, 2.2MB)');
  }
}

// 3.9) prune engine binaries — keep only target-platform + bundled components
function pruneEngines(unpacked) {
  const appDir = appResourcesDir(unpacked);
  if (!appDir || !fs.existsSync(appDir)) { return; }
  const engDir = path.join(appDir, 'engines');
  if (!fs.existsSync(engDir)) { return; }

  // Helper: recursive dir size (for logging)
  function dirSize(d) {
    let sz = 0;
    try {
      for (const f of fs.readdirSync(d)) {
        const fp = path.join(d, f);
        try { sz += fs.statSync(fp).isDirectory() ? dirSize(fp) : fs.statSync(fp).size; } catch {}
      }
    } catch {}
    return sz;
  }

  // Platform key mapping: target → manifest platform key
  const targetPk = target.startsWith('win-') ? 'win32-x64' :
    target.startsWith('linux-') ? 'linux-x64' :
    target.startsWith('mac-') && target.endsWith('arm64') ? 'darwin-arm64' :
    target.startsWith('mac-') ? 'darwin-x64' : null;

  // ── ① Read manifest to know bundled/non-bundled components ──
  const manifestPath = path.join(engDir, 'manifest.json');
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch {}

  // ── ①b Integrity gate: bundled min_size_mb assertion (git=250MB portable, win targets).
  //    防半成品组件被打进绿色包 → 客户端首启 bundled 检查骗不过 → 闪 SFX 解压窗口 + 重下重装循环 (F19 事故实锤)。
  //    linux/mac 目标 git 为 MinGit 形态 (~12-15MB)，min_size_mb 仅对 win 生效。
  if (manifest && manifest.components && target.startsWith('win-')) {
    for (const [name, def] of Object.entries(manifest.components)) {
      if (!def.bundled || !def.min_size_mb) continue;
      const compDir = path.join(engDir, def.install_to || name);
      if (!fs.existsSync(compDir)) {
        throw new Error('[pack] FATAL: bundled component ' + name + ' missing at ' + compDir + ' — refusing to pack broken green zip');
      }
      const sz = dirSize(compDir);
      const minMB = def.min_size_mb;
      if (sz < minMB * 1024 * 1024) {
        throw new Error('[pack] FATAL: bundled component ' + name + ' incomplete: ' + Math.round(sz / 1048576) + 'MB < min_size_mb=' + minMB + 'MB — restore full component before packing (F19: semi-broken git in zip → client boot loops with SFX window)');
      }
      console.log('[pack] integrity OK: ' + name + ' ' + Math.round(sz / 1048576) + 'MB >= ' + minMB + 'MB');
    }
  }

  // ── ①c Apply manifest prune list for bundled components (e.g. git portable GUI garbage + docs)
  //     Same logic as component-checker.ts runtime prune — keeps green pack slim
  if (manifest && manifest.components) {
    for (const [name, def] of Object.entries(manifest.components)) {
      if (!def.bundled || !def.prune || !def.prune.length) continue;
      const compDir = path.join(engDir, def.install_to || name);
      if (!fs.existsSync(compDir)) continue;
      for (const rel of def.prune) {
        const p = path.join(compDir, rel);
        if (!fs.existsSync(p)) { continue; }
        try {
          fs.rmSync(p, { recursive: true, force: true });
          console.log('[pack] pruned ' + name + '/' + rel);
        } catch (e) {}
      }
    }
  }

  // ── ② Remove non-bundled component directories (e.g. ffprobe — rank1 bg_download) ──
  if (manifest && manifest.components) {
    for (const [name, def] of Object.entries(manifest.components)) {
      if (def.bundled) continue;
      const compDir = path.join(engDir, def.install_to || name);
      if (fs.existsSync(compDir)) {
        const sz = dirSize(compDir);
        fs.rmSync(compDir, { recursive: true, force: true });
        console.log('[pack] pruned non-bundled component: ' + name + ' (' + Math.round(sz / 1024 / 1024) + 'MB)');
      }
      // Also check platform-subdir layout
      if (def._platform_subdir && def.install_to) {
        const platCompDir = path.join(engDir, def.install_to);
        if (fs.existsSync(platCompDir)) {
          const sz = dirSize(platCompDir);
          fs.rmSync(platCompDir, { recursive: true, force: true });
          console.log('[pack] pruned non-bundled component: ' + name + ' (' + Math.round(sz / 1024 / 1024) + 'MB)');
        }
      }
    }
  }

  // ── ③ For bundled _platform_subdir components, keep only target platform ──
  if (targetPk && manifest && manifest.components) {
    for (const [name, def] of Object.entries(manifest.components)) {
      if (!def.bundled || !def._platform_subdir) continue;
      const compDir = path.join(engDir, def.install_to || name);
      if (!fs.existsSync(compDir)) continue;
      for (const sub of fs.readdirSync(compDir)) {
        const subDir = path.join(compDir, sub);
        try { if (!fs.statSync(subDir).isDirectory()) continue; } catch { continue; }
        if (sub !== targetPk) {
          const sz = dirSize(subDir);
          fs.rmSync(subDir, { recursive: true, force: true });
          console.log('[pack] pruned cross-platform ' + name + '/' + sub + ' (' + Math.round(sz / 1024 / 1024) + 'MB)');
        }
      }
    }
  }

  // ── ④ Defense: remove ffprobe from ffmpeg dirs (shouldn't exist after split, but belt-and-suspenders) ──
  const ffmpegDir = path.join(engDir, 'ffmpeg');
  if (fs.existsSync(ffmpegDir)) {
    const ffprobeNames = process.platform === 'win32' ? ['ffprobe.exe'] : ['ffprobe'];
    for (const fn of ffprobeNames) {
      function walkRm(d) {
        try {
          for (const f of fs.readdirSync(d)) {
            const fp = path.join(d, f);
            if (f === fn) { fs.rmSync(fp); console.log('[pack] pruned stray ffprobe from ffmpeg: ' + fp); continue; }
            try { if (fs.statSync(fp).isDirectory()) walkRm(fp); } catch {}
          }
        } catch {}
      }
      walkRm(ffmpegDir);
    }
  }

  // ── ⑤ Legacy: non-target-platform root engine binaries ──
  const nonTgtRoot = [];
  if (target.startsWith('win-')) { nonTgtRoot.push('ghrun'); }
  else if (target.startsWith('linux-')) { nonTgtRoot.push('watchdog.exe', 'ghrun.exe'); }
  else if (target.startsWith('mac-')) { nonTgtRoot.push('watchdog.exe', 'ghrun.exe'); }

  // Cross-platform ripgrep
  const rgDir = path.join(engDir, 'ripgrep');
  const tgtPk2 = targetPk; // reuse
  let stripped = 0;
  if (fs.existsSync(rgDir)) {
    const keepRg = tgtPk2 === 'win32-x64' ? 'rg.exe' : 'rg';
    for (const f of fs.readdirSync(rgDir)) {
      const fp = path.join(rgDir, f);
      try { if (fs.statSync(fp).isDirectory()) continue; } catch { continue; }
      if (f !== keepRg && !f.startsWith('.')) {
        stripped += fs.statSync(fp).size;
        fs.rmSync(fp);
      }
    }
  }
  for (const f of nonTgtRoot) {
    const fp = path.join(engDir, f);
    if (fs.existsSync(fp)) { stripped += fs.statSync(fp).size; fs.rmSync(fp); }
  }
  if (stripped > 0) {
    console.log('[pack] pruned non-target engines (' + Math.round(stripped / 1024 / 1024) + 'MB)');
  }

  // ── ⑥b TTS 资产全是运行期按需下载（引擎 + 声音包 + rtf.json 本机实测表）—— 禁入包
  const ttsDir = path.join(engDir, 'tts');
  if (fs.existsSync(ttsDir)) {
    const sz = dirSize(ttsDir);
    fs.rmSync(ttsDir, { recursive: true, force: true });
    console.log('[pack] pruned engines/tts on-demand assets (' + Math.round(sz / 1048576) + 'MB)');
  }

  // ── ⑥ Node facade guard (2026-09-26): engines/node = 壳层「系统 Node 解释器」配套静态资产。
  //   ① 运行时痕迹 node-target.txt（壳层 apply 写入的运行中 Electron 路径）禁入任何发布包——
  //      dev 树残留曾随 r 出厂（0.3.398 事故：开发机路径泄漏 + 客户端无用双份）。
  //   ② 门面本体必须存在，缺失拒包（防打包机 dev 树不完整时静默出残缺包 →
  //      客户端「做系统 Node 解释器」报「内置 Node 未就绪」；重建见 launcher/node-facade.c）。
  const ndDir = path.join(engDir, 'node');
  const ndTrace = path.join(ndDir, 'node-target.txt');
  if (fs.existsSync(ndTrace)) { fs.rmSync(ndTrace); console.log('[pack] pruned engines/node/node-target.txt (runtime trace)'); }
  const ndBin = path.join(ndDir, target.startsWith('win-') ? 'node.exe' : 'node');
  if (!fs.existsSync(ndBin)) {
    throw new Error('[pack] FATAL: ' + ndBin + ' missing — Node facade is a required engine-side static asset. Rebuild (see launcher/node-facade.c header): gcc -O2 -s -static -finput-charset=UTF-8 -fwide-exec-charset=UTF-16LE -o engines/node/node.exe launcher/node-facade.c -luser32');
  }
}

// 3.9b) ★ mac engine platform swap (2026-09-14): a mac package must ship mac
//   binaries for python/git/ripgrep/ghrun — dev engines/ hold win (+ a stray
//   linux) builds. python/git come from the cross-build cache
//   (shell-build/build-mac-cross.py), ripgrep + ghrun/watchdog already live
//   in-repo. Refuse to pack when any is missing (half-swapped package is
//   worse than no package).
function swapEnginesForMac(unpacked) {
  if (!target.startsWith('mac-')) { return; }
  const appDir = appResourcesDir(unpacked);
  if (!appDir) { throw new Error('[pack] mac: app resources dir not found'); }
  const engDir = path.join(appDir, 'engines');
  const platKey = target.endsWith('arm64') ? 'darwin-arm64' : 'darwin-x64';
  const arch = target.endsWith('arm64') ? 'arm64' : 'x64';
  const crossRoot = path.join(ROOT, 'dist-pack', 'cross');
  const need = [];

  // runtime state files must never ship (mirrors win injectLauncher prune)
  for (const f of ['.versions.json', '.downloads.json']) {
    const p = path.join(engDir, f);
    if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); console.log('[pack] mac: pruned runtime state engines/' + f); }
  }

  // ── python: win embed -> pb-s mac tree (cross cache) ──
  {
    const dst = path.join(engDir, 'python');
    const src = path.join(crossRoot, 'python-' + platKey);
    const zipAlt = path.join(ROOT, 'dist-pack', 'python-' + platKey + '.zip');
    fs.rmSync(dst, { recursive: true, force: true });
    if (fs.existsSync(src)) {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
      console.log('[pack] mac: engines/python <- cross cache (' + platKey + ')');
    } else if (fs.existsSync(zipAlt)) {
      run('python', [path.join(ROOT, 'shell-build', '_unzip_mac.py'), zipAlt, dst]);
      console.log('[pack] mac: engines/python <- ' + path.basename(zipAlt));
    } else {
      need.push('python — run: python shell-build/build-mac-cross.py python');
    }
  }

  // ── git: win PortableGit -> mac build (cross cache) ──
  {
    const dst = path.join(engDir, 'git');
    const src = path.join(crossRoot, 'git-' + platKey);
    fs.rmSync(dst, { recursive: true, force: true });
    if (fs.existsSync(src)) {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
      console.log('[pack] mac: engines/git <- cross cache (' + platKey + ')');
    } else {
      need.push('git — run: python shell-build/build-mac-cross.py git');
    }
  }

  // ── ripgrep: pick the mac binary, drop everything else ──
  {
    const dst = path.join(engDir, 'ripgrep');
    const srcBin = path.join(dst, 'rg-mac-' + arch);
    if (fs.existsSync(srcBin)) {
      const keep = path.join(dst, 'rg');
      if (fs.existsSync(keep)) { fs.rmSync(keep, { force: true }); }
      fs.renameSync(srcBin, keep);
      for (const f of fs.readdirSync(dst)) {
        if (f !== 'rg' && !f.startsWith('.')) { fs.rmSync(path.join(dst, f), { recursive: true, force: true }); }
      }
      console.log('[pack] mac: engines/ripgrep -> rg (' + arch + ', mach-o)');
    } else {
      need.push('ripgrep — missing engines/ripgrep/rg-mac-' + arch);
    }
  }

  // ── ghrun + watchdog: mach-o from engines/ci ──
  {
    for (const bin of ['ghrun', 'watchdog']) {
      const src = path.join(ROOT, 'engines', 'ci', 'ghrun-mac-' + arch, bin);
      const dst = path.join(engDir, bin);
      if (fs.existsSync(src)) {
        if (fs.existsSync(dst)) { fs.rmSync(dst, { force: true }); }
        fs.cpSync(src, dst);
        console.log('[pack] mac: engines/' + bin + ' <- ci (' + arch + ')');
      } else {
        need.push(bin + ' — missing ' + src);
      }
    }
  }

  // ── 残留清扫: host-python pyc（win 3.8 编译产物，毒化 mac 树）+ vc_runtime（win 专属组件，mac 恒为垃圾）──
  {
    let junk = 0;
    for (const j of [path.join(engDir, '__pycache__'), path.join(appDir, 'shell-out', '__pycache__')]) {
      if (fs.existsSync(j)) { fs.rmSync(j, { recursive: true, force: true }); junk++; }
    }
    // webapp 树内 __pycache__ 清扫（goods 在开发机跑过 → 源目录带 cpython-38 pyc，内嵌开发机路径，
    // 随 webapp 入包 = 路径泄漏 + 垃圾；mac 运行时为 3.11，38 的 pyc 纯死重）
    {
      const walkPyc = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (!e.isDirectory()) { continue; }
          const fp = path.join(dir, e.name);
          if (e.name === '__pycache__') {
            fs.rmSync(fp, { recursive: true, force: true });
            junk++;
          } else {
            walkPyc(fp);
          }
        }
      };
      walkPyc(path.join(appDir, 'webapp'));
    }
    const vcDir = path.join(engDir, 'vc_runtime');
    if (fs.existsSync(vcDir)) {
      fs.rmSync(vcDir, { recursive: true, force: true });
      console.log('[pack] mac: pruned engines/vc_runtime (win-only component)');
      junk++;
    }
    if (junk) { console.log('[pack] mac: junk cleanup (' + junk + ' items)'); }
  }

  // ── manifest 剪枝: vc_runtime 是 win-only 组件（无 darwin srcs）——留在清单里会让
  //    component-checker 每次启动空转一遍下载尝试（no sources → CDN recovery FAILED 噪声）。
  {
    const mfPath = path.join(engDir, 'manifest.json');
    if (fs.existsSync(mfPath)) {
      try {
        const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
        let pruned = false;
        if (mf.components && mf.components.vc_runtime) { delete mf.components.vc_runtime; pruned = true; }
        if (Array.isArray(mf.rank0)) {
          const n0 = mf.rank0.length;
          mf.rank0 = mf.rank0.filter(x => x !== 'vc_runtime');
          if (mf.rank0.length !== n0) { pruned = true; }
        }
        if (pruned) {
          fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2));
          console.log('[pack] mac: manifest pruned vc_runtime (win-only)');
        }
      } catch (e) { console.log('[pack] mac: manifest prune skipped: ' + e.message); }
    }
  }

  if (need.length) {
    throw new Error('[pack] FATAL: mac package is missing cross-platform engines:\n  - ' + need.join('\n  - '));
  }
}

// 3.9b-linux) ★ linux engine platform swap (2026-10-05): a linux package must ship
//   linux binaries for python/git/ripgrep/ghrun/watchdog — dev engines/ hold win
//   builds. python/git come from the cross-build cache
//   (shell-build/build-mac-cross.py --os=linux), ripgrep + ghrun/watchdog already
//   live in-repo. Refuse to pack when any is missing (half-swapped package is
//   worse than no package).
function swapEnginesForLinux(unpacked) {
  if (!target.startsWith('linux-')) { return; }
  const appDir = appResourcesDir(unpacked);
  if (!appDir) { throw new Error('[pack] linux: app resources dir not found'); }
  const engDir = path.join(appDir, 'engines');
  const platKey = 'linux-x64';       // 首发仅 x64（arm64 资产后续按需补）
  const crossRoot = path.join(ROOT, 'dist-pack', 'cross');
  const need = [];

  // runtime state files must never ship (mirrors win/mac prune)
  for (const f of ['.versions.json', '.downloads.json']) {
    const p = path.join(engDir, f);
    if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); console.log('[pack] linux: pruned runtime state engines/' + f); }
  }

  // ── python: win embed -> pb-s linux tree (cross cache) ──
  {
    const dst = path.join(engDir, 'python');
    const src = path.join(crossRoot, 'python-' + platKey);
    const zipAlt = path.join(ROOT, 'dist-pack', 'python-' + platKey + '.zip');
    fs.rmSync(dst, { recursive: true, force: true });
    if (fs.existsSync(src)) {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
      console.log('[pack] linux: engines/python <- cross cache (' + platKey + ')');
    } else if (fs.existsSync(zipAlt)) {
      run('python', [path.join(ROOT, 'shell-build', '_unzip_mac.py'), zipAlt, dst]);
      console.log('[pack] linux: engines/python <- ' + path.basename(zipAlt));
    } else {
      need.push('python — run: python shell-build/build-mac-cross.py python --os=linux');
    }
  }

  // ── git: win PortableGit -> linux build (cross cache) ──
  {
    const dst = path.join(engDir, 'git');
    const src = path.join(crossRoot, 'git-' + platKey);
    fs.rmSync(dst, { recursive: true, force: true });
    if (fs.existsSync(src)) {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
      console.log('[pack] linux: engines/git <- cross cache (' + platKey + ')');
    } else {
      need.push('git — run: python shell-build/build-mac-cross.py git --os=linux');
    }
  }

  // ── ripgrep: pick the linux binary, drop everything else ──
  {
    const dst = path.join(engDir, 'ripgrep');
    const srcBin = path.join(dst, 'rg-linux-x64');
    if (fs.existsSync(srcBin)) {
      const keep = path.join(dst, 'rg');
      if (fs.existsSync(keep)) { fs.rmSync(keep, { force: true }); }
      fs.renameSync(srcBin, keep);
      for (const f of fs.readdirSync(dst)) {
        if (f !== 'rg' && !f.startsWith('.')) { fs.rmSync(path.join(dst, f), { recursive: true, force: true }); }
      }
      console.log('[pack] linux: engines/ripgrep -> rg (x64, elf)');
    } else {
      need.push('ripgrep — missing engines/ripgrep/rg-linux-x64');
    }
  }

  // ── ghrun + watchdog: elf from engines/ci ──
  {
    for (const bin of ['ghrun', 'watchdog']) {
      const src = path.join(ROOT, 'engines', 'ci', 'ghrun-linux-x64', bin);
      const dst = path.join(engDir, bin);
      if (fs.existsSync(src)) {
        if (fs.existsSync(dst)) { fs.rmSync(dst, { force: true }); }
        fs.cpSync(src, dst);
        console.log('[pack] linux: engines/' + bin + ' <- ci (x64)');
      } else {
        need.push(bin + ' — missing ' + src);
      }
    }
    // 跨平台 CI 原料（构建期源码）不进 linux 包
    const ciDir = path.join(engDir, 'ci');
    if (fs.existsSync(ciDir)) { fs.rmSync(ciDir, { recursive: true, force: true }); console.log('[pack] linux: pruned engines/ci (build-time sources)'); }
  }

  // ── 残留清扫: pyc + vc_runtime（win 专属）+ webapp pyc ──
  {
    let junk = 0;
    for (const j of [path.join(engDir, '__pycache__'), path.join(appDir, 'shell-out', '__pycache__')]) {
      if (fs.existsSync(j)) { fs.rmSync(j, { recursive: true, force: true }); junk++; }
    }
    {
      const walkPyc = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (!e.isDirectory()) { continue; }
          const fp = path.join(dir, e.name);
          if (e.name === '__pycache__') {
            fs.rmSync(fp, { recursive: true, force: true });
            junk++;
          } else {
            walkPyc(fp);
          }
        }
      };
      walkPyc(path.join(appDir, 'webapp'));
    }
    const vcDir = path.join(engDir, 'vc_runtime');
    if (fs.existsSync(vcDir)) {
      fs.rmSync(vcDir, { recursive: true, force: true });
      console.log('[pack] linux: pruned engines/vc_runtime (win-only component)');
      junk++;
    }
    if (junk) { console.log('[pack] linux: junk cleanup (' + junk + ' items)'); }
  }

  // ── manifest 剪枝: vc_runtime 是 win-only 组件（无 linux srcs）——留在清单里会让
  //    component-checker 每次启动空转一遍下载尝试（no sources → CDN recovery FAILED 噪声）。
  {
    const mfPath = path.join(engDir, 'manifest.json');
    if (fs.existsSync(mfPath)) {
      try {
        const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
        let pruned = false;
        if (mf.components && mf.components.vc_runtime) { delete mf.components.vc_runtime; pruned = true; }
        if (Array.isArray(mf.rank0)) {
          const n0 = mf.rank0.length;
          mf.rank0 = mf.rank0.filter(x => x !== 'vc_runtime');
          if (mf.rank0.length !== n0) { pruned = true; }
        }
        if (pruned) {
          fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2));
          console.log('[pack] linux: manifest pruned vc_runtime (win-only)');
        }
      } catch (e) { console.log('[pack] linux: manifest prune skipped: ' + e.message); }
    }
  }

  if (need.length) {
    throw new Error('[pack] FATAL: linux package is missing cross-platform engines:\n  - ' + need.join('\n  - '));
  }
}

// 3.9b2) externalizeLinuxBundle — engines 移出程序目录（2026-10-05）
//   动机: 升级换装只动程序文件（binary/resources），数据与组件（qqqide-data）原地保留；
//   与 mac 的 externalizeMacBundle 同构（mac 另有签名封条约束；linux 为升级/备份一致性）。
//   布局: {unpacked}/qqqide-data/engines（实体）
//         resources/app/engines → ../../qqqide-data/engines（相对 symlink，上溯 2 级 = 容器根）
function externalizeLinuxBundle(unpacked) {
  if (!target.startsWith('linux-')) { return; }
  const appDir = appResourcesDir(unpacked);
  if (!appDir) { throw new Error('[pack] linux: app resources dir not found'); }
  const engSrc = path.join(appDir, 'engines');
  const hostDir = path.join(unpacked, 'qqqide-data');
  const engDst = path.join(hostDir, 'engines');

  if (!fs.existsSync(engSrc) || !fs.statSync(engSrc).isDirectory()) {
    throw new Error('[pack] linux: engines missing before externalize');
  }
  if (fs.existsSync(engDst)) { fs.rmSync(engDst, { recursive: true, force: true }); }
  fs.mkdirSync(hostDir, { recursive: true });
  fs.renameSync(engSrc, engDst);

  fs.symlinkSync('../../qqqide-data/engines', engSrc, 'dir');
  console.log('[pack] linux: engines externalized -> qqqide-data/engines (+ relative symlink)');

  // factory_version 注入外置 Data（全新安装读它；已装用户换装时旧 Data 保留不覆盖）
  try {
    const fvDir = path.join(hostDir, 'Data', 'alphal');
    fs.mkdirSync(fvDir, { recursive: true });
    fs.writeFileSync(path.join(fvDir, 'factory_version'), APP_VERSION, 'utf8');
    console.log('[pack] linux: injected factory_version -> qqqide-data/Data/alphal/');
  } catch (e) {
    console.warn('[pack] linux: factory_version inject failed:', e.message);
  }
}

// 3.9c2) writeLinuxLaunchers — linux 一键启动脚本 + 桌面集成 + 使用说明（2026-10-05）
//   首次启动.sh: chrome-sandbox setuid 修复（tar 非 root 解压必丢 setuid 位）→ userns 探测
//     → 降级 --no-sandbox；然后启动。安装桌面图标.sh: .desktop + 图标落 ~/.local/share。
//   安装输入权限.sh: udev uaccess 规则安装（全局热键读 /dev/input 所需；一次性；幂等）。
//     Wayland 会话下 X11 监听器对 Wayland 原生窗口获焦时的按键失聪——内核级按键源是唯一可靠形态。
function writeLinuxLaunchers(unpacked) {
  if (!target.startsWith('linux-')) { return; }
  const firstSh = [
    '#!/bin/bash',
    '# qqqide linux 启动 — 沙箱权限修复 + 启动',
    '# 用法：终端运行 ./首次启动.sh；或在文件管理器中双击（选“运行”/“在终端中运行”）',
    'cd "$(dirname "$0")" || exit 1',
    '',
    '# 0) 系统依赖（Qt xcb 平台库——goods 图形组件必需；缺则窗口/剪贴板组件无法启动）',
    'if ! ldconfig -p 2>/dev/null | grep -q libxcb-cursor; then',
    '  echo "[0] 安装系统依赖 libxcb-cursor0（需要一次管理员密码）..."',
    '  sudo apt-get install -y libxcb-cursor0 2>/dev/null || echo "      跳过（若组件异常请手动安装 xcb-util-cursor 系软件包）"',
    'fi',
    '',
    'SANDBOX="$PWD/chrome-sandbox"',
    'SANDBOX_OK=0',
    '',
    '# 1) setuid root（Chromium SUID 沙箱标准形态）——tar 非 root 解压会丢 setuid 位，需一次落权',
    'if [ -u "$SANDBOX" ]; then',
    '  SANDBOX_OK=1',
    'else',
    '  echo "[1/2] 修复浏览器沙箱权限（需要一次管理员密码；已授权则自动跳过）..."',
    '  if sudo -n chown root:root "$SANDBOX" 2>/dev/null && sudo -n chmod 4755 "$SANDBOX" 2>/dev/null; then',
    '    SANDBOX_OK=1',
    '  elif [ -t 0 ] || [ -t 1 ]; then',
    '    if sudo chown root:root "$SANDBOX" 2>/dev/null && sudo chmod 4755 "$SANDBOX" 2>/dev/null; then',
    '      SANDBOX_OK=1',
    '    fi',
    '  fi',
    '  if [ $SANDBOX_OK -eq 1 ]; then echo "      沙箱 OK"; else echo "      未设置 setuid（无管理员权限或已取消）"; fi',
    'fi',
    '',
    '# 2) 沙箱不可用 → 内核 userns 探测；再不可用 → 降级 --no-sandbox（功能完整，沙箱保护降级）',
    'LAUNCH_ARGS=()',
    'if [ $SANDBOX_OK -ne 1 ]; then',
    '  if command -v unshare >/dev/null 2>&1 && unshare -U true 2>/dev/null; then',
    '    echo "[2/2] 使用内核 userns 沙箱"',
    '  else',
    '    echo "[2/2] 沙箱不可用 → 以降级模式启动（--no-sandbox）"',
    '    LAUNCH_ARGS+=(--no-sandbox)',
    '  fi',
    'else',
    '  echo "[2/2] 启动 qqqide..."',
    'fi',
    '',
    '# 3) 桌面集成（首启自动；已装且路径一致则秒过）——应用菜单条目 + 图标主题 + 桌面快捷方式',
    'if [ ! -f "$HOME/.local/share/applications/qqqide.desktop" ] || ! grep -qF "$PWD" "$HOME/.local/share/applications/qqqide.desktop" 2>/dev/null; then',
    '  bash "$PWD/安装桌面图标.sh" >/dev/null 2>&1 || true',
    'fi',
    '',
    '# 4) 输入设备权限（全局热键：编队召回 / 窗口布局 3W 3X）——一次性 udev 规则；已就绪则秒过',
    'bash "$PWD/安装输入权限.sh" || true',
    '',
    'if [ -t 0 ] || [ -t 1 ]; then',
    '  exec ./qqqide "${LAUNCH_ARGS[@]}" "$@"',
    'else',
    '  setsid ./qqqide "${LAUNCH_ARGS[@]}" "$@" >/dev/null 2>&1 < /dev/null &',
    '  echo "已启动（本窗口可关闭）"',
    'fi',
    ''
  ].join('\n');
  const installSh = [
    '#!/bin/bash',
    '# 桌面集成——把 qd (qqqide) 加入应用菜单 + 图标主题 + 桌面快捷方式（幂等，可反复运行）',
    'cd "$(dirname "$0")" || exit 1',
    'APPDIR="$PWD"',
    '',
    'mkdir -p "$HOME/.local/share/applications"',
    'sed "s|__APPDIR__|$APPDIR|g" "$APPDIR/qqqide.desktop" > "$HOME/.local/share/applications/qqqide.desktop"',
    '',
    '# 图标主题（多尺寸——应用菜单 / 任务栏 / 任务切换器按需取用）',
    'if [ -d "$APPDIR/icons" ]; then',
    '  for f in "$APPDIR"/icons/*.png; do',
    '    [ -f "$f" ] || continue',
    '    s=$(basename "$f" .png)',
    '    mkdir -p "$HOME/.local/share/icons/hicolor/${s}x${s}/apps"',
    '    cp -f "$f" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/qqqide.png"',
    '  done',
    'elif [ -f "$APPDIR/qqqide.png" ]; then',
    '  mkdir -p "$HOME/.local/share/icons/hicolor/256x256/apps"',
    '  cp -f "$APPDIR/qqqide.png" "$HOME/.local/share/icons/hicolor/256x256/apps/qqqide.png"',
    'fi',
    'command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1',
    'command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" 2>/dev/null',
    '',
    '# 桌面快捷方式（GNOME 需 trusted 标记才可双击启动；失败静默降级）',
    'DESK=$(xdg-user-dir DESKTOP 2>/dev/null); [ -n "$DESK" ] || DESK="$HOME/Desktop"',
    'if [ -d "$DESK" ]; then',
    '  sed "s|__APPDIR__|$APPDIR|g" "$APPDIR/qqqide.desktop" > "$DESK/qqqide.desktop"',
    '  chmod +x "$DESK/qqqide.desktop" 2>/dev/null',
    '  command -v gio >/dev/null 2>&1 && gio set "$DESK/qqqide.desktop" metadata::trusted true >/dev/null 2>&1',
    'fi',
    '',
    'echo "已安装：应用菜单搜索 qqqide；桌面快捷方式已就位。"',
    'echo "卸载：删除 ~/.local/share/applications/qqqide.desktop 与桌面的 qqqide.desktop。"',
    ''
  ].join('\n');
  const inputSh = [
    '#!/bin/bash',
    '# 输入设备读取权限——全局热键（编队召回 / 窗口布局 3W 3X）需要读 /dev/input。',
    '# 一次性安装 udev uaccess 规则后，登录用户自动获得权限（无需重登录）；幂等可反复运行。',
    '',
    'INPUT_OK=0',
    'for f in /dev/input/event*; do',
    '  if [ -r "$f" ]; then INPUT_OK=1; break; fi',
    'done',
    'if [ $INPUT_OK -eq 1 ]; then',
    '  echo "输入设备权限：已就绪（跳过）"',
    '  exit 0',
    'fi',
    'echo "安装输入设备权限（全局热键需要，一次性）..."',
    'echo \'SUBSYSTEM=="input", ENV{ID_INPUT_KEYBOARD}=="1", TAG+="uaccess"\' | sudo tee /etc/udev/rules.d/71-qqqide-input.rules >/dev/null',
    'sudo udevadm control --reload-rules >/dev/null 2>&1',
    'sudo udevadm trigger --subsystem-match=input >/dev/null 2>&1',
    'sleep 1',
    'INPUT_OK=0',
    'for f in /dev/input/event*; do',
    '  if [ -r "$f" ]; then INPUT_OK=1; break; fi',
    'done',
    'if [ $INPUT_OK -eq 1 ]; then echo "输入设备权限：OK（全局热键已就绪）"; else echo "输入设备权限：未生效——编队/窗口布局热键可能不可用"; fi',
    ''
  ].join('\n');
  const desktop = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=qd (qqqide)',
    'Comment=qd (qqqide) — 所见即所得的 AI 开发环境',
    'Exec=__APPDIR__/首次启动.sh',
    'Icon=qqqide',
    'Terminal=false',
    'Categories=Development;IDE;',
    'StartupWMClass=qqqide',
    ''
  ].join('\n');
  const readme = [
    'qqqide (linux) 使用说明',
    '============================',
    '',
    '【启动】',
    '终端运行 ./首次启动.sh（或文件管理器中双击 → 选“在终端中运行”）。',
    '首次会修复浏览器沙箱（需要一次管理员密码）——之后直接启动即可。',
    '',
    '【应用到系统（自动）】',
    '首次启动会自动安装：应用菜单条目 + 图标 + 桌面快捷方式（也可手动运行 ./安装桌面图标.sh）。',
    '',
    '【数据位置】',
    '全部数据在 qqqide-data 文件夹（与程序同级）——升级时只替换程序文件，',
    '保留 qqqide-data 即可，数据零丢失。',
    '',
    '【升级】',
    '1. 解压新包；',
    '2. 用新包程序文件覆盖旧目录（保留旧 qqqide-data）；',
    '3. 正常启动。（内置自动更新将在后续版本提供。）',
    '',
    '【终端】kmd 标签页；qmd（PowerShell 集成）为 Windows 专属，linux 自动隐藏。',
    '【快捷键】键盘组合 = Ctrl；编队召回 = 按住空格再按槽位键。',
    '【全局热键】首次启动会自动安装输入设备权限（一次性 udev 规则，需管理员密码）。',
    '  若热键不工作，手动运行 ./安装输入权限.sh 后再试。（热键读取内核输入，X11/Wayland 通用）',
    '【系统依赖】首次启动会自动补装 libxcb-cursor0（Qt 图形组件需要；Debian/Ubuntu 系）。',
    '【注意】Wayland 会话下已自动走 XWayland（X11）兼容层；剪贴板正常；',
    '全局热键走内核级输入源（Wayland/X11 通用）；',
    '如遇显示异常可在登录界面右下角切换 X11 会话。',
    ''
  ].join('\n');
  try {
    fs.writeFileSync(path.join(unpacked, '首次启动.sh'), firstSh);
    fs.writeFileSync(path.join(unpacked, '安装桌面图标.sh'), installSh);
    fs.writeFileSync(path.join(unpacked, '安装输入权限.sh'), inputSh);
    fs.writeFileSync(path.join(unpacked, 'qqqide.desktop'), desktop);
    fs.writeFileSync(path.join(unpacked, 'README-使用说明.txt'), readme, 'utf8');
    const iconSrc = path.join(ROOT, 'shell', 'icon.png');
    if (fs.existsSync(iconSrc)) {
      fs.copyFileSync(iconSrc, path.join(unpacked, 'qqqide.png'));
      console.log('[pack] linux: launchers written (首次启动.sh + 安装桌面图标.sh + 安装输入权限.sh + desktop + README + icon)');
    } else {
      console.warn('[pack] linux: launchers written (shell/icon.png missing — desktop icon will be generic)');
    }
    const iconsSrc = path.join(ROOT, 'shell', 'icons-linux');
    if (fs.existsSync(iconsSrc)) {
      const iconsDst = path.join(unpacked, 'icons');
      fs.mkdirSync(iconsDst, { recursive: true });
      for (const f of fs.readdirSync(iconsSrc)) {
        if (f.endsWith('.png')) fs.copyFileSync(path.join(iconsSrc, f), path.join(iconsDst, f));
      }
      console.log('[pack] linux: multi-size icons -> icons/ (' + fs.readdirSync(iconsDst).length + ' png)');
    }
  } catch (e) {
    console.warn('[pack] linux: launcher write failed:', e.message);
  }
}

// 3.9b) externalizeMacBundle — engines 移出 .app（2026-09-16）
//   动机: 往 .app bundle 内写数据会破坏代码签名封条（TCC csreq 失配 → 已授权限全失效），
//   且更新换装时数据随旧 app 全灭。pyc 缓存 / 组件自愈解压 / 运行写入必须全部穿透到外置。
//   布局: {unpacked}/qqqide-data/engines（实体）
//         qqqide.app/Contents/Resources/app/engines → ../../../../qqqide-data/engines（相对 symlink）
//   与 Windows 的 gh555.com/engines 同构（qqqide-data ≈ 外置托管根，内含 Data/ + engines/）。
function externalizeMacBundle(unpacked) {
  if (!target.startsWith('mac-')) { return; }
  const appDir = appResourcesDir(unpacked);
  if (!appDir) { throw new Error('[pack] mac: app resources dir not found'); }
  const engSrc = path.join(appDir, 'engines');
  const hostDir = path.join(unpacked, 'qqqide-data');
  const engDst = path.join(hostDir, 'engines');

  if (!fs.existsSync(engSrc) || !fs.statSync(engSrc).isDirectory()) {
    throw new Error('[pack] mac: engines missing before externalize');
  }
  if (fs.existsSync(engDst)) { fs.rmSync(engDst, { recursive: true, force: true }); }
  fs.mkdirSync(hostDir, { recursive: true });
  fs.renameSync(engSrc, engDst);

  // 相对 symlink 回填（.app 与 qqqide-data 同级；从 .../Resources/app/ 上溯 4 级）
  // mac 上读写穿透 → pyc/组件解压落外置；bundle 内 symlink 本身无人写 → 签名不破
  fs.symlinkSync('../../../../qqqide-data/engines', engSrc, 'dir');
  console.log('[pack] mac: engines externalized -> qqqide-data/engines (+ relative symlink)');

  // factory_version 注入外置 Data（全新安装读它；已装用户换装时旧 Data 保留不覆盖）
  try {
    const fvDir = path.join(hostDir, 'Data', 'alphal');
    fs.mkdirSync(fvDir, { recursive: true });
    fs.writeFileSync(path.join(fvDir, 'factory_version'), APP_VERSION, 'utf8');
    console.log('[pack] mac: injected factory_version -> qqqide-data/Data/alphal/');
  } catch (e) {
    console.warn('[pack] mac: factory_version inject failed:', e.message);
  }
}

// 3.9c) writeMacLaunchers — mac 一键启动脚本 + 使用说明（2026-09-16）
//   首次启动.command: 去隔离 + 本地自签名（TCC 授权跨更新稳定）+ 启动；已签名时秒过。
//   README-使用说明.txt: 给非技术用户的操作说明（启动/数据位置/升级步骤）。
function writeMacLaunchers(unpacked) {
  if (!target.startsWith('mac-')) { return; }
  const firstCmd = [
    '#!/bin/bash',
    '# qqqide mac 启动 — 去隔离 + 本地签名 + 启动（双击本文件即可）',
    'cd "$(dirname "$0")"',
    'echo "=== qqqide 启动器 ==="',
    '',
    'APP="$PWD/qqqide.app"',
    'KC="$HOME/Library/Keychains/qqqide-sign.keychain-db"',
    '',
    '# 1. 移除下载隔离标记（防 Gatekeeper 拦截）',
    'xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true',
    '',
    '# 2. 本地签名证书（首次创建；后续启动复用）——同一证书 = 系统权限授权跨更新保留',
    'if [ ! -f "$KC" ]; then',
    '  echo "[1/3] 创建本地签名证书（一次性，稍等）..."',
    '  TMP=$(mktemp -d)',
    '  cat > "$TMP/o.cnf" <<\'EOF\'',
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = req_ext',
    'prompt = no',
    '[dn]',
    'CN = qqqide Local Sign',
    'O = qqqide',
    '[req_ext]',
    'extendedKeyUsage = codeSigning',
    'keyUsage = digitalSignature',
    'basicConstraints = critical, CA:false',
    'EOF',
    '  openssl req -x509 -newkey rsa:2048 -keyout "$TMP/k.pem" -out "$TMP/c.pem" -days 3650 -nodes -config "$TMP/o.cnf" 2>/dev/null',
    '  openssl pkcs12 -export -inkey "$TMP/k.pem" -in "$TMP/c.pem" -out "$TMP/s.p12" -passout pass:qqqide 2>/dev/null',
    '  security create-keychain -p qqqide "$KC" >/dev/null',
    '  security unlock-keychain -p qqqide "$KC"',
    '  security import "$TMP/s.p12" -k "$KC" -P qqqide -T /usr/bin/codesign -T /usr/bin/security >/dev/null',
    '  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k qqqide "$KC" >/dev/null 2>&1',
    '  rm -rf "$TMP"',
    '  echo "      证书 OK"',
    'fi',
    '',
    '# 2b. 确保签名钥匙串在搜索列表（缺失时 codesign 会拒绝访问 → errSecInternalComponent）',
    'KCLIST=()',
    'while IFS= read -r line; do',
    '  k=$(echo "$line" | sed \'s/^ *"//; s/" *$//\')',
    '  [ -n "$k" ] && KCLIST+=("$k")',
    'done <<< "$(security list-keychains -d user)"',
    'found=0',
    'for k in "${KCLIST[@]}"; do [ "$k" = "$KC" ] && found=1; done',
    'if [ $found -eq 0 ]; then',
    '  security list-keychains -d user -s "${KCLIST[@]}" "$KC" >/dev/null',
    'fi',
    '',
    '# 3. 签名（已签且完好时秒过；新包首次约 30 秒-2 分钟）',
    'echo "[2/3] 检查签名..."',
    'if codesign --verify "$APP" 2>/dev/null; then',
    '  echo "      签名已就绪"',
    'else',
    '  echo "      正在签名（稍等）..."',
    '  security unlock-keychain -p qqqide "$KC" >/dev/null 2>&1',
    '  SIGN_ERR=$(codesign --force --deep --sign "qqqide Local Sign" --keychain "$KC" "$APP" 2>&1)',
    '  if codesign --verify "$APP" 2>/dev/null; then',
    '    echo "      签名 OK"',
    '  else',
    '    echo "      签名未完成（仍可启动；若系统权限每次开机需重设，请把下面输出反馈）"',
    '    echo "$SIGN_ERR" | tail -3',
    '  fi',
    'fi',
    '',
    '# 4. 启动',
    'echo "[3/3] 启动 qqqide..."',
    'open "$APP"',
    'echo ""',
    'echo "完成！可关闭本窗口。"',
    ''
  ].join('\n');
  const readme = [
    'qqqide (mac) 使用说明',
    '============================',
    '',
    '【启动】',
    '双击「首次启动.command」即可（新包首次会先签名，稍等 1-2 分钟）。',
    '  · 若双击提示“无法打开”，请右键点它 → 打开 → 再点“打开”。',
    '',
    '【数据位置】',
    '全部数据在 qqqide-data 文件夹（与 qqqide.app 同级）——升级时只换 qqqide.app，',
    'qqqide-data 保留即可，数据零丢失。',
    '',
    '【升级】',
    '1. 解压新包；',
    '2. 用新的 qqqide.app + qqqide-data/engines 覆盖旧目录同名项；',
    '3. 双击「首次启动.command」。',
    '（qqqide-data/Data 目录不要动；签名证书在系统钥匙串里，升级零配置。）',
    '',
    '【系统授权】（首次使用一次，同一签名证书升级后无需再设）',
    '窗口编队热键（Space+1/2/q/w/a/s/z/x）与窗口布局功能需要两项权限：',
    '  系统设置 → 隐私与安全性 → 输入监控   → 勾选 qqqide',
    '  系统设置 → 隐私与安全性 → 辅助功能   → 勾选 qqqide',
    '（列表里没有 qqqide 时：点 + 添加 qqqide.app）',
    '',
    '【终端】kmd 标签页支持 zsh / bash；gmd 为 Windows 专属（mac 自动隐藏）。',
    '【快捷键】键盘组合沿用 Ctrl（mac 上 Cmd 等效）；编队召回 = 按住空格再按槽位键。',
    ''
  ].join('\n');
  try {
    fs.writeFileSync(path.join(unpacked, '首次启动.command'), firstCmd);
    fs.writeFileSync(path.join(unpacked, 'README-使用说明.txt'), readme, 'utf8');
    console.log('[pack] mac: launchers written (首次启动.command + README-使用说明.txt)');
  } catch (e) {
    console.warn('[pack] mac: launcher write failed:', e.message);
  }
}

// 3.10) prune server-app — remove generated AI images from bundle
function pruneServerApp(unpacked) {
  const appDir = appResourcesDir(unpacked);
  if (!appDir || !fs.existsSync(appDir)) { return; }
  const genDir = path.join(appDir, 'server-app', 'generated');
  if (fs.existsSync(genDir)) {
    let genBytes = 0;
    for (const f of fs.readdirSync(genDir)) {
      const fp = path.join(genDir, f);
      if (fs.statSync(fp).isFile()) {
        genBytes += fs.statSync(fp).size;
        fs.rmSync(fp);
      }
    }
    if (genBytes > 0) {
      console.log('[pack] pruned server-app/generated/ (' + Math.round(genBytes / 1024 / 1024) + 'MB)');
    }
  }
}

// 3.11) prune shell-out — remove .js.map source maps from bundle
function pruneShellOut(unpacked) {
  const appDir = appResourcesDir(unpacked);
  if (!appDir || !fs.existsSync(appDir)) { return; }
  const soDir = path.join(appDir, 'shell-out');
  if (!fs.existsSync(soDir)) { return; }
  let mapBytes = 0;
  for (const f of fs.readdirSync(soDir)) {
    if (f.endsWith('.js.map')) {
      const fp = path.join(soDir, f);
      mapBytes += fs.statSync(fp).size;
      fs.rmSync(fp);
    }
  }
  if (mapBytes > 0) {
    console.log('[pack] pruned shell-out .js.map files (' + Math.round(mapBytes / 1024 / 1024) + 'MB)');
  }
}

// 3.11b) prune python slim — PySide2 QML/unused Qt modules + q3-era leftover packages (zero imports in active code)
function prunePythonSlim(unpacked) {
  const appDir = appResourcesDir(unpacked);
  if (!appDir || !fs.existsSync(appDir)) { return; }
  const spDir = path.join(appDir, 'engines', 'python', 'site-packages');
  if (!fs.existsSync(spDir)) { return; }
  const p2Dir = path.join(spDir, 'PySide2');
  let saved = 0;
  // Slim Qt modules safe to remove — verified 2026-08-09: this PySide2 build's
  // QtCore load chain REQUIRES Qt5Qml/Qt5Quick/Qt5Quick3D core + Network/OpenGL/PrintSupport
  // (pyside2.abi3.dll delay-loads them); the 8 below are proven unneeded (binary-search verified).
  // ★ Qt5Xml.dll kept (2026-08-09): QtXml.pyd ships in the package — deleting the DLL would
  //   make `import PySide2.QtXml` fail with DLL load failed. Keep pair for zero import breakage.
  const p2Slim = ['Qt5Quick3DUtils.dll', 'Qt5QuickControls2.dll', 'Qt5QuickParticles.dll',
                  'Qt5QuickShapes.dll', 'Qt5QuickTemplates2.dll', 'Qt5QuickTest.dll',
                  'Qt5QuickWidgets.dll', 'opengl32sw.dll'];
  if (fs.existsSync(p2Dir)) {
    for (const f of fs.readdirSync(p2Dir)) {
      const fp = path.join(p2Dir, f);
      try { if (fs.statSync(fp).isDirectory()) continue; } catch { continue; }
      const hit = p2Slim.some(function (pre) {
        return f === pre || (pre.endsWith('.dll') ? f === pre : f.startsWith(pre));
      });
      if (hit) { saved += fs.statSync(fp).size; fs.rmSync(fp); }
    }
  }
  // q3-era leftover packages (paramiko/capstone/cryptography/nacl/minidump/bcrypt/msgpack)
  const pkgPre = ['paramiko', 'capstone', 'cryptography', 'pynacl', 'minidump', 'bcrypt', 'msgpack'];
  for (const f of fs.readdirSync(spDir)) {
    const fp = path.join(spDir, f);
    let isDir = false;
    try { isDir = fs.statSync(fp).isDirectory(); } catch { continue; }
    if (pkgPre.some(function (pre) { return f === pre || f.startsWith(pre + '-'); })) {
      saved += dirSizeFn(fp, isDir);
      fs.rmSync(fp, { recursive: true, force: true });
    } else if (isDir && f === '__pycache__') {
      saved += dirSizeFn(fp, true);
      fs.rmSync(fp, { recursive: true, force: true });
    }
  }
  if (saved > 0) {
    console.log('[pack] pruned python slim (QML/unused Qt + leftover pkgs + pycache) (' + Math.round(saved / 1024 / 1024) + 'MB)');
  }
}

function dirSizeFn(p, isDir) {
  if (!isDir) { try { return fs.statSync(p).size; } catch { return 0; } }
  let sz = 0;
  try { for (const f of fs.readdirSync(p)) { sz += dirSizeFn(path.join(p, f), fs.statSync(path.join(p, f)).isDirectory()); } } catch {}
  return sz;
}

// 3.12) clean runtime-generated directories from unpacked tree (should not be in zip)
function cleanRuntimeDirs(unpacked) {
  // ★ 根级泄漏根治（2026-08-09）: dev 模式把便携 userData 写到 node_modules/electron/dist/Data
  //   + debug.log → electron-builder 原样复制进 unpacked 根 → 曾随包泄漏（device_id/wq-ping.log 等）。
  //   整个删除；gh555.com/Data（launcher-config.json）是合法位置，不在根级，不受影响。
  const rootData = path.join(unpacked, 'Data');
  if (fs.existsSync(rootData)) {
    fs.rmSync(rootData, { recursive: true, force: true });
    console.log('[pack] cleaned root runtime dir: Data/ (dev-mode leakage)');
  }
  const dbgLog = path.join(unpacked, 'debug.log');
  if (fs.existsSync(dbgLog)) {
    fs.rmSync(dbgLog);
    console.log('[pack] cleaned root debug.log (dev-mode leakage)');
  }
  // Old flat structure (for cleanup of existing trees)
  const oldFlat = ['cache', 'crashDumps', 'temp', 'logs'];
  // New nested: all under Data/
  const nested = path.join(unpacked, 'Data');
  const toClean = new Set(['Cache', 'CrashDumps', 'Temp', 'Logs']);

  for (const d of oldFlat) {
    const p = path.join(unpacked, d);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
      console.log('[pack] cleaned old runtime dir:', d);
    }
  }
  // Also clean old userData/ if present (renamed to Data/)
  const oldUserData = path.join(unpacked, 'userData');
  if (fs.existsSync(oldUserData)) {
    fs.rmSync(oldUserData, { recursive: true, force: true });
    console.log('[pack] cleaned old userData/');
  }
  // qqq/ is project data — should be empty in distribution (now under Data/)
  const qqqDir = path.join(unpacked, 'qqq');
  if (fs.existsSync(qqqDir)) {
    fs.rmSync(qqqDir, { recursive: true, force: true });
    console.log('[pack] cleaned runtime dir: qqq/');
  }
  // Clean nested runtime dirs inside Data/ (leave Data/ itself)
  if (fs.existsSync(nested)) {
    for (const d of fs.readdirSync(nested)) {
      if (toClean.has(d)) {
        fs.rmSync(path.join(nested, d), { recursive: true, force: true });
        console.log('[pack] cleaned nested runtime dir: Data/' + d);
      }
    }
  }
}

// 4) two-layer compression: inner LZMA2 payload + outer deflate zip
//    C launcher extracts payload.7z on first run, subsequent runs skip.
function find7z() {
  const candidates = [
    'C:\\Program Files\\7-Zip\\7z.exe',
    'C:\\Program Files (x86)\\7-Zip\\7z.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const r = cp.spawnSync('where', ['7z'], { stdio: 'pipe', shell: true });
  if (r.status === 0) {
    const line = r.stdout.toString().trim().split('\n')[0];
    if (line && fs.existsSync(line)) return line.trim();
  }
  return null;
}

// ★ 2026-10-01: win zip 归档注释（解压引导）——GBK 编码（中文 Windows 解压软件按本地 ANSI
//   读注释：WinRAR/好压/360 等显示正确；7-Zip 等现代工具亦可）。文本实时经 python 现场编码
//   （打包环境必有 python；失败仅告警不阻断打包）。EOCD 原位改写——零重压、逐字节可回读验证。
const ZIP_COMMENT_TEXT = '请解压到磁盘根目录（如 D:\\）——即得 D:\\program\\qd\\，双击 qqqide.exe 即可';

function addZipComment(zipPath, text) {
  let comment;
  try {
    const r = cp.spawnSync('python', ['-c',
      'import sys,base64;sys.stdout.write(base64.b64encode(sys.stdin.buffer.read().decode("utf-8").encode("gbk")).decode())'],
      { input: Buffer.from(text, 'utf8'), encoding: 'utf8' });
    if (r.status !== 0 || !r.stdout) { throw new Error('gbk encode exit=' + r.status); }
    comment = Buffer.from(String(r.stdout).trim(), 'base64');
  } catch (e) {
    console.warn('[pack] zip comment skipped (gbk encode failed):', e.message);
    return false;
  }
  const fd = fs.openSync(zipPath, 'r+');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
        eocd = i; break;
      }
    }
    if (eocd < 0) { throw new Error('EOCD not found'); }
    // ★ tail 索引 → 文件偏移（tail 只是尾部窗口；大文件时二者不等——曾因此截断产物）
    const eocdPos = size - tailLen + eocd;
    fs.writeSync(fd, comment, 0, comment.length, eocdPos + 22);
    fs.ftruncateSync(fd, eocdPos + 22 + comment.length);
    const lb = Buffer.alloc(2); lb.writeUInt16LE(comment.length, 0);
    fs.writeSync(fd, lb, 0, 2, eocdPos + 20);
    const chk = Buffer.alloc(comment.length);
    fs.readSync(fd, chk, 0, comment.length, eocdPos + 22);
    const lbChk = Buffer.alloc(2); fs.readSync(fd, lbChk, 0, 2, eocdPos + 20);
    if (!chk.equals(comment) || lbChk.readUInt16LE(0) !== comment.length
        || fs.fstatSync(fd).size !== eocdPos + 22 + comment.length) {
      throw new Error('verify failed (comment/size mismatch)');
    }
  } finally { fs.closeSync(fd); }
  console.log('[pack] zip comment added:', comment.length, 'bytes (GBK) ->', path.basename(zipPath));
  return true;
}

function compileLauncher() {
  if (!target.startsWith('win-')) return;
  const gccCandidates = [
    path.join(ROOT, '..', '..', '..', 'd', 'gw', 'mingw64', 'bin', 'gcc.exe'),
  ];
  let gcc = null;
  for (const c of gccCandidates) { if (fs.existsSync(c)) { gcc = c; break; } }
  if (!gcc) { console.warn('[pack] gcc not found, using existing launcher binary'); return; }
  const srcDir = path.join(ROOT, 'launcher');
  const srcList = path.join(srcDir, 'sources.txt');
  const exe = path.join(srcDir, 'qqqide.exe');
  const src = path.join(srcDir, 'launcher.h');   // 常量/公钥所在（公钥一致性闸门用）
  if (!fs.existsSync(srcList)) { console.warn('[pack] launcher/sources.txt not found'); return; }
  const srcFiles = fs.readFileSync(srcList, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .map((f) => path.join(srcDir, f));
  const lack = srcFiles.filter((f) => !fs.existsSync(f));
  if (!srcFiles.length || lack.length) throw new Error('launcher sources incomplete: ' + lack.join(', '));
  console.log('[pack] compiling launcher (' + srcFiles.length + ' TUs)...');
  const r = cp.spawnSync(gcc, ['-mwindows', '-O2', '-s', '-o', exe, ...srcFiles, '-lcomctl32', '-lwinhttp', '-lrstrtmgr'],
    { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('gcc compile failed');
  console.log('[pack] launcher compiled:', exe, '(' + fs.statSync(exe).size + 'B)');

  // ★ 注入图标 — 用 rcedit 将 shell/icon.ico 写入 PE 资源
  const rcedit = path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');
  const icon = path.join(ROOT, 'shell', 'icon.ico');
  if (fs.existsSync(rcedit) && fs.existsSync(icon)) {
    console.log('[pack] setting launcher icon...');
    const r2 = cp.spawnSync(rcedit, [exe, '--set-icon', icon], { stdio: 'inherit' });
    if (r2.status !== 0) throw new Error('rcedit set-icon failed');
    console.log('[pack] launcher icon set');
  } else {
    console.warn('[pack] rcedit or icon.ico not found, skipping icon');
  }

  // ★ 公钥一致性（2026-08-31）: 壳层 auto-updater.ts 的 AUTO_UPDATE_PUBKEY_HEX 必须与
  //   launcher/launcher.h 的 SIGN_PUBKEY 逐字节一致——否则壳层验签公钥与启动器二次验签公钥分裂
  //   （改任一侧不同步 = 更新链路静默失效，构建即拒绝）
  try {
    const csrc = fs.readFileSync(src, 'utf8');
    // 公钥解析唯一入口（shell-build/launcher-meta.js；注释里的同名字样不得被当成公钥）
    const chex = require('./launcher-meta').readSignPubkey(csrc);
    {
      const tsrc = fs.readFileSync(path.join(ROOT, 'shell', 'auto-updater.ts'), 'utf8');
      const m2 = tsrc.match(/AUTO_UPDATE_PUBKEY_HEX = '([0-9a-f]{64})'/);
      if (!m2 || m2[1] !== chex) {
        throw new Error('PUBKEY MISMATCH: launcher/launcher.h SIGN_PUBKEY != shell/auto-updater.ts AUTO_UPDATE_PUBKEY_HEX');
      }
      console.log('[pack] pubkey consistency OK (launcher.h == auto-updater.ts)');
    }
  } catch (e) { throw e; }


}

function packDir(unpacked, flatOnly) {
  const distRoot = path.join(ROOT, 'dist-pack');
  // ★ 2026-10-01 定案: win 分发 zip 改下划线命名（qqqide_win_x64.zip）；mac/linux 维持连字符
  const outName = isWin
    ? `qqqide_${baseTarget.replace(/-/g, '_')}${cfg.tarExt}`
    : `qqqide-${baseTarget}${cfg.tarExt}`;
  const out = path.join(distRoot, outName);
  if (fs.existsSync(out)) { fs.rmSync(out); }

  const sz7 = find7z();

  // ★ .tar.gz targets (mac/linux): ALWAYS single-layer tar via the mode-aware
  //   worker. Never the win two-layer path (r/7zCon.sfx = Windows launcher
  //   format), and never the old inline zipfile template (it wrote a ZIP with
  //   a .tar.gz name — unreadable by tar on macOS). Worker sniffing: Mach-O /
  //   ELF / shebang → 0755; symlinks preserved as real tar symlink entries.
  if (cfg.tarExt === '.tar.gz') {
    console.log('[pack] compressing (tar.gz mode-aware)', path.basename(unpacked), '->', out);
    // ★ 2026-10-01 定案（用户拍板）: mac 分发契约 = 单文件夹容器——tar 内一切包进 qqqide/
    //   一层（从 Archive Utility 到 Keka/终端 tar，任何解压器任何解压位置恒只出一个文件夹；
    //   qqqide.app 与 qqqide-data 永不散落）。与 win 的 program/qd 同思路。
    //   消费侧同步点: mac-updater.ts extractStaging 剥壳 / gaea/cf/up/mac_units.py 剥离前缀 /
    //   _verify_mac.py 容器断言。linux 同步适用（2026-10-05）：消费侧 = _linux_tar_audit /
    //   _verify_linux.py / 未来 linux 更新器剥壳。
    const twArgs = [path.join(ROOT, 'shell-build', '_tar_worker.py'), unpacked, out];
    if (baseTarget.startsWith('mac-') || baseTarget.startsWith('linux-')) { twArgs.push('qqqide'); }
    run('python', twArgs);
    return;
  }

  if (flatOnly || !sz7 || !isWin) {
    // single-layer (flat or fallback) — ★ 2026-10-01: 与两层包同容器层
    //   先克隆到 _stage_flat/program/qd/ 再压缩 → 解压到任意位置（含盘根）都是 <目标>/program/qd/
    const stageDirFlat = path.join(distRoot, '_stage_flat');
    const stagedRoot = path.join(stageDirFlat, 'program', 'qd');
    if (fs.existsSync(stageDirFlat)) fs.rmSync(stageDirFlat, { recursive: true, force: true });
    fs.mkdirSync(path.join(stageDirFlat, 'program'), { recursive: true });
    console.log('[pack] staging single-layer -> program/qd/ ...');
    fs.cpSync(unpacked, stagedRoot, { recursive: true });
    console.log('[pack] compressing (single-layer deflate mx=9)', path.basename(unpacked), '->', out);
    if (sz7 && cfg.tarExt === '.zip') {
      const r7 = cp.spawnSync(sz7, ['a', '-tzip', '-mx=9', '-mmt=on', '-mfb=258', '-mpass=15', out, '.'], { stdio: 'inherit', cwd: stageDirFlat });
      if (r7.status !== 0) throw new Error('7z failed: ' + r7.status);
    } else {
      const scriptPath = path.join(ROOT, 'shell-build', '_zip_worker.py');
      const script = `import zipfile, os
srcdir = r'${stageDirFlat.replace(/\\/g, '\\\\')}'
out = r'${out.replace(/\\/g, '\\\\')}'
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, allowZip64=True) as z:
    for root, dirs, files in os.walk(srcdir):
        for f in files:
            fp = os.path.join(root, f)
            arc = os.path.relpath(fp, srcdir).replace(os.sep, '/')
            z.write(fp, arc)
print('[pack] python zip done:', out)
`;
      fs.writeFileSync(scriptPath, script, 'utf8');
      try { run('python', [scriptPath]); }
      finally { try { fs.rmSync(scriptPath); } catch (_) { } }
    }
    if (cfg.tarExt === '.zip' && isWin) { addZipComment(out, ZIP_COMMENT_TEXT); }
    fs.rmSync(stageDirFlat, { recursive: true, force: true });
    return;
  }

  // ── Two-layer: inner LZMA2 + outer deflate zip ──
  console.log('[pack] building two-layer package...');

  const sz7Dir = path.dirname(sz7);
  const sfxCon = path.join(sz7Dir, '7zCon.sfx');
  if (!fs.existsSync(sfxCon)) throw new Error('7zCon.sfx not found');

  // Inner: payload.7z
  const p7z = path.join(distRoot, '_p.7z');
  if (fs.existsSync(p7z)) fs.rmSync(p7z);
  console.log('[pack]   payload LZMA2...');
  {
    const r = cp.spawnSync(sz7, ['a', '-t7z', '-mx=9', '-md=128m', '-mmt=off', '-ms=on', p7z, '.'],
      { stdio: 'inherit', cwd: unpacked });
    if (r.status !== 0) throw new Error('7z failed');
  }

  // Combine 7zCon.sfx + payload.7z → r (self-extracting blob)
  const rFile = path.join(distRoot, 'r');
  console.log('[pack]   assembling r (7zCon.sfx + payload)...');
  cp.spawnSync('cmd', ['/c', 'copy', '/b', sfxCon, '+', p7z, rFile], { stdio: 'inherit' });
  fs.rmSync(p7z);

  // ★ Keep r + latest.txt for launcher update system (rFile already at dist-root)
  const latestTxt = path.join(distRoot, 'latest.txt');
  fs.writeFileSync(latestTxt, APP_VERSION, 'utf8');
  console.log('[pack] kept r + latest.txt for launcher update');

  // ★ 单元增量产物（B 方案传输层）
  buildUnits(unpacked, rFile);

  // Stage: program/qd/{qqqide.exe, r} — ★ 2026-10-01 定案：zip 自带容器层
  //   解压到任意位置（含盘根）都是 <目标>/program/qd/，两文件永不散落目标目录
  const stageDir = path.join(distRoot, '_stage');
  if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
  const stageInner = path.join(stageDir, 'program', 'qd');
  fs.mkdirSync(stageInner, { recursive: true });
  const launcherSrc = path.join(ROOT, 'launcher', 'qqqide.exe');
  if (fs.existsSync(launcherSrc)) fs.cpSync(launcherSrc, path.join(stageInner, 'qqqide.exe'));
  fs.copyFileSync(rFile, path.join(stageInner, 'r'));

  // outer zip: deflate mx=9
  console.log('[pack]   outer zip (deflate mx=9)...');
  {
    const r = cp.spawnSync(sz7, ['a', '-tzip', '-mx=9', '-mmt=on', '-mfb=258', '-mpass=15', out, '.'],
      { stdio: 'inherit', cwd: stageDir });
    if (r.status !== 0) throw new Error('7z outer zip failed: ' + r.status);
  }

  fs.rmSync(stageDir, { recursive: true, force: true });
  if (cfg.tarExt === '.zip') { addZipComment(out, ZIP_COMMENT_TEXT); }
  const finalMb = Math.round(fs.statSync(out).size / 1024 / 1024);
  console.log('[pack] two-layer done:', finalMb, 'MB ->', out);
}

// 4b) SFX 自解压单 exe（单文件分发）
//     = 7zCon.sfx + payload.7z（内含 program/qd/{qqqide.exe, r}）
//     双击 → 就地解压出 program/qd/ → 双击其中的 qqqide.exe 启动
//     （★ 2026-10-01 修复：旧实现为 zip 改名 .exe——不可运行且无容器层）
function packSfx(unpacked) {
  const distRoot = path.join(ROOT, 'dist-pack');
  const outName = `qqqide_${baseTarget.replace(/-/g, '_')}.exe`;  // ★ 2026-10-01 下划线命名
  const out = path.join(distRoot, outName);
  if (fs.existsSync(out)) fs.rmSync(out);

  const sz7 = find7z();
  if (!sz7) throw new Error('7z required');
  const sz7Dir = path.dirname(sz7);
  const sfxCon = path.join(sz7Dir, '7zCon.sfx');
  if (!fs.existsSync(sfxCon)) throw new Error('7zCon.sfx not found');

  // build payload.7z
  const p7z = path.join(distRoot, '_p.7z');
  if (fs.existsSync(p7z)) fs.rmSync(p7z);
  console.log('[pack]   payload LZMA2...');
  {
    const r = cp.spawnSync(sz7, ['a', '-t7z', '-mx=9', '-md=128m', '-mmt=off', '-ms=on', p7z, '.'],
      { stdio: 'inherit', cwd: unpacked });
    if (r.status !== 0) throw new Error('7z failed');
  }

  // combine 7zCon.sfx + payload.7z → r
  const rFile = path.join(distRoot, 'r');
  console.log('[pack]   assembling r (7zCon.sfx + payload)...');
  cp.spawnSync('cmd', ['/c', 'copy', '/b', sfxCon, '+', p7z, rFile], { stdio: 'inherit' });
  fs.rmSync(p7z);

  // ★ Keep r + latest.txt for launcher update system (rFile already at dist-root)
  const latestTxt = path.join(distRoot, 'latest.txt');
  fs.writeFileSync(latestTxt, APP_VERSION, 'utf8');
  console.log('[pack] kept r + latest.txt for launcher update');

  // ★ 单元增量产物（B 方案传输层）
  buildUnits(unpacked, rFile);

  // stage: program/qd/{qqqide.exe, r}（★ 与 zip 同容器层）
  const stage = path.join(distRoot, '_sfx');
  if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  const stageInner = path.join(stage, 'program', 'qd');
  fs.mkdirSync(stageInner, { recursive: true });
  const launcherSrc = path.join(ROOT, 'launcher', 'qqqide.exe');
  if (fs.existsSync(launcherSrc)) fs.cpSync(launcherSrc, path.join(stageInner, 'qqqide.exe'));
  fs.copyFileSync(rFile, path.join(stageInner, 'r'));

  // payload.7z（含 program/ 路径）→ 7zCon.sfx + payload = 真自解压 exe
  const p7zb = path.join(distRoot, '_sfx_p.7z');
  if (fs.existsSync(p7zb)) fs.rmSync(p7zb);
  console.log('[pack]   sfx payload LZMA2 (program/qd/ 容器)...');
  {
    const r7 = cp.spawnSync(sz7, ['a', '-t7z', '-mx=9', '-md=128m', '-mmt=off', '-ms=on', p7zb, '.'],
      { stdio: 'inherit', cwd: stage });
    if (r7.status !== 0) throw new Error('7z sfx payload failed');
  }
  console.log('[pack]   assembling sfx (7zCon.sfx + payload)...');
  cp.spawnSync('cmd', ['/c', 'copy', '/b', sfxCon, '+', p7zb, out], { stdio: 'inherit' });
  fs.rmSync(p7zb);
  fs.rmSync(stage, { recursive: true, force: true });
  console.log('[pack] SFX done:', Math.round(fs.statSync(out).size / 1024 / 1024), 'MB ->', out);
}

(async () => {
  // mac builds on non-mac hosts must use manual assembly (electron-builder refuses)
  const isCrossMac = baseTarget.startsWith('mac-') && process.platform !== 'darwin';
  // ★ linux（2026-10-05）: electron-builder 的 linux-on-win 不可靠（与 mac 同因）——
  //   非 linux 宿主机恒走 manualAssemble（dev 机 = win，必走）。
  const isCrossLinux = baseTarget.startsWith('linux-') && process.platform !== 'linux';
  // SFX only for win locals
  if (isSfx && !isWin) { console.error('SFX only supported for win targets'); process.exit(1); }
  let unpacked;
  if (isCrossMac || isCrossLinux) {
    unpacked = await manualAssemble();
  } else {
    // electron-builder needs baseTarget (not -sfx variant)
    const ebPlat = TARGET_MAP[baseTarget].plat;
    const ebArch = TARGET_MAP[baseTarget].arch;
    const ebArgs = ['electron-builder', ebPlat, ebArch, '--dir', '--config.compression=store'];
    const localDist = localElectronDist();
    if (localDist) {
      // ★ 零下载主路径：直接用本地 node_modules/electron/dist 装配
      ebArgs.push('--config.electronDist=' + localDist);
      ebArgs.push('--config.electronVersion=' + ELECTRON_VERSION);
      console.log('[pack] using local electron dist (zero download):', localDist);
    } else {
      // 交叉/平台不匹配：先预热 @electron/get 缓存 → electron-builder 命中缓存零网络
      await warmElectronCache();
    }
    run('npx', ebArgs, { env: ebEnv() });
    unpacked = findUnpackedDir();
    if (!unpacked) {
      console.error('[pack] electron-builder produced no unpacked dir, aborting');
      process.exit(1);
    }
    if (!isUnpackedComplete(unpacked)) {
      await repairUnpacked(unpacked);
    } else {
      console.log('[pack] unpacked tree complete:', unpacked);
    }
  }
  compileLauncher();
  injectLauncher(unpacked);
  injectVcRuntime(unpacked);
  pruneElectron(unpacked);
  pruneNodeModules(unpacked);
  // ★ swap 必须先于 pruneEngines：旧 ripgrep 清扫逻辑以「mac 二进制已叫 rg」
  //   为前提，会把 rg-mac-arm64 当垃圾删掉；swap 负责把 mac 二进制正确落位。
  swapEnginesForMac(unpacked);
  swapEnginesForLinux(unpacked);
  pruneEngines(unpacked);
  pruneServerApp(unpacked);
  pruneShellOut(unpacked);
  prunePythonSlim(unpacked);
  cleanRuntimeDirs(unpacked);
  externalizeMacBundle(unpacked);
  externalizeLinuxBundle(unpacked);
  writeMacLaunchers(unpacked);
  writeLinuxLaunchers(unpacked);
  if (isSfx) {
    packSfx(unpacked);
  } else {
    packDir(unpacked, doFlat);
  }
  buildVcRuntimeZip();
  // ★ 删掉解压目录，避免和源代码混淆
  fs.rmSync(unpacked, { recursive: true, force: true });
  console.log('[pack] cleaned staging:', unpacked);
  console.log('[pack] done. output -> dist-pack/');
})().catch(err => {
  console.error('[pack] failed:', err);
  process.exit(1);
});
