// ci/tests/qgo.test.js — qgo 皮肤工厂（qd Grow Ornament）回归守卫
// 语义：
//   · 入口挂在主题切换按钮：hover 展开中心；指针在金虚线包裹的外接框内即留驻，展开后至少 0.5s 才允许收起
//   · 卡片：对白前缀固定「暮雅 M·Y:  」；已装配时不说第 2 句；装配/取消装配走 qqqideTheme.setSkin
//   · 购买 = 赞助大卡片：6 个金额档位；未登录导流 qqqLogin；上传二创 hover 提示 + 点击复制邮箱
//   · 涂装样式整份由 html[data-skin="muya"] 门控（无涂装 = 经典 Solarized 黑白主题）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'server-app');
const QGO_JS = fs.readFileSync(path.join(APP, 'core', 'qqq-qgo.js'), 'utf8');
const QGO_CSS = fs.readFileSync(path.join(APP, 'core', 'qqq-qgo.css'), 'utf8');
const LIVERY_CSS = fs.readFileSync(path.join(APP, 'core', 'qqqide-livery.css'), 'utf8');
const THEME_JS = fs.readFileSync(path.join(APP, 'core', 'qqqide-theme.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
const ICONS_JS = fs.readFileSync(path.join(APP, 'core', 'qqq-icons.js'), 'utf8');
const SHELL_JS = fs.readFileSync(path.join(APP, 'core', 'shell.js'), 'utf8');

const tick = (ms) => new Promise((r) => setTimeout(r, ms || 10));

function boot() {
  const dom = new JSDOM('<!doctype html><html><head></head><body><button id="qqq-theme-toggle">\u263E</button></body></html>', {
    runScripts: 'outside-only',
    url: 'http://localhost/qqqide/index.html',
  });
  const w = dom.window;
  const d = w.document;
  const state = { skin: '', toasts: [], opened: [], logins: 0, copied: '', fetches: [] };
  let skinCbs = [];
  w.qqqideTheme = {
    getSkin: () => state.skin,
    setSkin: (id) => { state.skin = id; skinCbs.forEach((f) => f(id)); },
    onSkinChange: (fn) => { skinCbs.push(fn); },
  };
  w.qqqideQoast = { show: (m) => { state.toasts.push(m); } };
  w.qqqIcons = { html: (n) => '<span class="qqi qqi-' + n + '"></span>' };
  w._i = (k, fb) => fb;
  w.qqqLogin = { getAuthToken: () => state.token || '', login: () => { state.logins++; } };
  w.qqqideBridge = {
    clipboard: { writeText: (t) => { state.copied = t; return Promise.resolve(true); } },
    shell: { openExternal: (u) => { state.opened.push(u); } },
  };
  w.fetch = (url, opts) => {
    state.fetches.push({ url: String(url), opts });
    if (String(url).indexOf('/qgo/board') >= 0) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({
        ok: true, go: 'muya', total_ge: 115,
        sponsors: [
          { rank: 1, name: '冠军品牌', url: 'https://a.example.com', total_ge: 100 },
          { rank: 2, name: '192****4249', total_ge: 15 },
        ],
      }) });
    }
    if (String(url).indexOf('/qgo/sponsor') >= 0) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({
        ok: true, tx_id: 1, balance: '9',
        board: { go: 'muya', total_ge: 120, sponsors: [{ rank: 1, name: '冠军品牌', url: 'https://a.example.com', total_ge: 105 }] },
      }) });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
  };
  const btn = d.getElementById('qqq-theme-toggle');
  btn.getBoundingClientRect = () => ({ left: 900, right: 932, top: 0, bottom: 30, width: 32, height: 30 });
  const origRect = w.Element.prototype.getBoundingClientRect;
  w.Element.prototype.getBoundingClientRect = function () {
    if (this.id === 'qgo-center') return { left: 340, right: 932, top: 30, bottom: 200, width: 592, height: 170 };
    if (this.className && String(this.className).indexOf('qgo-upload') >= 0) return { left: 400, right: 520, top: 400, bottom: 430, width: 120, height: 30 };
    return origRect.call(this);
  };
  w.eval(QGO_JS);
  return { w, d, state, btn };
}

test('qgo ①：静态契约 —— 入口/样式/皮肤 API/涂装门控/路由', () => {
  assert.ok(/<link rel="stylesheet" href="core\/qqq-qgo\.css">/.test(INDEX_HTML), 'index.html 必须直载 qqq-qgo.css');
  assert.ok(/<script src="core\/qqq-qgo\.js"><\/script>/.test(INDEX_HTML), 'index.html 必须直载 qqq-qgo.js');
  assert.ok(/setSkin/.test(THEME_JS) && /SOLARIZED_LIGHT/.test(THEME_JS) && /SOLARIZED_DARK/.test(THEME_JS),
    'qqqide-theme.js 必须有 setSkin + 经典 Solarized 色盘');
  // livery.css 的每条规则都必须在 html[data-skin="muya"] 门控之内（@keyframes / @media 整块跳过）
  function stripAtBlocks(css) {
    let out = '', i = 0;
    while (i < css.length) {
      const at = css.indexOf('@', i);
      if (at < 0) { out += css.slice(i); break; }
      out += css.slice(i, at);
      const brace = css.indexOf('{', at);
      if (brace < 0) break;
      let depth = 0, j = brace;
      for (; j < css.length; j++) {
        if (css[j] === '{') depth++;
        else if (css[j] === '}') { depth--; if (depth === 0) { j++; break; } }
      }
      i = j;
    }
    return out;
  }
  const stripped = stripAtBlocks(LIVERY_CSS.replace(/\/\*[\s\S]*?\*\//g, ''));
  const selectors = stripped.split('}').map((s) => s.split('{')[0]).filter((s) => s.trim());
  const bad = selectors.filter((sel) => sel.split(',').some((part) => part.trim() && part.indexOf('data-skin="muya"') < 0));
  assert.deepStrictEqual(bad, [], 'livery.css 存在未按 data-skin 门控的选择器');
  assert.ok(/\.qgo-card/.test(QGO_CSS) && /\.qgo-acts/.test(QGO_CSS) && /\.qgo-check/.test(QGO_CSS));
  // 服务器侧：路由 + handler 存在（跨仓，仅静态断言）
  const routes = path.join(ROOT, '..', 'gaea', 'internal', 'http', 'routes.go');
  if (fs.existsSync(routes)) {
    const src = fs.readFileSync(routes, 'utf8');
    assert.ok(src.indexOf('/qqqide/qgo/board') >= 0 && src.indexOf('/qqqide/qgo/sponsor') >= 0);
  }
});

test('qgo ②：hover 展开 / 最短驻留 0.5s / 金虚线包裹内留驻 / 出框才收起', async () => {
  const { w, d, btn } = boot();
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const center = d.getElementById('qgo-center');
  assert.ok(center && center.classList.contains('qgo-open'), '悬停应展开中心');
  assert.strictEqual(center.querySelectorAll('.qgo-card').length, 1, '当前只有一个 go（暮雅）');
  const line = center.querySelector('.qgo-line').textContent;
  assert.ok(line.indexOf('暮雅 M·Y:  ') === 0, '对白前缀必须固定为「暮雅 M·Y:  」：' + line);

  // 刚展开就移出：先吃满最短驻留 0.5s，到点才收
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 960, clientY: 10 }));
  assert.ok(center.classList.contains('qgo-open'), '展开后 0.5s 内不得收起（最短驻留）');
  await tick(540);
  assert.ok(!center.classList.contains('qgo-open'), '超过最短驻留后，出框应收起');

  // 金虚线包裹的外接框内（顶栏横带、皮肤正方形左侧）→ 不收
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 500, clientY: 10 }));
  await tick(540);
  assert.ok(center.classList.contains('qgo-open'), '指针在金虚线包裹内不得收起');

  // 下移进入中心矩形 → 留驻
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 900, clientY: 40 }));
  assert.ok(center.classList.contains('qgo-open'), '下移进入中心应留驻');
});

test('qgo ③：装配切换 + 已装配不说第 2 句 + 右下角大钩', async () => {
  const { w, d, state, btn } = boot();
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const card = d.querySelector('.qgo-card');
  const eqBtn = card.querySelector('.qgo-act-equip');
  const buyBtn = card.querySelector('.qgo-act-buy');
  assert.ok(eqBtn && buyBtn, '两枚按钮各有唯一身份类（qgo-act-equip / qgo-act-buy）');
  const order = Array.from(card.querySelectorAll('.qgo-acts .qgo-btn'));
  assert.strictEqual(order[0], eqBtn, '上面那枚 = 装配');
  assert.strictEqual(order[1], buyBtn, '下面那枚 = 购买');
  assert.strictEqual(eqBtn.textContent, '装配');
  eqBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(state.skin, 'muya', '装配应调用 setSkin(muya)');
  assert.strictEqual(eqBtn.textContent, '取消装配');
  assert.ok(card.classList.contains('qgo-equipped'));
  assert.notStrictEqual(card.querySelector('.qgo-check').style.display, 'none', '已装配显示大钩');
  assert.ok(card.querySelector('.qgo-line').textContent.indexOf('你会跟我连接吗') < 0, '已装配不能说第 2 句');
  eqBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(state.skin, '', '再点 = 取消装配（回到无涂装）');
  assert.strictEqual(eqBtn.textContent, '装配');
});

test('qgo ④：购买 = 赞助卡片（金额档位 / 未登录导流 / 登录后 POST / 上传二创）', async () => {
  const { w, d, state, btn } = boot();
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const center = d.getElementById('qgo-center');
  const buy = center.querySelector('.qgo-act-buy');
  buy.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.ok(!center.classList.contains('qgo-open'), '点购买应收起中心大矩形');
  const overlay = d.getElementById('qgo-modal-overlay');
  assert.ok(overlay && overlay.classList.contains('qgo-open'), '购买大卡片应打开');
  const amts = Array.from(d.querySelectorAll('.qgo-amt')).map((b) => b.textContent);
  assert.deepStrictEqual(amts, ['1 ge', '5 ge', '15 ge', '30 ge', '60 ge', '100 ge']);
  await tick(30);
  const rows = d.querySelectorAll('.qgo-rank-row');
  assert.strictEqual(rows.length, 2, '排行榜行数');
  assert.ok(rows[0].textContent.indexOf('冠军品牌') >= 0 && rows[0].textContent.indexOf('100 ge') >= 0);
  const link = d.querySelector('.qgo-rank-name');
  link.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(state.opened[0], 'https://a.example.com', '品牌点击 → 系统外部浏览器');

  // 未登录 → 导流登录，不发赞助请求
  d.querySelectorAll('.qgo-amt')[0].dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(state.logins, 1);
  assert.ok(state.fetches.every((c) => c.url.indexOf('/qgo/sponsor') < 0));

  // 登录后 → POST /api/qqqide/qgo/sponsor {go, amount_ge}
  state.token = 'tok';
  state.fetches = [];
  d.querySelectorAll('.qgo-amt')[2].dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(40);
  const call = state.fetches.find((c) => c.url.indexOf('/qqqide/qgo/sponsor') >= 0);
  assert.ok(call && call.opts.method === 'POST', '应 POST 赞助接口');
  assert.deepStrictEqual(JSON.parse(call.opts.body), { go: 'muya', amount_ge: 15 });

  // 上传二创：hover 提示 + 点击复制邮箱
  const up = d.querySelector('.qgo-upload');
  up.dispatchEvent(new w.MouseEvent('mouseenter'));
  const tip = d.getElementById('qgo-tip');
  assert.ok(tip && tip.classList.contains('qgo-tip-on') && tip.textContent.indexOf('ky@gh555.com') >= 0);
  up.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(20);
  assert.strictEqual(state.copied, 'ky@gh555.com');
});

test('qgo ⑤：中心右缘 = 中间面板右缘（关闭钮） + 金虚线集合描边 + 皮肤正方形恒定圆图标', async () => {
  // 静态：主题按钮图形恒定 = qqq-icons theme-half（不再用 ☼/☽ 字形）
  assert.ok(/<span class="qqi qqi-theme-half"/.test(INDEX_HTML), '主题按钮必须是固定圆图标');
  assert.ok(INDEX_HTML.indexOf('&#x263C;') < 0, '主题按钮不得再写 ☼ 字形');
  assert.ok(/'theme-half':/.test(ICONS_JS), 'qqq-icons 必须有 theme-half');
  assert.ok(!/\$btn\.textContent\s*=/.test(SHELL_JS), 'bootThemeToggle 不得再改按钮文字（图形恒定）');

  // 行为：展开时右缘对齐关闭钮右缘；描边层出现；收起清空
  const dom = new JSDOM('<!doctype html><html><head></head><body>' +
    '<button id="qqq-theme-toggle"></button><button id="qqq-wc-close"></button></body></html>', {
    runScripts: 'outside-only', url: 'http://localhost/qqqide/index.html',
  });
  const w = dom.window, d = w.document;
  w.qqqideTheme = { getSkin: () => '', setSkin: () => { }, onSkinChange: () => { }, onChange: () => { } };
  w.qqqIcons = { html: () => '' };
  w._i = (k, fb) => fb;
  w.fetch = () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
  const rects = {
    'qqq-theme-toggle': { left: 700, right: 732, top: 0, bottom: 30, width: 32, height: 30 },
    'qqq-wc-close': { left: 954, right: 1000, top: 0, bottom: 30, width: 46, height: 30 },
    'qgo-center': { left: 408, right: 1000, top: 30, bottom: 200, width: 592, height: 170 },
  };
  const orig = w.Element.prototype.getBoundingClientRect;
  w.Element.prototype.getBoundingClientRect = function () {
    return rects[this.id] || orig.call(this);
  };
  w.eval(QGO_JS);
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);

  d.getElementById('qqq-theme-toggle').dispatchEvent(new w.MouseEvent('mouseenter'));
  await tick(20);
  const center = d.getElementById('qgo-center');
  assert.strictEqual(center.style.left, '408px', '中心右缘必须对齐中间面板右缘（1000 - 592）');
  assert.strictEqual(center.style.top, '30px', '中心上缘紧贴皮肤正方形下缘');
  assert.ok(d.documentElement.classList.contains('qgo-open'), '展开态标记 html.qgo-open');
  const host = d.getElementById('qgo-contour');
  assert.ok(host && host.children.length >= 8, '展开时必须画出金虚线集合描边');
  const gold = Array.prototype.filter.call(host.children, (c) => c.style.cssText.indexOf('dashed') >= 0);
  assert.ok(gold.length >= 8, '描边主体必须是金虚线');
  const seam = Array.prototype.some.call(host.children, (c) => c.style.cssText.indexOf('left: 700px') >= 0 && c.style.cssText.indexOf('top: 30px') >= 0 && c.style.cssText.indexOf('width: 32px') >= 0);
  assert.ok(!seam, '皮肤正方形与中心贴合的那条横边不得描线（无缝）');

  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 }));
  await tick(540);
  assert.ok(!center.classList.contains('qgo-open'), '出框且超过最短驻留后收起');
  assert.strictEqual(host.children.length, 0, '收起时描边清空');
  assert.ok(!d.documentElement.classList.contains('qgo-open'), '收起后 html.qgo-open 移除');
});

test('qgo ⑥：两枚按钮非常大且上下排列（上 = 装配，下 = 购买）', () => {
  const acts = /\.qgo-acts\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(acts, '.qgo-acts 规则必须存在');
  assert.ok(/flex-direction:\s*column/.test(acts[1]), '两枚按钮必须上下排列（flex-direction: column）');
  const btn = /\.qgo-btn\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(btn, '.qgo-btn 规则必须存在');
  assert.ok(/box-sizing:\s*border-box/.test(btn[1]), '按钮必须 border-box：声明的宽高就是外框（无全局 border-box）');
  const bw = Number((/width:\s*(\d+)px/.exec(btn[1]) || [0, 0])[1]);
  const bh = Number((/height:\s*(\d+)px/.exec(btn[1]) || [0, 0])[1]);
  assert.ok(bw >= 130, '按钮必须够大：宽 ≥ 130px（实际 ' + bw + '）');
  assert.ok(bh >= 40, '按钮必须够大：高 ≥ 40px（实际 ' + bh + '）');
  const top = Number((/top:\s*(\d+)px/.exec(acts[1]) || [0, 0])[1]);
  const gap = Number((/gap:\s*(\d+)px/.exec(acts[1]) || [0, 0])[1]);
  assert.ok(top + bh * 2 + gap <= 148, '两枚按钮纵向不得溢出卡片（148px）');
  assert.ok(/padding-right:\s*(\d+)px/.exec(QGO_CSS) && Number(/padding-right:\s*(\d+)px/.exec(QGO_CSS)[1]) >= bw + 14,
    '对白行必须给按钮列让位（padding-right ≥ 按钮宽 + 右距）');
});
