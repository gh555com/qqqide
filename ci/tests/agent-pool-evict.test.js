// ci/tests/agent-pool-evict.test.js — 共享 agentPool 条目被卡池驱逐 + 占位对象静默黑洞 回归守卫
//
// 事故（2026-12-29 左面板 q242）：面板显示着 q242，回车后粉色气泡正常上屏，但楼层不建、Send 不变 Stop、
//   可以无限重发；挂队列能挂上却永不排水。根因链：
//   ① parent.__qqq_agentPool 是三面板共享的，而 card 池是每个面板自己的 LRU —— card-pool._evict
//      删池条目时不看别的面板是否正在展示/持有该 quest → 对方正在用的 agent 被抽走；
//   ② 受害面板下一次发送经 _enqueueSend：池键缺失 → 塞进一个「占位对象」{_chainBusy,_sendChain}；
//   ③ _executeSend 解析目标 `_tgt = pool[questId]` 没校验是不是 agent 本体（没有 setStopState）
//      → `_tgt.setStopState('sending')` 抛 TypeError → 被 _enqueueSend 的 .catch(console.warn) 吞掉
//      → 气泡在、楼不建、按钮恒 Send；_queueBusy 卡死 → 队列只进不出。
//
// 守卫三件事：
//   A. _evict 删共享池条目之前必须看跨面板持有（展示板 + 持有台账）；别人持有 → 只回收本面板 card。
//   B. _executeSend 的目标解析只认 agent 本体（setStopState === function），拿不到就退回本面板真身。
//   C. _enqueueSend 遇到缺失/占位的池键先用本面板真身补回（并继承旧链），抛错必须留痕 + 上屏。
//   D. _getOrCreateAgent（唯一创建入口）不得把占位壳原样返回：切任务 / 切面板 / 定时 / 晋升都经它取 agent，
//      占位壳留任 → 切到哪都拿不到真身（切换救不活）；换真身必须继承旧链。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const AI = path.join(__dirname, '..', '..', 'server-app', 'ai-panel');
const POOL_SRC = fs.readFileSync(path.join(AI, 'card-pool.js'), 'utf8');
const PIPE_SRC = fs.readFileSync(path.join(AI, 'panel-pipeline.js'), 'utf8');
const QUEST_SRC = fs.readFileSync(path.join(AI, 'panel-quest.js'), 'utf8');

// 取单函数体（字符串/注释/大括号配对都跳过）
function extractFn(src, name) {
    const at = src.indexOf('function ' + name + '(');
    assert.ok(at > 0, '找不到函数 ' + name);
    const open = src.indexOf('{', at);
    let depth = 0, inStr = 0, q = '';
    for (let i = open; i < src.length; i++) {
        const c = src[i];
        if (inStr) { if (c === '\\') { i++; continue; } if (c === q) inStr = 0; continue; }
        if (c === "'" || c === '"' || c === '`') { inStr = 1; q = c; continue; }
        if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
        if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
    }
    throw new Error('大括号不配对: ' + name);
}

function evictBody() {
    const at = POOL_SRC.indexOf('CardPool.prototype._evict = function (questId) {');
    assert.ok(at > 0, '_evict 缺失/形态变更');
    return POOL_SRC.slice(at, POOL_SRC.indexOf('\n  };\n', at));
}

// ═══ A · 跨面板保护 ═══
test('evict: 别的面板正在展示/持有该 quest 时，不得删共享 agentPool 条目', () => {
    const body = evictBody();
    assert.match(body, /_parentGetQuestShownOwner\(questId\)/, '必须查展示板（谁此刻在显示这个 quest）');
    assert.match(body, /_parentGetQuestOwner\(questId\)/, '必须查持有台账（谁在操持这个 quest）');
    assert.match(body, /_heldByOther/, '必须把「别人持有」落成一个判据');
    // abort + 删除池条目必须同站在 !_heldByOther 守卫块里（abort 对方正在用的 agent 一样是事故）
    const guard = body.indexOf('if (_evictAgent && !_heldByOther) {');
    const ab = body.indexOf('_evictAgent.abort()');
    const del = body.indexOf('delete parent.__qqq_agentPool[questId]');
    assert.ok(guard > 0 && ab > guard && del > ab,
        'abort/删池条目必须收在 if (_evictAgent && !_heldByOther) 守卫块内（否则对方发送静默失效）');
});

// ═══ B · 目标解析只认真身 ═══
test('executeSend: 目标 agent 只认 agent 本体（setStopState 可调用），占位对象不得当目标', () => {
    assert.match(PIPE_SRC,
        /_poolTgt\[questId\] && typeof _poolTgt\[questId\]\.setStopState === 'function'/,
        '池条目必须校验是 agent 本体（占位对象没有 setStopState → 抛错被吞 = 静默发不出）');
    // 兜底必须同 quest（跨 quest 的 agent 绝不能顶替目标）
    assert.match(PIPE_SRC, /typeof _activeAgent\.setStopState === 'function' && _activeAgent\._questId === questId\) _tgt = _activeAgent/,
        '回退到本面板真身时必须校验 _questId === questId，且同样只认 agent 本体');
});

// ═══ C · _enqueueSend 自愈 + 抛错不静默 ═══
test('enqueueSend: 池键缺失/占位 → 先用本面板真身补回，并继承旧链', () => {
    const body = extractFn(PIPE_SRC, '_enqueueSend');
    assert.match(body, /typeof _ag\.setStopState !== 'function'/, '必须识别占位对象（不是 agent 本体）');
    assert.match(body, /_activeAgent\._questId === questId/, '自愈只能用本面板同 quest 真身');
    assert.match(body, /_selfAg\._sendChain = _ag\._sendChain/, '换真身必须继承旧链（同 quest 只能一条串行链）');
    assert.match(body, /_ag = _pool\[_k\] = _selfAg/, '补回动作必须真的写回共享池');
    assert.match(body, /\.catch\(function \(err\) \{[\s\S]*?qqqideQoast[\s\S]*?\}\)\.then\(/,
        '管线抛错必须上屏（qoast）+ 留痕 —— 旧实现只 console.warn = 静默黑洞');
});

test('enqueueSend: 占位池键 + 本面板真身 → 真跑 _enqueueSend 后池里必须是真身，且旧链被继承', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
    const win = dom.window;
    win._panelId = 0;
    win._sendLockKey = function (q) { return q || '_draft_p0'; };
    let resolveOld;
    const oldChain = new Promise(function (r) { resolveOld = r; });
    const placeholder = { _chainBusy: false, _sendChain: oldChain };
    win.__qqq_agentPool = { q242: placeholder };
    const realAgent = { _questId: 'q242', setStopState: function () { }, _sendChain: null, _chainBusy: false };
    win._activeAgent = realAgent;
    let executed = 0;
    win._executeSend = function () { executed++; return Promise.resolve('ok'); };
    win.eval(extractFn(PIPE_SRC, '_enqueueSend'));
    const ret = win._enqueueSend('q242', { type: 'normal' });
    assert.strictEqual(win.__qqq_agentPool.q242, realAgent, '池键必须被真身顶掉（占位对象不能留任目标）');
    await Promise.resolve();
    assert.strictEqual(executed, 0, '旧链未结 → 新意图必须排在它后面（继承旧链，防同 quest 双楼）');
    resolveOld();
    assert.strictEqual(await ret, 'ok');
    assert.strictEqual(executed, 1, '旧链一结 → 意图必须真的跑到 _executeSend');
    dom.window.close();
});

test('getOrCreateAgent: 池里是占位链壳 → 换真身并继承旧链（切任务 / 切面板救活路径）', () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
    const win = dom.window;
    let releaseOld;
    const oldChain = new Promise(function (r) { releaseOld = r; });
    const placeholder = { _chainBusy: true, _sendChain: oldChain };
    win.__qqq_agentPool = { q577: placeholder };
    function FakeAgent() { this._questId = ''; }
    FakeAgent.prototype.setStopState = function () { };
    win.AgentLoop = FakeAgent;
    win.eval(extractFn(QUEST_SRC, '_getOrCreateAgent'));

    const ag = win._getOrCreateAgent('q577');
    assert.notStrictEqual(ag, placeholder, '占位壳不得原样返回（切到哪都拿不到真身 = 切换救不活）');
    assert.strictEqual(typeof ag.setStopState, 'function', '返回的必须是 agent 本体');
    assert.strictEqual(win.__qqq_agentPool.q577, ag, '真身必须写回共享池');
    assert.strictEqual(ag._questId, 'q577');
    assert.strictEqual(ag._sendChain, oldChain, '必须继承旧链（同 quest 只能一条串行链）');
    assert.strictEqual(ag._chainBusy, true, '旧链在跑 → 忙标志随行');
    assert.strictEqual(win._getOrCreateAgent('q577'), ag, '真身已在 → 原样返回（零重建）');
    releaseOld();
    dom.window.close();
});

test('enqueueSend: 无真身可补（草稿/后台 quest）→ 仍建占位对象（草稿晋升依赖它）', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
    const win = dom.window;
    win._panelId = 0;
    win._sendLockKey = function (q) { return q || '_draft_p0'; };
    win.__qqq_agentPool = {};
    win._activeAgent = null;
    win._executeSend = function () { return Promise.resolve(null); };
    win.eval(extractFn(PIPE_SRC, '_enqueueSend'));
    await win._enqueueSend('_draft_p0', { type: 'normal' });
    assert.ok(win.__qqq_agentPool['_draft_p0'], '草稿键必须有占位对象占位（串行链载体）');
    assert.strictEqual(typeof win.__qqq_agentPool['_draft_p0'].setStopState, 'undefined');
    dom.window.close();
});
