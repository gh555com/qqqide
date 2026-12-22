// ci/tests/context-cost.test.js — 上下文成本台账（ai-panel/context-cost.js）回归守卫
// 钉四件事：
//   ① 判形：注释占比 / 重复行占比 / 超长行（按扩展名认语言，认不出不判注释）；
//   ② 提醒行：双条件（绝对量 AND 形状），每指纹每 quest 最多一次；重复读跨过门槛补一次「第 N 次」；
//   ③ 决策通知：命中即弹（不自动关的 qoast）→ 两按钮「有意为之，保持现状」/「交给 AI 处理」；
//      裁决按内容指纹记（内容一改自动失效），关掉 = 保持现状；
//   ④ 接线：gateForAI 尾部 / 规则预加载 / 载入页 / 语言键齐全；发送前闸门已撤除。
'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

global.window = global;
global.parent = global;
global.ContentGateway = { CHAR_PER_TOKEN: 2.5 };

function mockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map
  };
}

let qoastCalls = [];
global.qqqideQoast = {
  show: function (msg, opts) { qoastCalls.push({ msg, opts }); return { dismiss: function () { } }; }
};

global.localStorage = mockStorage();
const CC = require(path.join(ROOT, 'server-app', 'ai-panel', 'context-cost.js'));

beforeEach(() => { global.localStorage = mockStorage(); qoastCalls = []; });

function repeatLines(line, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(typeof line === 'function' ? line(i) : line);
  return out.join('\n');
}

function hashOf(text, sourcePath) {
  return CC.hashText(CC.analyze(text, { sourcePath }).norm);
}

test('判形：注释占比（.js 按 // 认；.md 不认 # 标题；未知扩展名不判）', () => {
  const commented = repeatLines((i) => '// v' + i + ': 变更说明 ' + 'x'.repeat(50), 400);
  const a = CC.analyze(commented, { sourcePath: 'E:/x/service-worker.js' });
  assert.ok(a.heavyComment, '全行 // 注释应判重注释');
  assert.ok(a.commentShare > 0.9, 'commentShare=' + a.commentShare);
  assert.ok(a.tokens >= CC.MIN_NOTE_TOKENS, 'tokens=' + a.tokens);

  const noExt = CC.analyze(commented, { sourcePath: 'E:/x/output' });
  assert.strictEqual(noExt.commentShare, 0, '认不出语言 → 不判注释');
  assert.strictEqual(noExt.heavyComment, false);

  const md = repeatLines((i) => '# 标题 ' + i + ' ' + 'y'.repeat(50), 400);
  const am = CC.analyze(md, { sourcePath: 'E:/x/notes.md' });
  assert.ok(am.commentShare < 0.05, 'Markdown 的 # 标题不是注释（md 只认 <!-- -->）');

  const code = repeatLines((i) => 'var a' + i + ' = foo(' + i + ');', 900);
  const ac = CC.analyze(code, { sourcePath: 'E:/x/normal.js' });
  assert.strictEqual(ac.heavyComment, false);
  assert.strictEqual(ac.heavyDup, false);
  assert.strictEqual(ac.minified, false);
});

test('判形：重复行占比 + 超长行（minified）', () => {
  const dup = repeatLines('console.log("same line repeated");', 2000);
  const ad = CC.analyze(dup, { sourcePath: 'E:/x/dup.js' });
  assert.ok(ad.heavyDup, 'dupShare=' + ad.dupShare);
  assert.ok(ad.dupShare > 0.9);

  const min = 'x=1;'.repeat(12000);
  const am = CC.analyze(min, { sourcePath: 'E:/x/min.js' });
  assert.ok(am.minified, '单行 36000 字符应判超长行');
  assert.ok(am.longestLine >= 36000);
});

test('提醒：重注释大文件 → 追加一行；同指纹同 quest 只一次', () => {
  const text = repeatLines((i) => '// v' + i + ': ' + 'x'.repeat(60), 400);
  const one = CC.annotate(text, { sourcePath: 'E:/x/sw.js', questId: 'q1' });
  assert.ok(one.length > text.length);
  assert.ok(one.startsWith(text), '只在尾部追加，不改写原文');
  const note = one.slice(text.length);
  assert.ok(note.indexOf('[CTX-COST]') !== -1, note);
  assert.ok(/comments/.test(note), note);
  assert.ok(/first load in this quest/.test(note), note);
  assert.ok(/sw\.js/.test(note), note);

  const two = CC.annotate(text, { sourcePath: 'E:/x/sw.js', questId: 'q1' });
  assert.strictEqual(two, text, '同指纹同 quest 第二次不再追加');

  const other = CC.annotate(text, { sourcePath: 'E:/x/sw.js', questId: 'q2' });
  assert.ok(other.length > text.length, '不同 quest 分桶，各提醒一次');

  const crlf = '\uFEFF' + text.replace(/\n/g, '\r\n');
  const three = CC.annotate(crlf, { sourcePath: 'E:/x/sw.js', questId: 'q1' });
  assert.strictEqual(three, crlf, 'BOM/CRLF 归一后同指纹 → 同一 quest 不再提醒');
});

test('提醒：普通大文件第一次静默，第二次（累计过门槛）补一行「第 N 次」', () => {
  const text = repeatLines((i) => 'var a' + i + ' = foo(' + i + ');', 1500);
  const f = CC.analyze(text, { sourcePath: 'E:/x/normal.js' });
  assert.ok(f.tokens >= CC.MIN_NOTE_TOKENS, 'tokens=' + f.tokens);
  assert.strictEqual(f.heavyComment || f.heavyDup || f.minified, false, '形状正常');

  const first = CC.annotate(text, { sourcePath: 'E:/x/normal.js', questId: 'q1' });
  assert.strictEqual(first, text, '形状正常且只读一次 → 不打扰');

  const second = CC.annotate(text, { sourcePath: 'E:/x/normal.js', questId: 'q1' });
  assert.ok(second.length > text.length);
  const note = second.slice(text.length);
  assert.ok(/load #2 in this quest/.test(note), note);
  assert.ok(/cumulative/.test(note), note);

  const third = CC.annotate(text, { sourcePath: 'E:/x/normal.js', questId: 'q1' });
  assert.strictEqual(third, text, '补过一次之后不再追加');
});

test('提醒：小文本不记账不提醒；单次超大不看形状也提醒', () => {
  const small = 'hello world '.repeat(20);
  assert.strictEqual(CC.annotate(small, { sourcePath: 'E:/x/a.js', questId: 'q1' }), small);
  assert.strictEqual(global.localStorage.getItem(CC.STORE_KEY), null, '低于记账门槛不写账本');

  const huge = repeatLines((i) => 'var a' + i + ' = foo(' + i + ');', 6000);
  const f = CC.analyze(huge, { sourcePath: 'E:/x/big.js' });
  assert.ok(f.tokens >= CC.BIG_SINGLE_TOKENS, 'tokens=' + f.tokens);
  const out = CC.annotate(huge, { sourcePath: 'E:/x/big.js', questId: 'q1' });
  assert.ok(out.length > huge.length);
  assert.ok(out.slice(huge.length).indexOf('[CTX-COST]') !== -1);
});

test('决策通知：命中即弹（哪份内容 / 形状 / 为什么不是一次性 / 之后每楼重付）+ 两个按钮', () => {
  const text = repeatLines((i) => '// audit ' + i + ': ' + 'a'.repeat(60), 401);
  const out = CC.annotate(text, { sourcePath: 'E:/x/notice-sw.js', questId: 'n1' });
  assert.ok(out.length > text.length, '提醒行仍追加');

  assert.strictEqual(qoastCalls.length, 1, '命中应弹一张决策通知');
  const c = qoastCalls[0];
  assert.strictEqual(c.opts.duration, 0, '不自动关（等用户裁决）');
  assert.ok(c.msg.indexOf('notice-sw.js') !== -1, '要写清哪份内容：' + c.msg);
  assert.ok(c.msg.indexOf('comments') !== -1 || c.msg.indexOf('注释') !== -1, '要写清形状：' + c.msg);
  assert.ok(/10 楼/.test(c.msg) && /30 楼/.test(c.msg), '要写清之后每楼还要重付多少：' + c.msg);
  assert.ok(/不是一次性/.test(c.msg), '要说清它不是一次性：' + c.msg);

  assert.strictEqual(c.opts.actions.length, 2, '两个按钮');
  assert.ok(/保持现状/.test(c.opts.actions[0].label), c.opts.actions[0].label);
  assert.ok(/交给 AI/.test(c.opts.actions[1].label), c.opts.actions[1].label);
});

test('决策：保持现状 → 按内容指纹记住（换 quest 也不再弹）；内容一变自动重新弹', () => {
  const text = repeatLines((i) => '// keep ' + i + ': ' + 'b'.repeat(60), 402);
  CC.annotate(text, { sourcePath: 'E:/x/keep.js', questId: 'k1' });
  assert.strictEqual(qoastCalls.length, 1);
  qoastCalls[0].opts.actions[0].onClick();           // 有意为之，保持现状
  assert.strictEqual(CC.isDecided(hashOf(text, 'E:/x/keep.js')), true, '裁决已记');

  CC.annotate(text, { sourcePath: 'E:/x/keep.js', questId: 'k2' });
  assert.strictEqual(qoastCalls.length, 1, '同一内容换 quest 也不再弹');

  const changed = text + '\n// changed';
  CC.annotate(changed, { sourcePath: 'E:/x/keep.js', questId: 'k3' });
  assert.strictEqual(CC.isDecided(hashOf(changed, 'E:/x/keep.js')), false, '内容改了 → 新指纹 → 旧裁决不适用');
  assert.strictEqual(qoastCalls.length, 2, '新内容重新弹一次');
});

test('决策：直接关掉 = 保持现状（同一内容不再打扰）', () => {
  const text = repeatLines((i) => '// close ' + i + ': ' + 'c'.repeat(60), 403);
  CC.annotate(text, { sourcePath: 'E:/x/close.js', questId: 'c1' });
  assert.strictEqual(qoastCalls.length, 1);
  qoastCalls[0].opts.onDismiss();                     // ✕ 关掉
  assert.strictEqual(CC.isDecided(hashOf(text, 'E:/x/close.js')), true, '关掉也记成保持现状');
  CC.annotate(text, { sourcePath: 'E:/x/close.js', questId: 'c2' });
  assert.strictEqual(qoastCalls.length, 1, '关掉之后不再弹');
});

test('决策：交给 AI 处理 → 发一条普通消息（含来源 / 体积 / 冠军解要求）并记住裁决', () => {
  const sent = [];
  global.sendMessage = function (t, o) { sent.push({ t, o }); return Promise.resolve(); };
  const text = repeatLines((i) => '// hand ' + i + ': ' + 'd'.repeat(60), 404);
  CC.annotate(text, { sourcePath: 'E:/x/hand-ai.js', questId: 'a1' });
  assert.strictEqual(qoastCalls.length, 1);
  qoastCalls[0].opts.actions[1].onClick();           // 交给 AI 处理

  assert.strictEqual(sent.length, 1, '应为 AI 发出恰好一条消息');
  assert.ok(sent[0].t.indexOf('hand-ai.js') !== -1, '消息要指明来源：' + sent[0].t);
  assert.ok(/冠军解/.test(sent[0].t), '要求冠军解');
  assert.ok(/不消减|不削减/.test(sent[0].t), '要求能力不削减');
  assert.strictEqual(sent[0].o.questId, 'a1', '发回命中那条内容所属的 quest');
  assert.strictEqual(CC.isDecided(hashOf(text, 'E:/x/hand-ai.js')), true, '裁决已记，不再弹');
  delete global.sendMessage;
});

test('通知文案：重复命中带累计次数；形状词按语言键取', () => {
  const d = {
    hash: 'h-test', path: 'E:/x/rep.js', tokens: 16000, chars: 40000,
    tokStr: '16.0K', charStr: '40,000', shape: '注释占 97%', count: 3, total: 48000, questId: 'q'
  };
  const msg = CC.buildNotice(d);
  assert.ok(/第|3 次/.test(msg) || /3/.test(msg), msg);
  assert.ok(msg.indexOf('16.0K') !== -1, msg);
  assert.ok(/10 楼/.test(msg) && /160\.0K/.test(msg), msg);
  const p = CC.buildAiPrompt(d);
  assert.ok(p.indexOf('16.0K') !== -1 && p.indexOf('E:/x/rep.js') !== -1, p);
  assert.ok(p.indexOf('{') === -1 || p.indexOf('{path}') === -1, '占位符必须已插值');
});

test('接线：三处挂点 + 载入页 + 语言键（发送前闸门已撤除）', () => {
  const cg = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'content-gateway.js'), 'utf8');
  assert.ok(cg.includes('QQQContextCost') && cg.includes('annotate'), 'gateForAI 尾部应挂账');
  const sp = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'system-prompt.js'), 'utf8');
  assert.ok(sp.includes('QQQContextCost.annotate'), '规则预加载应挂账');
  assert.ok(sp.includes('questId: qid'), '规则预加载要带 questId（通知才知发回哪条任务）');
  const pp = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');
  assert.ok(!pp.includes('_ctxCostAsk'), '发送前闸门已撤除');
  assert.ok(!pp.includes('QQQContextCost.preflight') && !pp.includes('QQQContextCost.firstAsk'), '发送前闸门记录已撤除');
  assert.ok(pp.includes('noteOut'), '附件提醒行应在代码栏外');
  const html = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'index.html'), 'utf8');
  assert.ok(/<script src="context-cost\.js"><\/script>/.test(html), 'ai-panel/index.html 未载入 context-cost.js');
  const ae = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'agent-exec.js'), 'utf8');
  assert.ok(ae.includes('questId'), '工具结果应带 questId 过 gateForAI');
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'server-app', 'locales', 'zh.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'server-app', 'locales', 'en.json'), 'utf8'));
  for (const k of ['ctxCostTitle', 'ctxCostSize', 'ctxCostNotOnce', 'ctxCostKeep', 'ctxCostHandAi', 'ctxCostAiPrompt']) {
    assert.ok(zh.ai.pipeline[k] && en.ai.pipeline[k], '语言键缺失：' + k);
  }
  assert.ok(!zh.ai.pipeline.ctxCostAsk && !zh.ai.pipeline.ctxCostSendNow && !zh.ai.pipeline.ctxCostCancel, '旧闸门键应已删除');
});
