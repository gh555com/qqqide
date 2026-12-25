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
  // 回填形式可以是「空框直接回填 / 已有草稿前置合并」，但原文必须真的进编辑条
  assert.ok(/\$input\.value = /.test(fin) && fin.indexOf('_gd.text') > -1, '未送达原文必须回填编辑条（禁静默丢失）');
  assert.ok(fin.indexOf('qqqideQoast') > -1, '未送达必须有显式提示（禁静默）');
});

test('引导：待确认期间连发必须并入（禁单槽覆盖 = 前一条原文静默丢失）', () => {
  // 工具执行 / 图片识别等待期间 pending 会停留数十秒，这段窗口里再发一条引导：
  // 旧实现 `this._guideMessage = message` 直接覆盖 → 前一条既没进会话、也没进 _guideUndelivered，
  // 楼层里那条「确认中...」永远等不到结果（无丢失提示、无回填）= 静默丢用户原话。
  const fn = seg(LOOP, 'AgentLoop.prototype.injectGuide = function', '// ★ 兜底：若 agent-context.js 未加载', 'injectGuide');
  assert.ok(/this\._guideMessage = this\._guideMessage \?/.test(fn), '注入必须并入已有待确认引导（两条进同一条确认）');
  assert.ok(!/^\s*this\._guideMessage = message;/m.test(fn), '禁再出现裸覆盖赋值');
});

test('引导：UI 必须检查 injectGuide 返回值（拒收走未送达，不假装成功）', () => {
  const tail = seg(UI, '// ★ 闸门兜底：agent 层拒收', 'saveQuestData(_gAg, _gFloorNum)', 'guide 注入尾段');
  assert.ok(tail.indexOf('injectGuide(guideText)') > -1, '保持唯一注入入口');
  assert.ok(/if \(!_gInjected\)/.test(tail), '拒收必须显式分支（禁无条件当作已送达）');
  assert.ok(tail.indexOf('_closeUndelivered()') > -1, '拒收必须走同一未送达收口（唯一实现）');
});

test('引导：确认回合在飞期间点停止 → 原文收口（不是超时，也不重复入会话）', () => {
  // 确认回合一开始就要把原文「转进 in-flight」——旧实现直接抹掉，await 期间原文只剩局部变量，
  // 用户此刻点 Stop → 收口机什么都看不到（#5：会话没有 / 输入框空 / 原因写成超时）
  const ackHead = seg(LOOP, '// ═══ 引导确认回合：不中断楼层', 'var _ackStart = Date.now();', '确认回合头');
  assert.ok(ackHead.indexOf('self._guideInFlight = { text: _guideText') > -1, '确认回合开始必须留 in-flight 记录');

  const close = seg(LOOP, 'AgentLoop.prototype._closeGuideUndelivered = function', '// 保留旧 abort() 兼容其他调用方', '_closeGuideUndelivered');
  assert.ok(close.indexOf('_guideInFlight') > -1, '未送达收口必须认 in-flight（只认 pending = 永远看不到）');
  assert.ok(/reason === 'user_stop'/.test(close), '原因必须按 abort 来源分流（禁写死）');
  assert.ok(close.indexOf('ai.guideUserStopped') > -1, '用户停止必须有「已停止」文案');

  const ackTail = seg(LOOP, 'var _ackResp = await self._callGateway(', 'var _guideMsg = { role:', '确认回合 await 之后');
  assert.ok(ackTail.indexOf('if (!self._guideInFlight)') > -1, '窗口已关闭必须直接退出（再入会话 = 回填一次 + 入会话一次 = 双份）');
  assert.ok(ackTail.indexOf('_abortedForGuide') > -1 && ackTail.indexOf('superseded guide kept in conversation') > -1, '被新引导中断时原文仍须保在会话里（禁静默丢）');
});

test('引导：确认回合正常返回 → 先入会话、再清 in-flight（不重复回填）', () => {
  const commit = seg(LOOP, "'[GUIDE] ' + _guideText, _injected: true", 'if (_ackResp && _ackResp.content)', '确认回合落会话');
  const iPush = commit.indexOf('self.conversation.push(_guideMsg)');
  const iClear = commit.indexOf('self._guideInFlight = null');
  assert.ok(iPush > -1, '原文必须以 user 消息永久入会话');
  assert.ok(iClear > iPush, '先入会话再清 in-flight（顺序反了 = 收口时误判未送达，同一句反复回填）');
});

test('引导：确认失败的原因按来源分流（网关错误 / 真超时 各不相同，13 语言齐全）', () => {
  const fail = seg(LOOP, '// 网络错误或其他异常 → 标记失败', 'onGuideAckDone()', '确认失败分支');
  assert.ok(fail.indexOf('_guideAckIsGwError') > -1, '网关错误必须按 _exitReason 判定（禁把 502 说成超时）');
  assert.ok(fail.indexOf('ai.guideAckGwFail') > -1 && fail.indexOf('ai.guideAckTimeout') > -1, '两条文案必须分开');
  const langs = ['en', 'ja', 'ko', 'de', 'fr', 'es', 'ru', 'ar', 'hi', 'vi', 'pt-BR', 'zh-tw'];
  for (const l of langs) {
    const j = JSON.parse(fs.readFileSync(path.join(R, 'server-app', 'locales', l + '.json'), 'utf8'));
    const ai = j.ai || {};
    for (const k of ['guideUserStopped', 'guideAckGwFail', 'guideAckTimeout', 'guideAckFail']) {
      assert.ok(typeof ai[k] === 'string' && ai[k].trim(), l + ' 缺 ai.' + k + '（禁中文回退）');
    }
  }
});

test('引导：被新引导打断的确认回合 → 原文回灌待确认槽（两条合一次确认，禁各成一条）', () => {
  // 旧实现把被 abort 的原文直接推入会话：上下文里有它、确认却永远没有（确认回合已死，之后无人补）——
  // 落盘视图上就是「一块引导永远没有绿条」（q577 f3 实锤）。正确口径 = 回灌置前，与新引导并成
  // 一条 [GUIDE]，下一轮一次确认覆盖两条（每条引导 = 一块 = 一次确认）。
  const ackTail = seg(LOOP, 'var _ackResp = await self._callGateway(', 'var _guideMsg = { role:', '确认回合 await 之后');
  assert.ok(/_sup \+ '\\n\\n' \+ self\._guideMessage/.test(ackTail), '被打断的原文必须回灌 _guideMessage 并置前（保持用户先后）');
  assert.ok(/if \(_sup && self\._guidePending && self\._guideMessage\)/.test(ackTail), '回灌必须设闸门（无人在等 → 才退回入会话）');
  assert.ok(ackTail.indexOf('superseded guide kept in conversation') > -1, '无人在等的兜底必须保留（语义不丢）');
});

test('引导：连发共用一块一行 + 准备期互斥（运行期形状 = 终稿形状）', () => {
  const CSS = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'index.html'), 'utf8');
  assert.ok(/\.msg-flow-guide-body\{[^}]*white-space:pre-wrap/.test(CSS), '引导正文必须保留换行（并块的唯一分隔手段）');

  // 准备期（视觉识别可达数分钟）互斥：并发两份 → 后点反而先注入（原文顺序反转），互改 marker
  const head = seg(UI, '$guideBtn.onclick = async function', 'async function _runGuideClick', 'guide 按钮闸门');
  assert.ok(head.indexOf('_guidePreparing') > -1, '准备期必须互斥（唯一在飞票）');
  assert.ok(head.indexOf("_limitQoast('guide-busy')") > -1, '拒收必须可见提示（禁静默吞点击）');
  assert.ok(head.indexOf('getInputText') === -1, '互斥必须在消费编辑条之前（零消费）');

  const body = seg(UI, 'async function _runGuideClick', 'function _debounceSaveQueue', 'guide 主体');
  assert.ok(body.indexOf('_guideMarker.isConnected') > -1, '并块判据 = 上一条 marker 还活着（未确认）');
  assert.ok(body.indexOf("createTextNode('\\n\\n' + text)") > -1, '本条正文必须以文本节点追加（禁 innerHTML 拼接）');
  assert.ok(/if \(_prevBlk\) \{[\s\S]*?_gNote = null;/.test(body), '并块时不得改写上一条的行内小字（真值属上一条）');
});

test('引导：未送达回填不覆盖用户已有草稿（禁静默丢原话）', () => {
  const fin = seg(PIPE, '// ★ 未送达引导交还用户', '// ★ 楼层尘埃落定音效', 'pipeline finally 回填块');
  assert.ok(fin.indexOf('_gcDraft') > -1, '已有草稿时不得覆盖（与原文合并，两者都不丢）');
  assert.ok(fin.indexOf('ai.guideUserStopped') > -1, '提示文案必须随 reason 走（停止 ≠ 楼层结束）');
});

test('引导：楼层内状态行必须收口（禁「确认中...」永挂成假死）', () => {
  const close = seg(LOOP, 'AgentLoop.prototype._closeGuideUndelivered = function', '// 保留旧 abort() 兼容其他调用方', '_closeGuideUndelivered');
  assert.ok(close.indexOf('ai.guideFloorEnded') > -1, '收口必须把状态行改写为「未送达」');
  assert.ok(close.indexOf('_guideMarker = null') > -1, '收口必须释放 marker（渲染模式解除的唯一真相源）');
  assert.ok(close.indexOf('_guideMode = false') > -1, '收口必须解除引导渲染模式');
});
