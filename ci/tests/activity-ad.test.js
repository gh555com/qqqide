// ci/tests/activity-ad.test.js — 投放面（活动区看广告）客户端契约守卫（2027-01-01）
//
// 守的是什么：
//   ① 能力协商：caps 按真实能力拼（有桥才发 ad1）——老客户端零感知，服务端永不给它发 ad 槽位；
//   ② 块的渲染：{t:"ad"} 块渲染成按钮，文案来自服务端（不写死）；
//   ③ 点击流程：POST ad.start → 桥 open（独立广告窗）→ 收到 done 事件 → POST ad.claim；
//   ④ 只用 textContent（服务端文本是不可信输入，禁拼 HTML）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const STRIP = path.join(ROOT, 'server-app', 'core', 'activity-strip.js');
const AD_HTML = path.join(ROOT, 'server-app', 'ad', 'ad.html');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mkResponse(obj, ok = true, status = 200) {
  return { ok, status, json: () => Promise.resolve(obj) };
}

// 起一个装了 activity-strip 的最小窗口；fetch 走 mock
function boot(opts) {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
    url: 'https://www.gh555.com/qqqide/index.html',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [];
  const handlers = opts.handlers || (() => mkResponse(opts.ui));
  w.fetch = (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    let r;
    try { r = handlers(String(url), init || {}); } catch (e) { r = mkResponse({ ok: false }, false, 500); }
    return Promise.resolve(r);
  };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  if (opts.bridge) { w.qqqideBridge = opts.bridge; }
  if (opts.qoast) { w.qqqideQoast = opts.qoast; }
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  return { dom, w, calls };
}

const AD_BLOCK = {
  t: 'ad', v: 1, cid: 'c1', dur: 15,
  manifest: 'https://static.gh555.com/qqqide/ad/c1/c1.json',
  btn: { zh: '▶ 看 15 秒 · 得 5 ge', en: 'Watch 15s · get 5 ge' },
};

const UI = {
  v: 1, at: Math.floor(Date.now() / 1000), ttl: 120,
  slots: [{
    id: 'ad', imp: 5, tint: 'gold', icon: 'px-gem', name: 'Watch & Earn',
    card: {
      w: 460, tint: 'gold', title: { zh: '看短片', en: 'Watch' }, sub: { zh: 'x', en: 'x' },
      blocks: [AD_BLOCK],
    },
  }],
};

test('能力协商：有广告桥才发 ad1；没有就只有 act1', async () => {
  const withBridge = boot({ ui: UI, bridge: { ad: { open: async () => ({ ok: true }), onEvent: () => { } } } });
  try {
    await sleep(20);
    assert.equal(withBridge.calls.length >= 1, true, '启动必须拉一次活动清单');
    const u = withBridge.calls[0].url;
    assert.ok(/\/qqqide\/activity\?ui=1/.test(u), '清单请求形状不变：' + u);
    assert.ok(/(\?|&)caps=act1%2Cad1%2Cpromo1(&|$)/.test(u) || /(\?|&)caps=act1,ad1,promo1(&|$)/.test(u), '有桥必须声明 ad1 + promo1：' + u);
  } finally { withBridge.dom.window.close(); }

  const noBridge = boot({ ui: UI });
  try {
    await sleep(20);
    const u = noBridge.calls[0].url;
    assert.ok(/(\?|&)caps=act1%2Cpromo1(&|$)/.test(u) || /(\?|&)caps=act1,promo1(&|$)/.test(u), '无桥只能声明 act1 + promo1：' + u);
  } finally { noBridge.dom.window.close(); }
});

test('点击流程：ad 块 → start → 桥 open → done 事件 → claim（只用 textContent）', async () => {
  const opened = [];
  const posted = [];
  let evCb = null;
  const bridge = {
    ad: {
      open: async (o) => { opened.push(o); return { ok: true }; },
      onEvent: (cb) => { evCb = cb; },
    },
  };
  const handlers = (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse((init.body || '{}'));
      posted.push(body);
      if (body.op === 'ad.start') { return mkResponse({ ok: true, ad: { cid: 'c1', dur: 15 } }); }
      if (body.op === 'ad.claim') {
        return mkResponse({
          ok: true,
          ui: { refresh: true, toast: { s: { zh: '已到账 +5 ge', en: '+5 ge' }, type: 'success' } },
        });
      }
      return mkResponse({ ok: false }, false, 400);
    }
    return mkResponse({ ok: true, ui: UI });
  };
  const toasts = [];
  const env = boot({ ui: UI, bridge, handlers, qoast: { show: (msg) => toasts.push(String(msg)) } });
  const w = env.w;
  try {
    await sleep(30);
    // 槽位渲染 → 点开卡片
    const slot = w.document.querySelector('.qqq-act-widget');
    assert.ok(slot, '投放面槽位必须渲染');
    slot.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    const adBtn = w.document.querySelector('.qqq-act-modal .qqq-act-cta');
    assert.ok(adBtn, '卡片里必须有一个 ad 块按钮');
    assert.equal(adBtn.textContent, AD_BLOCK.btn.zh, '按钮文案来自服务端（不是写死的）');

    adBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await sleep(40);
    assert.equal(posted.length, 1, '点击必须先向服务端登记开始：' + JSON.stringify(posted));
    assert.deepEqual(posted[0], { op: 'ad.start', cid: 'c1' });
    assert.equal(opened.length, 1, '随后打开独立广告窗（交给壳层）');
    assert.equal(opened[0].cid, 'c1');
    assert.equal(opened[0].manifest, AD_BLOCK.manifest);
    assert.equal(opened[0].dur, 15);

    // 壳层报 done → 客户端去领
    assert.ok(typeof evCb === 'function', '必须订阅广告窗事件');
    evCb({ type: 'done', cid: 'c1' });
    await sleep(40);
    assert.equal(posted.length, 2, '看完必须发 ad.claim');
    assert.deepEqual(posted[1], { op: 'ad.claim', cid: 'c1' });
    assert.ok(toasts.indexOf('已到账 +5 ge') >= 0, '领取结果必须上屏（toast）：' + JSON.stringify(toasts));
    const gets = env.calls.filter((c) => !c.init.method && /\/qqqide\/activity\?/.test(c.url)).length;
    assert.equal(gets >= 2, true, '领取后必须重拉清单（槽位消失）：' + gets);
  } finally { w.close(); }
});

test('源码闸：ad 块只走 textContent；start/claim 走同一动作接口；不写死活动文案', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/case 'ad':/.test(src), 'blockEl 必须处理 {t:"ad"}');
  assert.ok(!/innerHTML\s*=/.test(src), '活动区渲染器禁拼 HTML（服务端文本是不可信输入）');
  assert.ok(/op: 'ad\.start'/.test(src) && /op: 'ad\.claim'/.test(src), '两个动作 op 名必须与服务器一致');
  assert.ok(/ad\.onEvent\(/.test(src), '必须订阅广告窗事件');
  assert.ok(!/Watch & Earn/.test(src), '槽位名/文案归服务端，客户端禁写死');
  // 服务器真理：api 基址恒为正式服务器（2027-01-01 定案：拆掉 dev 本地预览，禁再建同源 /api 旁路）
  assert.ok(/API_BASES = \['https:\/\/www\.gh555\.com\/api', 'https:\/\/direct-cn\.gh555\.com\/api'\]/.test(src), 'api 基址必须是正式服务器');
  assert.equal(/\b_dev\b/.test(src), false, '禁再出现 dev 本地预览分支');
});

test('广告页：CSP 零网络 + 只读协议 + 有播放钮', () => {
  const html = fs.readFileSync(AD_HTML, 'utf8');
  assert.ok(/default-src 'none'/.test(html), '广告页 CSP 必须 default-src none');
  assert.ok(/connect-src 'none'/.test(html), '广告页禁网络');
  assert.ok(/media-src qqqide-ad:/.test(html), '媒体只来自只读协议');
  assert.ok(/id="play"/.test(html) && /id="close"/.test(html), '必须有播放钮与关闭钮');
  assert.ok(/<script src="ad\.js"><\/script>/.test(html), '脚本只引本地 ad.js');
});
