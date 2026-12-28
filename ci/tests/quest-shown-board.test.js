// ci/tests/quest-shown-board.test.js — 三面板「该 Quest 已在X面板打开」误报回归守卫。
// 事故（q568/q582）：左面板切 q568 → 弹「已在右面板打开，已自动跳转」，右面板实际在 q582。
// 根因：__qqq_questOwners 是操作权台账——后台建楼 / 队列排水 / 自动压缩 / 定时发送也会 claim，
//   且不带配对的 release → 留下「面板早已切走、条目还在」的僵尸；拿它判展示归属 = 假话。
// 守卫：展示板 __qqq_questShown（panelId → questId，一板一槽）是「哪个面板此刻展示哪个 quest」唯一真值；
//   判「已在X面板打开」/ 收藏跳转归宿 / 压缩请求路由 / 定时发送归属只查展示板。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const R = path.join(__dirname, '..', '..');
const IDX = fs.readFileSync(path.join(R, 'server-app', 'index.html'), 'utf8');
const STATE = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-state.js'), 'utf8');
const QUI = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-quest-ui.js'), 'utf8');
const QUEST = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-quest.js'), 'utf8');
const PIPE = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');
const FAV = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-fav.js'), 'utf8');
const FAVS = fs.readFileSync(path.join(R, 'server-app', 'core', 'floor-favs.js'), 'utf8');
const SCHED = fs.readFileSync(path.join(R, 'server-app', 'ai-panel', 'panel-sched.js'), 'utf8');
const CONV = fs.readFileSync(path.join(R, 'server-app', 'goods', 'conv', 'conv-ui.html'), 'utf8');

function parentBoard() {
  const i0 = IDX.indexOf('window.__qqq_questOwners = {};');
  const i1 = IDX.indexOf('window.__qqq_runningQuests = {};');
  assert.ok(i0 > 0 && i1 > i0, 'index.html 父窗口注册表切片标记消失');
  const ctx = { window: {} };
  vm.runInNewContext(IDX.slice(i0, i1), ctx);
  return ctx.window;
}

test('展示板：一板一槽（面板换展示即覆写自身槽位，不可能残留僵尸）', () => {
  const w = parentBoard();
  w.__qqq_claimQuest('q568', 2);          // 旧台账：右面板曾经持有 q568
  w.__qqq_setQuestShown(2, 'q568');
  w.__qqq_setQuestShown(2, 'q582');       // 右面板切到 q582
  assert.strictEqual(w.__qqq_getQuestShownOwner('q568'), undefined, 'q568 仍被判给右面板（僵尸）');
  assert.strictEqual(w.__qqq_getQuestShownOwner('q582'), 2);
  // 旧台账原样留着（操作权语义不变）——正因如此展示判定禁再用它
  assert.strictEqual(w.__qqq_getQuestOwner('q568'), 2);
});

test('展示板：草稿/卸载 = 删键；原子占位只能有一个赢家', () => {
  const w = parentBoard();
  w.__qqq_setQuestShown(0, 'q1');
  w.__qqq_setQuestShown(0, null);
  assert.strictEqual(w.__qqq_getQuestShownOwner('q1'), undefined, '置空未清键');
  assert.strictEqual(w.__qqq_setQuestShown(9, 'q1'), undefined, '非法 panelId 不应写入');
  assert.strictEqual(w.__qqq_getQuestShownOwner('q1'), undefined);
  assert.strictEqual(w.__qqq_tryClaimQuestShown('q7', 2), true);
  assert.strictEqual(w.__qqq_tryClaimQuestShown('q7', 0), false, '已被展示的 quest 又被第二个面板抢到');
  assert.strictEqual(w.__qqq_tryClaimQuestShown('q7', 2), true, '本面板重复占位应幂等通过');
  assert.strictEqual(w.__qqq_tryClaimQuestShown(null, 1), false);
  assert.strictEqual(w.__qqq_getQuestShownOwner('q7'), 2);
});

test('面板侧包装存在，旧父页回落不丢（缓存混版时不静默失效）', () => {
  assert.match(STATE, /function _parentSetQuestShown\(questId\)/);
  assert.match(STATE, /function _parentGetQuestShownOwner\(questId\)/);
  assert.match(STATE, /function _parentTryClaimQuestShown\(questId\)/);
  assert.match(STATE, /__qqq_getQuestShownOwner\) return parent\.__qqq_getQuestShownOwner\(questId\);\s*\n\s*if \(parent && parent\.__qqq_getQuestOwner\)/);
});

test('展示归属判定（switchQuest / initQuests）只认展示板', () => {
  const sw = QUI.slice(QUI.indexOf('async function switchQuest'), QUI.indexOf('async function switchQuest') + 6000);
  assert.match(sw, /var _syncOwnerPanel = _parentGetQuestShownOwner\(id\);/, 'switchQuest 归属判定未走展示板');
  assert.ok(!/_parentGetQuestOwner\(/.test(sw), 'switchQuest 仍查操作权台账（僵尸 → 误报已在X面板打开）');
  const init = QUEST.slice(QUEST.indexOf('_initSyncOwner'), QUEST.indexOf('_initSyncOwner') + 2500);
  assert.match(init, /_parentGetQuestShownOwner\(questActiveId\)/, 'initQuests 归属判定未走展示板');
  assert.match(init, /_parentTryClaimQuestShown\(questActiveId\)/, 'initQuests 未原子占位展示板');
  assert.ok(!/_parentGetQuestOwner\(/.test(init), 'initQuests 仍查操作权台账');
});

test('展示板写入点齐全（换展示必写，回草稿必清）', () => {
  // switchQuest 切完写
  assert.match(QUI, /_parentClaimQuest\(id\);\s*\n\s*_parentSetQuestShown\(id\);/, 'switchQuest 未写展示板');
  // _unloadQuest 回草稿清
  const unload = QUI.slice(QUI.indexOf('function _unloadQuest()'), QUI.indexOf('function _unloadQuest()') + 400);
  assert.match(unload, /_parentSetQuestShown\(null\)/, '_unloadQuest 未清展示板');
  // deleteQuest 接任者写
  assert.match(QUI, /_parentClaimQuest\(questActiveId\);\s*\n\s*_parentSetQuestShown\(questActiveId\);/, 'deleteQuest 接任未写展示板');
  // 草稿晋升写
  assert.match(PIPE, /_parentClaimQuest\(questActiveId\);\s*\n\s*_parentSetQuestShown\(questActiveId\);/, '草稿晋升未写展示板');
  // beforeunload 清（重载 / 关窗后重新登记）
  const bu = QUEST.slice(QUEST.indexOf("addEventListener('beforeunload'"), QUEST.indexOf("addEventListener('beforeunload'") + 400);
  assert.match(bu, /_parentSetQuestShown\(null\)/, 'beforeunload 未清展示板');
  // init 败者 / 草稿分支清
  assert.match(QUEST, /questActiveId = _draftId;\s*\n\s*_parentSetQuestShown\(null\);/, 'init 败者回草稿未清展示板');
});

test('展示归属消费方全部改查展示板', () => {
  assert.match(FAVS, /window\.__qqq_getQuestShownOwner\(questId\)/, '收藏跳转路由未走展示板');
  assert.ok(!/__qqq_getQuestOwner\(/.test(FAVS), '收藏跳转仍查操作权台账');
  assert.match(FAVS, /__qqq_setQuestShown\(target, null\)/, '收藏跳转陈旧归属兜底未清展示板槽位');
  assert.match(FAV, /_parentGetQuestShownOwner\(questId\)/, 'panel-fav 未走展示板');
  assert.match(SCHED, /_parentGetQuestShownOwner\(it\.questId\)/, '定时发送归属优先未走展示板');
  assert.match(CONV, /__qqq_getQuestShownOwner\(_questId\)/, 'conv-ui 压缩路由未走展示板');
  const req = QUI.slice(QUI.indexOf("e.data.type !== 'qqq-compress-req'"), QUI.indexOf("e.data.type !== 'qqq-compress-req'") + 1200);
  assert.match(req, /_reqOwner = _parentGetQuestShownOwner\(qid\)/, '压缩 handler 守卫未走展示板');
});
