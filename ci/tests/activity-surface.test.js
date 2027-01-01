// ci/tests/activity-surface.test.js — 表面皮（surface）：dz 区 D 线卡片也能被投放面换脸（2027-01-01）
//
// 守的是什么：
//   ① ui.surfaces.dline → D 线卡走签名文档（iframe sandbox="" · 尺寸来自表面皮）
//   ② 活数（dline.count / dline.why）由父层从 /qqqide/voucher 填；dline.cant 控制禁用层
//   ③ 热区（dline.redeem / close）走真兑换接口，成功后关卡片
//   ④ 服务端不下发皮 → 回落内置皮（旧卡片），零回归
//   ⑤ 源码闸：复用 activity-strip 的同一个文档挂载器（禁第二套 iframe 渲染）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const STRIP = path.join(ROOT, 'server-app', 'core', 'activity-strip.js');
const DLINE = path.join(ROOT, 'server-app', 'core', 'dline-card.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mkResponse = (obj) => ({ ok: true, status: 200, json: () => Promise.resolve(obj) });

const SHA = 'c'.repeat(64);
const SURF_DOC = {
  ok: true, sha: SHA, id: 'dline', rev: 1, w: 340, h: 304,
  hits: [
    { x: 23.8, y: 79.3, w: 24.7, h: 14.2, act: { k: 'dline', v: 'redeem' } },
    { x: 51.5, y: 79.3, w: 24.7, h: 14.2, act: { k: 'close' } },
  ],
  live: [
    { x: 0, y: 43.1, w: 100, h: 15.8, t: 'v', src: 'dline.count', fs: 38, fw: 800, c: '#ff4444' },
    { x: 0, y: 69.6, w: 100, h: 7.9, t: 'v', src: 'dline.why', fs: 14, c: '#ff4444' },
    { x: 23.8, y: 79.3, w: 24.7, h: 14.2, t: 'on', src: 'dline.cant', dim: true },
  ],
  src: 'qqqide-doc://doc/' + SHA,
};

const SLOTS = [{
  id: 'accel2027', imp: 5, tint: 'gold', icon: 'clock', iconAlways: true, name: '2027 Boost',
  card: { w: 560, tint: 'gold', title: { zh: '加速卡', en: 'Boost' }, blocks: [] },
}];

function mkStore() {
  const data = {};
  return {
    simple: (ns) => ({
      get: (k) => { const v = data[ns + ':' + k]; return v === undefined ? null : JSON.parse(JSON.stringify(v)); },
      set: (k, v) => { data[ns + ':' + k] = JSON.parse(JSON.stringify(v)); },
    }),
  };
}

function docBridge(docImpl) {
  return {
    ad: {
      open: async () => ({ ok: true }),
      onEvent: () => { },
      doc: docImpl || (async () => Object.assign({}, SURF_DOC)),
    },
  };
}

// 起一个和主窗同构的最小环境：状态区渲染器（给 window.qqqActDoc）+ D 线卡片
function bootDline(opts) {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  w.fetch = (url, init) => {
    const u = String(url);
    calls.push({ url: u, init: init || {} });
    if (u.indexOf('/qqqide/voucher/redeem') >= 0) return Promise.resolve(mkResponse({ ok: true, voucher: { count: 2 }, balance_wge: 50000 }));
    if (u.indexOf('/qqqide/voucher') >= 0) return Promise.resolve(mkResponse({ ok: true, voucher: (opts.voucher || { count: 3, active: false }), balance_wge: opts.balance_wge == null ? 20000 : opts.balance_wge }));
    return Promise.resolve(mkResponse({ ok: true, ui: opts.ui }));
  };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqBootInfo = { version: '0.4.200', platform: 'win32' };
  w.qgs = mkStore();
  w.qqqideBridge = docBridge(opts.docImpl);
  w.qqqideQoast = { show: () => { } };
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  w.eval(fs.readFileSync(DLINE, 'utf8'));
  return { dom, w, calls };
}

function openCard(w) {
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'qqq-dline-card' } }));
}

const UI_WITH_SURFACE = {
  v: 1, at: 1, ttl: 60, slots: SLOTS,
  surfaces: { dline: { rev: 1, doc: { url: 'https://static.gh555.com/qqqide/doc/dline/dline.json', w: 340, h: 304 } } },
};

test('表面皮：ui.surfaces.dline → D 线卡走签名文档（iframe sandbox="" + 活数 + 禁用层）', async () => {
  const env = bootDline({ ui: UI_WITH_SURFACE });
  try {
    await sleep(30);
    openCard(env.w);
    await sleep(60);
    const m = env.w.document.querySelector('.qqq-act-docmodal');
    assert.ok(m, '有表面皮就必须走文档');
    assert.equal(m.style.width, '340px', '宽度来自表面皮');
    assert.equal(m.style.height, '304px', '高度来自表面皮');
    const fr = m.querySelector('iframe');
    assert.ok(fr, '必须是 iframe');
    assert.equal(fr.getAttribute('sandbox'), '', '主窗文档 iframe 必须全禁（无脚本）');
    assert.equal(fr.getAttribute('src'), 'qqqide-doc://doc/' + SHA, '文档只走壳层验签协议');
    const count = m.querySelector('.qqq-act-doc-live[data-src="dline.count"]');
    assert.ok(count, '活数必须挂 data-src');
    assert.equal(count.textContent, '3', '活数由父层从 /qqqide/voucher 填（券数）');
    assert.equal(count.style.color, 'rgb(255, 68, 68)', '颜色来自文档 live.c');
    assert.equal(count.style.fontSize, '38px', '字号来自文档 live.fs');
    assert.equal(m.querySelector('.qqq-act-doc-live[data-src="dline.why"]').textContent, '', '能兑换时原因为空');
    const veil = m.querySelector('.qqq-act-doc-veil');
    assert.ok(veil && veil.style.display === 'none', '能兑换时不盖禁用层');
  } finally { env.w.close(); }
});

test('表面皮：热区「是」走真兑换接口，成功后关卡片；「取消」= close', async () => {
  const env = bootDline({ ui: UI_WITH_SURFACE });
  try {
    await sleep(30);
    openCard(env.w);
    await sleep(60);
    const hits = env.w.document.querySelectorAll('.qqq-act-doc-hit');
    assert.equal(hits.length, 2, '两个热区都要在父层');
    hits[1].dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    assert.equal(env.w.document.querySelector('.qqq-act-docmodal'), null, '「取消」必须关卡片');

    openCard(env.w);
    await sleep(60);
    const hit = env.w.document.querySelector('.qqq-act-doc-hit');
    hit.dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(40);
    assert.ok(env.calls.some((c) => /\/qqqide\/voucher\/redeem$/.test(c.url) && c.init.method === 'POST'), '点「是」必须走兑换接口');
    assert.equal(env.w.document.querySelector('.qqq-act-docmodal'), null, '兑换成功 → 关卡片');
  } finally { env.w.close(); }
});

test('表面皮：缺券 → 禁用层出现 + 原因上屏（禁静默）', async () => {
  const env = bootDline({ ui: UI_WITH_SURFACE, voucher: { count: 0, active: false } });
  try {
    await sleep(30);
    openCard(env.w);
    await sleep(60);
    const m = env.w.document.querySelector('.qqq-act-docmodal');
    assert.equal(m.querySelector('.qqq-act-doc-veil').style.display, '', '缺券 → 禁用层必须显示');
    assert.equal(m.querySelector('.qqq-act-doc-live[data-src="dline.why"]').textContent, '缺少赞助证明', '原因必须上屏');
  } finally { env.w.close(); }

  const poor = bootDline({ ui: UI_WITH_SURFACE, voucher: { count: 2, active: false }, balance_wge: 500 });
  try {
    await sleep(30);
    openCard(poor.w);
    await sleep(60);
    assert.equal(poor.w.document.querySelector('.qqq-act-doc-live[data-src="dline.why"]').textContent, 'ge 余额不足 1 ge', '余额不足要说清是哪一条');
  } finally { poor.w.close(); }
});

test('没有表面皮 → 回落内置皮（零回归）；文档加载失败也回落内置皮', async () => {
  const legacy = bootDline({ ui: { v: 1, at: 1, ttl: 60, slots: SLOTS } });
  try {
    await sleep(30);
    openCard(legacy.w);
    await sleep(60);
    assert.equal(legacy.w.document.querySelector('.qqq-act-docmodal'), null, '没有表面皮不走文档');
    assert.ok(legacy.w.document.querySelector('.qqq-dl-card #qqq-dl-num'), '必须回落内置皮');
  } finally { legacy.w.close(); }

  const bad = bootDline({ ui: UI_WITH_SURFACE, docImpl: async () => ({ ok: false, error: '内容加载失败' }) });
  try {
    await sleep(30);
    openCard(bad.w);
    await sleep(60);
    assert.equal(bad.w.document.querySelector('.qqq-act-docmodal'), null, '验签/加载失败 → 不走文档');
    assert.ok(bad.w.document.querySelector('.qqq-dl-card #qqq-dl-num'), '失败必须回落内置皮（不空白）');
  } finally { bad.w.close(); }
});

test('源码闸：表面皮复用同一个文档挂载器（禁第二套 iframe 渲染）', () => {
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/window\.qqqActDoc\s*=/.test(strip), 'activity-strip 必须导出表面皮入口');
  assert.ok(/ui\.surfaces/.test(strip), 'ui.surfaces 必须进状态');
  assert.ok(/data-src-on/.test(strip) && /qqq-act-doc-veil/.test(strip), 'on 层 / 禁用遮罩必须在同一个挂载器里');
  const dl = fs.readFileSync(DLINE, 'utf8');
  assert.ok(!/createElement\('iframe'\)/.test(dl), 'dline-card 禁自己再写一份 iframe 渲染');
  assert.ok(/qqqActDoc\.fill\(/.test(dl), 'dline-card 必须复用 qqqActDoc.fill');
  assert.ok(/dline\.count/.test(dl) && /dline\.cant/.test(dl), '活数名字必须由表面皮提供');
});
