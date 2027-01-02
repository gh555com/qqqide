// ci/tests/stubs/electron.js — esbuild 别名目标: 让 shell/*.ts 在纯 Node 单测里可加载。
// 单测只触碰纯函数；Electron API 仅被模块顶层「引用」、不被调用 → 最小 stub 足够。
// （squad-manager.ts / file-encoding.ts 的 ipcMain.handle、BrowserWindow 调用都发生在
//   函数体内，加载期不执行。）
// net.request 只实现 tts 下载器用到的那一小撮 API（走 Node http，只用于 localhost 测试）。
'use strict';

const http = require('http');
const https = require('https');
const EE = require('events');

function _request(opts) {
  const ev = new EE();
  const headers = {};
  let inner = null;
  const api = {
    setHeader(k, v) { headers[String(k).toLowerCase()] = String(v); },
    on(name, cb) { ev.on(name, cb); return api; },
    end() {
      const u = new URL(opts.url);
      const mod = u.protocol === 'https:' ? https : http;
      inner = mod.request(u, { method: opts.method || 'GET', headers }, (res) => {
        const rev = new EE();
        rev.statusCode = res.statusCode;
        rev.headers = res.headers;
        rev.resume = () => { try { res.resume(); } catch (e) { /* ignore */ } };
        rev.on('error', () => { });   // abort 时 IncomingMessage 的 error 不许炸进程
        ev.emit('response', rev);
        res.on('data', (c) => rev.emit('data', c));
        res.on('end', () => rev.emit('end'));
        res.on('error', (e) => rev.emit('error', e));
      });
      inner.on('error', (e) => ev.emit('error', e));
      inner.end();
    },
    abort() { try { inner && inner.destroy(); } catch (e) { /* ignore */ } },
  };
  return api;
}

module.exports = {
  app: {
    getLocale: () => 'en',
    getPath: () => require('os').tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false,
  },
  ipcMain: {
    handle() { },
    on() { },
    removeHandler() { },
    emit() { },
  },
  BrowserWindow: class BrowserWindow {
    static fromId() { return null; }
    static getAllWindows() { return []; }
  },
  nativeTheme: { shouldUseDarkColors: false },
  dialog: {},
  shell: {},
  screen: {},
  session: {},
  webContents: {},
  safeStorage: { isEncryptionAvailable: () => false },
  powerMonitor: { on() { } },
  net: { request: _request },
};
