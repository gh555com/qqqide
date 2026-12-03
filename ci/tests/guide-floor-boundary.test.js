// ci/tests/guide-floor-boundary.test.js — 引导窗口 = 楼层寿命（2026-11-27 根治回归守卫）。
// 背景：q497 f10→f11 实锤——上一层楼的引导还没被确认回合消费，用户点 Stop 终止了上一楼层，
//   起新楼层时那条旧引导被新楼层「收编」：原文以 [GUIDE] 永久入会话、还走了一整轮确认回合
//   （新楼层凭空多一条上层引导块 + Guide received 绿条，且 AI 把旧引导当成本层指令）。
// 根因三重：① injectGuide 无楼层活性闸门（楼层已收口也照设 pending）；
//   ② pending 是 agent 实例级字段，send() 的每层重置块不清它（跨楼层继承）；
//   ③ 楼层收口（stop/fatal/强制回答）没有统一关闭引导窗口——强制回答段还明写「留给下次 send 消费」。
// 铁律：引导只在「注入时那个楼层、且该楼层仍在跑」期间有效；楼层收口则未消费引导一律按未送达收口
//   （原文交还编辑条，禁静默丢失），绝不允许跨楼层存活。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const LOOP = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-loop.js'), 'utf8');
const PIPE = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');
const UI = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-quest-ui.js'), 'utf8');

function seg(source, from, to, label) {
  const s = source.indexOf(from);
  assert.ok(s > -1, '找不到起点：' + label);
  const e = source.indexOf(to, s);
  assert.ok(e > s, '找不到终点：' + label);
  return source.slice(s, e);
}

test('引导：注入必须打归属楼层戳（_guideFloor）', () => {
  const fn = seg(LOOP, 'AgentLoop.prototype.injectGuide = function', '// ★ 兜底：若 agent-context.js 未加载', 'injectGuide');
  assert.ok(/this\._guideFloor = this\._currentFloorNum/.test(fn), '注入时必须记录归属楼层（缺失 = 无法判定跨楼层）');
  assert.ok(LOOP.indexOf('this._guideFloor = 0;') > -1, '构造函数必须初始化 _guideFloor（否则 undefined 参与比较）');
});

test('引导：注入设楼层活性闸门（楼层已收口 → 拒收，不挂 pending）', () => {
  const fn = seg(LOOP, 'AgentLoop.prototype.injectGuide = function', '// ★ 兜底：若 agent-context.js 未加载', 'injectGuide');
  assert.ok(fn.indexOf("this._stopState !== 'sending'") > -1, 'injectGuide 必须校验楼层仍在建（禁给已收口楼层挂 pending）');
  assert.ok(/return false/.test(fn), '闸门拒绝必须回 false（UI 按未送达回填编辑条）');
});

test('引导：确认回合前校验归属楼层（失配即收口，禁消费别楼引导）', () => {
  const loopHead = seg(LOOP, '// ═══ 引导确认回合：不中断楼层，立即让 AI 回复确认 ═══', 'var _ackStart = Date.now();', '确认回合头');
  assert.ok(loopHead.indexOf('_guideBelongsToFloor()') > -1, '进入确认回合前必须校验归属楼层');
  assert.ok(loopHead.indexOf("_closeGuideUndelivered('floor_mismatch')") > -1, '失配必须走未送达收口（禁静默丢弃）');
  assert.ok(/_gf === _cf/.test(LOOP), '_guideBelongsToFloor 必须逐字比对楼层号');
});

test('引导：Stop 先关闭引导窗口再 abort（防 user_kill 被误判成引导中断）', () => {
  const stop = seg(LOOP, 'AgentLoop.prototype.stop = function', '// ═══ 引导窗口的唯一守卫机 ═══', 'stop');
  const iClose = stop.indexOf("_closeGuideUndelivered('user_stop')");
  const iAbort = stop.indexOf('this._stopCtrl.abort()');
  assert.ok(iClose > -1, 'stop 必须收口未消费引导');
  assert.ok(iAbort > iClose, '顺序铁律：收口必须在 abort 之前（gateway 按 _guidePending 分流，倒序会丢用户 Stop 语义）');
});

test('引导：楼层边界 = 引导窗口边界（每层重置 + finally 总闸 + 强制回答不留 pending）', () => {
  // ① 每层重置块清引导状态
  const reset = seg(LOOP, "self._noNlRepairDone = false;", "self.transition('sending');", '每层重置块');
  assert.ok(reset.indexOf('self._clearGuideState()') > -1, '新楼层必须清空引导状态（禁继承上一层 pending）');
  // ② finally 兜底总闸
  const fin = seg(LOOP, '        } finally {\n            // ★ 楼层收口 = 引导窗口关闭', "if (self._floorFatal) {", 'send finally');
  assert.ok(fin.indexOf("_closeGuideUndelivered('floor_end')") > -1, 'send finally 必须关闭引导窗口');
  // ③ 强制回答段禁回潮到「留给下次 send 消费」
  assert.ok(LOOP.indexOf("return '(deferred for guide)'") === -1, '强制回答段禁再把引导留给下一楼层（跨楼层泄漏源头）');
  assert.ok(LOOP.indexOf("_closeGuideUndelivered('forced_final')") > -1, '强制回答遇 pending 必须就地收口');
});

test('引导：未送达内容交还用户（agent 挂账 → 面板回填 + 显式提示）', () => {
  assert.ok(LOOP.indexOf('this._guideUndelivered = {') > -1, '未送达必须挂账（原文交还 UI）');
  const fin = seg(PIPE, '// ★ 未送达引导交还用户', '// ★ 楼层尘埃落定音效', 'pipeline finally 回填块');
  assert.ok(fin.indexOf('agent._guideUndelivered') > -1, 'pipeline finally 必须消费未送达引导');
  assert.ok(fin.indexOf('$input.value = _gd.text') > -1, '未送达原文必须回填编辑条（禁静默丢失）');
  assert.ok(fin.indexOf('qqqideQoast') > -1, '未送达必须有显式提示（禁静默）');
});

test('引导：UI 必须检查 injectGuide 返回值（拒收走未送达，不假装成功）', () => {
  const tail = seg(UI, '// ★ 闸门兜底：agent 层拒收', 'saveQuestData(_gAg, _gFloorNum)', 'guide 注入尾段');
  assert.ok(tail.indexOf('injectGuide(guideText)') > -1, '保持唯一注入入口');
  assert.ok(/if \(!_gInjected\)/.test(tail), '拒收必须显式分支（禁无条件当作已送达）');
  assert.ok(tail.indexOf('_closeUndelivered()') > -1, '拒收必须走同一未送达收口（唯一实现）');
});

test('引导：楼层内状态行必须收口（禁「确认中...」永挂成假死）', () => {
  const close = seg(LOOP, 'AgentLoop.prototype._closeGuideUndelivered = function', '// 保留旧 abort() 兼容其他调用方', '_closeGuideUndelivered');
  assert.ok(close.indexOf('ai.guideFloorEnded') > -1, '收口必须把状态行改写为「未送达」');
  assert.ok(close.indexOf('_guideMarker = null') > -1, '收口必须释放 marker（渲染模式解除的唯一真相源）');
  assert.ok(close.indexOf('_guideMode = false') > -1, '收口必须解除引导渲染模式');
});
