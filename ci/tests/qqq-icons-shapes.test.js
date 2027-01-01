// ci/tests/qqq-icons-shapes.test.js — 手绘图标（qqq-icons.js）形状闸（2027-01-01）
//
// 守的是什么：SHAPES 的值是「完整 SVG 子节点」，会被原样拼进 <svg>…</svg> 的 mask。
//   只写路径数据（忘了 <path d="…"/> 外壳）= 浏览器把它当文本节点 → 图标一片空白，且零报错
//   （2027-01-01 事故：px-leaf/px-gift/px-flower/px-gem/px-heart 五枚就这样变成空白，被误判成客户端旧版本）。
//   这里把每个图标生成的 mask 真正解出 XML 解析一遍：能解析 + 至少有一个子元素。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const ICONS = path.join(ROOT, 'server-app', 'core', 'qqq-icons.js');

// 活动区用到的五枚像素图标 + 时钟（状态区豆腐块 / 卡片都靠它们）
const ACTIVITY_ICONS = ['px-leaf', 'px-gift', 'px-flower', 'px-gem', 'px-heart', 'clock'];

function loadIcons() {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { runScripts: 'outside-only' });
  dom.window.eval(fs.readFileSync(ICONS, 'utf8'));
  return dom;
}

test('每个图标的 mask SVG 必须是合法 XML 且至少含一个元素（裸路径数据 = 空白图标）', () => {
  const dom = loadIcons();
  const w = dom.window;
  try {
    assert.ok(w.qqqIcons, 'qqq-icons 必须挂到 window.qqqIcons');
    const st = w.document.getElementById('qqq-icons-style');
    assert.ok(st, '图标样式必须注入');
    const css = st.textContent;
    const re = /\.qqi-([a-z0-9-]+)\{-webkit-mask-image:url\("data:image\/svg\+xml,([^"]+)"\)/g;
    const seen = {};
    let m;
    while ((m = re.exec(css)) !== null) {
      const name = m[1];
      const svg = decodeURIComponent(m[2]);
      seen[name] = svg;
      const doc = new w.DOMParser().parseFromString(svg, 'image/svg+xml');
      assert.equal(doc.querySelector('parsererror'), null, '图标 ' + name + ' 的 SVG 解析失败（形状串写坏了）');
      const root = doc.documentElement;
      assert.ok(root && root.children.length > 0,
        '图标 ' + name + ' 的 SVG 里没有元素（SHAPES 值必须是 <path d="…"/> 这类完整子节点，不能是裸路径数据）');
    }
    for (const n of ACTIVITY_ICONS) {
      assert.ok(seen[n], '活动区图标 ' + n + ' 必须存在且有 mask 样式');
    }
    assert.equal(w.qqqIcons.has('px-leaf'), true, 'has() 必须认活动区图标');
    assert.equal(w.qqqIcons.has('px-heart'), true, 'has() 必须认 px-heart');
  } finally { dom.window.close(); }
});

test('五枚像素图标铺满 1em（px-* 13 网格 / px-heart 9 网格）且走 crispEdges', () => {
  const dom = loadIcons();
  const w = dom.window;
  try {
    const st = w.document.getElementById('qqq-icons-style');
    const css = st.textContent;
    for (const n of ['px-leaf', 'px-gift', 'px-flower', 'px-gem']) {
      const mm = css.match(new RegExp('\\.qqi-' + n + '\\{-webkit-mask-image:url\\("data:image/svg\\+xml,([^"]+)"\\)'));
      assert.ok(mm, n + ' 要有 mask 样式');
      const svg = decodeURIComponent(mm[1]);
      assert.ok(/viewBox="0 0 13 13"/.test(svg), n + ' 必须 13 网格（满幅 1em 盒 → 各卡图标大小一致）');
      assert.ok(/shape-rendering="crispEdges"/.test(svg), n + ' 必须 crispEdges（像素风零灰边）');
    }
    const hh = css.match(/\.qqi-px-heart\{-webkit-mask-image:url\("data:image\/svg\+xml,([^"]+)"\)/);
    assert.ok(hh, 'px-heart 要有 mask 样式');
    assert.ok(/viewBox="0 0 9 9"/.test(decodeURIComponent(hh[1])), 'px-heart 必须 9 网格（行内 1em=9px 才 1:1）');
  } finally { dom.window.close(); }
});
