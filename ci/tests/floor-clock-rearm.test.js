// ci/tests/floor-clock-rearm.test.js — 楼层电子钟「续建不再冻结」守卫。
//
// 事故现场（客户实锤）：点「继续任务」后，az 区时间饼图左边那个电子钟停在中断那一刻（如 8m），
// 楼其实在正常建；建完的那一瞬间由 8m 直接跳到总时长（如 32m）。饼图同时定住。
//
// 根因有两条，都在「续建计时」这条链上，且都能在磁盘上找到证据：
//   ① 中断时 onError → stopFloorTimer 给这一层写了一条含 finishedAt 的计时记录；
//      续建沿用同一楼层号 → _healFinishedFloorClocks（3s 巡检）把正在走字的钟当死楼：
//      涂黑 + 钉 _floorDoneTs + 写回旧时长；秒针 tick 见钉即 continue → 从此不再走字。
//      （磁盘证据：q508 f37/f39/f43/f44/f45、q532 f3、q482 f12、q293 f32 同一楼层号各有 2~4 条完结记录。）
//   ② 「继续任务」建新楼层（N-house 路径）时 _floorStartPerf 沿用旧楼基准 → 新楼一出生就背着旧楼时长。
//      （磁盘证据：4 个任务共 16 例「后一层开始早于前一层结束」，重叠量恒等于前一层时长，
//        如 q508 f41 9.5m→f42 15.0m、q263 f233/f234/f235 = 33.0/33.5/34.6m。）
//
// 本测试钉四件事：
//   ① _invalidateFinishedRecords：一层楼 = 一条计时记录；重新开建时旧完结记录必须作废（幂等）。
//   ② _floorIsBuilding：在建判据唯一实现（活楼归秒针独占）。
//   ③ 巡检必须先问在建判据，再才可能改写字幕（顺序错 = 钟又被钉死）。
//   ④ 起楼处：拔钉整集、基准归属绑定楼层号、空档不计入在建时长。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const PANEL = path.join(R, 'server-app', 'ai-panel');
const CLOCK = fs.readFileSync(path.join(PANEL, 'panel-clock.js'), 'utf8');

function slice(src, from, to) {
  const i = src.indexOf(from);
  assert.ok(i > 0, '定位失败：' + from);
  const j = src.indexOf(to, i);
  assert.ok(j > i, '定位失败（尾）：' + to);
  return src.slice(i, j);
}

// ── 把真源码里的两个判据函数搬进 Node 执行（测的是真源码，不是抄一份）──
const SRC_BUILD = slice(CLOCK, 'function _floorIsBuilding(ag, fNum, card) {', '// ═══ 作废本层楼');
const SRC_INVALIDATE = slice(CLOCK, 'function _invalidateFinishedRecords(ag, floorNum) {', '\n// 收官变黑');
// eslint-disable-next-line no-new-func
const API = new Function('"use strict";\n' + SRC_BUILD + '\n' + SRC_INVALIDATE +
  '\nreturn { _floorIsBuilding: _floorIsBuilding, _invalidateFinishedRecords: _invalidateFinishedRecords };')();
const _floorIsBuilding = API._floorIsBuilding;
const _invalidateFinishedRecords = API._invalidateFinishedRecords;

function makeAgent(over) {
  const ag = {
    _currentFloorNum: 0,
    _stopState: 'idle',
    _floorTimings: [],
    _log: [],
    _writeFileLog: function (m) { this._log.push(m); }
  };
  for (const k in (over || {})) ag[k] = over[k];
  return ag;
}

// ═══ ① 一层楼 = 一条计时记录 ═══
test('clock: 作废旧完结记录 —— 同层的重试记录全部清掉，别的楼层与未完结记录不动', () => {
  const ag = makeAgent({
    _floorTimings: [
      { floorIndex: 1, durationMs: 60000, finishedAt: '2026-12-13T01:00:00.000Z' },
      { floorIndex: 2, durationMs: 480000, finishedAt: '2026-12-13T01:08:00.000Z' },
      { floorIndex: 2, durationMs: 30000, finishedAt: '2026-12-13T01:10:00.000Z' },
      { floorIndex: 3 }   // 无 finishedAt = 未完结记录（理论上不该有，但不得被当成完结删掉）
    ]
  });
  const dropped = _invalidateFinishedRecords(ag, 2);
  assert.ok(dropped, '应返回被作废的记录');
  assert.equal(dropped.finishedAt, '2026-12-13T01:10:00.000Z', '应返回该楼层最后一条（最近一次中断）');
  assert.deepEqual(ag._floorTimings.map(r => r.floorIndex), [1, 3], '只删本楼层号，别的楼层不得被波及');
  assert.equal(ag._log.length, 1, '作废必须留痕（禁静默）');
});

test('clock: 作废旧记录是幂等的 —— 重复 resume（跨面板重建/切换）不会重复扣减', () => {
  const ag = makeAgent({ _floorTimings: [{ floorIndex: 4, durationMs: 1000, finishedAt: '2026-12-13T01:00:00.000Z' }] });
  assert.ok(_invalidateFinishedRecords(ag, 4), '第一次应作废');
  assert.equal(_invalidateFinishedRecords(ag, 4), null, '第二次必须返回 null（否则空档会被重复推掉）');
  assert.deepEqual(ag._floorTimings, [], '不得反复重建记录');
});

test('clock: 非法/空入参不得抛也不得建条目', () => {
  for (const bad of [0, -1, NaN, null, undefined]) {
    assert.equal(_invalidateFinishedRecords(makeAgent(), bad), null, '楼层号 ' + String(bad) + ' 应零动作');
  }
  assert.equal(_invalidateFinishedRecords(null, 3), null, '无 agent 应零动作');
  const ag = makeAgent();
  assert.equal(_invalidateFinishedRecords(ag, 3), null);
  assert.deepEqual(ag._floorTimings, [], '空表不得长出条目');
});

// ═══ ② 在建判据（唯一实现）═══
test('clock: 在建判据 —— agent 状态是必要条件（卡片标记泄漏不得关死巡检）', () => {
  // 单信 card.buildingFloor = 一旦它泄漏未清，巡检对这一层就永久不干活
  const idle = makeAgent({ _currentFloorNum: 9, _stopState: 'idle' });
  assert.equal(_floorIsBuilding(idle, 5, { buildingFloor: 5 }), false, 'agent 没开工时不得因卡片标记就判在建');
  const live = makeAgent({ _currentFloorNum: 9, _stopState: 'sending' });
  assert.equal(_floorIsBuilding(live, 5, { buildingFloor: 5 }), true, 'agent 在发送 + 卡片同一层 = 在建（_currentFloorNum 尚未更新那一瞬）');
  assert.equal(_floorIsBuilding(live, 6, { buildingFloor: 5 }), false, '别的楼层号不吃这张卡的建楼标记');
});

test('clock: 在建判据 —— 后台/跨面板靠 agent 自身状态（无 card 也能判）', () => {
  for (const st of ['sending', 'streaming', 'stopping']) {
    const ag = makeAgent({ _currentFloorNum: 7, _stopState: st });
    assert.equal(_floorIsBuilding(ag, 7), true, st + ' 且楼层号一致 = 在建');
    assert.equal(_floorIsBuilding(ag, 8), false, st + ' 但楼层号不符 = 不是这一层在建');
  }
  for (const st of ['idle', 'done', 'fatal']) {
    const ag = makeAgent({ _currentFloorNum: 7, _stopState: st });
    assert.equal(_floorIsBuilding(ag, 7), false, st + ' 态不得被当成在建（否则收官巡检永远不干活）');
  }
  assert.equal(_floorIsBuilding(null, 1), false);
  assert.equal(_floorIsBuilding(makeAgent(), 0), false);
});

// ═══ ③ 巡检顺序：先问在建，再写字幕 ═══
test('clock: 收官巡检必须先判在建 —— 改写字幕的语句不得出现在判据之前', () => {
  const body = slice(CLOCK, 'function _healFinishedFloorClocks() {', '\nif (typeof window !== \'undefined\') {');
  const guard = body.indexOf('if (_floorIsBuilding(ag, Number(fKey), card)) continue;');
  const write = body.indexOf("el._clockBlock.className = 'msg-ai-clock';");
  assert.ok(guard > 0, '巡检丢了在建判据（活楼会被当成死楼涂黑钉死）');
  assert.ok(write > guard, '在建判据必须排在一切改写字幕之前（顺序倒置 = 钟再次被钉死）');
  // 注意：`className ===` 不是写入（会把判据算成写入），所以只数赋值形态
  assert.equal((body.match(/el\._clockBlock\.className\s*=\s*'/g) || []).length, 1, '巡检里出现了第二处字幕写入');
});

// ═══ ④ 起楼处：拔钉整集 / 基准归属 / 空档不计时 ═══
test('clock: 起楼必须整集拔掉收官钉（旧实现只拔了入参那一个元素）', () => {
  const body = slice(CLOCK, 'function startFloorTimer(aiDiv, ag, resume) {', 'ag._xPieShown = false;');
  const loop = body.slice(body.indexOf('for (var _e0 = 0; _e0 < _els0.length; _e0++) {'));
  assert.match(loop, /_el0\._floorDoneTs = 0;/, '多目标初绘未清完结钉（漏掉的副本永久停在旧值）');
  assert.ok(loop.indexOf('_el0._floorDoneTs = 0;') < loop.indexOf('if (!_el0._clockBlock) continue;'),
    '拔钉必须先于“无钟表副本跳过”判断（否则无钟副本的钉残留）');
  // 钉是秒针的唯一开关：tick 里见到它就跳过 -> 谁清它谁负责
  assert.match(body, /_invalidateFinishedRecords\(ag, _buildFloorNum\)/, '起楼未作废上一纪元的完结记录');
});

test('clock: 基准归属楼层号 —— 继续任务建新楼层必须重置基准（否则新楼背着旧楼时长）', () => {
  const body = slice(CLOCK, 'function startFloorTimer(aiDiv, ag, resume) {', 'ag._xPieShown = false;');
  assert.match(body, /var _buildFloorNum = \(aiDiv && aiDiv\._floor\) \|\| ag\._currentFloorNum \|\| 0;/,
    '起楼未取本层楼号');
  assert.match(body, /var _baseForeign = !!\(_buildFloorNum > 0 && _baseFloorNum > 0 && _baseFloorNum !== _buildFloorNum\);/,
    '基准归属判据缺失（resume 分不清“同层重连”与“新楼层”）');
  assert.match(body, /var _freshBase = \(!resume \|\| !ag\._floorStartPerf \|\| _baseForeign\);/,
    '_freshBase 未纳入基准归属（新楼层会沿用旧楼基准）');
  assert.match(body, /if \(_buildFloorNum > 0\) ag\._floorStartFloor = _buildFloorNum;/,
    '基准归属戳未落盘到 agent（下一次对比无据可依）');
});

test('clock: 中断 → 点继续任务 的等待空档不计入在建时长', () => {
  const body = slice(CLOCK, 'function startFloorTimer(aiDiv, ag, resume) {', 'ag._xPieShown = false;');
  assert.match(body, /ag\._floorStartPerf \+= _deadMs;/, '空档未从基准里推掉（续建一开屏就跳过等待时长）');
  assert.match(body, /if \(_deadMs > 1000\)/, '空档阈值缺失（毫秒级抖动会误推基准）');
  // 分段桶接力：不搬回旧段，中断前那段会被算成“本地处理”（黄饼吞掉红绿）。
  // 开楼在 agent.send 之前 → 种子挂 _floorTimingCarry，由 agent.send 建新 _floorTiming 时取走。
  assert.match(body, /ag\._floorTimingCarry = \{ networkMs: _seedN, aiMs: _seedD \};/, '旧分段未接力（开楼未挂种子）');
  assert.match(body, /_prevDur - _seedN/, '分段接力未按记录自身 durationMs 封顶（旧脏数据会顶过 elapsed）');
  const LOOP = fs.readFileSync(path.join(PANEL, 'agent-loop.js'), 'utf8');
  assert.match(LOOP, /self\._floorTiming = \{ networkMs: \(_segCarry && _segCarry\.networkMs\) \|\| 0, aiMs: \(_segCarry && _segCarry\.aiMs\) \|\| 0,/, 'agent.send 未取走接力种子（旧分段又归零）');
});

test('clock: 计时记录只有一个 push 点（一层楼一条，禁第二份写入）', () => {
  let pushes = 0;
  for (const f of fs.readdirSync(PANEL).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(PANEL, f), 'utf8');
    const n = (src.match(/_floorTimings\.push\(/g) || []).length;
    if (n) pushes += n;
    assert.ok(n === 0 || f === 'panel-clock.js', f + ' 里出现了第二处计时记录写入');
  }
  assert.equal(pushes, 1, '计时记录应只由 stopFloorTimer 写入（实得 ' + pushes + ' 处）');
});

// ═══ ⑤ 恢复楼（recovery）开楼即认领时钟基准 ═══
// q204 f6 / f5 二跑实锤：恢复楼把 startFloorTimer 推到首个内容 token → 0 房或只有思考+工具（无正文 token）的
// 恢复楼从未认领基准 → stopFloorTimer 拿上一层的 _floorStartPerf 算差值（96m / 114m，实际 3.5m / 6.1m），
// 且 _floorEndSfxDone 未复位（收尾音丢失）。定式：开楼统一 startFloorTimer，resume 只给同层重试。
test('clock: 恢复楼开楼即 startFloorTimer（resume 只给同层重试），揭示块不再二次起钟', () => {
  const PIPE = fs.readFileSync(path.join(PANEL, 'panel-pipeline.js'), 'utf8');
  assert.match(PIPE, /if \(typeof startFloorTimer === 'function'\) startFloorTimer\(aiDiv, agent, sendType === 'recovery' && !!forceFloorNum\);/,
    '开楼处的 startFloorTimer 未对 recovery 放行 / resume 判据不对');
  assert.equal((PIPE.match(/startFloorTimer\(aiDiv, agent/g) || []).length, 1,
    '揭示块（_deferRenderUntilHouse1）里还留着第二处 startFloorTimer（会把 ai 段切成 other，且开楼已认领）');
});

test('clock: 异常收尾（onError / 停滞）也带分段耗时，不得记 0', () => {
  const STOP = slice(CLOCK, 'function stopFloorTimer(timing, ag) {', 'var _tmDone');
  assert.match(STOP, /if \(!timing\) timing = ag\._floorTiming \|\| null;/, 'stopFloorTimer 丢了 null-timing 回落（fatal 记录 network/ai 恒 0）');
});
