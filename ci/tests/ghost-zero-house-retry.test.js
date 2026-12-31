// ci/tests/ghost-zero-house-retry.test.js — 「零房死楼回归」守卫（2026-12-31 · q297 f150→f151 实锤）。
// 事故：f150 中途 504 死 → 继续任务开恢复楼 f151（0 房）→ f151 也 504 死（0 房）→ 再点继续任务：
//   _retrySameFloor 的 forceFloorNum 取了 _recoveryOriginFloor（仍钉在 150）→ 把**已完成**的
//   旧楼层 f150 整层重跑（0.28 ge + 15 分钟），而建过号的 f151 从此没人再写，沉成
//   「末层 = 0 房 + floorFatal」幽灵：任何面板 restore 都按末层判整任务死胡同 →
//   已完成的 f150 后面凭空长出红框「继续任务 http_504」（用户读作「成果凭空没了」）。
// 三道守卫：① 同层重试的目标层 = 当前这栋零房死楼（不是 origin）
//           ② restore 的 fatal 分支把 per-floor 字段（_houses/费用）换到 fatal 层自己的数据
//           ③ loadAllFloors 对「末层 0 房 fatal + 前一层后来被重存过」的幽灵层自愈归档
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const PANEL = path.join(R, 'server-app', 'ai-panel');
const SEND = fs.readFileSync(path.join(PANEL, 'panel-send.js'), 'utf8');
const FLOOR = fs.readFileSync(path.join(PANEL, 'panel-floor.js'), 'utf8');
const QS = fs.readFileSync(path.join(PANEL, 'quest-store.js'), 'utf8');

test('同层重试的目标层 = 当前零房死楼（不是红框归属 origin）', () => {
  const i = SEND.indexOf('async function _retrySameFloor(questId, agent, linkEl) {');
  assert.ok(i > 0, '_retrySameFloor 缺失/形态变更');
  const body = SEND.slice(i, SEND.indexOf('\n}\n', i));
  assert.match(body, /var _retryFloor = agent\._currentFloorNum \|\| _originFloor;/,
    '同层重试缺「目标层 = 当前楼层」锚点');
  assert.match(body, /forceFloorNum: _retryFloor,/,
    'forceFloorNum 未用 _retryFloor（目标层）');
  assert.ok(!/forceFloorNum: _originFloor/.test(body),
    '回潮：同层重试又打回 origin → 把上一栋已完成旧楼层整层重跑，恢复楼沉成零房幽灵');
});

test('restore 的 fatal 分支：per-floor 字段跟着换到 fatal 层（否则 0 房死楼背着上一层 17 间房）', () => {
  const i = FLOOR.indexOf('// ★ fatal 态持久化恢复：最后一层楼 floorFatal → 死胡同模式');
  assert.ok(i > 0, '找不到 fatal 态持久化恢复段');
  const seg = FLOOR.slice(i, i + 2200);
  assert.match(seg, /ag\._houses = \(_lfData\.houses \|\| \[\]\)\.slice\(\);/,
    'fatal 层换血缺失：_houses 会留着上一层的数据 → _is0House=false → 继续任务不开同层重试');
  assert.match(seg, /ag\._floorCostWge = _lfData\.costWge \|\| 0;/,
    'fatal 层换血：_floorCostWge 未跟着换');
});

test('loadAllFloors：幽灵零房死楼自愈（指纹窄：末层 0 房 fatal + 前一层后来被重存）', () => {
  assert.match(QS, /★ 幽灵零房死楼自愈/,
    'loadAllFloors 缺幽灵零房死楼自愈块');
  assert.match(QS, /_ghD\.floorFatal && !\(_ghD\.houses && _ghD\.houses\.length\)/,
    '自愈指纹缺「末层 0 房 fatal」判据');
  assert.match(QS, /_ghP\.houses && _ghP\.houses\.length && !_ghP\.floorFatal/,
    '自愈指纹缺「前一层有房且非 fatal」判据');
  assert.match(QS, /\(_ghP\.savedAt \|\| 0\) > \(_ghD\.savedAt \|\| 0\)/,
    '自愈指纹缺「前一层 savedAt 比幽灵层新」判据（= 前一层被重跑过）');
  assert.match(QS, /_ghTrash = _rootDir \+ '\/_qqq\/quests\/\.trash\/' \+ _ghQName;/,
    '幽灵层必须归档到 .trash（可还原），禁硬删');
  assert.match(QS, /_invalidateFloorEntry\(questId, _ghNum\);/,
    '归档后未失效该层的路径缓存/清单');
});
