// ci/tests/activity-dz-surface.test.js — dz 区表面皮（tier）：D / 1 2 3 / Z 整格换脸 + 任意交互总线（2027-01-02）
//
// 守的是什么：
//   ① ui.surfaces.tier → 整格换成签名文档（iframe sandbox="" · 尺寸来自表面皮 · 5 热区 · 活数）
//   ② 热区 act = 通用指令（cmd）→ 档位 / D / Z 全落到原处理器（不新造一套状态）
//   ③ 活数随状态就地 sync（不重挂文档）：D 文字 / D 选中 / D 生效 / 档位选中让位 / Z
//   ④ {k:"api"} → 服务端回 ui.cmds 逐条执行（任意逻辑在服务端）；只放行 /api/qqqide/*
//   ⑤ 服务端不给皮 / 加载失败 → 内置按钮原样（零回归）
//   ⑥ 主题：暗色主题 ad.doc 带 theme=dark（壳层给 <html data-qtheme="dark">）
//   ⑦ 源码闸：复用 activity-strip 的同一个 fillDoc（禁第二套 iframe 渲染）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const STRIP = path.join(ROOT, 'server-app', 'core', 'activity-strip.js');
const DZ = path.join(ROOT, 'server-app', 'ai-panel', 'dz-surface.js');
const PANEL_HTML = path.join(ROOT, 'server-app', 'ai-panel', 'index.html');
const PANEL_INPUT = path.join(ROOT, 'server-app', 'ai-panel', 'panel-input.js');
const BYOK = path.join(ROOT, 'server-app', 'ai-panel', 'byok.js');
const GAEA_TIER = path.join(ROOT, '..', 'gaea', 'cf', 'qqqide', 'doc_src', 'tier');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mkResponse = (obj) => ({ ok: true, status: 200, json: () => Promise.resolve(obj) });

const SHA = 'd'.repeat(64);
const SURF_DOC = {
  ok: true, sha: SHA, id: 'tier', rev: 1, w: 154, h: 25,
  hits: [
    { x: 0, y: 0, w: 27.27, h: 100, act: { k: 'cmd', n: 'dline' } },
    { x: 29.22, y: 0, w: 16.23, h: 100, act: { k: 'cmd', n: 'tier', a: { v: 1 } } },
    { x: 47.4, y: 0, w: 16.23, h: 100, act: { k: 'cmd', n: 'tier', a: { v: 3 } } },
    { x: 65.58, y: 0, w: 16.23, h: 100, act: { k: 'cmd', n: 'tier', a: { v: 5 } } },
    { x: 83.77, y: 0, w: 16.23, h: 100, act: { k: 'cmd', n: 'z' } },
  ],
  live: [
    { x: 0, y: 0, w: 27.27, h: 100, t: 'v', src: 'dline.txt', fs: 12, fw: 600 },
    { x: 0, y: 0, w: 27.27, h: 100, t: 'on', src: 'dline.run', bd: '1px dashed #dc322f', r: 2 },
    { x: 0, y: 0, w: 27.27, h: 100, t: 'on', src: 'dline.sel', vsrc: 'dline.txt', fs: 12, fw: 800, c: '#fff', bg: '#dc322f', r: 2 },
    { x: 29.22, y: 0, w: 16.23, h: 100, t: 'on', src: 'tier.1', vsrc: 'tier.lbl1', c: '#fff', bg: '#dc322f', r: 2 },
    { x: 47.4, y: 0, w: 16.23, h: 100, t: 'on', src: 'tier.3', vsrc: 'tier.lbl3', c: '#fff', bg: '#dc322f', r: 2 },
    { x: 65.58, y: 0, w: 16.23, h: 100, t: 'on', src: 'tier.5', vsrc: 'tier.lbl5', c: '#fff', bg: '#dc322f', r: 2 },
    { x: 83.77, y: 0, w: 16.23, h: 100, t: 'on', src: 'byok.on', vsrc: 'byok.lbl', c: '#fff', bg: '#859900', r: 2 },
  ],
  src: 'qqqide-doc://doc/' + SHA,
};

const UI_SURFACE = {
  v: 1, at: 1, ttl: 60, slots: [],
  surfaces: { tier: { rev: 1, doc: { url: 'https://www.gh555.com/static/qqqide/doc/tier/tier.json', w: 154, h: 25 } } },
};

function mkStore() {
  const data = {};
  return {
    simple: (ns) => ({
      get: (k) => { const v = data[ns + ':' + k]; return v === undefined ? null : JSON.parse(JSON.stringify(v)); },
      set: (k, v) => { data[ns + ':' + k] = JSON.parse(JSON.stringify(v)); },
    }),
  };
}

function bootDz(opts) {
  opts = opts || {};
  const dom = new JSDOM(`<!doctype html><html${opts.dark ? ' data-theme="dark"' : ''}><body>
    <span id="qqq-act-strip"></span>
    <div id="btn-row">
      <div class="tier-group">
        <button class="tier-btn" id="tier-d">D0</button>
        <div class="tier-bar">
          <button class="tier-btn" data-tier="1">1</button>
          <button class="tier-btn" data-tier="3">2</button>
          <button class="tier-btn" data-tier="5">3</button>
        </div>
        <button class="tier-btn" id="byok-btn">Z</button>
      </div>
    </div>
  </body></html>`, {
    url: 'https://www.gh555.com/qqqide/ai-panel/index.html',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window;
  const calls = [], docCalls = [], apiCalls = [], toasts = [];
  const st = { dSel: false, zOn: false, leftSec: 0, tier: 1 };

  w.fetch = (url) => {
    const u = String(url);
    if (u.indexOf('/qqqide/activity') >= 0) return Promise.resolve(mkResponse({ ok: true, ui: opts.ui === undefined ? UI_SURFACE : opts.ui }));
    return Promise.resolve(mkResponse({ ok: true }));
  };
  w.qqqLogin = { getAuthToken: () => 'tok' };
  w.qqqBootInfo = { version: '0.4.200' };
  w.qgs = mkStore();
  w.qqqideQoast = { show: (m, o) => toasts.push({ m: m, o: o || {} }) };
  w.qqqideBridge = {
    ad: {
      doc: (o) => {
        docCalls.push(o);
        return opts.docImpl ? opts.docImpl(o) : Promise.resolve(Object.assign({}, SURF_DOC));
      },
    },
  };

  // 面板侧状态（panel-input.js / byok.js 的真身被替换成可观察的桩）
  w.selectedTier = st.tier;
  w.questActiveId = 'q1';
  w._dVoucher = { count: 3, active: false };
  w._tierRepOf = (i) => { const n = parseInt(i, 10); return (n >= 1) ? Math.ceil(n / 2) * 2 - 1 : n; };
  w.selectTier = (v) => { calls.push(['selectTier', v]); st.tier = v; w.selectedTier = v; };
  w._dSetSelected = (on) => { calls.push(['dSetSelected', !!on]); st.dSel = !!on; };
  w._zSetOff = () => { calls.push(['zSetOff']); st.zOn = false; };
  w._dSelected = () => st.dSel;
  w._dLeftSec = () => st.leftSec;
  w._dJSON = (p, m, b) => {
    apiCalls.push({ path: p, method: m, body: b });
    return Promise.resolve(opts.apiResp || { ok: true, status: 200, j: { ok: true } });
  };
  w.qqqByok = {
    questZOn: () => st.zOn,
    isConfigured: () => true,
    get: () => ({}),
    isActive: () => st.zOn,
    open: () => calls.push(['byokOpen']),
    refreshButton: () => { },
  };
  w.document.getElementById('tier-d').addEventListener('click', () => calls.push(['legacyD']));
  w.document.getElementById('byok-btn').addEventListener('click', () => calls.push(['legacyZ']));

  w.eval(fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqq-icons.js'), 'utf8'));
  w.eval(fs.readFileSync(STRIP, 'utf8'));
  w.bootActivityStrip({});
  w.eval(fs.readFileSync(DZ, 'utf8'));
  return { dom, w, calls, docCalls, apiCalls, toasts, st };
}

const liveEl = (w, name) => w.document.querySelector('.dz-doc .qqq-act-doc-live[data-src="' + name + '"]');

test('表面皮：ui.surfaces.tier → dz 区整格换成签名文档（sandbox 全禁 + 5 热区 + 活数）', async () => {
  const env = bootDz({});
  try {
    await sleep(50);
    const g = env.w.document.querySelector('.tier-group');
    assert.ok(g.classList.contains('dz-doc-on'), '有表面皮 → 整格切文档（内置按钮隐）');
    const box = g.querySelector('.dz-doc');
    assert.ok(box, '挂载点必须在 .tier-group 里');
    assert.equal(box.style.width, '154px', '宽度来自表面皮 doc.w');
    assert.equal(box.style.height, '25px', '高度来自表面皮 doc.h');
    const fr = box.querySelector('iframe');
    assert.ok(fr, '必须是 iframe');
    assert.equal(fr.getAttribute('sandbox'), '', '文档 iframe 必须全禁（无脚本）');
    assert.equal(fr.getAttribute('src'), 'qqqide-doc://doc/' + SHA, '文档只走壳层验签协议');
    assert.equal(box.querySelectorAll('.qqq-act-doc-hit').length, 5, '五个热区（D / 1 / 2 / 3 / Z）');
    assert.equal(liveEl(env.w, 'dline.txt').textContent, 'D3', '活数：D 按钮文字 = 券数');
    const t1 = liveEl(env.w, 'tier.1');
    assert.equal(t1.style.display, '', '选中的档位层必须显');
    assert.equal(t1.textContent, '1', '选中层文字来自 vsrc');
    assert.equal(liveEl(env.w, 'tier.3').style.display, 'none', '未选中的层必须隐');
    assert.equal(liveEl(env.w, 'byok.on').style.display, 'none', 'Z 未开 → 不显');
    assert.equal(env.docCalls.length, 1, '只拉一次文档');
    assert.equal(env.docCalls[0].id, 'tier');
    assert.equal(env.docCalls[0].theme, 'light', '亮色主题');
  } finally { env.w.close(); }
});

test('热区 → 任意交互总线：cmd 指令表（档位 / D / Z）', async () => {
  const env = bootDz({});
  try {
    await sleep(50);
    const hits = env.w.document.querySelectorAll('.qqq-act-doc-hit');
    hits[2].dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(env.calls.filter((c) => c[0] === 'selectTier').pop(), ['selectTier', 3], '点「2」必须 selectTier(3)');
    assert.ok(env.calls.some((c) => c[0] === 'dSetSelected' && c[1] === false), '选档位必须让出 D');
    assert.ok(env.calls.some((c) => c[0] === 'zSetOff'), '选档位必须关 Z');
    hits[0].dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    assert.ok(env.calls.some((c) => c[0] === 'legacyD'), '点 D 必须落到原 D 按钮处理器');
    hits[4].dispatchEvent(new env.w.MouseEvent('click', { bubbles: true }));
    assert.ok(env.calls.some((c) => c[0] === 'legacyZ'), '点 Z 必须落到原 Z 按钮处理器');
  } finally { env.w.close(); }
});

test('活数随状态就地 sync（不重挂文档）', async () => {
  const env = bootDz({});
  try {
    await sleep(50);
    const box = () => env.w.document.querySelector('.dz-doc');
    const frame = box().querySelector('iframe');
    env.w._dVoucher = { count: 5, active: false };
    env.w.qqqDzSurface.sync();
    assert.equal(liveEl(env.w, 'dline.txt').textContent, 'D5', '券数变了文字跟着变');

    env.w._dVoucher = { count: 0, active: true };
    env.w._dLeftSec = () => 125;
    env.w.qqqDzSurface.sync();
    assert.equal(liveEl(env.w, 'dline.txt').textContent, 'D3', '生效中显示剩余分钟');
    assert.equal(liveEl(env.w, 'dline.run').style.display, '', '生效中 → run 层显');

    env.w._dSelected = () => true;
    env.w.qqqDzSurface.sync();
    const sel = liveEl(env.w, 'dline.sel');
    assert.equal(sel.style.display, '', 'D 选中层显');
    assert.equal(sel.textContent, 'D3', '选中层文字 = D 当前文字');
    assert.equal(liveEl(env.w, 'tier.1').style.display, 'none', 'D 选中 → 档位高亮让位');
    assert.equal(box().querySelector('iframe'), frame, 'sync 不重挂文档');

    env.w.qqqByok.questZOn = () => true;
    env.w.qqqDzSurface.sync();
    const bz = liveEl(env.w, 'byok.on');
    assert.equal(bz.style.display, '', 'Z 开 → 选中层显');
    assert.equal(bz.textContent, 'Z', 'Z 层文字来自 vsrc');
  } finally { env.w.close(); }
});

test('{k:"api"}：服务端回 ui.cmds 逐条执行（任意逻辑在服务端）；只放行 /api/qqqide/*', async () => {
  const env = bootDz({
    apiResp: {
      ok: true, status: 200,
      j: { ok: true, ui: { cmds: [{ k: 'cmd', n: 'tier', a: { v: 5 } }, { k: 'toast', s: '已切换' }] } },
    },
  });
  try {
    await sleep(50);
    env.w.qqqDzSurface.act({ k: 'api', path: '/api/qqqide/activity/act', body: { op: 'demo' } });
    await sleep(20);
    assert.equal(env.apiCalls.length, 1);
    assert.equal(env.apiCalls[0].method, 'POST');
    assert.deepEqual(env.apiCalls[0].body, { op: 'demo' });
    assert.deepEqual(env.calls.filter((c) => c[0] === 'selectTier').pop(), ['selectTier', 5], 'cmds 里的 tier 必须执行');
    assert.ok(env.toasts.some((t) => t.m === '已切换'), 'cmds 里的 toast 必须上屏');

    env.w.qqqDzSurface.act({ k: 'api', path: '/api/v3/ai/chat', body: {} });
    await sleep(10);
    assert.equal(env.apiCalls.length, 1, '只放行 /api/qqqide/*');
  } finally { env.w.close(); }
});

test('没有表面皮 / 文档加载失败 → 内置按钮原样（零回归）', async () => {
  const no = bootDz({ ui: { v: 1, at: 1, ttl: 60, slots: [] } });
  try {
    await sleep(50);
    const g = no.w.document.querySelector('.tier-group');
    assert.equal(g.classList.contains('dz-doc-on'), false, '没皮 → 内置按钮照旧');
    assert.equal(g.querySelector('.dz-doc iframe'), null, '不该有 iframe');
    assert.ok(no.w.document.getElementById('tier-d'), '内置 D 按钮必须在');
    assert.equal(no.docCalls.length, 0, '没皮不该去拉文档');
  } finally { no.w.close(); }

  const bad = bootDz({ docImpl: () => Promise.resolve({ ok: false, error: '内容加载失败' }) });
  try {
    await sleep(50);
    const g = bad.w.document.querySelector('.tier-group');
    assert.equal(g.classList.contains('dz-doc-on'), false, '验签/加载失败 → 回落内置按钮');
    assert.equal(g.querySelector('.dz-doc iframe'), null, '失败不留半个 iframe');
  } finally { bad.w.close(); }
});

test('主题：暗色主题下文档按 dark 取（ad.doc 带 theme）', async () => {
  const env = bootDz({ dark: true });
  try {
    await sleep(50);
    assert.equal(env.docCalls.length, 1);
    assert.equal(env.docCalls[0].theme, 'dark', '暗色主题必须告诉壳层（文档 CSS 分主题）');
  } finally { env.w.close(); }
});

test('源码闸：表面皮复用同一个文档挂载器（禁第二套 iframe 渲染）', () => {
  const dz = fs.readFileSync(DZ, 'utf8');
  assert.ok(!/createElement\('iframe'\)/.test(dz), 'dz-surface 禁自己再写一份 iframe 渲染');
  assert.ok(/\.fill\(/.test(dz), '必须复用主窗 qqqActDoc.fill');
  assert.ok(/\.surface\(SURFACE_ID\)/.test(dz), '表面皮数据必须来自 ui.surfaces');
  assert.ok(!/innerHTML/.test(dz), '禁 innerHTML（只 textContent）');

  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/onSurface/.test(strip), 'activity-strip 必须给表面皮订阅口');
  assert.ok(/data-vsrc/.test(strip), 'live 必须支持 vsrc（on 层的文字源）');
  assert.ok(/l\.bg/.test(strip) && /l\.bd/.test(strip), 'live 必须支持 bg / bd 样式');
  assert.ok(/ownerDocument/.test(strip), 'fillDoc 元素必须建在 box 自己的文档（跨 iframe 调用）');

  const html = fs.readFileSync(PANEL_HTML, 'utf8');
  assert.ok(/<script src="dz-surface\.js"><\/script>/.test(html), 'AI 面板必须加载 dz-surface.js');
  assert.ok(/\.dz-doc\{/.test(html) && /dz-doc-on/.test(html), '挂载点样式必须在面板里');

  const pi = fs.readFileSync(PANEL_INPUT, 'utf8');
  const bk = fs.readFileSync(BYOK, 'utf8');
  assert.ok(/qqqDzSurface/.test(pi), '档位 / D 状态变必须就地 sync 活数');
  assert.ok(/qqqDzSurface/.test(bk), 'Z 状态变必须就地 sync 活数');

  if (fs.existsSync(path.join(GAEA_TIER, 'hits.json'))) {
    const hits = JSON.parse(fs.readFileSync(path.join(GAEA_TIER, 'hits.json'), 'utf8'));
    const live = JSON.parse(fs.readFileSync(path.join(GAEA_TIER, 'live.json'), 'utf8'));
    assert.equal(hits.length, 5, 'tier 文档 5 个热区');
    assert.ok(hits.every((h) => h.act && h.act.k === 'cmd' && h.act.n), '热区 act 走通用指令（cmd）');
    assert.ok(live.some((l) => l.vsrc), '活数用 vsrc 承载选中态文字');
  }
});
