// ci/tests/panel-search-scope.test.js — 小搜索（面板内 Ctrl+F）的搜索范围 + 切换重算回归守卫。
// 修复前两条实锤：
//   ① 搜索根 = getActive()?.contentWrap，草稿态（无活跃卡）回退 $messages → 把池里其它任务的
//      隐藏卡（display:none）一起搜进去：命中看不见、计数虚高（「只能搜到前几个任务」）。
//   ② 切任务 / 卡重建后没有任何重算钩子：_marks 还是上一个任务 DOM 的 Range → 计数照旧、高亮不显。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const R = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');
const SEARCH = read('server-app/ai-panel/panel-search.js');
const CARD = read('server-app/ai-panel/card-pool.js');
const QUI = read('server-app/ai-panel/panel-quest-ui.js');
const QBIND = read('server-app/ai-panel/panel-quest-bind.js');

function boot() {
    const dom = new JSDOM(`<!doctype html><html><body>
      <div id="messages">
        <div id="search-bar">
          <span class="search-input-wrap">
            <textarea id="search-input"></textarea>
            <button id="search-clear" class="search-clear"></button>
          </span>
          <button id="search-case" class="search-tog"></button>
          <span class="search-nav" id="search-nav"></span>
          <button id="search-prev"></button>
          <button id="search-next"></button>
          <button id="search-close"></button>
        </div>
        <div class="card" data-quest="q297"><div class="card-content"><p>126 楼：名字能统一改，指纹遮不住。</p></div></div>
        <div class="card" data-quest="q1" style="display:none"><div class="card-content"><p>另一个任务：指纹也只在这里出现一次</p><p>指纹 再说一遍</p></div></div>
        <div class="msg msg-user">草稿：这里没有那个词</div>
      </div>
    </body></html>`, { url: 'https://qqq.test/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.CSS = { highlights: new Map() };
    w.Highlight = function () { this.ranges = []; };
    w.Highlight.prototype.add = function (r) { this.ranges.push(r); };
    w.Range.prototype.getClientRects = function () { return []; };
    w.Element.prototype.scrollIntoView = function () { };
    const $messages = w.document.getElementById('messages');
    const card297 = w.document.querySelector('.card[data-quest="q297"]');
    const card1 = w.document.querySelector('.card[data-quest="q1"]');
    const cards = {
        q297: { id: 'q297', dom: card297, _contentWrap: card297.querySelector('.card-content') },
        q1: { id: 'q1', dom: card1, _contentWrap: card1.querySelector('.card-content') },
    };
    w.cardPool = {
        _active: 'q297',
        getActive: function () { return this._active ? cards[this._active] : null; },
        showMarks: function () { },
        hideMarks: function () { },
    };
    w.$messages = $messages;
    w.questActiveId = 'q297';
    w._qq = function (k, fb) { return fb; };
    w.$input = { focus: function () { } };
    w.eval(SEARCH);
    return { w, cards };
}

function type(w, text) {
    const input = w.document.getElementById('search-input');
    w.document.getElementById('search-bar').classList.add('show');
    input.value = text;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nav = (w) => w.document.getElementById('search-nav').textContent;

test('小搜索：只搜当前可见卡（隐藏卡不参与计数）', async () => {
    const { w } = boot();
    type(w, '指纹');
    await wait(260);
    assert.strictEqual(nav(w), '1/1', '可见卡 q297 只有 1 处；隐藏卡 q1 的 2 处不得被搜进去');
});

test('小搜索：切任务后 _panelSearchRefresh 在新卡上重算', async () => {
    const { w, cards } = boot();
    type(w, '指纹');
    await wait(260);
    assert.strictEqual(nav(w), '1/1');
    // 模拟 switchTo：旧卡隐藏、新卡显示、活跃卡指针换人
    cards.q297.dom.style.display = 'none';
    cards.q1.dom.style.display = 'block';
    w.cardPool._active = 'q1';
    w.questActiveId = 'q1';
    w._panelSearchRefresh();
    assert.strictEqual(nav(w), '1/2', '新卡 q1 有 2 处指纹');
});

test('小搜索：草稿态（无活跃卡）只搜草稿自身，不搜池里隐藏卡', async () => {
    const { w, cards } = boot();
    cards.q297.dom.style.display = 'none';
    cards.q1.dom.style.display = 'none';
    w.cardPool._active = null;
    w.questActiveId = '_draft_p1';
    type(w, '指纹');
    await wait(260);
    assert.strictEqual(nav(w), '无匹配');
    // 切回任务 → refresh 重新命中
    cards.q297.dom.style.display = 'block';
    w.cardPool._active = 'q297';
    w.questActiveId = 'q297';
    w._panelSearchRefresh();
    assert.strictEqual(nav(w), '1/1');
});

test('小搜索：搜索栏收起时 _panelSearchRefresh 零动作', async () => {
    const { w, cards } = boot();
    type(w, '指纹');
    await wait(260);
    const before = nav(w);
    w.document.getElementById('search-bar').classList.remove('show');
    cards.q297.dom.style.display = 'none';
    cards.q1.dom.style.display = 'block';
    w.cardPool._active = 'q1';
    w._panelSearchRefresh();
    assert.strictEqual(nav(w), before);
});

test('小搜索：重算钩子存在（switchTo / _loadCardData / _unloadQuest / _reapplyFloorCap）', () => {
    assert.match(CARD, /\/\/ ★ 可见内容换了（切任务）→ 小搜索在新卡上重算[\s\S]{0,120}window\._panelSearchRefresh\(\)/,
        'card-pool.switchTo 末尾缺 _panelSearchRefresh 钩子');
    assert.match(CARD, /this\._activeId === card\.id && card\.dom && card\.dom\.style\.display !== 'none'[\s\S]{0,120}window\._panelSearchRefresh\(\)/,
        'card-pool._loadCardData 末尾缺活跃卡重算钩子');
    assert.match(QUI, /\/\/ ★ 可见内容换成草稿[\s\S]{0,120}window\._panelSearchRefresh\(\)/,
        '_unloadQuest 末尾缺 _panelSearchRefresh 钩子');
    assert.match(QBIND, /_reapplyFloorCap[\s\S]*?window\._panelSearchRefresh\(\)/,
        '_reapplyFloorCap 末尾缺 _panelSearchRefresh 钩子');
    assert.match(SEARCH, /function _searchRoot\(\)[\s\S]*?style\.display !== 'none'[\s\S]*?return \$messages;/,
        'panel-search 缺 _searchRoot（可见卡优先 / 草稿回退）');
    assert.match(SEARCH, /var _draftRoot = root === \$messages;/,
        'panel-search 缺草稿根标记（隐藏卡过滤）');
});
