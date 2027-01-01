// ci/tests/stream-flag-leak.test.js — 「强制结算后发不出消息」回归守卫（q598 f40 实锤）。
//
// 事故链（2027-01-01 18:00→18:08）：
//   ① 工具卡死（run_command 的 spawn 不返回）→ 用户 18:06:07 点 Stop
//   ② qz 按 tag 杀只调 killTree()（绕开统一裁决机）→ 进程没退干净 = 没有人 resolve → send 永不收尾
//   ③ 10s 后 `_stopHealFire` 强制结算：只 `setStreaming(false)`（那只刷按钮）→ `agent._streaming` 还挂着 true
//   ④ 该任务从此「state=idle 而 _streaming=true」→ 之后每次发送都在 `_executeSend` 的流式闸门里静默 return
//      （气泡已上屏、楼层不开、连 toast 都没有）= 用户看到的「发消息没有任何反应」。
//
// 守卫四处：① 强制结算同批落流式旗 + 世代 +1
//          ② 流式闸门遇陈旧旗（state 已非 sending/stopping）就地自愈放行，不再静默吞
//          ③ 发送世代 guard：被作废的发送迟到醒来不得收口（while / gateway / tool / finally）
//          ④ shell 按 tag 杀命令必须走统一裁决机 killNow（killReason/验活/3s 落定）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const PIPE = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');
const LOOP = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-loop.js'), 'utf8');
const QZ = fs.readFileSync(path.join(R, 'shell', 'qz-spawn.ts'), 'utf8');

function body(src, from, to) {
  const i = src.indexOf(from);
  assert.ok(i >= 0, '定位失败：' + from);
  const j = src.indexOf(to, i + from.length);
  assert.ok(j > i, '定位失败（尾）：' + to);
  return src.slice(i, j);
}

test('stream-leak: 10s 强制结算必同批落流式旗 + 世代 +1', () => {
  const heal = body(PIPE, 'function _stopHealFire(_ag) {', '\n}\n');
  assert.match(heal, /_ag\._streaming = false;/, '_stopHealFire 没清 _streaming（该任务永久 streaming=true → 之后发什么都静默吞）');
  assert.match(heal, /_ag\._sendGen = \(_ag\._sendGen \|\| 0\) \+ 1;/, '_stopHealFire 没作废这次发送（世代未 +1）');
  // 顺序铁律：清旗必须在保存/刷按钮之前（落盘的快照才是 _streaming:false）
  const iClear = heal.indexOf('_ag._streaming = false;');
  const iSave = heal.indexOf('_saveAgentQuestData');
  assert.ok(iSave < 0 || iClear < iSave, '清 _streaming 必须在落盘之前（否则 all.json 仍写 _streaming:true）');
});

test('stream-leak: 流式闸门遇陈旧旗就地自愈（不再静默吞消息）', () => {
  const gate = body(PIPE, 'if (agent._streaming && !_isCompress) {', 'agent._lastUserMsg = content');
  assert.match(gate, /agent\._streaming = false;/, '陈旧 _streaming 未自愈（发送照旧被静默吞）');
  assert.match(gate, /STREAM-FLAG stale cleared/, '自愈无留痕（下次无法定位）');
  // sending / stopping 已在上面两道闸门拦下（那里才有 toast）→ 走到这里必然没楼在跑，故可安全自愈
  assert.ok(gate.indexOf('return;') < 0, '自愈路径不得 return（要放行本次发送）');
});

test('stream-leak: 发送世代 guard —— 被作废的发送迟到醒来不得收口', () => {
  assert.match(PIPE, /agent\._sendGen = \(agent\._sendGen \|\| 0\) \+ 1;\s*\n\s*var _mySendGen = agent\._sendGen;/, '_executeSend 未登记本次发送世代');
  assert.match(PIPE, /if \(agent && \(agent\._sendGen \|\| 0\) !== _mySendGen\) \{ return; \}/, '_executeSend finally 缺世代守卫（迟到的收尾会踩新楼层）');
  assert.match(LOOP, /var _sendGenAtStart = self\._sendGen \|\| 0;/, 'send() 未快照世代');
  assert.match(LOOP, /while \(maxIterations-- > 0 && !self\._sendTerminated && self\._stopState === 'sending' && \(self\._sendGen \|\| 0\) === _sendGenAtStart\) \{/, 'while 判据缺世代守卫');
  assert.match(LOOP, /if \(\(self\._sendGen \|\| 0\) !== _sendGenAtStart\) \{ self\._log\('■ stale send dropped after gateway/, 'gateway await 之后缺世代守卫');
  assert.match(LOOP, /if \(\(self\._sendGen \|\| 0\) !== _sendGenAtStart\) \{ self\._log\('■ stale send dropped after tool exec/, '工具 await 之后缺世代守卫（迟到结果会写进新楼层的会话）');
  assert.match(LOOP, /if \(\(self\._sendGen \|\| 0\) === _sendGenAtStart\) \{\s*\n\s*\/\/ ★ 楼层收口 = 引导窗口关闭/, 'send() finally 缺世代守卫（transition 会把新楼层打回 idle）');
});

test('stream-leak: shell 按 tag 杀命令必须走统一裁决机 killNow（绕开 = 杀不掉就永挂）', () => {
  assert.match(QZ, /_liveSpawnTags\.set\(brief\.tag, \(\) => \{ cancelledByTag = true; killNow\('user'\); \}\);/, 'nodeTier 的 tag 杀没走 killNow（旧实现 killTree() 绕开 3s 验活/落定）');
  assert.ok(!/_liveSpawnTags\.set\(brief\.tag, \(\) => \{ cancelledByTag = true; killTree\(\); \}\)/.test(QZ), 'nodeTier tag 杀回潮到 killTree()');
  // ghrun 路径同款 3s 兜底（杀不掉也要 finish）
  const g = body(QZ, "killGhrun();", '}, 3000);');
  assert.match(g, /killReason: 'user'/, 'ghrun tag 杀缺 3s 落定兜底');
});
