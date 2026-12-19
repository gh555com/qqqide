// ci/tests/help-menu.test.js — help 下拉菜单（core/help-menu.js）回归守卫。
// 数据源 = 服务器静态 JSON（/static/qqqide/help-menu.json）→ localStorage 快照 → 内置默认树。
// 重点：服务器不可达/无缓存时必须回落内置默认树（历史事故：无数据时 _tree.items 为 undefined → 整菜单空白）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'server-app', 'core', 'help-menu.js'), 'utf8');
const LS_KEY = 'qqq.helpMenu.srv.v1';
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const DEFAULT_ROWS = ['live', 'contact', 'video', 'community'];

function okJson(obj) {
    var text = (typeof obj === 'string') ? obj : JSON.stringify(obj);
    return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(text); } });
}

// opts.fetch: undefined = 网络不可达（reject）；function = 自定义；null = 根本没有 fetch
function makeHarness(opts) {
    opts = opts || {};
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
        url: 'https://qqq.test/',
        runScripts: 'outside-only',
        pretendToBeVisual: true,
    });
    const win = dom.window;
    win.qqqideBridge = opts.bridge || null;
    if (opts.cached) {
        win.localStorage.setItem(LS_KEY, (typeof opts.cached === 'string') ? opts.cached : JSON.stringify(opts.cached));
    }
    let fetchCalls = 0;
    if (opts.fetch !== null) {
        win.fetch = function (url) {
            fetchCalls++;
            return opts.fetch ? opts.fetch(url) : Promise.reject(new Error('offline'));
        };
    }
    win.eval(SRC);
    const bar = win.document.createElement('div');
    bar.className = 'qqq-goods-bar';
    win.document.body.appendChild(bar);
    win.qqqHelpMenu.mount(bar);
    return { dom, win, bar, fetchCalls: () => fetchCalls };
}

// jsdom 无 innerText → 取名称列文本（copy 行是 .qqq-help-contact-label，其余 .qqq-help-label）
function rowsOf(win, sel) {
    return Array.from(win.document.querySelectorAll(sel)).map((el) => {
        const lab = el.querySelector('.qqq-help-label, .qqq-help-contact-label');
        return (lab ? lab.textContent : el.textContent).trim();
    });
}

test('help-menu: 服务器不可达且无缓存 → 仍渲染内置默认树（4 行）', async () => {
    const { win, fetchCalls } = makeHarness({});
    const btn = win.document.querySelector('.qqq-help-btn');
    assert.ok(btn, 'help 按钮必须挂上');
    await tick(30);
    btn.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(30);
    const root = win.document.querySelector('.qqq-help-menu');
    assert.ok(root, '服务器不可达时菜单必须照常出现（禁止空白）');
    assert.deepStrictEqual(rowsOf(win, '.qqq-help-row'), DEFAULT_ROWS);
    assert.strictEqual(win.qqqHelpMenu.diag().items, 4, '生效条目恒为默认 4 项');
    assert.ok(fetchCalls() >= 1, '挂载时必须尝试拉服务器');
});

test('help-menu: 无 fetch 能力 → 默认树照常渲染', async () => {
    const { win } = makeHarness({ fetch: null });
    const btn = win.document.querySelector('.qqq-help-btn');
    await tick(20);
    btn.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(20);
    assert.ok(win.document.querySelector('.qqq-help-menu'));
    assert.strictEqual(win.document.querySelectorAll('.qqq-help-row').length, 4);
});

test('help-menu: 服务器 items 为空 → 不接管（回默认树，防空菜单）', async () => {
    const { win } = makeHarness({ fetch: () => okJson({ v: 1, items: [] }) });
    const btn = win.document.querySelector('.qqq-help-btn');
    await tick(30);
    btn.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(30);
    assert.deepStrictEqual(rowsOf(win, '.qqq-help-row'), DEFAULT_ROWS);
    assert.strictEqual(win.qqqHelpMenu.diag().items, 4);
});

test('help-menu: 服务器自定义树 → 根行/子菜单按数据渲染，hover 逐级展开', async () => {
    const data = {
        v: 1, items: [
            { label: 'contact', children: [{ label: 'QQ', action: 'copy', value: '1' }, { label: '邮箱', action: 'copy', value: 'a@b' }] },
            { label: 'deep', children: [{ label: 'lv2', children: [{ label: 'leaf', action: 'url', value: 'https://x' }] }] },
        ],
    };
    const { win } = makeHarness({ fetch: () => okJson(data) });
    const btn = win.document.querySelector('.qqq-help-btn');
    await tick(30);
    btn.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(30);
    assert.deepStrictEqual(rowsOf(win, '.qqq-help-row'), ['contact', 'deep']);
    assert.strictEqual(win.qqqHelpMenu.diag().treeItems, 2, '服务器树必须已接管');
    const first = win.document.querySelectorAll('.qqq-help-row')[0];
    first.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(20);
    assert.deepStrictEqual(rowsOf(win, '.qqq-help-sub-row'), ['QQ', '邮箱']);
    // 二级：hover deep → lv2 → leaf（三级依旧可展开）
    const deep = win.document.querySelectorAll('.qqq-help-row')[1];
    deep.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(20);
    const lv2 = Array.from(win.document.querySelectorAll('.qqq-help-sub-row')).find((el) => el.textContent.indexOf('lv2') >= 0);
    assert.ok(lv2, '二级行必须出现');
    lv2.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(20);
    const leaf = Array.from(win.document.querySelectorAll('.qqq-help-sub-row')).find((el) => el.textContent.indexOf('leaf') >= 0);
    assert.ok(leaf, '三级行必须出现');
    win.qqqHelpMenu.close();
    assert.strictEqual(win.document.querySelectorAll('.qqq-help-menu,.qqq-help-sub').length, 0, '关闭后零残留');
});

test('help-menu: 服务器返回损坏 JSON → 回默认树且只提示一次（禁静默）', async () => {
    const toasts = [];
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only', pretendToBeVisual: true });
    const win = dom.window;
    win.qqqideQoast = { show: (m) => toasts.push(m) };
    win.fetch = () => okJson('{ broken');
    win.eval(SRC);
    const bar = win.document.createElement('div');
    win.document.body.appendChild(bar);
    win.qqqHelpMenu.mount(bar);
    const btn = win.document.querySelector('.qqq-help-btn');
    await tick(30);
    btn.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(30);
    assert.deepStrictEqual(rowsOf(win, '.qqq-help-row'), DEFAULT_ROWS);
    assert.strictEqual(toasts.length, 1, '损坏必须可见提示（且只一次）');
});

test('help-menu: 上次成功快照立即接管（离线打开仍是上一份服务器菜单），且 TTL 内不重复请求', async () => {
    const cached = { v: 1, items: [{ label: 'srv-a' }, { label: 'srv-b' }] };
    const { win, fetchCalls } = makeHarness({ cached });   // fetch 默认 reject = 离线
    const btn = win.document.querySelector('.qqq-help-btn');
    await tick(30);
    btn.dispatchEvent(new win.MouseEvent('mouseenter'));
    await tick(30);
    assert.deepStrictEqual(rowsOf(win, '.qqq-help-row'), ['srv-a', 'srv-b'], '缓存快照必须优先于内置默认');
    assert.strictEqual(win.qqqHelpMenu.diag().treeItems, 2);
    // 挂载时双线路各试一次（失败后不再重试）
    const callsAfterMount = fetchCalls();
    assert.ok(callsAfterMount >= 1 && callsAfterMount <= 2, '挂载时最多两条线路各请求一次');
    // 反复打开菜单（TTL 内）不得再打服务器
    for (let i = 0; i < 3; i++) {
        win.qqqHelpMenu.close();
        btn.dispatchEvent(new win.MouseEvent('mouseenter'));
        await tick(10);
    }
    assert.strictEqual(fetchCalls(), callsAfterMount, 'TTL 节流：打开菜单不得重复请求服务器');
});

test('help-menu: 服务器拉取成功 → 写入 localStorage 快照', async () => {
    const data = { v: 1, items: [{ label: 'x' }, { label: 'y' }] };
    const { win } = makeHarness({ fetch: () => okJson(data) });
    await tick(30);
    const raw = win.localStorage.getItem(LS_KEY);
    assert.ok(raw, '成功后必须写入本地快照（下次启动首帧可用）');
    assert.strictEqual(JSON.parse(raw).items.length, 2);
});
