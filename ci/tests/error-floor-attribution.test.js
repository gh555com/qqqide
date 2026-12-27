// ci/tests/error-floor-attribution.test.js — 中断错误落盘的楼层归因回归守卫（2026-12-27）。
// 背景（q478 f134）：引导原文带词库词 → 入站 400；同一时刻网关对 HTTP 400 置了终态旗
//   _sendTerminated=true。① auto-repair 三条 continue 分支没清旗 → 修复白做、循环立刻退出；
//   ② 兜底句又无条件覆盖 _lastGatewayMessage → 真因 400 被吞成「楼层异常中断」。
//   ③ onError / 停滞终止的 _error 会话消息 _floor 写的是「当前楼层」，而红框数据写的是
//   「origin 楼层」→ 重启后红框搬家 + 恢复成功后永不回收（同「恢复文案串旧楼层」一类）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const LOOP = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-loop.js'), 'utf8');
const PIPE = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');

test('auto-repair：三条修复分支 continue 前必须清 _sendTerminated', () => {
  const s = LOOP.indexOf('// 自动修复（分类真理源：ContentGateway.HttpError.isAutoRepairable）');
  const e = LOOP.indexOf('// ★ auto-repair 不适用或已尝试', s);
  assert.ok(s > -1 && e > s, '找不到 auto-repair 代码段');
  const seg = LOOP.slice(s, e);
  const resets = seg.match(/self\._sendTerminated = false;/g) || [];
  assert.ok(resets.length >= 3,
    '推理/孤儿/弹组三条修复分支各自 continue 前都要清 _sendTerminated（当前 ' + resets.length + ' 处）');
});

test('引导确认失败：可恢复错误必须清 _sendTerminated（不得带走整层）', () => {
  const s = LOOP.indexOf("self._log('⚡ guide ack round: '");
  const e = LOOP.indexOf('// 确认回合结束 → 恢复被延迟的最终回复（若有）', s);
  assert.ok(s > -1 && e > s, '找不到引导确认回合代码段');
  const seg = LOOP.slice(s, e);
  assert.match(seg, /if \(self\._sendTerminated && \(self\._lastGatewayError === 0 \|\| self\._lastGatewayError === 400 \|\| self\._lastGatewayError === 422\)\)/,
    '确认失败分支缺「清 _sendTerminated」守卫（402/401 终端态不在其列）');
});

test('兜底句不得覆盖真因：_lastGatewayMessage 非空时保留', () => {
  const s = LOOP.indexOf('// 不应到达这里，但兜底');
  assert.ok(s > -1, '找不到循环兜底段');
  const seg = LOOP.slice(s, s + 400);
  assert.ok(seg.indexOf('if (!self._lastGatewayMessage)') > -1,
    '兜底句仍无条件覆盖 _lastGatewayMessage（400/网络真因被吞成「楼层异常中断」）');
});

test('onError：_error 会话消息的 _floor 必须与红框同号（_errFloorNum）', () => {
  const s = PIPE.indexOf('var _errFloorNum = agent._recoveryOriginFloor || agent._currentFloorNum;');
  assert.ok(s > -1, '找不到 onError 的楼层归因变量');
  const seg = PIPE.slice(s, s + 700);
  assert.match(seg, /agent\.errLog\(_errFloorNum\)\.push/, '红框数据写入变了');
  assert.match(seg, /_floor: _errFloorNum,/, '会话 _error 消息仍写 _currentFloorNum（重启后红框搬家）');
  assert.ok(!/_floor: agent\._currentFloorNum,/.test(seg), '回潮：_error 消息 _floor 又写当前楼层');
});

test('停滞终止：_error 会话消息的 _floor 必须与 errLog 同号（_capErrFloor）', () => {
  assert.match(PIPE, /agent\.conversation\.push\(\{ role: 'assistant', content: _capReason, _error: true, _floor: _capErrFloor, _errorTime: _capTs \}\);/,
    '停滞终止的 _error 消息 _floor 必须用 _capErrFloor');
});
