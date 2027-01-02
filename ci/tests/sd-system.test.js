// ci/tests/sd-system.test.js — SD 系统 v2（独立沙箱窗 + 通用能力桥 + 服务端会话 + 回执）
//
// 守的是什么：
//   ① 会话闭环：qqqSd.run(kind) → /sd/start → 桥 sd.open（带 sid）→ 窗关闭 → /sd/finish 回执
//   ② 能力桥落点：sd-api → /sd/act（带 act_id，幂等）；sd-pick → /sd/upload（字节）；sd-host → 主窗动作
//   ③ 并发 / 降级：同一 kind 并发跑同一场（不弹第二扇、不回假否定）；窗开不起来 → unavailable
//   ④ launch / openDoc：窗一开就 resolve；任意签名文档也拿会话（kind=doc）
//   ⑤ 源码闸：SD 窗 = 独立沙箱 + 通用 cap 白名单 + 文档窗永远拿不到 token；旧入口已删
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const SD_SURFACE = path.join(ROOT, 'server-app', 'core', 'sd-surface.js');
const STRIP = path.join(ROOT, 'server-app', 'core', 'activity-strip.js');
const HTML = path.join(ROOT, 'server-app', 'index.html');
const SW = path.join(ROOT, 'server-app', 'service-worker.js');
const PRELOAD = path.join(ROOT, 'shell', 'preload.ts');
const DOC_PRELOAD = path.join(ROOT, 'shell', 'doc-preload.ts');
const SD_HOST = path.join(ROOT, 'shell', 'sd-host.ts');
const AD_HOST = path.join(ROOT, 'shell', 'ad-host.ts');
const MAIN = path.join(ROOT, 'shell', 'main.ts');
const GAEA = path.join(ROOT, '..', 'gaea');
const readGaea = (p) => { try { return fs.readFileSync(path.join(GAEA, p), 'utf8'); } catch (_) { return ''; } };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mkResponse = (obj) => ({ ok: true, status: 200, json: () => Promise.resolve(obj) });

function mkBridge(h) {
  const events = [];
  const bridge = {
    ad: {
      open: async () => ({ ok: true }),
      doc: async () => ({ ok: false }),
      media: async () => ({ ok: false }),
      onEvent: (cb) => { events.push(cb); return () => { }; },
    },
    sd: {
      open: async (o) => { h.opened.push(o); return { ok: true, winId: 7 }; },
      res: (p) => { h.res.push(p); return Promise.resolve({ ok: true }); },
    },
    shell: { openExternal: (u) => { h.ext.push(String(u)); } },
  };
  bridge.__events = events;
  return bridge;
}

function boot(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const h = { calls: [], opened: [], res: [], ext: [], toasts: [] };
  w.fetch = (url, init) => {
    const u = String(url);
    h.calls.push({ url: u, init: init || {} });
    if (/\/qqqide\/sd\/start/.test(u)) {
      return Promise.resolve(mkResponse({
        ok: true, sid: 'sid1', kind: 'age', ttl: 900,
        doc: { url: 'https://www.gh555.com/static/qqqide/doc/sd-age/sd-age.json', id: 'sd-age', w: 460, h: 430 },
      }));
    }
    if (/\/qqqide\/sd\/finish/.test(u)) {
      return Promise.resolve(mkResponse({ ok: true, done: true, data: { declared: true, minor: false } }));
    }
    if (/\/qqqide\/sd\/upload/.test(u)) {
      return Promise.resolve(mkResponse({ ok: true, id: 'up1', name: 'id.png', size: 3, mime: 'image/png', sha256: 'c'.repeat(64) }));
    }
    if (/\/qqqide\/sd\/act/.test(u)) {
      return Promise.resolve(mkResponse({ ok: true, data: { declared: true, minor: false }, cmds: [{ k: 'notice', id: 'n9' }] }));
    }
    return Promise.resolve(mkResponse({ ok: true }));
  };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqideQoast = { show: (m, o) => { h.toasts.push(String(m)); } };
  w.qqqActDoc = {
    slot: (id) => { h.slot = id; return true; },
    notice: (id) => { h.notice = id; },
    card: () => { h.card = true; return true; },
  };
  w.qqqideBridge = mkBridge(h);
  w.eval(fs.readFileSync(SD_SURFACE, 'utf8'));
  return { dom, w, h };
}

test('会话闭环：run(kind) → start → sd.open（带 sid）→ 窗关闭 → finish 回执', async () => {
  const env = boot();
  try {
    const p = env.w.qqqSd.run('age');
    await sleep(30);
    const st = env.h.calls.find((c) => /\/sd\/start/.test(c.url));
    assert.ok(st, '必须先 /sd/start');
    assert.equal(JSON.parse(st.init.body).kind, 'age', 'start 带 kind');
    assert.ok(st.init.headers.Authorization.startsWith('Bearer '), '带登录态（只在主窗）');
    assert.equal(env.h.opened.length, 1, '必须开 SD 窗');
    assert.equal(env.h.opened[0].sid, 'sid1', 'sd.open 必须带会话 sid');
    assert.equal(env.h.opened[0].id, 'sd-age', 'sd.open 带文档 id');
    assert.equal(env.h.opened[0].w, 460);
    assert.equal(env.h.opened[0].h, 430);
    // 模拟文档窗被关闭 → 主窗取回执
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-close', winId: 7, id: 'sd-age', sid: 'sid1' }));
    const r = await p;
    assert.equal(r.ok, true, 'finish done=true → 回执 ok');
    assert.equal(r.data.minor, false, '回执数据原样带回');
    const fin = env.h.calls.find((c) => /\/sd\/finish/.test(c.url));
    assert.ok(fin, '窗关闭后必须 /sd/finish');
    assert.equal(JSON.parse(fin.init.body).sid, 'sid1', 'finish 带 sid');
  } finally { env.w.close(); }
});

test('并发：同一 kind 只跑一场（不弹第二扇、不回假否定）；窗开不起来 → unavailable', async () => {
  const env = boot();
  try {
    const p1 = env.w.qqqSd.run('age');
    const p2 = env.w.qqqSd.run('age');
    await sleep(30);
    assert.equal(env.h.calls.filter((c) => /\/sd\/start/.test(c.url)).length, 1, '同一 kind 只 start 一次');
    assert.equal(env.h.opened.length, 1, '只开一扇窗');
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-close', winId: 7 }));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true, '第一场拿到回执');
    assert.equal(r2, r1, '第二家等的是同一场（同一个结果，不是假否定）');
  } finally { env.w.close(); }

  // 窗开不起来（验签失败 / 拉不到文档）→ unavailable（调用方才能回落）
  const bad = boot();
  try {
    bad.w.qqqideBridge.sd.open = async () => ({ ok: false, error: '内容加载失败' });
    const r = await bad.w.qqqSd.run('age');
    assert.equal(r.ok, false);
    assert.equal(r.unavailable, true, '开窗失败必须标 unavailable（不当作「用户拒绝」）');
  } finally { bad.w.close(); }
});

test('能力桥：sd-api 带 sid + act_id 投 /sd/act 并回执；cmds 就地执行', async () => {
  const env = boot();
  try {
    const p = env.w.qqqSd.run('age');
    await sleep(30);
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-api', rid: 11, winId: 7, op: 'age.declare', data: { adult: true } }));
    await sleep(30);
    const act = env.h.calls.find((c) => /\/sd\/act/.test(c.url));
    assert.ok(act, '必须投 /sd/act');
    const body = JSON.parse(act.init.body);
    assert.equal(body.sid, 'sid1', 'act 的 sid 来自主窗记录（文档拿不到）');
    assert.equal(body.op, 'age.declare');
    assert.equal(body.data.adult, true);
    assert.ok(/^[a-z0-9._-]{1,40}$/.test(body.act_id || ''), '必须带 act_id（服务端按它幂等回放）');
    const res = env.h.res.find((x) => x.rid === 11);
    assert.ok(res, '必须把结果回给壳层');
    assert.equal(res.result.ok, true);
    assert.equal(env.h.notice, 'n9', '服务端回包 cmds 就地执行（notice）');
    // 收尾（避免悬挂）
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-close', winId: 7 }));
    await p;
  } finally { env.w.close(); }
});

test('能力桥：sd-pick 字节上传只回 {id,name,size,mime,sha256}；sd-host 走主窗动作', async () => {
  const env = boot();
  try {
    env.w.qqqideBridge.__events.forEach((cb) => cb({
      type: 'sd-pick', rid: 21, winId: 0, name: 'id.png', mime: 'image/png', size: 3,
      bytes: new Uint8Array([97, 98, 99]),
    }));
    await sleep(30);
    const up = env.h.calls.find((c) => /\/sd\/upload/.test(c.url));
    assert.ok(up, '必须上传 /sd/upload');
    const pr = env.h.res.find((x) => x.rid === 21);
    assert.ok(pr && pr.result.ok, '上传回执必须回给文档窗');
    assert.equal(pr.result.id, 'up1');
    assert.equal(pr.result.mime, 'image/png');
    assert.equal(pr.result.sha256, 'c'.repeat(64));

    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-host', rid: 22, act: { k: 'slot', id: 'accel2027' } }));
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-host', rid: 23, act: { k: 'url', url: 'https://www.gh555.com/x' } }));
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-host', rid: 24, act: { k: 'toast', s: { zh: '好', en: 'ok' } } }));
    await sleep(20);
    assert.equal(env.h.slot, 'accel2027', 'host slot 走 qqqActDoc.slot');
    assert.equal(env.h.ext[0], 'https://www.gh555.com/x', 'host url 走系统浏览器');
    assert.equal(env.h.toasts[0], '好', 'host toast 走 qoast');
    assert.equal(env.h.res.find((x) => x.rid === 22).result.ok, true);
  } finally { env.w.close(); }
});

test('launch / openDoc：窗一开就 resolve；任意签名文档也拿会话（kind=doc）', async () => {
  const env = boot();
  try {
    // launch 不等窗关闭就 resolve（投放面 place=window 用）
    const r = await env.w.qqqSd.launch('campaign', { id: 'accel2027' });
    assert.equal(r.ok, true, 'launch 窗一开就 ok');
    const st = env.h.calls.find((c) => /\/sd\/start/.test(c.url));
    assert.equal(JSON.parse(st.init.body).kind, 'campaign');
    assert.equal(JSON.parse(st.init.body).id, 'accel2027', 'campaign 只发 id（文档由服务端查清单）');

    // openDoc：任意签名文档 → kind=doc + doc 字段
    const r2 = await env.w.qqqSd.openDoc({ url: 'https://www.gh555.com/static/qqqide/doc/x/x.json', id: 'x', w: 320, h: 200 });
    assert.equal(r2.ok, true);
    const st2 = JSON.parse(env.h.calls.filter((c) => /\/sd\/start/.test(c.url))[1].init.body);
    assert.equal(st2.kind, 'doc');
    assert.equal(st2.doc.url, 'https://www.gh555.com/static/qqqide/doc/x/x.json');
    assert.equal(st2.doc.id, 'x');
    assert.equal(st2.doc.w, 320, '尺寸随会话带给服务端（文档决定窗口大小）');
  } finally { env.w.close(); }
});

test('通用闸门：intercept({code:"NEED_SD"}) / NEED_AGE_DECLARE 自动跑一次会话', async () => {
  const env = boot();
  try {
    const p = env.w.qqqSd.intercept({ code: 'NEED_SD', kind: 'age' });
    assert.ok(p && typeof p.then === 'function', 'intercept 必须返回 Promise');
    await sleep(30);
    assert.equal(env.h.opened.length, 1, 'NEED_SD 必须开 SD 窗');
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-close', winId: 7 }));
    const r = await p;
    assert.equal(r.ok, true, '回执 ok = 放行');
    assert.equal(env.w.qqqSd.intercept({ ok: true }), null, '无关回包不拦截');

    const p2 = env.w.qqqSd.intercept({ code: 'NEED_AGE_DECLARE' });
    assert.ok(p2, 'NEED_AGE_DECLARE 等价 kind=age');
    await sleep(30);
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-close', winId: 7 }));
    await p2;

    // 闸门解析只在一处（qqqSd.gateKind）：网关与 intercept 共用
    assert.equal(env.w.qqqSd.gateKind({ code: 'NEED_SD', kind: 'age' }), 'age');
    assert.equal(env.w.qqqSd.gateKind({ need_sd: { kind: 'k1' } }), 'k1');
    assert.equal(env.w.qqqSd.gateKind({ ok: true }), '', '非闸门回包 → 空串');
    assert.equal(env.w.qqqSd.gateKind(null), '');
  } finally { env.w.close(); }
});

test('结论未知不当拒绝：finish 取不到回执 → unavailable（调用方才能回落 / 重问）', async () => {
  const env = boot();
  try {
    const p = env.w.qqqSd.run('age');
    await sleep(30);
    env.w.fetch = () => Promise.reject(new Error('net'));   // 关窗时两条线路都取不到回执
    env.w.qqqideBridge.__events.forEach((cb) => cb({ type: 'sd-close', winId: 7 }));
    const r = await p;
    assert.equal(r.ok, false);
    assert.equal(r.unavailable, true, '结论未知必须标 unavailable（不得当用户拒绝）');
  } finally { env.w.close(); }
});

test('能力协商：有 qqqSd 时活动请求带 sd1', async () => {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  w.fetch = (url) => { calls.push(String(url)); return Promise.resolve(mkResponse({ ok: true, ui: { v: 1, at: 1, ttl: 60, slots: [] } })); };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqideBridge = { ad: { open: async () => ({ ok: true }), doc: async () => ({ ok: false }), onEvent: () => () => { } } };
  w.qqqSd = { available: () => true };
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  try {
    await sleep(30);
    assert.ok(/caps=[^&]*sd1/.test(calls[0]), '有 SD 能力 → caps 带 sd1: ' + calls[0]);
  } finally { w.close(); }
});

test('源码闸：SD 窗 = 独立沙箱 + 通用 cap 白名单；文档窗永远拿不到 token；旧入口已删', () => {
  const surf = fs.readFileSync(SD_SURFACE, 'utf8');
  assert.ok(!/innerHTML\s*=/.test(surf), 'sd-surface 禁拼 HTML');
  assert.ok(/qqqSd/.test(surf) && /intercept/.test(surf), '必须导出 qqqSd.run / intercept');
  assert.ok(/gateKind/.test(surf), '闸门解析只在 sd-surface（唯一解析点）');
  assert.ok(/PANEL_ZONES/.test(surf) && /qqq-wing-left/.test(surf), 'dz 指令要认三个 zone（面板可被搬到左右翼）');
  assert.equal(/sd\.open\(\{[^}]*token/.test(surf), false, 'sd.open 绝不带 token');
  assert.ok(/sd\/act/.test(surf) && /sd\/start/.test(surf) && /sd\/finish/.test(surf), '三端点都要用');
  assert.ok(/act_id/.test(surf), 'act 必须带 act_id（服务端幂等）');
  assert.ok(/_inflight\[/.test(surf), '同一 kind 并发必须共用一场（禁回假否定）');
  assert.equal(/doc-act/.test(surf), false, '旧 doc-act 通道已删（能力桥是唯一出口）');

  const docPre = fs.readFileSync(DOC_PRELOAD, 'utf8');
  assert.ok(/cap:\s*\(op/.test(docPre) && /qqqide:doc:cap/.test(docPre), 'doc-preload 必须暴露 cap');
  assert.equal(/getAuthToken|Authorization/.test(docPre), false, '文档窗 preload 不得接触登录态');
  assert.equal(/\bact:\s*\(/.test(docPre), false, '旧 act() 已删（关窗也是 cap）');

  const pre = fs.readFileSync(PRELOAD, 'utf8');
  assert.ok(/'qqqide:sd:open'/.test(pre) && /'qqqide:sd:res'/.test(pre), '主窗 preload 必须暴露 sd.open / sd.res');
  assert.equal(/'qqqide:ad:openDoc'/.test(pre), false, '旧 ad.openDoc 已删（唯一入口 sd.open）');

  const host = fs.readFileSync(SD_HOST, 'utf8');
  assert.ok(/ipcMain\.handle\('qqqide:sd:open'/.test(host), '壳层必须注册 qqqide:sd:open');
  assert.ok(/ipcMain\.handle\('qqqide:doc:cap'/.test(host), '壳层必须注册 qqqide:doc:cap');
  assert.ok(/ipcMain\.handle\('qqqide:sd:res'/.test(host), '壳层必须注册 qqqide:sd:res');
  assert.equal(/qqqide:doc:act/.test(host), false, '旧 qqqide:doc:act 已删');
  assert.ok(/sandbox: true/.test(host) && /contextIsolation: true/.test(host) && /webSecurity: true/.test(host), 'SD 窗必须是沙箱 + 隔离');
  assert.ok(/nodeIntegration: false/.test(host), 'SD 窗不得开 node');
  assert.ok(/setWindowOpenHandler/.test(host) && /will-navigate/.test(host), 'SD 窗必须禁导航 / 禁开新窗');
  assert.ok(/setPermissionRequestHandler/.test(host) && /setPermissionCheckHandler/.test(host), 'SD 窗权限两道都必须挂（默认拒）');
  assert.ok(/_mediaAllowed\(/.test(host) && /case 'cam':/.test(host), '权限唯一例外 = 本窗 cap(cam) 点头过的 media（关窗即失效）');
  assert.equal(/cb\(false\)/.test(host), false, '不得再无脑一律拒（那会把已点头的 media 也拒掉）');
  for (const op of ["'api'", "'pick'", "'host'", "'clip.read'", "'clip.write'", "'notify'", "'store.get'", "'store.set'", "'win'", "'close'"]) {
    assert.ok(host.includes('case ' + op + ':'), '能力桥白名单缺 op: ' + op);
  }
  assert.ok(/isFocused\(\)/.test(host) && /showMessageBox/.test(host), 'clip.read 必须聚焦 + 用户确认');
  assert.ok(/MAX_SD_WINS/.test(host), 'SD 窗必须限并发（多窗但封顶）');
  assert.ok(/doc-preload\.js/.test(host) && /DOC_SCHEME/.test(host), 'SD 窗载的是 qqqide-doc://run 与 doc-preload');
  // ★ 2027-01-02：自定义协议不跨 session 共享 —— 分区 session 必须自己注册（否则 loadURL 失败、窗停在 about:blank）
  assert.ok(/fromPartition\(DOC_SCHEME\)/.test(host) && /registerDocSchemes\(ses\)/.test(host), 'SD 窗的 partition session 必须注册 qqqide-doc 协议（否则空白窗）');

  const ad = fs.readFileSync(AD_HOST, 'utf8');
  assert.ok(/export async function loadDocForRun/.test(ad), 'ad-host 必须导出 loadDocForRun（验签唯一入口）');
  assert.ok(/export function registerDocSchemes\(/.test(ad), '协议注册必须可按 session 注册（分区 session 不共享自定义协议）');
  assert.ok(/registerDocSchemes\(session\.defaultSession\)/.test(ad), '默认 session 也要注册（主窗 iframe / 媒体）');
  assert.ok(/registerDocSchemes\(ses\)/.test(ad), '广告窗自己的 partition session 也要注册');
  assert.equal(/_docWin/.test(ad), false, '旧单例文档窗已拆除（归 sd-host）');

  const main = fs.readFileSync(MAIN, 'utf8');
  assert.ok(/registerSdIpc/.test(main), 'main.ts 必须注册 SD IPC');

  const gw = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'agent-gateway.js'), 'utf8');
  assert.ok(/qqqSd\.gateKind/.test(gw), '网关只取用 qqqSd.gateKind（禁第二份闸门解析）');
  assert.ok(/qqqSd\.intercept/.test(gw), '网关跑闸门会话走 qqqSd.intercept（唯一入口）');
  assert.equal(/json\.code === 'NEED_AGE_DECLARE'/.test(gw), false, '网关不得再自带一份闸门解析');
  assert.ok(/_awaitSdGate\(self, _sdGateAsk\(_json\)\)/.test(gw), '等闸门会话必须与 Stop 竞速（否则窗一空白就守到 20 分钟）');

  const html = fs.readFileSync(HTML, 'utf8');
  assert.ok(/core\/sd-surface\.js/.test(html), '主窗口必须加载 sd-surface.js');
  assert.equal(/age-card/.test(html), false, '旧年龄卡片已删（SD 文档是唯一入口）');
  const sw = fs.readFileSync(SW, 'utf8');
  assert.ok(/core\/sd-surface\.js/.test(sw), 'SW 预缓存必须收录 sd-surface.js');
  assert.equal(/age-card/.test(sw), false, 'SW 预缓存不得再收 age-card');
});

test('闸门等待与 Stop 竞速：abort → 立刻退出等待（不再守到 20 分钟 fetch_deadline）', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'agent-gateway.js'), 'utf8');
  const m = src.match(/function _awaitSdGate\(ag, p\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'agent-gateway 必须有 _awaitSdGate');
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const w = dom.window;
  try {
    const awaitSdGate = w.eval('(' + m[0].replace('function _awaitSdGate', 'function') + ')');
    const never = new Promise(() => { });
    // ① 用户点 Stop → 立刻返回 aborted（不等永不 settle 的会话）
    const stop = new AbortController();
    const p = awaitSdGate({ _stopCtrl: stop, abortController: new AbortController() }, never);
    setTimeout(() => stop.abort(), 15);
    const r = await p;
    assert.equal(r.aborted, true, 'Stop → 立刻退出等待');
    // ② 已经 abort 的会话：直接返回 aborted
    const dead = new AbortController(); dead.abort();
    const r2 = await awaitSdGate({ _stopCtrl: dead, abortController: new AbortController() }, never);
    assert.equal(r2.aborted, true, '已 abort → 不再等');
    // ③ 正常回执：ok 透传
    const r3 = await awaitSdGate({ _stopCtrl: new AbortController(), abortController: new AbortController() }, Promise.resolve(true));
    assert.equal(r3.ok, true, '回执 ok 透传');
    const r4 = await awaitSdGate({ _stopCtrl: new AbortController(), abortController: new AbortController() }, Promise.resolve(false));
    assert.equal(r4.ok, false, '回执 false → ok=false（不是 aborted）');
  } finally { w.close(); }
});

test('act_id 并发幂等 + 上传配额原子：占位表 / 条件 UPSERT；反馈 kind 与 op 已登记', () => {
  const go = readGaea('internal/http/handlers_qqqide_sd.go');
  if (!go) return;
  assert.ok(/sdClaimAct/.test(go) && /sd_act_claim/.test(go) && /ON CONFLICT \(sid, act_id\)/.test(go), '同一 act_id 并发只能执行一次');
  assert.ok(/retry/.test(go), '抢占失败必须告诉调用方「稍后重试」（不得当拒绝）');
  assert.ok(/sdUploadQuotaClaim/.test(go) && /sd_upload_quota/.test(go) && /RETURNING cnt, bytes/.test(go), '上传配额必须条件 UPSERT 原子占位');
  assert.ok(/sdUploadQuotaRelease/.test(go), '上传后续失败必须退回刚占的配额');
  const mig = readGaea('migrations/0204_sd_claim.up.sql');
  assert.ok(/sd_act_claim/.test(mig) && /sd_upload_quota/.test(mig), '迁移 0204 必须建这两张表');
  // kind=feedback：SD 系统里「收集用户输入」这一类需求的样板（第二条 sdKinds = 客户端不加一行代码）
  assert.ok(/"feedback":/.test(go) && /sd-feedback\/sd-feedback\.json/.test(go), 'feedback kind 必须存在（带文档）');
  assert.ok(/sdFeedbackSend/.test(go) && /sdFeedbackGet/.test(go), 'feedback 的两个 op 必须有');
  assert.ok(/INSERT INTO sd_feedback/.test(go), '反馈必须落库');
  assert.ok(/sd_uploads WHERE id = \$1 AND doer_id = \$2/.test(go), '附件只能是自己传的（别人的 id 不算数）');
  const mig5 = readGaea('migrations/0205_sd_feedback.up.sql');
  assert.ok(/sd_feedback/.test(mig5), '迁移 0205 必须建 sd_feedback');
  // 投放面推送：act:global 频道 + 指纹瞭望（已在 main.go 拉起）
  const push = readGaea('internal/http/activity_push.go');
  assert.ok(/act:global/.test(push) && /Broadcast\(/.test(push), '必须向 act:global 广播');
  const main = readGaea('cmd/api/main.go');
  assert.ok(/StartActivityPush\(/.test(main), 'main.go 必须拉起推送瞭望');
});

test('样板文档 2：sd-feedback → fb.get / pick / fb.send / close（文档不带网络与登录态）', async () => {
  const src = readGaea('cf/qqqide/doc_src/sd_feedback/doc.js');
  const html = readGaea('cf/qqqide/doc_src/sd_feedback/doc.html');
  if (!src || !html) return;
  const body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/) || [, html])[1] || html;
  const dom = new JSDOM('<!doctype html><html data-qlang="zh"><body>' + body + '</body></html>', {
    url: 'qqqide-doc://run/x', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  w.qqqideDoc = {
    cap: (op, args) => {
      calls.push({ op, args });
      if (args && args.op === 'fb.get') return Promise.resolve({ ok: true, data: { left: 5 } });
      if (args && args.op === 'fb.send') return Promise.resolve({ ok: true, data: { id: 'f1' } });
      if (op === 'pick') return Promise.resolve({ ok: true, id: 'u1', name: 'shot.png', size: 3, mime: 'image/png' });
      return Promise.resolve({ ok: true });
    },
  };
  w.eval(src);
  await sleep(20);
  assert.equal(calls[0].args.op, 'fb.get', '进窗先问余量');
  assert.ok(w.document.getElementById('left').textContent.includes('5'), '余量必须上屏');
  w.document.getElementById('pick').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await sleep(20);
  assert.ok(w.document.getElementById('file').textContent.includes('shot.png'), '附件名必须上屏');
  w.document.getElementById('text').value = '卡住了';
  w.document.getElementById('contact').value = 'a@b.c';
  w.document.getElementById('send').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await sleep(20);
  const s = calls.find((c) => c.args && c.args.op === 'fb.send');
  assert.ok(s, '必须发 fb.send');
  assert.equal(s.args.data.text, '卡住了');
  assert.equal(s.args.data.upload, 'u1', '附件 id 必须随提交带上');
  assert.equal(w.document.getElementById('r').hidden, false, '结果卡可见');
  assert.equal(w.document.getElementById('f').hidden, true, '表单隐藏');
  w.document.getElementById('done').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  assert.ok(calls.some((c) => c.op === 'close'), '完成 → cap close');
  // 源码闸：文档脚本永不自建网络 / 不碰登录态
  assert.equal(/fetch\(|XMLHttpRequest|WebSocket|getAuthToken/.test(src), false, 'SD 文档脚本不得自建网络或拿登录态');
});

test('投放面推送：gaea-host 订阅 act:global → qqq-act-push；活动条收到就重拉', async () => {
  const gh = fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'gaea-host.js'), 'utf8');
  assert.ok(/'act:global'/.test(gh), 'gaea-host 必须复用同一条 WS 订阅 act:global');
  assert.ok(/qqq-act-push/.test(gh), '收到 act 广播必须转成 qqq-act-push 事件');
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/qqq-act-push/.test(strip), '活动条必须监听推送');

  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  w.fetch = (u) => { calls.push(String(u)); return Promise.resolve(mkResponse({ ok: true, ui: { v: 1, at: 1, ttl: 60, slots: [] } })); };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  try {
    await sleep(30);
    const n0 = calls.length;
    w.document.dispatchEvent(new w.CustomEvent('qqq-act-push', { detail: { rev: 'x' } }));
    await sleep(30);
    assert.equal(calls.length, n0 + 1, '推送 → 立即重拉一次');
    w.document.dispatchEvent(new w.CustomEvent('qqq-act-push', { detail: { rev: 'y' } }));
    await sleep(30);
    assert.equal(calls.length, n0 + 1, '3 秒闸门：连续推送不刷屏');
  } finally { w.close(); }
});

test('服务端动作 {k:"sd"}：卡片里的按钮能开任意 SD 会话（服务器决定入口）', async () => {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const ui = {
    v: 1, at: 1, ttl: 60,
    slots: [{
      id: 'fb', imp: 5, name: 'x',
      card: { w: 520, title: { zh: '卡片', en: 'Card' }, blocks: [{ t: 'btn', v: '意见反馈', act: { k: 'sd', kind: 'feedback' } }] },
    }],
  };
  w.fetch = () => Promise.resolve(mkResponse({ ok: true, ui }));
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqideQoast = { show: () => { } };
  const launched = [];
  w.qqqSd = { launch: (k) => { launched.push(k); return Promise.resolve({ ok: true }); }, run: () => Promise.resolve({ ok: true }) };
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  try {
    await sleep(30);
    w.document.querySelector('.qqq-act-widget').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await sleep(30);
    const btn = w.document.querySelector('.qqq-act-cta');
    assert.ok(btn, '按钮必须渲染');
    btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await sleep(20);
    assert.equal(launched[0], 'feedback', '服务端数据驱动的 SD 入口必须能开会话');
  } finally { w.close(); }
});

test('服务端：SD 端点 + 会话表 + 路由齐全；文档已签名可复验', () => {
  const go = readGaea('internal/http/handlers_qqqide_sd.go');
  if (!go) return;   // 未带 gaea 仓（CI 只跑客户端）→ 跳过
  assert.ok(/QqqideSdStart/.test(go) && /QqqideSdAct/.test(go) && /QqqideSdFinish/.test(go) && /QqqideSdUpload/.test(go), '四个 handler 都要有');
  assert.ok(/"age"/.test(go) && /sd-age\/sd-age\.json/.test(go), 'age 会话类型与文档地址');
  assert.ok(/sdDataMaxBytes\s*=\s*4096/.test(go), 'data 上限 4KB');
  assert.ok(/WHERE sid=\$1 AND doer_id=\$2/.test(go), 'sid 必须只认创建者');
  // ① 已完成会话不受 TTL 限制：finish 的查询不得带 expires_at 条件
  const fin = (go.match(/func QqqideSdFinish[\s\S]*?\n}/) || [''])[0];
  assert.ok(fin && !/expires_at/.test(fin), 'finish 不得被 TTL 拦住（答完放一小时也要拿到回执）');
  assert.ok(/sdActCached/.test(go) && /sdCacheAct/.test(go), 'act_id 幂等缓存必须在');
  assert.ok(/tx\.Commit/.test(go) && /sd\.act: age declare state/.test(go), 'age.declare 必须与状态同一事务');
  assert.ok(/sdUploadDailyCount/.test(go) && /sdUploadQuota/.test(go), '上传必须有每日配额');
  assert.ok(/sdSniffMime\(buf\)/.test(go), '上传只认内容签名（不看扩展名）');
  assert.equal(/sdSniffMime\(buf, /.test(go), false, '旧的扩展名兜底签名已删');
  const routes = readGaea('internal/http/routes.go');
  assert.ok(/\/qqqide\/sd\/start/.test(routes) && /\/qqqide\/sd\/act/.test(routes) && /\/qqqide\/sd\/finish/.test(routes) && /\/qqqide\/sd\/upload/.test(routes), '四条路由必须注册');
  const mig = readGaea('migrations/0202_sd_session.up.sql');
  assert.ok(/sd_sessions/.test(mig) && /sd_uploads/.test(mig), '迁移 0202 必须建表');
  const mig2 = readGaea('migrations/0203_sd_index.up.sql');
  assert.ok(/idx_sd_sessions_expires/.test(mig2) && /idx_sd_uploads_created/.test(mig2), '迁移 0203 必须有清理索引');

  // 签名文档：用客户端内嵌公钥复验 sd-age.json
  const manifestPath = path.join(GAEA, 'web', 'static', 'qqqide', 'doc', 'sd-age', 'sd-age.json');
  const sigPath = manifestPath + '.sig';
  if (!fs.existsSync(manifestPath) || !fs.existsSync(sigPath)) return;
  const src = fs.readFileSync(path.join(ROOT, 'shell', 'auto-updater.ts'), 'utf8');
  const m = src.match(/AUTO_UPDATE_PUBKEY_HEX\s*=\s*['"]([0-9a-fA-F]+)['"]/);
  assert.ok(m, '必须能取到内嵌公钥');
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(m[1], 'hex')]);
  const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  const raw = fs.readFileSync(manifestPath);
  assert.equal(crypto.verify(null, raw, key, fs.readFileSync(sigPath)), true, 'sd-age 文档签名必须可复验');
  const doc = JSON.parse(raw.toString('utf8'));
  assert.equal(doc.id, 'sd-age');
  assert.ok(doc.script && /cap\('api'/.test(doc.script), 'SD 文档带脚本且只走能力桥');
  assert.equal(/fetch\(|XMLHttpRequest|WebSocket/.test(doc.script), false, 'SD 文档脚本不得自建网络');

  // 第二份签名文档（意见反馈）：同一把公钥也必须能复验，脚本同样不得自建网络
  const fbPath = path.join(GAEA, 'web', 'static', 'qqqide', 'doc', 'sd-feedback', 'sd-feedback.json');
  assert.ok(fs.existsSync(fbPath) && fs.existsSync(fbPath + '.sig'), 'sd-feedback 文档必须已签发');
  const fbRaw = fs.readFileSync(fbPath);
  assert.equal(crypto.verify(null, fbRaw, key, fs.readFileSync(fbPath + '.sig')), true, 'sd-feedback 签名必须可复验');
  const fbDoc = JSON.parse(fbRaw.toString('utf8'));
  assert.equal(fbDoc.id, 'sd-feedback');
  assert.ok(/cap\('api'/.test(fbDoc.script || ''), 'feedback 文档脚本只走能力桥');
  assert.equal(/fetch\(|XMLHttpRequest|WebSocket/.test(fbDoc.script || ''), false, 'feedback 文档脚本不得自建网络');
});

test('样板文档逻辑：sd-age 文档脚本走 age.get → age.declare → 结果卡', async () => {
  const src = readGaea('cf/qqqide/doc_src/sd_age/doc.js');
  const html = readGaea('cf/qqqide/doc_src/sd_age/doc.html');
  if (!src || !html) return;
  const body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/) || [])[1] || html;
  const dom = new JSDOM('<!doctype html><html data-qlang="zh"><body>' + body + '</body></html>', {
    url: 'qqqide-doc://run/x', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  w.qqqideDoc = {
    cap: (op, args) => {
      calls.push({ op, args });
      if (args && args.op === 'age.get') return Promise.resolve({ ok: true, data: { declared: false, minor: false } });
      if (args && args.op === 'age.declare') return Promise.resolve({ ok: true, data: { declared: true, minor: !!args.data.adult === false } });
      return Promise.resolve({ ok: true });
    },
  };
  w.eval(src);
  await sleep(20);
  assert.equal(calls[0].args.op, 'age.get', '进窗先问状态');
  assert.equal(w.document.getElementById('q').hidden, false, '问句层可见');
  assert.ok(w.document.getElementById('yes').textContent.includes('18'), '问句按钮有文案');
  w.document.getElementById('yes').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await sleep(20);
  const dec = calls.find((c) => c.args.op === 'age.declare');
  assert.ok(dec, '点击必须发 age.declare');
  assert.equal(dec.args.data.adult, true);
  assert.equal(w.document.getElementById('r').hidden, false, '结果卡可见');
  assert.equal(w.document.getElementById('q').hidden, true, '问句层隐藏');
  w.document.getElementById('done').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  assert.ok(calls.some((c) => c.op === 'close'), '完成 → cap close');
});

test('卡片型会话：start 回 card → 主窗卡片（不开窗口）→ sdact 换卡 → 关卡片 → finish', async () => {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  const st = { opened: [], gateCard: null, onClose: null, painted: null };
  w.fetch = (url, init) => {
    const u = String(url);
    calls.push({ url: u, init: init || {} });
    if (/\/qqqide\/sd\/start/.test(u)) {
      return Promise.resolve(mkResponse({
        ok: true, sid: 'sidc', kind: 'age', ttl: 900,
        doc: { url: 'https://www.gh555.com/static/qqqide/doc/sd-age/sd-age.json', id: 'sd-age', w: 460, h: 430 },
        card: { w: 460, title: { zh: '年龄确认', en: 'Age confirmation' }, blocks: [{ t: 'btn', v: '是', act: { k: 'sdact', op: 'age.declare', data: { adult: true } } }] },
      }));
    }
    if (/\/qqqide\/sd\/act/.test(u)) {
      return Promise.resolve(mkResponse({ ok: true, data: { declared: true, minor: false }, card: { title: { zh: '已满 18 周岁', en: '18 or older' }, blocks: [] } }));
    }
    if (/\/qqqide\/sd\/finish/.test(u)) return Promise.resolve(mkResponse({ ok: true, done: true, data: { declared: true, minor: false } }));
    return Promise.resolve(mkResponse({ ok: true }));
  };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqideQoast = { show: () => { } };
  w.qqqActDoc = {
    gate: (card, onClose) => { st.gateCard = card; st.onClose = onClose; return true; },
    paint: (card) => { st.painted = card; },
    close: () => { if (st.onClose) { const f = st.onClose; st.onClose = null; f(); } },
  };
  w.qqqideBridge = mkBridge({ opened: st.opened, res: [] });
  w.eval(fs.readFileSync(SD_SURFACE, 'utf8'));
  try {
    const p = w.qqqSd.run('age');
    await sleep(30);
    assert.equal(st.opened.length, 0, '卡片型会话绝不开窗口（不占编队）');
    assert.ok(st.gateCard && /年龄确认/.test(st.gateCard.title.zh), '卡必须画在主窗');
    const btn = { tagName: 'BUTTON', textContent: '是', disabled: false };
    w.qqqSd.cardAct({ op: 'age.declare', data: { adult: true } }, btn);
    await sleep(30);
    const act = calls.find((c) => /\/sd\/act/.test(c.url));
    assert.ok(act, '卡里的按钮必须投 /sd/act');
    const body = JSON.parse(act.init.body);
    assert.equal(body.sid, 'sidc');
    assert.equal(body.op, 'age.declare');
    assert.equal(body.data.adult, true);
    assert.ok(/^[a-z0-9._-]{1,40}$/.test(body.act_id || ''), '必须带 act_id（幂等）');
    assert.ok(st.painted && /已满/.test(st.painted.title.zh), '回包带 card → 就地换卡');
    assert.equal(btn.disabled, false, '按钮必须恢复可点');
    w.qqqActDoc.close();
    const r = await p;
    assert.equal(r.ok, true, 'finish done=true → 闸门放行');
    const fin = calls.find((c) => /\/sd\/finish/.test(c.url));
    assert.ok(fin && JSON.parse(fin.init.body).sid === 'sidc', '关卡片后必须 finish');
  } finally { w.close(); }
});

test('卡片型会话（活动条）：gate() 画卡；{k:"sdact"} → qqqSd.cardAct；关卡片回调闸门', async () => {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window;
  w.fetch = () => Promise.resolve(mkResponse({ ok: true, ui: { v: 1, at: 1, ttl: 60, slots: [] } }));
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqideQoast = { show: () => { } };
  const acts = [];
  w.qqqSd = { cardAct: (a) => { acts.push(a); } };
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  try {
    let closed = 0;
    const ok = w.qqqActDoc.gate({
      w: 460, tint: 'green', title: { zh: '年龄确认', en: 'Age confirmation' },
      blocks: [{ t: 'btn', v: '是 · 已满 18 周岁', act: { k: 'sdact', op: 'age.declare', data: { adult: true } } }],
    }, () => { closed++; });
    assert.equal(ok, true, 'gate 必须画出卡片');
    assert.ok(w.document.querySelector('.qqq-act-overlay .qqq-act-modal'), '卡片必须画在主窗覆盖层里');
    const btn = w.document.querySelector('.qqq-act-cta');
    btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.equal(acts.length, 1, 'sdact 必须路由到 qqqSd.cardAct');
    assert.equal(acts[0].op, 'age.declare');
    w.qqqActDoc.paint({ w: 460, title: { zh: '已满 18 周岁', en: '18 or older' }, blocks: [] });
    assert.ok(w.document.querySelector('.qqq-act-card-title').textContent.includes('已满'), 'paint 就地换卡');
    w.qqqActDoc.close();
    assert.equal(closed, 1, '关卡片必须回调闸门（sd-surface 据此 finish）');
    assert.equal(w.document.querySelector('.qqq-act-overlay'), null, '覆盖层必须移除');
  } finally { w.close(); }
});

test('卡片型闸门 = qd 主窗卡片：服务端 Card 标记 + 卡块；辅助窗不占编队编号', () => {
  const go = readGaea('internal/http/handlers_qqqide_sd.go');
  const card = readGaea('internal/http/handlers_qqqide_sd_card.go');
  if (go && card) {
    assert.ok(/Card\s+bool/.test(go), 'sdKind 必须有 Card 标记');
    const age = (go.match(/"age":\s*\{[\s\S]*?\n\t\},/) || [''])[0];
    assert.ok(/Card:\s*true/.test(age), 'age 必须是卡片型（主窗卡片，不开窗口）');
    assert.ok(/sdCardOf\(kind, d, doerID\)/.test(go) && /resp\["card"\]\s*=\s*card/.test(go), 'start 回包必须带 card');
    assert.ok(/"card":\s*sdAgeCard\(true, minor\)/.test(go), 'age.declare 回包必须带结果卡');
    assert.ok(/func sdAgeCard/.test(card) && /sdact/.test(card), '年龄卡由服务端块型拼装，按钮动作为 sdact');
    assert.ok(/uiT\(/.test(card), '文案双语（uiT）');
  }
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/gate: function \(card, onClose\)/.test(strip), '活动条必须导出 gate（卡片型会话）');
  assert.ok(/paint: function \(card\)/.test(strip), '必须能就地换卡');
  assert.ok(/_gateClose/.test(strip) && /act\.k === 'sdact'/.test(strip), 'sdact 动作必须路由到 sd-surface');
  const surf = fs.readFileSync(SD_SURFACE, 'utf8');
  assert.ok(/function cardAct/.test(surf) && /function runCardSession/.test(surf), 'sd-surface 必须支持卡片型会话');
  assert.ok(/if \(j\.card\)/.test(surf), 'start 回 card → 走卡片（不 open 窗口）');
  const sq = fs.readFileSync(path.join(ROOT, 'shell', 'squad-manager.ts'), 'utf8');
  assert.ok(/export function noSquad\(/.test(sq), '编队必须有 noSquad（辅助窗不占编号）');
  assert.ok(/noSquad\(win\)/.test(fs.readFileSync(SD_HOST, 'utf8')), 'SD 文档窗不得占编队槽位');
  assert.ok(/noSquad\(win\)/.test(fs.readFileSync(AD_HOST, 'utf8')), '广告窗不得占编队槽位');
});
