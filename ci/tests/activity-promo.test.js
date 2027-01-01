// ci/tests/activity-promo.test.js — 启动弹窗（promo）+ 状态区豆腐块图标规则（2027-01-01）
//
// 守的是什么：
//   ① 请求形状：caps 带 promo1 + ver=客户端版本（服务端靠它裁 promo；老客户端永不下发）
//   ② 弹窗渲染：与活动卡片同一套 blocks 渲染器；w / h 来自服务端；有 × 关闭钮
//   ③ 频控：daily = 每天一次；once = 关掉即不再弹（rev+1 再弹）；launch = 每次启动
//   ④ 动作：{k:"slot"} 关弹窗开槽位卡片；{k:"notice"} 关弹窗开通知中心
//   ⑤ 媒体块：经壳层 ad.media（sha256 校验后的只读协议 URL）播放视频/音频/图；失败必须上屏
//   ⑥ 豆腐块图标：默认不画（只有 iconAlways 槽位常显）；回退态 dense-2 全切图标
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const STRIP = path.join(ROOT, 'server-app', 'core', 'activity-strip.js');
const CSS = path.join(ROOT, 'server-app', 'core', 'shell-main.css');
const HTML = path.join(ROOT, 'server-app', 'index.html');
const PRELOAD = path.join(ROOT, 'shell', 'preload.ts');
const ADHOST = path.join(ROOT, 'shell', 'ad-host.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mkResponse = (obj, ok = true, status = 200) => ({ ok, status, json: () => Promise.resolve(obj) });

// qgs.simple 的最小内存版（跨 boot 复用同一个 store = 同一台机器的本地账本）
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

function boot(opts) {
  const dom = new JSDOM('<!doctype html><html><body><span id="qqq-act-strip"></span></body></html>', {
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
  w.qqqBootInfo = { version: '0.4.190', platform: 'win32' };
  if (opts.store) w.qgs = opts.store;
  if (opts.bridge) w.qqqideBridge = opts.bridge;
  if (opts.qoast) w.qqqideQoast = opts.qoast;
  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  return { dom, w, calls };
}

const AD_BRIDGE = {
  ad: {
    open: async () => ({ ok: true }),
    media: async (m) => ({ ok: true, src: 'qqqide-ad://media/' + m.sha256 }),
    onEvent: () => { },
  },
};

const SLOTS = [{
  id: 'accel2027', imp: 5, tint: 'gold', icon: 'clock', iconAlways: true, name: '2027 Boost',
  card: { w: 560, tint: 'gold', icon: 'clock', title: { zh: '加速卡详情', en: 'Boost details' }, blocks: [] },
}, {
  id: 'cool2026', imp: 8, tint: 'green', icon: 'px-leaf', name: 'Zephyr 2026', pct: 0.5,
  value: { t: 'txt', v: '5/10' },
  card: { w: 560, tint: 'green', icon: 'px-leaf', title: { zh: '清爽', en: 'Fresh' }, blocks: [] },
}];

function promoOf(extra) {
  return Object.assign({
    id: 'accel2027-promo', rev: 1, freq: 'daily', w: 600, h: 480, tint: 'gold', icon: 'clock',
    title: { zh: '2027 加速', en: '2027 Boost' }, sub: { zh: '副标题', en: 'Sub' },
    blocks: [
      { t: 'p', parts: [{ v: { zh: '正文一段', en: 'Body' } }] },
      { t: 'btn', v: { zh: '查看', en: 'See' }, style: 'primary', act: { k: 'slot', id: 'accel2027' } },
      { t: 'btn', v: { zh: '知道了', en: 'Got it' }, style: 'dim', act: { k: 'close' } },
    ],
  }, extra || {});
}

function uiWith(promo) {
  return { v: 1, at: 1, ttl: 120, slots: SLOTS, promo };
}

test('请求形状：caps=act1[,ad1],promo1 + ver=客户端版本', async () => {
  const env = boot({ ui: uiWith(null), bridge: AD_BRIDGE });
  try {
    await sleep(20);
    const u = env.calls[0].url;
    assert.ok(/(\?|&)caps=act1%2Cad1%2Cpromo1(&|$)/.test(u) || /(\?|&)caps=act1,ad1,promo1(&|$)/.test(u), 'caps：' + u);
    assert.ok(/(\?|&)ver=0\.4\.190(&|$)/.test(u), '必须带客户端版本 ver：' + u);
  } finally { env.w.close(); }
});

test('启动弹窗：整窗卡 + 服务端尺寸 + × 关闭钮 + 文案走渲染器', async () => {
  const env = boot({ ui: uiWith(promoOf()), bridge: AD_BRIDGE });
  try {
    await sleep(30);
    const m = env.w.document.querySelector('.qqq-promo-modal');
    assert.ok(m, 'promo 必须弹出来');
    assert.equal(m.style.width, '600px', '宽度来自服务端 w');
    assert.equal(m.style.height, '480px', '高度来自服务端 h');
    assert.ok(m.querySelector('.qqq-promo-close'), '必须有 × 关闭钮');
    assert.equal(m.querySelector('.qqq-act-card-title').textContent, '2027 加速');
    assert.ok(/正文一段/.test(m.textContent), 'blocks 走同一套渲染器');
  } finally { env.w.close(); }
});

test('频控：daily 每天一次；once 关掉后不弹（rev+1 再弹）；launch 每次启动', async () => {
  const store = mkStore();

  // daily
  let env = boot({ ui: uiWith(promoOf()), store });
  await sleep(30);
  assert.ok(env.w.document.querySelector('.qqq-promo-modal'), 'daily 首启必须弹');
  env.w.document.querySelector('.qqq-promo-close').dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  assert.equal(env.w.document.querySelector('.qqq-promo-modal'), null, '× 必须关掉');
  env.w.close();
  env = boot({ ui: uiWith(promoOf()), store });
  await sleep(30);
  assert.equal(env.w.document.querySelector('.qqq-promo-modal'), null, 'daily 同一天第二次启动不再弹');
  env.w.close();

  // once：关掉后不弹；rev+1 再弹
  const s2 = mkStore();
  env = boot({ ui: uiWith(promoOf({ id: 'once1', freq: 'once', rev: 1 })), store: s2 });
  await sleep(30);
  assert.ok(env.w.document.querySelector('.qqq-promo-modal'), 'once 首启必须弹');
  env.w.document.querySelector('.qqq-promo-close').dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  env.w.close();
  env = boot({ ui: uiWith(promoOf({ id: 'once1', freq: 'once', rev: 1 })), store: s2 });
  await sleep(30);
  assert.equal(env.w.document.querySelector('.qqq-promo-modal'), null, 'once 关掉后同 rev 不再弹');
  env.w.close();
  env = boot({ ui: uiWith(promoOf({ id: 'once1', freq: 'once', rev: 2 })), store: s2 });
  await sleep(30);
  assert.ok(env.w.document.querySelector('.qqq-promo-modal'), 'once rev+1 必须再弹一次');
  env.w.close();

  // launch：每次启动都弹
  const s3 = mkStore();
  for (let i = 0; i < 2; i++) {
    env = boot({ ui: uiWith(promoOf({ id: 'launch1', freq: 'launch' })), store: s3 });
    await sleep(30);
    assert.ok(env.w.document.querySelector('.qqq-promo-modal'), 'launch 第 ' + (i + 1) + ' 次启动必须弹');
    env.w.close();
  }
});

test('点击去向：{k:"slot"} 关弹窗开槽位卡片；{k:"notice"} 关弹窗开通知中心', async () => {
  // slot
  let env = boot({ ui: uiWith(promoOf()), store: mkStore() });
  try {
    await sleep(30);
    const btn = env.w.document.querySelector('.qqq-promo-modal .qqq-act-cta');
    assert.equal(btn.textContent, '查看');
    btn.dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    assert.equal(env.w.document.querySelector('.qqq-promo-modal'), null, '点 slot 必须先关弹窗');
    const card = env.w.document.querySelector('.qqq-act-modal');
    assert.ok(card, '必须打开槽位卡片');
    assert.equal(card.querySelector('.qqq-act-card-title').textContent, '加速卡详情', '开的是 ui.slots 里那个槽位的卡片');
  } finally { env.w.close(); }

  // notice
  const noticed = [];
  env = boot({
    ui: uiWith(promoOf({ id: 'n1', blocks: [
      { t: 'btn', v: { zh: '去通知', en: 'Notice' }, style: 'primary', act: { k: 'notice', id: 'not-7' } },
    ] })),
    store: mkStore(),
  });
  try {
    env.w.qqqNotice = { open: (id) => noticed.push(String(id)) };
    await sleep(30);
    const btn = env.w.document.querySelector('.qqq-promo-modal .qqq-act-cta');
    btn.dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    assert.deepEqual(noticed, ['not-7'], '{k:"notice"} 必须调 qqqNotice.open(id)');
    assert.equal(env.w.document.querySelector('.qqq-act-overlay'), null, '弹窗必须先关掉');
  } finally { env.w.close(); }
});

test('媒体块：经壳层 ad.media 取只读协议 URL；视频/音频/图各归其位；失败上屏', async () => {
  const sha = 'a'.repeat(64);
  const asked = [];
  const bridge = {
    ad: {
      open: async () => ({ ok: true }),
      onEvent: () => { },
      media: async (m) => { asked.push(m); return { ok: true, src: 'qqqide-ad://media/' + m.sha256 }; },
    },
  };
  const promo = promoOf({
    blocks: [
      { t: 'media', m: { url: 'https://static.gh555.com/v.mp4', sha256: sha, bytes: 1000, mime: 'video/mp4' }, h: 200, auto: true },
      { t: 'media', m: { url: 'https://static.gh555.com/a.mp3', sha256: sha, bytes: 2000, mime: 'audio/mpeg' } },
      { t: 'media', m: { url: 'https://static.gh555.com/g.gif', sha256: sha, bytes: 3000, mime: 'image/gif' } },
      { t: 'btn', v: { zh: '知道了', en: 'ok' }, style: 'dim', act: { k: 'close' } },
    ],
  });
  const env = boot({ ui: uiWith(promo), bridge });
  try {
    await sleep(60);
    assert.equal(asked.length, 3, '三个媒体块都要走壳层校验（下载 + sha256）');
    assert.equal(asked[0].sha256, sha);
    const boxes = env.w.document.querySelectorAll('.qqq-act-media');
    assert.equal(boxes[0].style.height, '200px', '容器高度来自服务端 h');
    const v = env.w.document.querySelector('.qqq-act-media video');
    assert.ok(v, 'mp4 → <video>');
    assert.equal(v.getAttribute('src'), 'qqqide-ad://media/' + sha);
    assert.equal(v.hasAttribute('autoplay'), true);
    assert.equal(v.hasAttribute('loop'), false);
    assert.equal(v.hasAttribute('controls'), true);
    assert.equal(v.muted, true, '默认静音（自动播放不被拦；controls 里可开声）');
    const a = env.w.document.querySelector('.qqq-act-media audio');
    assert.ok(a, 'mp3 → <audio>');
    assert.equal(a.muted, false);
    const img = env.w.document.querySelector('.qqq-act-media img');
    assert.ok(img, 'gif → <img>');
    assert.equal(img.getAttribute('src'), 'qqqide-ad://media/' + sha);
  } finally { env.w.close(); }

  const bad = boot({
    ui: uiWith(promoOf({ blocks: [{ t: 'media', m: { url: 'https://static.gh555.com/v.mp4', sha256: sha, bytes: 1000, mime: 'video/mp4' } }] })),
    bridge: { ad: { open: async () => ({ ok: true }), onEvent: () => { }, media: async () => ({ ok: false }) } },
  });
  try {
    await sleep(60);
    const err = bad.w.document.querySelector('.qqq-act-media-err');
    assert.ok(err && err.textContent.length > 0, '媒体加载失败必须上屏（禁静默）');
  } finally { bad.w.close(); }
});

test('豆腐块图标规则：默认不画（iconAlways 才常显）；回退态 dense-2 全切图标；进度条照画', async () => {
  const env = boot({ ui: uiWith(null) });
  try {
    await sleep(30);
    const ws = env.w.document.querySelectorAll('.qqq-act-widget');
    assert.equal(ws.length, 2);
    assert.equal(ws[0].getAttribute('data-iconalways'), '1', 'accel2027 是唯一常显图标的槽位');
    assert.equal(ws[1].getAttribute('data-iconalways'), null, '其它槽位默认不画图标');
    assert.ok(ws[1].querySelector('.qqq-act-icon'), '回退态图标必须在 DOM（dense-2 只切 display）');
    assert.equal(ws[1].querySelector('.qqq-act-name').textContent, 'Zephyr 2026');
    assert.equal(ws[1].querySelector('.qqq-act-nic'), null, 'nameParts 行内图标已删');
    assert.ok(ws[1].querySelector('.qqq-act-track'), '进度条照画（不因变窄消失）');

    const css = fs.readFileSync(CSS, 'utf8');
    assert.ok(/\.qqq-act-icon\s*\{\s*display:\s*none;/.test(css), '默认隐藏豆腐块图标');
    assert.ok(/\.qqq-act-widget\[data-iconalways="1"\]\s+\.qqq-act-icon\s*\{\s*display:\s*inline-flex;/.test(css));
    assert.ok(/\.qqq-status-area\.qqq-dense-2\s+\.qqq-act-widget\s+\.qqq-act-icon\s*\{\s*display:\s*inline-flex;/.test(css), 'dense-2 = 只画图标');
    assert.ok(/\.qqq-status-area\.qqq-dense-2\s+\.qqq-act-widget\s+\.qqq-act-name/.test(css), 'dense-2 隐掉槽位文字');
    assert.equal(/\.qqq-act-nic/.test(css), false, 'nameParts 行内图标样式已删');
  } finally { env.w.close(); }
});

test('源码闸：禁 innerHTML / 媒体只走壳层校验协议 / 主窗 CSP 只多认 qqqide-ad:', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  assert.ok(!/innerHTML\s*=/.test(src), '活动区渲染器禁拼 HTML（服务端文本是不可信输入）');
  assert.ok(/case 'media':/.test(src) && /ad\.media\(/.test(src), '媒体块只走壳层 ad.media 校验协议');
  assert.ok(/act\.k === 'slot'/.test(src) && /act\.k === 'notice'/.test(src), 'slot / notice 两个动作必须在 runAct 里');
  assert.equal(/nameParts/.test(src), false, 'nameParts 已随 L·O·V·E 回退删除');
  assert.ok(/'&ver=' \+ encodeURIComponent\(ver\(\)\)/.test(src), '请求必须带 ver');

  const html = fs.readFileSync(HTML, 'utf8');
  const csp = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  assert.ok(/img-src [^;]*qqqide-ad:/.test(csp), '主窗 img-src 必须认 qqqide-ad:（媒体块图片）');
  assert.ok(/media-src [^;]*qqqide-ad:/.test(csp), '主窗 media-src 必须认 qqqide-ad:（视频 / 音频）');
  assert.equal(/img-src [^;]*https:/.test(csp), false, '主窗绝不放行 https 图片');
  assert.equal(/media-src [^;]*https:/.test(csp), false, '主窗绝不放行 https 媒体');

  const pre = fs.readFileSync(PRELOAD, 'utf8');
  assert.ok(/'qqqide:ad:media'/.test(pre), 'preload 必须暴露 ad.media');
  const host = fs.readFileSync(ADHOST, 'utf8');
  assert.ok(/'qqqide:ad:media'/.test(host), '壳层必须有 qqqide:ad:media 处理器');
  assert.ok(/'audio\/mpeg': '\.mp3'/.test(host), '壳层媒体表必须支持 mp3');
});
