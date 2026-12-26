// ci/tests/context-cost.test.js — 上下文成本台账（ai-panel/context-cost.js）回归守卫
// 钉五件事：
//   ① 只对「有真文件路径」的内容开口：命令输出 / 搜索 / 列目录（无路径或目录）完全不看；
//   ② 只判注释（按扩展名）：数据文件（.json/.txt）不会因重复行 / 超长行误报；
//   ③ 命中四型：规则文件（每轮重发）/ 同一内容第 2 次 / 单次超大 / 代码文件重注释；
//   ④ 通知：完整路径 + 一行数字 + 一行后果；30 秒自动关；同一内容指纹全局只弹一次；
//      两按钮 = 有意为之，保持现状 / 交给 AI 降低成本；
//   ⑤ 接线：gateForAI 尾部 / 规则预加载 / 载入页 / 语言键齐全。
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
  show: function (msg, opts) {
    qoastCalls.push({ msg, opts });
    return { dismiss: function () { }, el: { classList: { add: function () { } } } };
  }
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
});

test('没有文件路径 / 目录来源 → 完全不看（不入账、不提醒、不弹通知）', () => {
  // 典型误报源：run_command 输出（findstr 刷屏 "Line is too long" 那种）
  const junk = repeatLines('FINDSTR: Line 137 is too long.', 1200);
  for (const opts of [
    { questId: 'q1' },                                        // 无 sourcePath
    { sourcePath: '', questId: 'q1' },
    { sourcePath: 'E:/x', sourceIsDir: true, questId: 'q1' }, // 搜索 / 列目录
  ]) {
    const out = CC.annotate(junk, opts);
    assert.strictEqual(out, junk, '原样返回');
  }
  assert.strictEqual(qoastCalls.length, 0, '不得弹通知');
  assert.strictEqual(global.localStorage.getItem(CC.STORE_KEY), null, '不入账');
});

test('数据文件（.json/.txt）：重复行 / 超长行不误报', () => {
  const dup = repeatLines('  "same_key": "same value",', 1200);
  assert.ok(dup.length >= CC.MIN_NOTE_TOKENS * 2.5, '体积过门槛');
  assert.strictEqual(CC.annotate(dup, { sourcePath: 'E:/x/all.json', questId: 'q1' }), dup, '.json 不因重复行报警');

  const longLine = repeatLines((i) => '{"row":' + i + ',"v":"' + 'z'.repeat(600) + '"}', 80);
  const lf = CC.analyze(longLine, { sourcePath: 'E:/x/all.json' });
  assert.ok(lf.tokens >= CC.MIN_NOTE_TOKENS && lf.tokens < CC.BIG_SINGLE_TOKENS, 'tokens=' + lf.tokens);
  assert.strictEqual(CC.annotate(longLine, { sourcePath: 'E:/x/all.json', questId: 'q1' }), longLine, '.json 不因超长行报警');
  assert.strictEqual(qoastCalls.length, 0);
});

test('非文件本体不挂账；#N 编号行不算注释（timeline_versions 版本表误报）', () => {
  // 版本表：列头 # / 每行以 #N 开头 —— 不是注释（q297 f88 实锤事故：谎报 97% 注释）
  const rows = ['Timeline versions for: E:/x/a.pyw', 'Project root: E:/x', '', '#\ttime\t+/-\tquality'];
  for (let i = 1; i <= 300; i++) rows.push('#' + i + '\t2026-12-26 06:56:0' + (i % 9) + '\t+11/-8\t⚠️ mid-edit\tq\ttrace=q1/f1/h1/r' + i + '\tsha=' + 'a'.repeat(12));
  const table = rows.join('\n');
  const f = CC.analyze(table, { sourcePath: 'E:/x/a.pyw' });
  assert.ok(f.tokens >= CC.MIN_NOTE_TOKENS, 'tokens=' + f.tokens);
  assert.ok(f.commentShare < 0.05, '版本表不是注释：' + f.commentShare);
  assert.strictEqual(f.heavyComment, false);
  assert.strictEqual(CC.annotate(table, { sourcePath: 'E:/x/a.pyw', questId: 'q1' }), table, '无形状命中 → 不提醒');

  // fileContent=false（非 read_file 的工具输出）→ 即使形状命中也不看
  const commented = repeatLines((i) => '// v' + i + ': ' + 'x'.repeat(60), 400);
  assert.strictEqual(CC.annotate(commented, { sourcePath: 'E:/x/a.js', fileContent: false, questId: 'q1' }), commented, 'fileContent=false 放行原文');
  assert.strictEqual(qoastCalls.length, 0, '不得弹通知');

  // 真 # 注释（.py）仍要判
  const py = repeatLines((i) => '# note ' + i + ': ' + 'z'.repeat(60), 400);
  assert.ok(CC.analyze(py, { sourcePath: 'E:/x/a.py' }).heavyComment, 'py # 注释仍判重');
});

test('重注释代码文件 → 一行提醒 + 一张通知（完整路径 / 数字 / 后果）', () => {
  const text = repeatLines((i) => '// v' + i + ': ' + 'x'.repeat(60), 400);
  const p = 'E:/s/wol/py/qqq-shell-v2/server-app/service-worker.js';
  const one = CC.annotate(text, { sourcePath: p, questId: 'q1' });
  assert.ok(one.startsWith(text), '只在尾部追加，不改写原文');
  const note = one.slice(text.length);
  assert.ok(note.indexOf('[CTX-COST]') !== -1, note);
  assert.ok(/comments/.test(note), note);
  assert.ok(/first load in this quest/.test(note), note);
  assert.ok(note.indexOf(p) !== -1, '提醒行要带完整路径');

  assert.strictEqual(qoastCalls.length, 1, '命中即弹一张通知');
  const c = qoastCalls[0];
  assert.strictEqual(c.opts.duration, CC.NOTICE_DURATION_MS, '30 秒自动关（不挂着）');
  assert.ok(c.opts.duration > 0, '通知不得永不关闭');
  assert.ok(c.msg.split('\n').indexOf(p) !== -1, '通知必须单独一行给出完整路径：' + c.msg);
  assert.ok(/注释占 \d+%/.test(c.msg), '要写清形状：' + c.msg);
  assert.ok(/本楼内/.test(c.msg), '要写清后果（本楼内重发）：' + c.msg);
  assert.ok(!/每一楼都会整份重发/.test(c.msg), '不得再宣称「之后每一楼都重发」');
  assert.ok(c.msg.split('\n').length <= 4, '文案要精简（≤4 行）：' + c.msg);
  assert.strictEqual(c.opts.actions.length, 2, '两个按钮');
  assert.ok(/保持现状/.test(c.opts.actions[0].label), c.opts.actions[0].label);
  assert.ok(/交给 AI/.test(c.opts.actions[1].label), c.opts.actions[1].label);

  const two = CC.annotate(text, { sourcePath: p, questId: 'q1' });
  assert.strictEqual(two, text, '同指纹同 quest 第二次不再追加');

  const crlf = '\uFEFF' + text.replace(/\n/g, '\r\n');
  const three = CC.annotate(crlf, { sourcePath: p, questId: 'q1' });
  assert.strictEqual(three, crlf, 'BOM/CRLF 归一后同指纹 → 不再提醒');
});

test('同一内容换 quest：提醒行照旧，但通知全局只弹过一次', () => {
  const text = repeatLines((i) => '// v' + i + ': ' + 'x'.repeat(60), 400);
  const p = 'E:/x/sw.js';
  CC.annotate(text, { sourcePath: p, questId: 'q1' });
  assert.strictEqual(qoastCalls.length, 1);
  const other = CC.annotate(text, { sourcePath: p, questId: 'q2' });
  assert.ok(other.length > text.length, '新任务分桶，提醒行各一次');
  assert.strictEqual(qoastCalls.length, 1, '同一内容指纹不得再弹（跨任务也一样）');
});

test('重复注入：同一文件读第二次 → 补一行「load #2」并弹通知', () => {
  const text = repeatLines((i) => 'var a' + i + ' = foo(' + i + ');', 1500);
  const p = 'E:/x/normal.js';
  const f = CC.analyze(text, { sourcePath: p });
  assert.ok(f.tokens >= CC.MIN_NOTE_TOKENS, 'tokens=' + f.tokens);
  assert.strictEqual(f.heavyComment, false, '形状正常');

  const first = CC.annotate(text, { sourcePath: p, questId: 'q1' });
  assert.strictEqual(first, text, '形状正常且只读一次 → 不打扰');
  assert.strictEqual(qoastCalls.length, 0);

  const second = CC.annotate(text, { sourcePath: p, questId: 'q1' });
  assert.ok(second.length > text.length);
  const note = second.slice(text.length);
  assert.ok(/load #2 in this quest/.test(note), note);
  assert.ok(/cumulative/.test(note), note);
  assert.strictEqual(qoastCalls.length, 1);
  assert.ok(/已注入 2 次/.test(qoastCalls[0].msg), qoastCalls[0].msg);

  const third = CC.annotate(text, { sourcePath: p, questId: 'q1' });
  assert.strictEqual(third, text, '补过一次之后不再追加');
});

test('规则文件（scope=rules）→ 每轮重发，命中即提醒', () => {
  const text = repeatLines((i) => 'rule line ' + i + ' ' + 'r'.repeat(60), 300);
  const p = 'E:/x/project.txt';
  const out = CC.annotate(text, { sourcePath: p, scope: 'rules', questId: 'q1' });
  assert.ok(out.length > text.length, '规则文件要提醒');
  assert.ok(/preloaded every round/.test(out.slice(text.length)), out.slice(text.length));
  assert.strictEqual(qoastCalls.length, 1);
  assert.ok(/每轮都会重发/.test(qoastCalls[0].msg), qoastCalls[0].msg);
  assert.ok(qoastCalls[0].msg.split('\n').indexOf(p) !== -1, '完整路径');
});

test('小文本不记账不提醒；单次超大不看形状也提醒', () => {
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

test('内容一变 → 新指纹 → 重新可弹', () => {
  const text = repeatLines((i) => '// keep ' + i + ': ' + 'b'.repeat(60), 402);
  const p = 'E:/x/keep.js';
  CC.annotate(text, { sourcePath: p, questId: 'k1' });
  assert.strictEqual(qoastCalls.length, 1);
  assert.strictEqual(CC.isDecided(hashOf(text, p)), true, '提示过即记指纹');
  const changed = text + '\n// changed';
  CC.annotate(changed, { sourcePath: p, questId: 'k3' });
  assert.strictEqual(qoastCalls.length, 2, '新内容重新弹一次');
  assert.strictEqual(CC.isDecided(hashOf(changed, p)), true);
});

test('交给 AI 降低成本 → 发一条普通消息（完整路径 / 体积 / 冠军解）', () => {
  const sent = [];
  global.sendMessage = function (t, o) { sent.push({ t, o }); return Promise.resolve(); };
  const text = repeatLines((i) => '// hand ' + i + ': ' + 'd'.repeat(60), 404);
  const p = 'E:/x/hand-ai.js';
  CC.annotate(text, { sourcePath: p, questId: 'a1' });
  assert.strictEqual(qoastCalls.length, 1);
  qoastCalls[0].opts.actions[1].onClick();

  assert.strictEqual(sent.length, 1, '应为 AI 发出恰好一条消息');
  assert.ok(sent[0].t.indexOf(p) !== -1, '消息要指明来源：' + sent[0].t);
  assert.ok(/冠军解/.test(sent[0].t), '要求冠军解');
  assert.ok(/不削减能力/.test(sent[0].t), '要求能力不削减');
  assert.strictEqual(sent[0].o.questId, 'a1', '发回命中那条内容所属的 quest');
  assert.ok(sent[0].t.indexOf('{') === -1, '占位符必须已插值');
  delete global.sendMessage;
});

test('通知与提示词：完整路径 / 精简 / 占位符已插值', () => {
  const d = {
    hash: 'h-test', path: 'E:/x/rep.js', tokens: 16000, chars: 40000,
    tokStr: '16.0K', charStr: '40,000', shape: '注释占 97%', commentShare: 0.97,
    count: 3, total: 48000, questId: 'q', kind: 'repeat'
  };
  d.impact = CC.impactOf(d);
  const msg = CC.buildNotice(d);
  assert.ok(msg.split('\n').indexOf('E:/x/rep.js') !== -1, msg);
  assert.ok(/已注入 3 次/.test(msg), msg);
  assert.ok(/16\.0K/.test(msg), msg);

  const p = CC.buildAiPrompt(d);
  assert.ok(p.indexOf('16.0K') !== -1 && p.indexOf('E:/x/rep.js') !== -1, p);
  assert.ok(p.indexOf('{path}') === -1 && p.indexOf('{impact}') === -1, '占位符必须已插值');
});

test('接线：挂点 + 载入页 + 语言键', () => {
  const cg = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'content-gateway.js'), 'utf8');
  assert.ok(cg.includes('QQQContextCost') && cg.includes('annotate'), 'gateForAI 尾部应挂账');
  const sp = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'system-prompt.js'), 'utf8');
  assert.ok(sp.includes('QQQContextCost.annotate'), '规则预加载应挂账');
  assert.ok(sp.includes('questId: qid'), '规则预加载要带 questId');
  const pp = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');
  assert.ok(!pp.includes('_ctxCostAsk'), '发送前闸门已撤除');
  assert.ok(pp.includes('noteOut'), '附件提醒行应在代码栏外');
  const html = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'index.html'), 'utf8');
  assert.ok(/<script src="context-cost\.js"><\/script>/.test(html), 'ai-panel/index.html 未载入 context-cost.js');
  const ae = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'agent-exec.js'), 'utf8');
  assert.ok(ae.includes('questId') && ae.includes('sourceIsDir'), '工具结果应带 questId / sourceIsDir 过 gateForAI');
  assert.ok(ae.includes("item.name === 'read_file'") && ae.includes('fileContent'), '只有 read_file 算文件本体（其余工具带 path 也不得挂账）');
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'server-app', 'locales', 'zh.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'server-app', 'locales', 'en.json'), 'utf8'));
  for (const k of ['ctxCostTitle', 'ctxCostSize', 'ctxCostShapeComment', 'ctxCostImpactRules', 'ctxCostImpactFloor', 'ctxCostRepeat', 'ctxCostKeep', 'ctxCostHandAi', 'ctxCostAiPrompt']) {
    assert.ok(zh.ai.pipeline[k] && en.ai.pipeline[k], '语言键缺失：' + k);
  }
  for (const k of ['ctxCostShapeDup', 'ctxCostShapeLongest', 'ctxCostShapeAvg', 'ctxCostNotOnce']) {
    assert.ok(!zh.ai.pipeline[k], '旧词条应已删除：' + k);
  }
});
