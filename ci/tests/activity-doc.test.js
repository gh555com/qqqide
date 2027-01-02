// ci/tests/activity-doc.test.js — 投放面文档（doc）+ campaign（2027-01-01）
//
// 守的是什么：
//   ① 能力协商：桥里有 ad.doc 才带 doc1（老客户端仍只带 act1,ad1,promo1）
//   ② {t:"doc"} 块：iframe sandbox=""（无脚本） + 热区 / 活数由父层叠；失败必须上屏
//   ③ ui.campaigns：modal 弹整窗文档卡（尺寸来自文档）；频控 once / daily / launch；force 忽略让路
//   ④ 源码闸：文档一律经壳层验签协议；主窗 CSP 认 qqqide-doc:；壳层有 qqqide:ad:doc 处理器
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const STRIP = path.join(ROOT, 'server-app', 'core', 'activity-strip.js');
const HTML = path.join(ROOT, 'server-app', 'index.html');
const PRELOAD = path.join(ROOT, 'shell', 'preload.ts');
const ADHOST = path.join(ROOT, 'shell', 'ad-host.ts');
const MAIN = path.join(ROOT, 'shell', 'main.ts');
const DLINE = path.join(ROOT, 'server-app', 'core', 'dline-card.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mkResponse = (obj, ok = true, status = 200) => ({ ok, status, json: () => Promise.resolve(obj) });

function mkStore() {
  const data = {};
  return {
    data,
    simple: (ns) => ({
      get: (k) => { const v = data[ns + ':' + k]; return v === undefined ? null : JSON.parse(JSON.stringify(v)); },
      set: (k, v) => { data[ns + ':' + k] = JSON.parse(JSON.stringify(v)); },
    }),
  };
}

const SHA = 'b'.repeat(64);
const DOC_INFO = {
  ok: true, sha: SHA, id: 'accel2027', rev: 1, w: 520, h: 440,
  hits: [{ x: 10, y: 70, w: 80, h: 10, act: { k: 'slot', id: 'accel2027' } }],
  live: [{ x: 40, y: 20, w: 20, h: 6, t: 'cd', to: 4102444800, fmt: 'hms' }],
  src: 'qqqide-doc://doc/' + SHA,
};

function docBridge(over) {
  return {
    ad: Object.assign({
      open: async () => ({ ok: true }),
      media: async (m) => ({ ok: true, src: 'qqqide-ad://media/' + m.sha256 }),
      doc: async (q) => Object.assign({}, DOC_INFO, { id: q.id || q.id }),

      onEvent: () => { },
    }, over || {}),
  };
}

function boot(opts) {
  const extra = opts.extraHtml || '';
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span>' + extra + '</body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  w.fetch = (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return Promise.resolve(mkResponse({ ok: true, ui: opts.ui }));
  };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqBootInfo = { version: '0.4.200', platform: 'win32' };
  if (opts.store) w.qgs = opts.store;
  if (opts.bridge) w.qqqideBridge = opts.bridge;
  w.qqqideQoast = { show: (m) => { (opts.toasts = opts.toasts || []).push(String(m)); } };
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  return { dom, w, calls, toasts: opts.toasts || [] };
}

const SLOTS = [{
  id: 'accel2027', imp: 5, tint: 'gold', icon: 'clock', iconAlways: true, name: '2027 Boost',
  card: { w: 560, tint: 'gold', icon: 'clock', title: { zh: '加速卡详情', en: 'Boost details' }, blocks: [] },
}];

test('能力协商：桥里有 ad.doc 才带 doc1', async () => {
  const plain = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS }, bridge: { ad: { open: async () => ({ ok: true }), onEvent: () => { } } } });
  try {
    await sleep(20);
    assert.ok(/caps=act1(%2C|,)ad1(%2C|,)promo1(&|$)/.test(plain.calls[0].url), '没有 doc 桥就不带 doc1：' + plain.calls[0].url);
  } finally { plain.w.close(); }

  const env = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS }, bridge: docBridge() });
  try {
    await sleep(20);
    assert.ok(/caps=act1%2Cad1%2Cdoc1%2Cpromo1/.test(env.calls[0].url) || /caps=act1,ad1,doc1,promo1/.test(env.calls[0].url), 'doc 桥在 → 带 doc1：' + env.calls[0].url);
  } finally { env.w.close(); }
});

test('{t:"doc"} 块：iframe sandbox="" + 热区可点 + 活数挂 data-cd', async () => {
  const ui = {
    v: 1, at: 1, ttl: 60, slots: [{
      id: 'accel2027', imp: 5, tint: 'gold', icon: 'clock', name: '2027 Boost',
      card: {
        w: 560, tint: 'gold', title: { zh: '文档卡', en: 'Doc card' },
        blocks: [{ t: 'doc', url: 'https://static.gh555.com/qqqide/doc/x/x.json', id: 'x', h: 300 }],
      },
    }, {
      id: 'other', imp: 6, tint: 'green', icon: 'px-leaf', name: 'Other',
      card: { w: 560, tint: 'green', title: { zh: '第二个卡片', en: 'Second card' }, blocks: [] },
    }],
  };
  const env = boot({
    ui,
    bridge: docBridge({
      doc: async () => Object.assign({}, DOC_INFO, {
        hits: [{ x: 10, y: 70, w: 80, h: 10, act: { k: 'slot', id: 'other' } }],
      }),
    }),
  });
  try {
    await sleep(20);
    env.w.document.querySelector('.qqq-act-widget').dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(40);
    const box = env.w.document.querySelector('.qqq-act-doc');
    assert.ok(box, '文档块必须渲染');
    assert.equal(box.style.height, '300px', '高度来自服务端 h');
    const fr = box.querySelector('iframe');
    assert.ok(fr, '必须是 iframe');
    assert.equal(fr.getAttribute('sandbox'), '', 'sandbox 必须是全禁（无脚本 / 无同源 / 无表单）');
    assert.equal(fr.getAttribute('src'), 'qqqide-doc://doc/' + SHA, '文档只走壳层验签协议');
    assert.ok(box.querySelector('.qqq-act-doc-live[data-cd]'), '活数必须挂 data-cd（父层 ticker 每秒刷）');
    const hit = box.querySelector('.qqq-act-doc-hit');
    assert.ok(hit, '热区必须在父层（透明按钮）');
    hit.dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(20);
    assert.equal(env.w.document.querySelector('.qqq-act-card-title').textContent, '第二个卡片', '热区 {k:"slot"} 走同一套 runAct');
  } finally { env.w.close(); }
});

test('文档块失败必须上屏（禁静默）；campaigns：modal 弹卡 + 尺寸 + × 关闭', async () => {
  const bad = boot({
    ui: { v: 1, at: 1, ttl: 60, slots: [{ id: 'accel2027', imp: 5, name: 'x', card: { w: 560, blocks: [{ t: 'doc', url: 'https://s/x.json', h: 200 }] } }] },
    bridge: docBridge({ doc: async () => ({ ok: false, error: '内容加载失败' }) }),
  });
  try {
    await sleep(20);
    bad.w.document.querySelector('.qqq-act-widget').dispatchEvent(new bad.w.MouseEvent('click', { bubbles: true }));
    await sleep(40);
    const err = bad.w.document.querySelector('.qqq-act-doc-err');
    assert.ok(err && err.textContent.length > 0, '加载失败必须上屏');
  } finally { bad.w.close(); }

  const ui = {
    v: 1, at: 1, ttl: 60, slots: SLOTS,
    campaigns: [{ id: 'accel2027', rev: 1, place: 'modal', freq: 'daily', doc: { url: 'https://static.gh555.com/qqqide/doc/accel2027/accel2027.json' } }],
  };
  const env = boot({ ui, bridge: docBridge(), store: mkStore() });
  try {
    await sleep(80);
    const m = env.w.document.querySelector('.qqq-act-docmodal');
    assert.ok(m, 'campaign 必须弹出文档卡');
    assert.equal(m.style.width, '520px', '宽度来自文档');
    assert.equal(m.style.height, '440px', '高度来自文档');
    assert.ok(m.querySelector('iframe[src="qqqide-doc://doc/' + SHA + '"]'));
    assert.ok(m.querySelector('.qqq-promo-close'), '必须有 × 关闭钮');
    m.querySelector('.qqq-promo-close').dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    assert.equal(env.w.document.querySelector('.qqq-act-overlay'), null, '关掉后遮罩消失');
  } finally { env.w.close(); }
});

test('campaign 频控：daily 每天一次；once 关掉后不再弹（rev+1 再弹）', async () => {
  const daily = { id: 'c1', rev: 1, place: 'modal', freq: 'daily', doc: { url: 'https://s/c1.json' } };
  const store = mkStore();
  const a = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [daily] }, bridge: docBridge(), store });
  try { await sleep(80); assert.ok(a.w.document.querySelector('.qqq-act-docmodal'), '第一次要弹'); } finally { a.w.close(); }
  const b = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [daily] }, bridge: docBridge(), store });
  try { await sleep(80); assert.equal(b.w.document.querySelector('.qqq-act-docmodal'), null, '同一天不再弹'); } finally { b.w.close(); }

  const once = { id: 'c2', rev: 1, place: 'modal', freq: 'once', doc: { url: 'https://s/c2.json' } };
  const st2 = mkStore();
  const c = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [once] }, bridge: docBridge(), store: st2 });
  try {
    await sleep(80);
    const x = c.w.document.querySelector('.qqq-promo-close');
    assert.ok(x, 'once 第一次要弹');
    x.dispatchEvent(new c.w.MouseEvent('click', { bubbles: true }));
    await sleep(20);
  } finally { c.w.close(); }
  const d = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [once] }, bridge: docBridge(), store: st2 });
  try { await sleep(80); assert.equal(d.w.document.querySelector('.qqq-act-docmodal'), null, 'once 关掉后同一 rev 不再弹'); } finally { d.w.close(); }
  const e = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [Object.assign({}, once, { rev: 2 })] }, bridge: docBridge(), store: st2 });
  try { await sleep(80); assert.ok(e.w.document.querySelector('.qqq-act-docmodal'), 'rev+1 必须重新弹'); } finally { e.w.close(); }
});

test('campaign force：别的遮罩开着也照弹（不 force 就让路）', async () => {
  const camp = { id: 'c3', rev: 1, place: 'modal', freq: 'launch', doc: { url: 'https://s/c3.json' } };
  const busy = '<div class="qqq-act-overlay"></div>';
  const calm = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [camp] }, bridge: docBridge(), store: mkStore(), extraHtml: busy });
  try { await sleep(80); assert.equal(calm.w.document.querySelector('.qqq-act-docmodal'), null, '不 force：有遮罩在场就让路'); } finally { calm.w.close(); }
  const forced = boot({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS, campaigns: [Object.assign({}, camp, { force: true })] }, bridge: docBridge(), store: mkStore(), extraHtml: busy });
  try { await sleep(80); assert.ok(forced.w.document.querySelector('.qqq-act-docmodal'), 'force：服务器强制立刻弹'); } finally { forced.w.close(); }
});

test('源码闸：文档只走壳层验签协议 / 主窗 CSP 认 qqqide-doc: / 壳层有 doc 处理器', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  assert.ok(!/innerHTML\s*=/.test(src), '活动区渲染器禁拼 HTML');
  assert.ok(/case 'doc':/.test(src) && /ad\.doc\(/.test(src), '文档块只走壳层 ad.doc 校验协议');
  assert.ok(/setAttribute\('sandbox', ''\)/.test(src), '主窗文档 iframe 必须 sandbox=""（无脚本）');
  assert.ok(/doc1/.test(src), 'caps 必须协商 doc1');
  assert.ok(/c\.force/.test(src), 'campaigns 必须认 force');

  const html = fs.readFileSync(HTML, 'utf8');
  const csp = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  assert.ok(/frame-src [^;]*qqqide-doc:/.test(csp), '主窗 frame-src 必须认 qqqide-doc:');
  assert.equal(/img-src [^;]*https:/.test(csp), false, '主窗绝不放行 https 图片');

  const pre = fs.readFileSync(PRELOAD, 'utf8');
  assert.ok(/'qqqide:ad:doc'/.test(pre), 'preload 必须暴露 ad.doc（主窗无脚本文档）');
  assert.equal(/'qqqide:ad:openDoc'/.test(pre), false, '独立文档窗只有一条入口：qqqSd（ad.openDoc 已删）');
  const host = fs.readFileSync(ADHOST, 'utf8');
  assert.ok(/'qqqide:ad:doc'/.test(host), '壳层必须有 doc 处理器');
  assert.ok(/DOC_SCHEME/.test(host) && /registerBufferProtocol\(DOC_SCHEME/.test(host), '壳层必须注册 qqqide-doc 只读协议');
  assert.ok(/verifyEd25519\(raw, sig\)/.test(host), '文档清单必须 Ed25519 验签');
  assert.ok(/export async function loadDocForRun/.test(host), '验签入口导出给独立沙箱窗（loadDocForRun）');
  // 独立文档窗（多窗 + 通用能力桥）2027-01-02 起归 shell/sd-host.ts
  const sdHost = fs.readFileSync(path.join(ROOT, 'shell', 'sd-host.ts'), 'utf8');
  assert.ok(/ipcMain\.handle\('qqqide:sd:open'/.test(sdHost), '独立文档窗唯一入口 = qqqide:sd:open');
  assert.equal(/qqqide:ad:openDoc/.test(sdHost), false, '旧 openDoc 入口已删（与 qqqide:sd:open 二合为一）');
  assert.ok(/sandbox: true/.test(sdHost), '独立文档窗必须 sandbox:true');
  const main = fs.readFileSync(MAIN, 'utf8');
  assert.ok(/DOC_SCHEME/.test(main), 'main.ts 必须注册 DOC_SCHEME 协议');
});
