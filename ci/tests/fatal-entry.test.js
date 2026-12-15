// ci/tests/fatal-entry.test.js — 「fatal 必有出口」穷举守卫（状态空间 × 入口集合）。
//
// 为什么要有这一份：红楼接续三年来的每一次事故都不是「某个函数写错了」，而是
//   **同一件事有两套判定**——按钮字面一套、发送闸门一套、封顶逻辑一套。三套各自演进，
//   总有一个组合是「屏幕上写着 Send / Stop，点下去却什么都没发生，而且再也发不出消息」。
//
// 本测试做两件事：
//   ① 把「入口存在性」判据（_fatalEntryOf）从源码里取出来，在 Node 里对
//     「全部 _stopState 取值 × 全部入口集合形态」做**穷举**，钉死它的语义：
//       fatal ⟺ 至少存在一个 capped=false 且楼层号 > 0 的入口。
//   ② 用同一个判据为按钮字面与闸门建模，穷举断言**结构性安全**：
//       绝不出现「按钮 Send 而闸门仍以 fatal 拒绝」（用户没有任何动作能走）；
//       也绝不出现「按钮 Stop 而点击零动作」的类别（Stop 分支必须落到封顶收口）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const PANEL = path.join(R, 'server-app', 'ai-panel');
const SEND = fs.readFileSync(path.join(PANEL, 'panel-send.js'), 'utf8');
const RENDER = fs.readFileSync(path.join(PANEL, 'panel-render.js'), 'utf8');
const INPUT = fs.readFileSync(path.join(PANEL, 'panel-input.js'), 'utf8');

// ── 把源码里的判据抽出来执行（保证测的是真源码，不是抄一份）──
function extractFn(src, header) {
  const i = src.indexOf(header);
  assert.ok(i > 0, header + ' 缺失');
  const end = src.indexOf('\n}\n', i);
  assert.ok(end > i, header + ' 形态异常');
  return src.slice(i, end + 3);
}
const fatalEntryOfSrc = extractFn(SEND, 'function _fatalEntryOf(agent) {');
// eslint-disable-next-line no-new-func
const _fatalEntryOf = new Function('"use strict";' + fatalEntryOfSrc + ';return _fatalEntryOf;')();

const STATES = ['idle', 'sending', 'streaming', 'stopping', 'fatal', 'done'];
const ENTRY_CASES = [
  { name: 'state 不存在', entries: null, want: 0 },
  { name: '空表', entries: {}, want: 0 },
  { name: '只有楼层 0（无处安放红框）', entries: { 0: { capped: false } }, want: 0 },
  { name: '单入口', entries: { 3: { capped: false } }, want: 3 },
  { name: '单入口已封顶', entries: { 3: { capped: true } }, want: 0 },
  { name: '双入口', entries: { 3: { capped: false }, 5: { capped: false } }, want: 3 },
  { name: '旧入口封顶 + 新入口活跃', entries: { 3: { capped: true }, 5: { capped: false } }, want: 5 },
  { name: '全部封顶', entries: { 3: { capped: true }, 5: { capped: true } }, want: 0 },
  { name: '空条目', entries: { 3: null }, want: 0 },
  { name: '字符串键', entries: { '12': { capped: false } }, want: 12 },
  { name: '无 capped 字段（旧数据）', entries: { 7: {} }, want: 7 },
  { name: '负数/非法键', entries: { '-2': { capped: false } }, want: 0 }
];

test('entry: 穷举「状态 × 入口形态」→ 判据语义恒定（fatal ⟺ 有活跃入口）', () => {
  for (const st of STATES) {
    for (const c of ENTRY_CASES) {
      const ag = { _stopState: st, _questErrorState: c.entries };
      const got = _fatalEntryOf(ag);
      const want = (st === 'fatal') ? c.want : 0;
      assert.equal(got, want,
        '判据错：state=' + st + '，入口=' + c.name + ' → 期望 ' + want + '，实得 ' + got);
    }
  }
});

test('entry: 判据对脏数据不抛（agent 缺失 / 非对象）', () => {
  for (const bad of [null, undefined, 0, {}, { _stopState: 'fatal' }, { _stopState: 'fatal', _questErrorState: 'x' }]) {
    assert.doesNotThrow(() => _fatalEntryOf(bad), '脏 agent 让判据抛异常 = 按钮渲染期崩溃');
  }
});

// ── 结构性安全：把按钮字面与闸门按源码同一判据建模，穷举全部组合 ──
// 按钮（panel-render._sendBtnTruth）：stopping → 'Stop...'(inert) / sending → 'Stop' /
//   fatal 且有活跃入口 → 'Stop' / 其余 → 'Send'
// 闸门（panel-input._sendGateCode 的 fatal 段）：fatal 且有活跃入口 → 'fatal'；无入口 → ''（放行 + 自愈）
function modelButton(st, hasEntry) {
  if (st === 'stopping') return { label: 'Stop...', inert: true };
  if (st === 'sending') return { label: 'Stop', inert: false };
  if (st === 'fatal' && hasEntry) return { label: 'Stop', inert: false };
  return { label: 'Send', inert: false };
}
function modelGate(st, hasEntry) {
  if (st === 'fatal' && hasEntry) return 'fatal';
  return '';
}

test('entry: 穷举「按钮字面 × 闸门」→ 永不存在「既发不出也停不了」', () => {
  for (const st of STATES) {
    for (const c of ENTRY_CASES) {
      const hasEntry = _fatalEntryOf({ _stopState: st, _questErrorState: c.entries }) > 0;
      const btn = modelButton(st, hasEntry);
      const gate = modelGate(st, hasEntry);
      const tag = 'state=' + st + '，入口=' + c.name;

      // 不变量 1：字面 Send ⇒ 闸门不得以 fatal 拒绝（否则用户点下去只得到一句「去点不存在的链接」）
      if (btn.label === 'Send') {
        assert.notEqual(gate, 'fatal', '死锁：' + tag + ' 字面 Send 而闸门仍 fatal');
      }
      // 不变量 2：字面 Stop（非 inert）⇒ 必有可收口的楼或红框（点击必落到 stopStream / 封顶收口）
      if (btn.label === 'Stop' && !btn.inert) {
        assert.ok(st === 'sending' || (st === 'fatal' && hasEntry),
          '空转按钮：' + tag + ' 字面 Stop 但既无在建楼也无活跃红框');
      }
      // 不变量 3：fatal 且闸门拦（fatal 码）⇒ 按钮必为 Stop（唯一出口必须看得见、点得到）
      if (gate === 'fatal') {
        assert.equal(btn.label, 'Stop',
          '隐形死胡同：' + tag + ' 闸门按 fatal 拦人，按钮却不是 Stop（用户无从收口）');
      }
    }
  }
});

test('entry: Stop 分支的点击分派必须落到封顶收口（点击零动作 = 另一种死锁）', () => {
  const i = INPUT.indexOf('$sendBtn.onclick = function () {');
  assert.ok(i > 0, '$sendBtn.onclick 缺失/形态变更');
  const body = INPUT.slice(i, INPUT.indexOf('\n};', i));
  assert.match(body, /_t\.label !== 'Send'/, '点击分派未按字面分支（与真理机分叉）');
  assert.match(body, /_t\.st === 'fatal'[\s\S]{0,120}_capRedBoxAndSeal/,
    'fatal 态点 Stop 未走封顶收口（_capRedBoxAndSeal）');
  assert.match(body, /else stopStream\(\);/, 'sending 态点 Stop 未走 stopStream');
  assert.match(body, /_gateBeforeSend\(\)[\s\S]{0,60}_freezeAndSendFromInput/,
    'Send 分支未走「同一闸门 → 冻结发送」链路');
});

test('entry: 闸门自愈的顺序正确（先判入口，再决定拦或收口）', () => {
  const i = INPUT.indexOf("if (_agGate && _agGate._stopState === 'fatal') {");
  const j = INPUT.indexOf("\n    if (!_isLoggedIn())", i);
  assert.ok(i > 0 && j > i, '闸门 fatal 段缺失/形态变更');
  const seg = INPUT.slice(i, j);
  const entry = seg.indexOf('_fatalEntryOf(_agGate)');
  const deny = seg.indexOf("return 'fatal'");
  const heal = seg.indexOf('_sealFatalToIdle(_agGate');
  assert.ok(entry > 0, '闸门 fatal 段未查入口');
  assert.ok(deny > entry, '闸门必须在查过入口之后才可能返回 fatal');
  assert.ok(heal > 0, '闸门无入口时未收口');
});

test('entry: 按钮与闸门读的是同一个函数名（禁各写一套）', () => {
  const btn = extractFn(RENDER, 'function _sendBtnTruth() {');
  const gate = INPUT.slice(INPUT.indexOf('function _sendGateCode(_qidIn, _inChain) {'));
  const gateBody = gate.slice(0, gate.indexOf('\n}\n'));
  assert.match(btn, /_fatalEntryOf\(/, '按钮未用唯一判据');
  assert.match(gateBody, /_fatalEntryOf\(/, '闸门未用唯一判据');
  assert.equal((SEND.match(/function _fatalEntryOf\(agent\) \{/g) || []).length, 1,
    '判据实现必须只有一份（多份 = 漂移起点）');
});
