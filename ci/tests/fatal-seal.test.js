// ci/tests/fatal-seal.test.js — 「封顶红框 ⇒ 同批退出 fatal」回归守卫。
// 事故（2026-12-13 q508·三次 503 重试耗尽）：0-house 重试 3 次用尽后，_retrySameFloor 把红框封顶
//   （删掉唯一的恢复入口「继续任务」），却把 _stopState 留在 fatal。fatal 的唯一语义是
//   「只能由红框继续任务恢复」——入口刚被删，闸门却拦下一切新消息并提示去点那个不存在的链接：
//   用户既发不出消息，也不是在停任何东西（屏幕上只有一枚 Send），唯一出口是重启窗口
//   （重启之所以能救：capped 只在内存，恢复盘上的 floorFatal 会把链接重新渲染出来）。
// 守卫：封顶（放弃该楼层）与退出 fatal 必须是同一次原子收口——否则 fatal 就成了没有出口的死胡同。
// ★ 2026-12-13 二次加固（穷举收口）：封顶不是唯一入口消失路径。真正的不变式是
//   「fatal ⟺ 至少有一个仍可点的恢复入口」，判据只能有一份（_fatalEntryOf），按钮字面、
//   发送闸门、封顶收口三处同源；任何一处各写一套判定 = 死锁换一种形状再来一遍。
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

function bodyOf(src, headerLine) {
  const i = src.indexOf(headerLine);
  assert.ok(i > 0, headerLine + ' 缺失/形态变更');
  return src.slice(i, src.indexOf('\n}\n', i));
}

test('seal: _sealFatalToIdle 存在且把 fatal 彻底退干净', () => {
  const body = bodyOf(SEND, 'function _sealFatalToIdle(agent, why) {');
  assert.match(body, /agent\.setStopState\('idle'\)/, '收口未退出 fatal（状态表 fatal → idle）');
  assert.match(body, /agent\._floorFatal = false/, '收口未清 _floorFatal');
  assert.match(body, /agent\._recoveryOriginFloor = 0/,
    '收口未清恢复归属（残留 origin 会让下一层楼的错误记到旧楼层）');
  assert.match(body, /agent\._recoveryRetryCount = 0/,
    '收口未作废重试预算（下一栋死楼的第一次重试会立刻判耗尽）');
  // ★ 穷举发现的残留面：恢复期标记不归零，下一栋楼会被当成「恢复中」/下一句话被标成系统消息
  assert.match(body, /_deferRenderUntilHouse1 = false/,
    '收口未清 _deferRenderUntilHouse1（红框会只画 █ 光块、拒建继续任务链接）');
  assert.match(body, /agent\._isRecovery = false/,
    '收口未清 _isRecovery（用户下一条普通消息会被标成 _system：不进气泡、不算原话）');
  assert.match(body, /agent\._inRecoverySend = false/, '收口未清 _inRecoverySend');
  assert.match(body, /agent\._recoveryLinkEl = null/, '收口未清恢复链接引用');
  assert.match(body, /agent\._streaming = false/, '收口未停流式态');
});

test('seal: 0-house 重试耗尽分支 = 封顶 + 同批退出 fatal，且不复活僵尸链接', () => {
  const i = SEND.indexOf('async function _retrySameFloor(questId, agent, linkEl) {');
  assert.ok(i > 0, '_retrySameFloor 缺失/形态变更');
  const body = SEND.slice(i, SEND.indexOf('agent._recoveryRetryCount++;', i));
  const cap = body.indexOf('_capRecoveryLink(agent, _originFloor)');
  const seal = body.indexOf("_sealFatalToIdle(agent, 'retry_exhausted')");
  assert.ok(cap > 0, '耗尽分支未封顶红框');
  assert.ok(seal > cap,
    '封顶后未退出 fatal → 入口已删而闸门仍拦一切新消息（q508 死锁回潮：唯一出口只剩重启窗口）');
  assert.ok(body.indexOf('_finishRecovery(') < 0,
    '耗尽分支又调了 _finishRecovery：它会把链接重新插回已封顶的红框（僵尸入口，点了只会早退）');
});

test('seal: 两个「放弃红框」的收口机同语义（Stop 封顶 / 重试耗尽 / 无入口自愈）', () => {
  // _capRedBoxAndSeal（用户点 Stop 放弃红框）必须走同一台收口机，禁手敲字段
  const bodyA = bodyOf(SEND, 'function _capRedBoxAndSeal() {');
  assert.match(bodyA, /_sealFatalToIdle\(ag, 'user_stop'\)/,
    'Stop 封顶未走唯一收口机（手敲字段必漏：重试预算/渲染闸门/恢复标记）');
  // 封顶函数的两个出口都必须做「无入口即收口」
  const capBody = bodyOf(SEND, 'function _capRecoveryLink(agent, floorNum) {');
  const seals = capBody.match(/_sealIfNoEntry\(agent, /g) || [];
  assert.ok(seals.length >= 2,
    '封顶函数只有 ' + seals.length + ' 处无入口收口（应为 2：早退分支 + 正常封顶出口）');
});

test('seal: 无入口自愈器存在且只在 fatal 时动作', () => {
  const body = bodyOf(SEND, 'function _sealIfNoEntry(agent, why) {');
  assert.match(body, /_stopState === 'fatal'/, '自愈器必须只处理 fatal（其它态零动作）');
  assert.match(body, /_fatalEntryOf\(agent\)/, '自愈器必须用唯一判据');
  assert.match(body, /_sealFatalToIdle/, '自愈器必须调用唯一收口机');
});

test('seal: 按钮字面与发送闸门共用同一判据（禁第二套 fatal 判定）', () => {
  const btn = bodyOf(RENDER, 'function _sendBtnTruth() {');
  assert.match(btn, /_fatalEntryOf\(_ag\)/,
    '按钮字面未走唯一判据 _fatalEntryOf（与闸门分叉即死锁：字面 Send 却被拦 / 字面 Stop 点不动）');
  assert.ok(btn.indexOf('_questErrorState[_fn].capped') < 0,
    '按钮字面里又出现自写的 uncapped 扫描（第二套判据 = 分叉源）');

  const gate = bodyOf(INPUT, 'function _sendGateCode(_qidIn, _inChain) {');
  assert.match(gate, /_fatalEntryOf\(_agGate\)/, '闸门未走唯一判据 _fatalEntryOf');
  assert.match(gate, /_sealFatalToIdle\(_agGate, 'gate_no_entry'\)/,
    '闸门遇到「fatal 但无入口」未自愈退 fatal（拦下并提示去点不存在的链接 = 直接死锁）');
});

test('seal: 恢复失败/成功都清掉恢复标记（_isRecovery 不得泄漏到下一条用户消息）', () => {
  const body = bodyOf(SEND, 'function _finishRecovery(linkEl, agent, succeeded) {');
  assert.match(body, /agent\._isRecovery = false/, '恢复收尾未清 _isRecovery');
  assert.match(body, /agent\._inRecoverySend = false/, '恢复收尾未清 _inRecoverySend');
  assert.match(body, /agent\._recoveryRetryCount = 0/,
    '恢复成功后未复位重试预算（下一栋死楼的可用次数会被上一栋吃掉）');
});

test('seal: 红框数据不再按 DOM 存在性反向清理（state 是真理源）', () => {
  const body = bodyOf(SEND, 'function _renderAllErrorBoxes(agent) {');
  assert.ok(body.indexOf('agent._questErrorState = _newState') < 0,
    '仍在按 DOM 存在性删除 error state：卡不在池里时会回退前台卡 → 把后台任务的红框数据整个抹掉');
});

test('seal: 重试预算按「每栋死楼 3 次」计（计数点唯一 + 新归属复位）', () => {
  const body = bodyOf(SEND, 'async function _retrySameFloor(questId, agent, linkEl) {');
  const inc = body.match(/agent\._recoveryRetryCount\+\+/g) || [];
  assert.equal(inc.length, 1, '重试计数点必须唯一（实际 ' + inc.length + ' 处）：漏计 = 永不收口，多计 = 提前封顶');
  const start = bodyOf(SEND, 'function _startRecovery(questId, agent, linkEl) {');
  assert.match(start, /agent\._recoveryRetryCount = 0/,
    '确立新恢复归属时未复位预算（quest 终身 3 次 → 新死楼点一次就判耗尽）');
});
