// ci/tests/floor-quest-meta.test.js — 楼层归属（任务编号 / 任务名 / 楼层编号）上报守卫（2026-12-29）。
// 服务端 floor_meta 的唯一来源 = agent-gateway 请求体的 quest_id / quest_name / floor_num；
// 客户端删任务目录、删楼层目录都不影响服务端那条记录（监控面板悬停「任务」行）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const GW = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'agent-gateway.js'), 'utf8');

test('请求体必须带楼层归属三字段（且取自 _floorQuestInfo）', () => {
  const s = GW.indexOf('var body = {');
  const e = GW.indexOf('// ★ 始终发送工具定义', s);
  assert.ok(s > -1 && e > s, '找不到 body 构造段');
  const seg = GW.slice(s, e);
  assert.match(seg, /body\.quest_id = _qinfo\.qid;/, '缺 quest_id');
  assert.match(seg, /body\.quest_name = _qinfo\.qname;/, '缺 quest_name');
  assert.match(seg, /body\.floor_num = _qinfo\.fnum;/, '缺 floor_num');
});

test('_floorQuestInfo 真跑：任务编号 / 任务名 / 楼层编号 与兜底', () => {
  const a = GW.indexOf('function _floorQuestInfo(ag) {');
  const b = GW.indexOf('// ═══ 上游等待可视化');
  assert.ok(a > -1 && b > a, '找不到 _floorQuestInfo');
  const make = (scope) => new Function('parent', '_favQuestTitle',
    GW.slice(a, b) + '; return _floorQuestInfo;')(scope.parent, scope.fav);
  // ① 标题来自 _favQuestTitle；楼层号取 _currentFloorNum（不是 _ctx.totalFloors）
  const f1 = make({ fav: (id) => (id === 'q582' ? '控制面板' : '') });
  assert.deepStrictEqual(f1({ _questId: 'q582', _currentFloorNum: 19, _ctx: { totalFloors: 3 } }),
    { qid: 'q582', qname: '控制面板', fnum: 19 });
  // ② _favQuestTitle 拿不到 → 回落 parent.__qqq_questIndex（title 空则用目录名 qNNN.标题）
  const idx = [{ id: 'q582', title: '', dirName: 'q582.控制面板' }, { id: 'q9', title: '别的任务' }];
  const f2 = make({ parent: { __qqq_questIndex: idx }, fav: () => '' });
  assert.deepStrictEqual(f2({ _questId: 'q582', _currentFloorNum: 7 }),
    { qid: 'q582', qname: '控制面板', fnum: 7 });
  assert.deepStrictEqual(f2({ _questId: 'q9', _ctx: { totalFloors: 4 } }),
    { qid: 'q9', qname: '别的任务', fnum: 4 });
  // ③ 没有 quest id → null（不发明任务归属）
  assert.strictEqual(f2({}), null);
  assert.strictEqual(f2({ _questId: '   ' }), null);
  // ④ 任务名 ≤ 80 字
  const f3 = make({ fav: () => '长'.repeat(120) });
  assert.strictEqual(f3({ _questId: 'q1', _currentFloorNum: 1 }).qname.length, 80);
});
