// ci/tests/qgo.test.js — qgo 皮肤工厂（qd Grow Ornament）回归守卫
// 语义：
//   · 入口挂在主题切换按钮：hover 展开中心；指针在金虚线实际形状（皮肤正方形 ∪ 中心矩形，
//     两矩形各自判定、禁外接框）内即留驻，展开后至少 1s 才允许收起；展开期间底层禁收悬停
//   · 卡片 380×100（原 568×148 等比缩 1/3）；两行字各占一半行高；主按钮居中 + 鎏金滚动边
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
const AI_VIEWPORT_JS = fs.readFileSync(path.join(APP, 'core', 'ai-viewport.js'), 'utf8');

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

test('qgo ②：hover 展开 / 最短驻留 1s / 金虚线实际形状内留驻 / 出框才收起', async () => {
  const { w, d, btn } = boot();
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const center = d.getElementById('qgo-center');
  assert.ok(center && center.classList.contains('qgo-open'), '悬停应展开中心');
  assert.strictEqual(center.querySelectorAll('.qgo-card').length, 1, '当前只有一个 go（暮雅）');
  const line = center.querySelector('.qgo-line').textContent;
  assert.ok(line.indexOf('暮雅 M·Y:  ') === 0, '对白前缀必须固定为「暮雅 M·Y:  」：' + line);

  // 刚展开就移出：先吃满最短驻留 1s，到点才收
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 960, clientY: 10 }));
  assert.ok(center.classList.contains('qgo-open'), '展开后 1s 内不得收起（最短驻留）');
  await tick(540);
  assert.ok(center.classList.contains('qgo-open'), '0.54s 时仍在最短驻留窗内（1s）');
  await tick(520);
  assert.ok(!center.classList.contains('qgo-open'), '超过最短驻留后，出框应收起');

  // 顶栏横带（皮肤正方形左侧、中心矩形上方）不再是安全区：
  // 那不是金虚线围出的形状 —— 旧实现算外接框，把 AI 视口那排豆腐块当成了「框内」，
  // 结果中心不收、豆腐块下拉（z-index 更高）反而盖到中心头上。
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 500, clientY: 10 }));
  await tick(1040);
  assert.ok(!center.classList.contains('qgo-open'), '顶栏横带不在金虚线形状内 → 出框即收（禁当安全区）');

  // 中心矩形内（金虚线实际形状）→ 永留驻
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 500, clientY: 60 }));
  await tick(1040);
  assert.ok(center.classList.contains('qgo-open'), '指针在中心矩形内（金虚线形状内）不得收起');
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
  assert.ok(eqBtn.classList.contains('qgo-btn-equip') && !eqBtn.classList.contains('qgo-btn-unequip'), '未装配：装配钮带 qgo-btn-equip（顺时针快档）');
  eqBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(state.skin, 'muya', '装配应调用 setSkin(muya)');
  assert.strictEqual(eqBtn.textContent, '取消装配');
  assert.ok(eqBtn.classList.contains('qgo-btn-unequip') && !eqBtn.classList.contains('qgo-btn-equip'), '已装配：装配钮切到 qgo-btn-unequip（逆时针慢档）');
  assert.ok(card.classList.contains('qgo-equipped'));
  assert.notStrictEqual(card.querySelector('.qgo-check').style.display, 'none', '已装配显示大钩');
  assert.ok(card.querySelector('.qgo-line').textContent.indexOf('你会跟我连接吗') < 0, '已装配不能说第 2 句');
  eqBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(state.skin, '', '再点 = 取消装配（回到无涂装）');
  assert.strictEqual(eqBtn.textContent, '装配');
  assert.ok(eqBtn.classList.contains('qgo-btn-equip') && !eqBtn.classList.contains('qgo-btn-unequip'), '取消装配后回到顺时针快档');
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
  assert.ok(tip && tip.classList.contains('qgo-tip-on') && tip.textContent.indexOf('info@gh555.com') >= 0);
  up.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(20);
  assert.strictEqual(state.copied, 'info@gh555.com');
});

test('qgo ⑤：中心右缘 = 中间面板右缘（关闭钮） + 金虚线集合描边 + 皮肤正方形恒定圆图标', async () => {
  // 静态：主题按钮图形恒定 = qqq-icons theme-half（不再用 ☼/☽ 字形）
  assert.ok(/<span class="qqi qqi-theme-half"/.test(INDEX_HTML), '主题按钮必须是固定圆图标');
  assert.ok(INDEX_HTML.indexOf('&#x263C;') < 0, '主题按钮不得再写 ☼ 字形');
  assert.ok(/'theme-half':/.test(ICONS_JS), 'qqq-icons 必须有 theme-half');
  // 像素台阶环（零抗锯齿）：曲线圆的弧边必需靠抗锯齿上屏 = 实机发虚（2026-12-27 用户判过两次）
  const HALF_SHAPE = (ICONS_JS.match(/'theme-half':\s*'([^']*)'/) || ['', ''])[1] || '';
  assert.ok(/CRISP = \{[^}]*'theme-half': 1/.test(ICONS_JS), 'theme-half 必须进 CRISP 白名单（crispEdges）');
  assert.ok(/^<path d="M\d+ \d+h\d+v1h-\d+z/.test(HALF_SHAPE) && HALF_SHAPE.indexOf('<circle') < 0 && HALF_SHAPE.indexOf('a6') < 0,
    'theme-half 必须是整数矩形游程的像素台阶（禁回 <circle>/弧线）');
  assert.ok(!/VB = \{[^}]*'theme-half'/.test(ICONS_JS), 'theme-half 用默认 16 网格（圆 12×12 居中）');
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
    'qgo-center': { left: 594, right: 1000, top: 30, bottom: 156, width: 406, height: 126 },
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
  assert.strictEqual(center.style.left, '594px', '中心右缘必须对齐中间面板右缘（1000 - 406）');
  assert.strictEqual(center.style.top, '30px', '中心上缘紧贴皮肤正方形下缘');
  assert.ok(d.documentElement.classList.contains('qgo-open'), '展开态标记 html.qgo-open');
  const host = d.getElementById('qgo-contour');
  assert.ok(host && host.children.length >= 8, '展开时必须画出金虚线集合描边');
  const gold = Array.prototype.filter.call(host.children, (c) => c.style.cssText.indexOf('dashed') >= 0);
  assert.ok(gold.length >= 8, '描边主体必须是金虚线');
  const seam = Array.prototype.some.call(host.children, (c) => c.style.cssText.indexOf('left: 700px') >= 0 && c.style.cssText.indexOf('top: 30px') >= 0 && c.style.cssText.indexOf('width: 32px') >= 0);
  assert.ok(!seam, '皮肤正方形与中心贴合的那条横边不得描线（无缝）');

  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 }));
  await tick(1040);
  assert.ok(!center.classList.contains('qgo-open'), '出框且超过最短驻留（1s）后收起');
  assert.strictEqual(host.children.length, 0, '收起时描边清空');
  assert.ok(!d.documentElement.classList.contains('qgo-open'), '收起后 html.qgo-open 移除');
});

test('qgo ⑥：卡片等比缩 1/3（380×100）· 两行字占满行高 · 按钮贴右缘 + 顺时针巡边虚线 + 已装配粗框大钩', () => {
  const card = /\.qgo-card\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(card, '.qgo-card 规则必须存在');
  const cw = Number((/width:\s*(\d+)px/.exec(card[1]) || [0, 0])[1]);
  const ch = Number((/height:\s*(\d+)px/.exec(card[1]) || [0, 0])[1]);
  assert.ok(cw >= 360 && cw <= 400, '卡片宽 = 原 568 等比缩 1/3（实际 ' + cw + '）');
  assert.ok(ch >= 90 && ch <= 110, '卡片高 = 原 148 等比缩 1/3（实际 ' + ch + '）');
  const center = /#qgo-center\s*\{([^}]*)\}/.exec(QGO_CSS);
  const cew = Number((/width:\s*(\d+)px/.exec(center[1]) || [0, 0])[1]);
  assert.strictEqual(cew, cw + 24 + 2, '中心宽 = 卡片宽 + 24 padding + 2 border（实际 ' + cew + '）');

  // 两行字占满行高（每行 ≈ 卡片上下 ÷ 2）
  const line = /\.qgo-line\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(line, '.qgo-line 规则必须存在');
  const lfs = Number((/font-size:\s*(\d+)px/.exec(line[1]) || [0, 0])[1]);
  const lh = Number((/line-height:\s*(\d+)px/.exec(line[1]) || [0, 0])[1]);
  assert.ok(lfs >= 14 && lfs <= 18, '对白字号：20px 仍偏大 → 再小一档到 17px（实际 ' + lfs + '）');
  const lfw = (/font-weight:\s*(\d+)/.exec(line[1]) || [0, ''])[1];
  assert.strictEqual(lfw, '400', '上行对白不加粗（font-weight 400）');
  assert.ok(lh > 0 && Math.abs(lh * 2 - (ch - 14)) <= 4, '两行行高 ≈ 卡片内高（每行 ≈ 上下 ÷ 2）：' + lh + '×2 vs ' + ch);
  assert.ok(!/padding-right/.test(line[1]), '对白行不再给按钮让位（按钮已改居中浮层）');
  const foot = /\.qgo-foot\s*\{([^}]*)\}/.exec(QGO_CSS);
  const fh = Number((/height:\s*(\d+)px/.exec(foot[1]) || [0, 0])[1]);
  assert.strictEqual(fh, lh, '下行（赞助前三）必须与上行同高：两行各占卡片一半');
  const sp = /\.qgo-sp\s*\{([^}]*)\}/.exec(QGO_CSS);
  const sfs = Number((/font-size:\s*(\d+)px/.exec(sp[1]) || [0, 0])[1]);
  assert.ok(sfs >= 14 && sfs <= 20, '赞助行字号同样调小到 17px（实际 ' + sfs + '）');
  assert.ok(/font-weight:\s*700/.test(sp[1]), '下行（赞助行）必须加粗（font-weight 700）');

  // 两枚主按钮：上下排列、水平+垂直居中、能装进卡片
  const acts = /\.qgo-acts\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(acts, '.qgo-acts 规则必须存在');
  assert.ok(/flex-direction:\s*column/.test(acts[1]), '两枚按钮必须上下排列（flex-direction: column）');
  assert.ok(/right:\s*0/.test(acts[1]) && /align-items:\s*flex-end/.test(acts[1]) && !/left:\s*0/.test(acts[1]),
    '按钮组水平紧贴卡片右缘（right:0 + align-items:flex-end；禁再居中）');
  assert.ok(/top:\s*50%/.test(acts[1]) && /translateY\(\s*-50%\s*\)/.test(acts[1]), '垂直居中（top 50% + translateY(-50%)）');
  const btn = /\.qgo-btn\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(btn, '.qgo-btn 规则必须存在');
  assert.ok(/box-sizing:\s*border-box/.test(btn[1]), '按钮必须 border-box（无全局 border-box）');
  const bw = Number((/width:\s*(\d+)px/.exec(btn[1]) || [0, 0])[1]);
  const bh = Number((/height:\s*(\d+)px/.exec(btn[1]) || [0, 0])[1]);
  const gap = Number((/gap:\s*(\d+)px/.exec(acts[1]) || [0, 0])[1]);
  assert.ok(bw >= 120 && bh >= 30, '按钮仍要够大（' + bw + '×' + bh + '）');
  assert.ok(bh * 2 + gap <= ch, '两枚按钮纵向不得溢出卡片（' + bh + '×2+' + gap + ' ≤ ' + ch + '）');
  assert.ok(/border:\s*0/.test(btn[1]), '按钮无 border：虚线由 ::before 四边带画（border 的圆角会把虚线裁碎）');

  // 顺时针巡边虚线：四边 2px 虚线带 + @keyframes qgo-march 四层各走一周期 —— 只许顺时针
  const march = /@keyframes\s+qgo-march\s*\{([\s\S]*?)\n\}/.exec(QGO_CSS);
  assert.ok(march, '必须有顺时针巡边关键帧 qgo-march');
  const mTo = (/\bto\s*\{([^}]*)\}/.exec(march[1]) || [0, ''])[1];
  assert.ok(/14px 0/.test(mTo) && /-14px 100%/.test(mTo) && /0 -14px/.test(mTo) && /100% 14px/.test(mTo),
    'qgo-march 四层位移必须 = 上 +x（右）/ 下 −x（左）/ 左 −y（上）/ 右 +y（下）= 顺时针绕行');
  const ants = /\.qgo-btn::before,\s*\n?\.qgo-amt::before\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(ants, '两枚主按钮与金额按钮必须共用 ::before 四边虚线带');
  assert.strictEqual((ants[1].match(/linear-gradient\(/g) || []).length, 4, '四条边各一层 linear-gradient 虚线带');
  assert.strictEqual((ants[1].match(/linear-gradient\(90deg/g) || []).length, 2, '上下边横向虚线（90deg）两条');
  assert.strictEqual((ants[1].match(/linear-gradient\(180deg/g) || []).length, 2, '左右边纵向虚线（180deg）两条');
  assert.ok(/background-repeat:\s*repeat-x,\s*repeat-x,\s*repeat-y,\s*repeat-y/.test(ants[1]), '上/下 repeat-x、左/右 repeat-y');
  assert.ok(/background-size:\s*14px 2px,\s*14px 2px,\s*2px 14px,\s*2px 14px/.test(ants[1]), '周期 14px、线宽 2px');
  assert.ok(/animation:\s*var\(--qgo-march-name,\s*qgo-march\)\s*var\(--qgo-march-dur,\s*0\.7s\)\s*linear\s*infinite/.test(QGO_CSS),
    '巡边动画走 --qgo-march-name / --qgo-march-dur（默认 qgo-march 0.7s）—— 主按钮 hover / 金额按钮常开');
  // 速度与方向分档（2026-12-28 定案）：装配 顺时针 0.45s < 购买 0.7s；取消装配 逆时针、时长与装配相同
  const equipDur = Number((/\.qgo-act-equip\s*\{[^}]*--qgo-march-dur:\s*([\d.]+)s/.exec(QGO_CSS) || [0, 0])[1]);
  const buyDur = Number((/\.qgo-act-buy\s*\{[^}]*--qgo-march-dur:\s*([\d.]+)s/.exec(QGO_CSS) || [0, 0])[1]);
  const unDur = Number((/\.qgo-act-equip\.qgo-btn-unequip\s*\{[^}]*--qgo-march-dur:\s*([\d.]+)s/.exec(QGO_CSS) || [0, 0])[1]);
  assert.ok(equipDur > 0 && buyDur > 0 && equipDur < buyDur, '装配虚线必须比购买快（' + equipDur + 's vs ' + buyDur + 's）');
  assert.ok(Math.abs(unDur - equipDur) < 1e-9, '取消装配时长必须与装配相同（' + unDur + 's vs ' + equipDur + 's）—— 只改方向');
  assert.ok(/\.qgo-act-equip\s*\{[^}]*--qgo-march-name:\s*qgo-march;/.test(QGO_CSS), '装配 = 顺时针 qgo-march');
  assert.ok(/\.qgo-act-buy\s*\{[^}]*--qgo-march-name:\s*qgo-march;/.test(QGO_CSS), '购买 = 顺时针 qgo-march');
  assert.ok(/\.qgo-act-equip\.qgo-btn-unequip\s*\{[^}]*--qgo-march-name:\s*qgo-march-rev;/.test(QGO_CSS), '取消装配必须逆时针（qgo-march-rev）');
  const rev = /@keyframes\s+qgo-march-rev\s*\{([\s\S]*?)\n\}/.exec(QGO_CSS);
  assert.ok(rev, '必须有逆时针关键帧 qgo-march-rev');
  const rTo = (/\bto\s*\{([^}]*)\}/.exec(rev[1]) || [0, ''])[1];
  assert.ok(/-14px 0/.test(rTo) && /14px 100%/.test(rTo) && /0 14px/.test(rTo) && /100% -14px/.test(rTo),
    'qgo-march-rev 四层位移必须 = 上 −x / 下 +x / 左 +y / 右 −y（= 顺时针取反，逆时针绕行）');
  assert.ok(/classList\.toggle\('qgo-btn-unequip',\s*equipped\)/.test(QGO_JS),
    'JS 必须在已装配时给装配钮切上 qgo-btn-unequip（逆时针档的开关）');

  assert.ok(!/repeating-linear-gradient\(\s*45deg/.test(QGO_CSS), '禁回 45° 斜纹整体平移（直线平移≠顺时针绕行）');
  assert.ok(!/@keyframes\s+qgo-ants/.test(QGO_CSS), '旧 qgo-ants 必须已删除（唯一实现 = qgo-march）');
  const amt = /\.qgo-amt\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(amt && /border:\s*0/.test(amt[1]), '金额按钮同款：无 border，虚线走 ::before 四边带');
  // 色系（2026-12-28 定案翻转）：装配系 = 玫紫 #ff9ede / 购买系（含金额按钮）= 金 #ffd27a
  const eqBlock = (/\.qgo-act-equip\s*\{([^}]*)\}/.exec(QGO_CSS) || [0, ''])[1];
  const buyBlock = (/\.qgo-act-buy\s*\{([^}]*)\}/.exec(QGO_CSS) || [0, ''])[1];
  assert.ok(/--qgo-ants:\s*#ff9ede/.test(eqBlock) && /--qgo-ink:\s*#ffcdf2/.test(eqBlock), '装配必须是玫紫系（#ff9ede / #ffcdf2）');
  assert.ok(/--qgo-ants:\s*#ffd27a/.test(buyBlock) && /--qgo-ink:\s*#ffe2a6/.test(buyBlock), '购买必须是金色系（#ffd27a / #ffe2a6）');
  // 金额按钮属「购买」系：墨金底 + 暖金字 + 金虚线（与 .qgo-act-buy 同一套色，禁回玫紫）
  assert.ok(/--qgo-ants:\s*#ffd27a/.test(amt[1]), '金额按钮虚线必须是购买系金色 #ffd27a');
  assert.ok(/color:\s*#ffe2a6/.test(amt[1]) && !/color:\s*#ffcdf2/.test(amt[1]), '金额按钮字色必须是购买系暖金 #ffe2a6（禁玫粉字）');
  assert.ok(/\.qgo-amt:disabled::before\s*\{[^}]*animation:\s*none/.test(QGO_CSS), '金额按钮 disabled 停巡边');
  // 走马灯无条件滚：Windows 关「动画效果」时 Chromium 报 prefers-reduced-motion: reduce →
  // 旧 CSS 的 @media 把虚线停了 = 用户报「边框不滚动」的根因（实测 reduce=true 时 animationName=none）。
  const cssNoComment = QGO_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/prefers-reduced-motion/.test(cssNoComment), '禁再用 prefers-reduced-motion 停走马灯（否则 reduce 环境边框不滚）');

  // 已装配：像复选框被选中 —— 卡片加粗边框 + 右下角超大钩
  const eq = /\.qgo-card\.qgo-equipped\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(eq && /box-shadow:/.test(eq[1]), '已装配卡片必须加粗边框（外环 box-shadow）');
  const chk = /\.qgo-check\s*\{([^}]*)\}/.exec(QGO_CSS);
  const cfs = Number((/font-size:\s*(\d+)px/.exec(chk[1]) || [0, 0])[1]);
  assert.ok(cfs >= 40, '已装配的大钩必须非常大（≥ 40px，实际 ' + cfs + '）');
});

test('qgo ⑦：展开期间底层禁收悬停（AI 视口豆腐块 / 三栏 AI 面板 iframe）', () => {
  const shield = /html\.qgo-open\s+\.aiv-container[\s\S]*?\}/.exec(QGO_CSS);
  assert.ok(shield && /pointer-events:\s*none/.test(shield[0]), '展开期间 AI 视口豆腐块（下拉 z-index 更高）不得抢 hover');
  assert.ok(/html\.qgo-open\s+#qqq-ai-zone\s+iframe/.test(QGO_CSS), '展开期间中栏 AI 面板 iframe（任务豆腐块在其顶栏）不得抢 hover');
  assert.ok(/html\.qgo-open\s+#qqq-wing-left\s+iframe/.test(QGO_CSS) && /html\.qgo-open\s+#qqq-wing-right\s+iframe/.test(QGO_CSS),
    '左右翼 AI 面板 iframe 同样禁收 hover（三栏一致）');
});

test('qgo ⑨：拖窗区不再把中心吃掉（no-drag + mouseleave 坐标复核）', async () => {
  // 静态：中心顶边压在 .qqq-menu-area 的 -webkit-app-region:drag 拖窗区上（30..62）——
  // Electron 拖窗区吞鼠标事件并派 mouseleave → 旧代码把 -1 当坐标 → 秒收中心（用户报「被 q2 弄没」）。
  const centerCss = /#qgo-center\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(centerCss && /-webkit-app-region:\s*no-drag/.test(centerCss[1]), '中心必须自标 no-drag（否则它压着的顶栏拖窗区仍吞事件）');
  assert.ok(/html\.qgo-open\s+\.qqq-menu-area\s*\{[^}]*app-region:\s*no-drag/.test(QGO_CSS), '展开期间顶栏拖窗区必须让位（与 html.aiv-dd-open 同配方）');
  const ov = /#qgo-modal-overlay\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(ov && /-webkit-app-region:\s*no-drag/.test(ov[1]), '赞助大卡片遮罩必须 no-drag（它盖住整条顶栏）');

  const { w, d, btn } = boot();
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const center = d.getElementById('qgo-center');
  assert.ok(center.classList.contains('qgo-open'), '悬停应展开中心');
  // 拖窗区吞事件时浏览器仍派 mouseleave，但坐标还在金虚线形状内 → 不得收
  d.dispatchEvent(new w.MouseEvent('mouseleave', { clientX: 600, clientY: 100 }));
  await tick(1100);
  assert.ok(center.classList.contains('qgo-open'), 'mouseleave 坐标仍在框内（拖窗区误派）→ 中心不收');
  // 坐标真的出框（窗口边缘滑出 / 离窗）→ 照旧收起
  d.dispatchEvent(new w.MouseEvent('mouseleave', { clientX: 10, clientY: 10 }));
  await tick(1100);
  assert.ok(!center.classList.contains('qgo-open'), 'mouseleave 坐标在框外 → 收起');
});

test('qgo ⑧：中心右缘贴锚点右缘不留缝（禁再钳到窗口宽 − 8）', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body>' +
    '<button id="qqq-theme-toggle"></button><button id="qqq-wc-close"></button></body></html>', {
    runScripts: 'outside-only', url: 'http://localhost/qqqide/index.html',
  });
  const w = dom.window, d = w.document;
  Object.defineProperty(w, 'innerWidth', { value: 1000, configurable: true });
  w.qqqideTheme = { getSkin: () => '', setSkin: () => { }, onSkinChange: () => { }, onChange: () => { } };
  w.qqqIcons = { html: () => '' };
  w._i = (k, fb) => fb;
  w.fetch = () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
  const rects = {
    'qqq-theme-toggle': { left: 700, right: 732, top: 0, bottom: 30, width: 32, height: 30 },
    'qqq-wc-close': { left: 954, right: 1000, top: 0, bottom: 30, width: 46, height: 30 },
    'qgo-center': { left: 594, right: 1000, top: 30, bottom: 156, width: 406, height: 126 },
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
  assert.strictEqual(d.getElementById('qgo-center').style.left, '594px',
    '右缘必须钉死锚点右缘（1000−406＝594）；旧钳制会给 586＝右边露 14px 缝压住任务豆腐块');
});

test('qgo ⑩：与 AI 视口下拉共存 —— 中心提层 + 点击白名单 + 买大卡先收下拉', async () => {
  // 静态：展开期中心层级必须压过 .aiv-dropdown（99999）与下拉金虚线（100002）
  const openRule = /html\.qgo-open\s+#qgo-center\s*\{([^}]*)\}/.exec(QGO_CSS);
  assert.ok(openRule, '展开态规则 html.qgo-open #qgo-center 必须存在');
  const z = Number((/z-index:\s*(\d+)/.exec(openRule[1]) || [0, 0])[1]);
  assert.ok(z > 100002, '展开期中心 z-index 必须高于下拉 99999 / 下拉描边 100002（实际 ' + z + '）');
  const contourZ = Number((/id = 'qgo-contour'[\s\S]{0,200}?z-index\s*:\s*(\d+)/.exec(QGO_JS) || [0, 0])[1]);
  assert.ok(contourZ > z, '金虚线描边层 z-index 必须高于中心自身（' + contourZ + ' > ' + z + '）');
  // 静态：ai-viewport 的「点外部关列表」白名单 + 买大卡先收下拉
  assert.ok(/target\.closest\('#qgo-center'\)[\s\S]{0,120}qgo-open/.test(AI_VIEWPORT_JS),
    'ai-viewport _isOutsideDropdown 必须放行展开期内的 #qgo-center（否则点装配先收掉列表）');
  assert.ok(/openPurchase[\s\S]{0,400}closeDropdown/.test(QGO_JS), '点购买开赞助大卡前必须先收掉 AI 视口下拉（否则遮罩点不到）');

  // 行为：抽出真实的 _isOutsideDropdown 验证白名单语义
  const fnSrc = /function _isOutsideDropdown\(target\)\s*\{[\s\S]*?\n    \}/.exec(AI_VIEWPORT_JS);
  assert.ok(fnSrc, '必须能抽出 _isOutsideDropdown 函数体');
  const mk = (open) => new Function('activeDropdown', 'document', fnSrc[0] + '; return _isOutsideDropdown;')(
    { contains: () => false },
    { documentElement: { classList: { contains: (c) => open && c === 'qgo-open' } } });
  const inCenter = { closest: (sel) => (sel === '#qgo-center' ? {} : null) };
  const elsewhere = { closest: () => null };
  assert.strictEqual(mk(true)(inCenter), false, '展开期点中心（装配/购买）不算点外部 → 下拉不关');
  assert.strictEqual(mk(false)(inCenter), true, '中心没收时点同一位置照旧算点外部');
  assert.strictEqual(mk(true)(elsewhere), true, '展开期点中心之外照旧关列表');

  // 行为：点装配不碰下拉；点购买先收下拉
  const dom = new JSDOM('<!doctype html><html><head></head><body><button id="qqq-theme-toggle"></button></body></html>', {
    runScripts: 'outside-only', url: 'http://localhost/qqqide/index.html',
  });
  const w = dom.window, d = w.document;
  const st = { skin: '', closed: 0 };
  w.qqqideTheme = { getSkin: () => st.skin, setSkin: (id) => { st.skin = id; }, onSkinChange: () => { } };
  w.qqqideViewport = { closeDropdown: () => { st.closed++; } };
  w.qqqIcons = { html: () => '' };
  w._i = (k, fb) => fb;
  w.fetch = () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
  w.eval(QGO_JS);
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  const btn = d.getElementById('qqq-theme-toggle');
  btn.getBoundingClientRect = () => ({ left: 900, right: 932, top: 0, bottom: 30, width: 32, height: 30 });
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const card = d.querySelector('.qgo-card');
  card.querySelector('.qgo-act-equip').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(st.skin, 'muya', '点装配即时换肤（同一刻下拉仍在场）');
  assert.strictEqual(st.closed, 0, '装配不得关掉 AI 视口下拉');
  card.querySelector('.qgo-act-buy').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(st.closed, 1, '点购买开大卡前先收掉下拉');
});

test('qgo ⑪：首次展开不说「你刚来过」· 来过之后才说 · 两枚主按钮上下留白', async () => {
  assert.ok(/skipLineOnFirstOpen:\s*2/.test(QGO_JS), 'GOS 必须登记 skipLineOnFirstOpen（首次展开跳过「你刚来过」）');
  assert.ok(/qqq\.qgo\.seen\./.test(QGO_JS), '首次判定必须有持久标记（localStorage qqq.qgo.seen.<id>）');
  const actsRule = /\.qgo-acts\s*\{([^}]*)\}/.exec(QGO_CSS);
  const gap = Number((/gap:\s*(\d+)px/.exec(actsRule[1]) || [0, 0])[1]);
  assert.ok(gap >= 10 && gap <= 16, '两枚主按钮上下要隔开一点（gap 7 → 11，实际 ' + gap + '）');

  const { w, d, btn } = boot();
  w.Math.random = () => 0.99;   // 三句都可选时 → 必落第 3 句「你刚来过」
  if (d.readyState === 'loading') await new Promise((r) => d.addEventListener('DOMContentLoaded', r));
  await tick(20);
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  const card = d.querySelector('.qgo-card');
  const first = card.querySelector('.qgo-line').textContent;
  assert.ok(first.indexOf('你刚来过') < 0, '第一次展开不得说「你刚来过」（那时根本没人来过）：' + first);
  assert.strictEqual(w.localStorage.getItem('qqq.qgo.seen.muya'), '1', '展开后必须记下来过');

  // 出框 → 收起 → 再展开：这次「你刚来过」才成立
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 10 }));
  await tick(1100);
  assert.ok(!d.getElementById('qgo-center').classList.contains('qgo-open'), '出框满 1s 应收起');
  btn.dispatchEvent(new w.MouseEvent('mouseenter'));
  assert.ok(card.querySelector('.qgo-line').textContent.indexOf('你刚来过') >= 0, '来过之后再展开才说「你刚来过」');
});
