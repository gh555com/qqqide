// ci/tests/quest-switch-hint.test.js — quest 提示两形态回归守卫（2026-12-10 用户定案）
//
// 契约：召回概念只管两种「没有上一个任务」的场景（刚启动 / 从 ~New quest~ 空草稿切出），
//   其余一切真实任务之间的切换都走 switch 形态（上=当前任务名 · 中=向下箭头 · 下=目标任务名）。
// 本测试锁四件不变式：
//   ① 形态判据是纯函数（只认 id 形态）：无 toId→none / 无 from→recall / from 是草稿→recall /
//      from==to→recall / 其余→switch —— 判据里一旦混进楼层数或卡池状态，这张真值表就挡在门口
//   ② 编号兜底：索引 numericId 不合法时从 id 形态推（启动期共享索引未注水也要显 q{n}）
//   ③ 空内容行折叠 / 同名两行折叠来源行 —— 永不出「空箭头 + 空行」这种比不提示更坏的画面
//   ④ 归属令牌：后 arm 者接管，带票收口只收自己那一份（早退路径不再误杀启动恢复/后发切换的提示）
//
// 唯一实现 = server-app/ai-panel/panel-quest-ui.js 的 _swHint* 段；本测试按标记切片求值，
//   标记消失即失败（提示机器搬家了，守卫必须跟着搬，禁静默失效）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC_PATH = path.join(__dirname, '..', '..', 'server-app', 'ai-panel', 'panel-quest-ui.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

const START = 'var _swHintTimer = null;';
const END = 'async function switchQuest(id) {';
const i0 = SRC.indexOf(START);
const i1 = SRC.indexOf(END);
if (i0 < 0 || i1 < 0 || i1 <= i0) {
    throw new Error('quest-switch-hint: 提示机器切片标记消失（panel-quest-ui.js 已搬家）');
}
const HINT_CODE = SRC.slice(i0, i1);

// ── 极简 DOM：本机器只用到 getElementById + 直接子节点 querySelector + classList/style/textContent ──
function makeEl(cls) {
    const el = {
        _cls: new Set((cls || '').split(' ').filter(Boolean)),
        style: {},
        textContent: '',
        _kids: {},
        classList: {
            add(c) { el._cls.add(c); },
            remove(c) { el._cls.delete(c); },
            contains(c) { return el._cls.has(c); },
            toggle(c, force) {
                const on = (force === undefined) ? !el._cls.has(c) : !!force;
                if (on) el._cls.add(c); else el._cls.delete(c);
                return on;
            }
        },
        querySelector(sel) { return el._kids[sel] || null; }
    };
    return el;
}
function makeRow(cls) {
    const row = makeEl(cls);
    row._kids['.sw-hint-q'] = makeEl('sw-hint-q');
    row._kids['.sw-hint-t'] = makeEl('sw-hint-t');
    return row;
}
function makeHintEl() {
    const hint = makeEl('mode-recall');
    hint._kids['.sw-hint-from'] = makeRow('sw-hint-row sw-hint-from');
    hint._kids['.sw-hint-mid'] = makeEl('sw-hint-mid');
    hint._kids['.sw-hint-to'] = makeRow('sw-hint-row sw-hint-to');
    hint._kids['.sw-hint-s'] = makeEl('sw-hint-s');
    hint._kids['.sw-hint-s']._kids['.sw-hint-stext'] = makeEl('sw-hint-stext');
    return hint;
}

// ── 沙箱：把提示机器段装进一个假世界（无 questStore → 异步补名分支天然不触发）──
function boot(opts) {
    const o = opts || {};
    const hint = makeHintEl();
    const timers = [];
    const sandbox = {
        console,
        parent: o.parent === undefined ? {} : o.parent,
        document: { getElementById: (id) => (id === 'qqq-switch-hint' ? hint : null) },
        _qq: (k, f) => f,
        _isDraft: (id) => typeof id === 'string' && id.indexOf('_draft_') === 0,
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimeout: (id) => { if (id) timers[id - 1] = null; }
    };
    vm.createContext(sandbox);
    vm.runInContext(HINT_CODE, sandbox);
    return {
        hint,
        sandbox,
        timers,
        fireTimer() { const t = timers[timers.length - 1]; if (t) t.fn(); },
        fromQ: () => hint._kids['.sw-hint-from']._kids['.sw-hint-q'],
        fromT: () => hint._kids['.sw-hint-from']._kids['.sw-hint-t'],
        toQ: () => hint._kids['.sw-hint-to']._kids['.sw-hint-q'],
        toT: () => hint._kids['.sw-hint-to']._kids['.sw-hint-t'],
        stext: () => hint._kids['.sw-hint-s']._kids['.sw-hint-stext']
    };
}

test('quest-switch-hint ①：形态判据真值表（纯函数，只认 id 形态）', () => {
    const b = boot();
    const m = b.sandbox._swHintMode;
    assert.strictEqual(m(undefined, 'q5'), 'recall', '无来源（启动恢复）→ recall');
    assert.strictEqual(m(null, 'q5'), 'recall', 'null 来源 → recall');
    assert.strictEqual(m('_draft_p1', 'q5'), 'recall', '从 ~New quest~ 空草稿切出 → recall');
    assert.strictEqual(m('q5', 'q5'), 'recall', '同号自切（防御）→ recall，不出两行同名');
    assert.strictEqual(m('q4', 'q5'), 'switch', '真实任务之间 → switch');
    assert.strictEqual(m('q4', undefined), 'none', '无目标 → 不提示');
    assert.strictEqual(m(null, null), 'none', '双空 → 不提示');
});

test('quest-switch-hint ②：编号兜底（索引未注水也从 id 形态推）', () => {
    const b = boot();
    const num = b.sandbox._swHintNum;
    assert.strictEqual(num('q123', null), 123, '无索引 → 从 id 推');
    assert.strictEqual(num('q7', { numericId: 99 }), 99, '索引合法 → 采信索引');
    assert.strictEqual(num('q7', { numericId: 0 }), 7, '索引 numericId 不合法 → 回落 id');
    assert.strictEqual(num('q7', { numericId: '12' }), 7, '索引给字符串 → 不算合法（宁回落不误信）');
    assert.strictEqual(num('_draft_p1', null), 0, '草稿无编号');
    assert.strictEqual(num(undefined, null), 0, '无 id 无编号');
});

test('quest-switch-hint ③：switch 形态渲染（上=旧任务 · 中=箭头 · 下=新任务，不显召回中）', () => {
    const idx = [
        { id: 'q4', numericId: 4, title: '当前任务的名字要尽量长一点点' },
        { id: 'q5', numericId: 5, title: '要切换到的那个任务名字' }
    ];
    const b = boot({ parent: { __qqq_questIndex: idx } });
    const tok = b.sandbox._swHintArm('q5', 'q4');
    assert.ok(tok > 0);
    assert.strictEqual(b.hint._cls.has('mode-switch'), true);
    assert.strictEqual(b.hint._cls.has('mode-recall'), false);
    assert.strictEqual(b.fromQ().textContent, 'q4');
    assert.strictEqual(b.fromT().textContent, '当前任务的名字要尽量长一点点');
    assert.strictEqual(b.toQ().textContent, 'q5');
    assert.strictEqual(b.toT().textContent, '要切换到的那个任务名字');
    assert.strictEqual(b.hint._kids['.sw-hint-from']._cls.has('is-empty'), false);
    // 状态行（● 召回中）在 switch 形态下必须整行折叠——名字换了概念也换
    assert.strictEqual(b.hint._kids['.sw-hint-s']._cls.has('is-empty'), true);
    assert.strictEqual(b.stext().textContent, '');
    // 180ms 延迟露面：arm 那一刻不许直接 on
    assert.strictEqual(b.hint._cls.has('on'), false, '快切零闪烁：arm 时不得立刻露面');
    b.fireTimer();
    assert.strictEqual(b.hint._cls.has('on'), true, '延迟到点才露面');
});

test('quest-switch-hint ④：recall 形态渲染（只显目标任务名 + ● 召回中）', () => {
    const idx = [{ id: 'q5', numericId: 5, title: '刚启动恢复的那个任务' }];
    const b = boot({ parent: { __qqq_questIndex: idx } });
    b.sandbox._swHintArm('q5', null);
    assert.strictEqual(b.hint._cls.has('mode-recall'), true);
    assert.strictEqual(b.hint._cls.has('mode-switch'), false);
    assert.strictEqual(b.toQ().textContent, 'q5');
    assert.strictEqual(b.toT().textContent, '刚启动恢复的那个任务');
    assert.strictEqual(b.hint._kids['.sw-hint-from']._cls.has('is-empty'), true, '来源行必须折叠（根本没有上一个任务）');
    assert.strictEqual(b.hint._kids['.sw-hint-s']._cls.has('is-empty'), false);
    assert.strictEqual(b.stext().textContent, '召回中');
});

test('quest-switch-hint ⑤：索引冷启动（编号照显、标题段藏起，不留空行）', () => {
    const b = boot({ parent: {} });
    b.sandbox._swHintArm('q5', 'q4');
    assert.strictEqual(b.fromQ().textContent, 'q4');
    assert.strictEqual(b.toQ().textContent, 'q5');
    assert.strictEqual(b.fromT().textContent, '');
    assert.strictEqual(b.fromT().style.display, 'none', '无标题 → 标题段藏');
    assert.strictEqual(b.hint._kids['.sw-hint-from']._cls.has('is-empty'), false, '有编号就不算空行');
    assert.strictEqual(b.hint._kids['.sw-hint-to']._cls.has('is-empty'), false);
});

test('quest-switch-hint ⑥：同名两行折叠来源行（重名任务并排 = 纯噪音）', () => {
    const idx = [
        { id: 'q4', numericId: 4, title: '同名任务' },
        { id: 'q5', numericId: 5, title: '同名任务' }
    ];
    const b = boot({ parent: { __qqq_questIndex: idx } });
    b.sandbox._swHintArm('q5', 'q4');
    assert.strictEqual(b.hint._kids['.sw-hint-from']._cls.has('is-empty'), true);
    assert.strictEqual(b.hint._kids['.sw-hint-to']._cls.has('is-empty'), false);
});

test('quest-switch-hint ⑦：归属令牌（带票收口只收自己那份，无目标则不提示）', () => {
    const idx = [{ id: 'q5', numericId: 5, title: 'A' }, { id: 'q6', numericId: 6, title: 'B' }];
    const b = boot({ parent: { __qqq_questIndex: idx } });
    const tok1 = b.sandbox._swHintArm('q5', null);
    const tok2 = b.sandbox._swHintArm('q6', null);
    b.sandbox._swHintHide(tok1);   // 旧操作收尾：不许动新提示
    assert.notStrictEqual(b.sandbox._swHintState, null, '后发提示必须活着');
    assert.strictEqual(b.sandbox._swHintState.toId, 'q6');
    b.fireTimer();
    assert.strictEqual(b.hint._cls.has('on'), true);
    b.sandbox._swHintHide(tok2);
    assert.strictEqual(b.sandbox._swHintState, null);
    assert.strictEqual(b.hint._cls.has('on'), false);
    // 无目标 → 不提示（state 清空，永不留上一次的残影）
    b.sandbox._swHintArm('q5', null);
    b.sandbox._swHintArm(null, null);
    assert.strictEqual(b.sandbox._swHintState, null);
    assert.strictEqual(b.hint._cls.has('on'), false);
});
