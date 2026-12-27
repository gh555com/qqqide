// ci/tests/deploy-restart-tolerance.test.js — 一键部署重启容忍回归守卫（2026-12-27）。
// 背景：一键 deploy = systemctl restart dgs（关停看门狗 ≤18s + 启动）→ 全站 ~20s 不可用：
//   nginx 回 502、在飞 SSE 连接被切断。旧客户端把 502 当「线路坏」→ 6 秒内切两次线路（两线同机，
//   切=空转+两次提示）就判「所有线路均未可达」把楼层 fatal；在飞流被切且已有正文 → 直接
//   _truncatedByError fatal。结果：每次部署，正在建楼的楼层几乎必中断。
// 现规则：502/503/504、传输层失败、流被切断(code 0) 在 40s 窗口内按「等待」处理（每 2.5s 原样
//   重试，不耗 retry/线路切换预算）；窗口耗尽落回原终态；成功即清锚；每层楼开头复位。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const GW = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-gateway.js'), 'utf8');
const LOOP = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-loop.js'), 'utf8');

test('网关：502/503/504 必须走部署容忍分支（先于 retry/线路切换）', () => {
  const s = GW.indexOf('if (!resp.ok) {');
  const e = GW.indexOf('// ★ 429 限流', s);
  assert.ok(s > -1 && e > s, '找不到 !resp.ok 代码段');
  const seg = GW.slice(s, e);
  assert.match(seg, /if \(!_isByok && ContentGateway\.HttpError\.isGatewayDown\(resp\.status\) && _gwRestartTolerate\(self\)\)/,
    '缺失 502/503/504 部署容忍拦截');
  assert.ok(seg.indexOf('retry = -1;') > -1, '容忍重试不得消耗 retry 预算');
  assert.ok(seg.indexOf('self._stopCtrl.signal.aborted') > -1, '容忍等待后必须查 Stop 守卫');
  // 必须在 retryable 分支之前拦截（否则先被 2s/4s 退避 + 线路切换吃掉）
  const retryableAt = GW.indexOf('if (ContentGateway.HttpError.isRetryable(resp.status) && retry < MAX_RETRIES)', s);
  assert.ok(retryableAt > s, '找不到 isRetryable 分支');
  assert.ok(GW.indexOf('_gwRestartTolerate(self)', s) < retryableAt,
    '部署容忍必须在 isRetryable 分支之前');
});

test('网关：传输层失败（非 HTTP 错误码）同样走部署容忍', () => {
  const s = GW.indexOf('var _isHttp2Like = msg.indexOf');
  assert.ok(s > -1, '找不到 _isHttp2Like 段');
  const seg = GW.slice(s, s + 1400);
  assert.match(seg, /if \(!_isByok && !self\._lastGatewayError && _gwIsTransportErr\(msg\) && _gwRestartTolerate\(self\)\)/,
    '缺失传输层失败部署容忍拦截（且须限定无 HTTP 错误码）');
});

test('网关：拿到完整响应必须清窗口锚（下次故障重新计时）', () => {
  const s = GW.indexOf('var _result = await self._parseSSE(');
  assert.ok(s > -1, '找不到 _parseSSE 调用');
  const seg = GW.slice(s, s + 900);
  assert.match(seg, /if \(self\._gwRestartSince && !_result\._truncatedByError\)/, '缺清锚守卫（截断响应不得清锚）');
  assert.match(seg, /self\._gwRestartSince = 0;/, '缺清锚');
});

test('agent-loop：在飞流被切断（code 0）走部署容忍重试，上游报错事件（code≠0）仍 fatal', () => {
  const s = LOOP.indexOf('if (response._truncatedByError) {');
  assert.ok(s > -1, '找不到 _truncatedByError 分支');
  const seg = LOOP.slice(s, s + 1500);
  assert.match(seg, /if \(!response\._sseErrorCode && _gwRestartTolerate\(self\)\)/,
    '缺 code 0 部署容忍守卫（不得吞掉上游真实错误事件）');
  const contAt = LOOP.indexOf('continue;', s);
  const fatalAt = LOOP.indexOf('self._floorFatal = true;', s);
  assert.ok(contAt > -1 && contAt < s + 1500, '容忍分支必须 continue 重试本间 house');
  assert.ok(fatalAt > contAt, 'fatal 必须留在容忍分支之后（窗口耗尽才判死）');
});

test('agent-loop：容忍窗口耗尽后不得再叠外层 net retry（防 40s×N）', () => {
  const s = LOOP.indexOf('// ★ 网络中断自动重试 (SSE droppage, 非 HTTP 错误码)');
  assert.ok(s > -1, '找不到网络重试段');
  const seg = LOOP.slice(s, s + 400);
  assert.match(seg, /if \(!self\._lastGatewayError && !_gwRestartExpired\(self\)\)/,
    '外层 net retry 必须受 _gwRestartExpired 约束');
});

test('agent-loop：每层楼开头复位窗口锚', () => {
  const s = LOOP.indexOf("self._exitReason = '';");
  const seg = LOOP.slice(s, s + 300);
  assert.match(seg, /self\._gwRestartSince = 0;/, '每层楼开头必须复位 _gwRestartSince');
});

test('容忍窗口与传输错误判定（执行真实辅助函数）', () => {
  const a = GW.indexOf('var GW_RESTART_TOLERANCE_MS');
  const b = GW.indexOf('// ═══ 上游等待可视化');
  assert.ok(a > -1 && b > a, '找不到部署容忍辅助函数段');
  const h = new Function(GW.slice(a, b) + '; return { TOL: GW_RESTART_TOLERANCE_MS, RETRY: GW_RESTART_RETRY_MS, tolerate: _gwRestartTolerate, expired: _gwRestartExpired, isTransport: _gwIsTransportErr };')();
  assert.ok(h.TOL >= 30000, '窗口必须覆盖 20s 重启 + 余量（当前 ' + h.TOL + 'ms）');
  assert.ok(h.RETRY >= 1000 && h.RETRY <= 5000, '重试间隔应在 1~5s（当前 ' + h.RETRY + 'ms）');
  const ag = {};
  assert.strictEqual(h.tolerate(ag), true, '首次调用应起锚并在窗口内');
  assert.ok(ag._gwRestartSince > 0, '起锚失败');
  assert.strictEqual(h.expired(ag), false, '刚起锚不应判耗尽');
  ag._gwRestartSince = Date.now() - (h.TOL + 1000);
  assert.strictEqual(h.tolerate(ag), false, '超窗后必须返回 false（落回原终态）');
  assert.strictEqual(h.expired(ag), true, '超窗后 _gwRestartExpired 必须为 true');
  assert.strictEqual(h.expired({}), false, '无锚不得判耗尽（普通网络重试照旧）');
  for (const m of ['Failed to fetch', 'Stream interrupted: network error', 'net::ERR_CONNECTION_REFUSED', 'connection reset by peer']) {
    assert.strictEqual(h.isTransport(m), true, '应判传输层失败: ' + m);
  }
  for (const m of ['No token', 'AI upstream returned 400', 'Server error (500)', '']) {
    assert.strictEqual(h.isTransport(m), false, '不得误判: ' + m);
  }
});
