// ci/tests/dbusy-vision-fail.test.js — D 线并发满（429 D_BUSY）收敛 + 识图失败不静默的回归守卫（2026-12-30）。
// 背景：① D 线 429 D_BUSY 旧实现被当普通 429 → 换 key + 4 轮退避 × 每轮服务端再排 60s
//   → 最坏 5 分 22 秒静默等待，最后只印通用「请求过于频繁」；
//   ② 识图失败（含 D 线繁忙）只进日志，_analyzeImages 把它跳过 → 模型与用户都以为图被看过。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const GW = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-gateway.js'), 'utf8');
const LOOP = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-loop.js'), 'utf8');
const VISION = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-vision.js'), 'utf8');

test('网关：429 D_BUSY 单独分支，先于通用 429 换 key / 退避', () => {
  const s = GW.indexOf("_json.code === 'D_BUSY'");
  assert.ok(s > -1, '缺 429 D_BUSY 分支');
  const generic = GW.indexOf("if (!_isByok && resp.status === 429 && _keyRotations < MAX_KEY_ROTATIONS", s);
  assert.ok(generic > s, 'D_BUSY 分支必须位于通用 429 分支之前（否则先被换 key / 退避吃掉）');
  const seg = GW.slice(s, generic);
  assert.match(seg, /_dBusyTried < 1/, '必须只补一次重试');
  assert.match(seg, /retry = -1;/, '补重试不得消耗常规 retry 预算');
  assert.match(seg, /_exitReason = 'd_busy'/, '第二次仍满 = 楼层终态');
  assert.match(seg, /_sendTerminated = true/, '终态必须置 _sendTerminated');
  assert.match(seg, /_lastGatewayMessage = _serverMsg \|\|/, '终态文案必须优先用服务端原文');
});

test('识图失败不再静默：_visionFailed 收集 + agent-loop 拼进视觉段告知模型', () => {
  assert.match(VISION, /self\._visionFailed = \[\]/, '_analyzeImages 必须复位 _visionFailed');
  assert.match(VISION, /self\._visionFailed\.push\(\{ id: r\.id, error: _verr \}\)/, '失败图必须进 _visionFailed');
  assert.match(VISION, /failInfo\) \{/, '_callVision 必须接收 failInfo 出参');
  assert.match(VISION, /_fail\(pollResult\.error\)/, '服务端终态 error 原文必须透传（如「D 线当前繁忙」）');
  assert.match(LOOP, /VISION ANALYSIS FAILED/, 'agent-loop 必须把失败拼进视觉段告知模型');
  assert.match(LOOP, /self\._visionFailed && self\._visionFailed\.length > 0/, 'agent-loop 必须判 _visionFailed');
});
