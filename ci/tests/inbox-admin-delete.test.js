// ci/tests/inbox-admin-delete.test.js — 管理员删站内信 → 客户端本地缓存必须真删干净
//
// 口径（三处必须一致）：
//   服务端 删 = 内容就地清空 + deleted_at（不删行）→ 老客户端下次拉取被同 id 覆盖
//   接口   /api/dm/messages 带 gone（整个会话对，不受分页窗口限制）；/api/dm/conversations 带 gone（按 peer）
//   客户端 deleted:true 记墓碑不入缓存；gone 当场剔除 + 清会话预览 + 全删则会话消失（不借缓存复活）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const R = path.join(__dirname, '..', '..');
const APP = path.join(R, 'server-app');
const ids = (arr) => (arr || []).map((m) => m.id).join(',');   // 跨沙箱比较（vm 数组原型不同）
const UI = fs.readFileSync(path.join(APP, 'goods', 'dm', 'dm-ui.js'), 'utf8');
const GM = process.env.GAEA_DIR || path.join(R, '..', 'gaea');
const readGaea = (p) => { try { return fs.readFileSync(path.join(GM, p), 'utf8'); } catch (_) { return ''; } };

// 抽出真实源码（变量 + 四函数）在沙箱里跑行为断言
function sandbox() {
  const a = UI.indexOf('var _CACHE_KEY');
  const b = UI.indexOf('function _cacheSaveSoon');
  assert.ok(a > 0 && b > a, '找不到缓存区源码切片');
  const el = { style: {} };
  const ctx = {
    _msgCache: {}, _convMap: {}, _activePeer: '', _quiet: false, _dirtyRender: false,
    $chatHeader: el, $msgList: el, $inputArea: el, $emptyState: el,
    setTimeout: () => 0, clearTimeout: () => {}, console,
  };
  vm.createContext(ctx);
  vm.runInContext(UI.slice(a, b), ctx);
  return ctx;
}

test('服务器回包的 deleted:true 行 → 记墓碑、不入缓存', () => {
  const s = sandbox();
  s._msgCache['p1'] = [{ id: 10, content: 'a' }, { id: 11, content: 'b' }, { id: 12, content: 'c' }];
  s._reconcileMsgs('p1', [
    { id: 10, content: 'a' }, { id: 11, content: '', deleted: true }, { id: 12, content: 'c' },
  ]);
  assert.strictEqual(ids(s._msgCache['p1']), '10,12');
  assert.strictEqual(s._dead['p1'][11], 1, '已删 id 未记墓碑');
  // 墓碑滤住后续任何并集（旧缓存回写复活不了）
  assert.strictEqual(ids(s._mergeMsgs('p1', [{ id: 11, content: 'b' }], [])), '');
});

test('gone 列表 → 整条剔除（含分页窗口之外的）+ 只删到一条时清预览', () => {
  const s = sandbox();
  s._msgCache['p1'] = [
    { id: 1, content: 'old', created_at: '2026-12-01T00:00:00Z' },
    { id: 2, content: 'new', created_at: '2026-12-31T00:00:00Z' },
  ];
  s._convMap['p1'] = { lastMsg: 'new', lastTime: '2026-12-31T00:00:00Z' };
  const changed = s._applyGone('p1', [2]);
  assert.strictEqual(changed, true);
  assert.strictEqual(ids(s._msgCache['p1']), '1');
  assert.strictEqual(s._convMap['p1'].lastMsg, '', '预览来自被删那条 → 必须清空');
  assert.strictEqual(s._convMap['p1'].lastTime, '');
  // 更早的一条被删，预览（更新的那条）不动
  s._msgCache['p1'].push({ id: 3, content: 'newer', created_at: '2027-01-01T00:00:00Z' });
  s._convMap['p1'].lastMsg = 'newer';
  s._convMap['p1'].lastTime = '2027-01-01T00:00:00Z';
  s._applyGone('p1', [1]);
  assert.strictEqual(s._convMap['p1'].lastMsg, 'newer');
  assert.strictEqual(ids(s._msgCache['p1']), '3');
});

test('会话被删光 → 会话消失（_deadConv），不借本地缓存复活', () => {
  const s = sandbox();
  s._msgCache['p2'] = [{ id: 7, content: 'x', created_at: '2026-12-20T00:00:00Z' }];
  s._convMap['p2'] = { lastMsg: 'x', lastTime: '2026-12-20T00:00:00Z' };
  s._activePeer = 'p2';
  s._applyGone('p2', [7]);
  assert.strictEqual(s._convMap['p2'], undefined, '会话应消失');
  assert.strictEqual(s._deadConv['p2'], 1, '未记会话墓碑（旧缓存会写回）');
  assert.strictEqual(s._activePeer, '', '正在看的会话被删光 → 退出该会话');
  assert.strictEqual(ids(s._msgCache['p2']), '');
});

test('本地没缓存过这条会话 → 只记墓碑、不动会话', () => {
  const s = sandbox();
  s._convMap['p3'] = { lastMsg: 'x', lastTime: '2026-12-20T00:00:00Z' };
  const changed = s._applyGone('p3', [99]);
  assert.strictEqual(changed, false);
  assert.strictEqual(s._convMap['p3'].lastMsg, 'x');
  assert.strictEqual(s._dead['p3'][99], 1);
});

test('分页页里全是已删行 → keepOnEmpty 不得把整个缓存清空', () => {
  const s = sandbox();
  s._msgCache['p4'] = [{ id: 5, content: 'keep' }];
  s._reconcileMsgs('p4', [{ id: 1, content: '', deleted: true }], true);
  assert.strictEqual(ids(s._msgCache['p4']), '5');
  assert.strictEqual(s._dead['p4'][1], 1);
});

test('接线：接口给 gone、客户端四处消费、渲染跳过已删', () => {
  assert.match(UI, /_reconcileMsgs\(peerID, d\.messages\);[\s\S]{0,200}_applyGone\(peerID, d\.gone\)/, 'loadMessages 未消费 gone');
  assert.match(UI, /_reconcileMsgs\(peerID, d\.messages, true\);[\s\S]{0,120}_applyGone\(peerID, d\.gone\)/, 'loadMoreMessages 未消费 gone');
  assert.match(UI, /if \(d\.gone && typeof d\.gone === 'object'\) \{\s*\n\s*Object\.keys\(d\.gone\)\.forEach/, '会话列表 / 后台轮询未消费 gone');
  assert.match(UI, /\.filter\(function\(m\)\{ return m && !m\.deleted; \}\)/, 'renderMessages 未过滤已删行');
  assert.match(UI, /deadConv:_deadConv/, '会话墓碑未落盘');
});

test('服务端：删除就地清空 + gone 列表（源码契约）', () => {
  const dm = readGaea('internal/ws/dm.go');
  const grp = readGaea('internal/ws/group.go');
  const hdm = readGaea('internal/http/handlers_dm.go');
  const hgrp = readGaea('internal/http/handlers_group.go');
  if (!dm) return; // 未带 gaea 仓时跳过（CI 只跑客户端时）
  assert.match(dm, /UPDATE dm_messages SET content = '', attachments = '\[\]'::jsonb, deleted_at = now\(\)/, '删除未就地清空内容');
  assert.match(dm, /func DMGoneIDs\(/, '缺 DMGoneIDs');
  assert.match(dm, /func DMGoneByPeer\(/, '缺 DMGoneByPeer');
  assert.match(dm, /AND m\.deleted_at IS NULL[\s\S]{0,80}ORDER BY p\.peer_id/, '会话列表未排除已删消息');
  assert.match(dm, /recipient_id = \$1 AND read_at IS NULL AND deleted_at IS NULL/, '未读数未排除已删消息');
  assert.match(grp, /func GroupGoneIDs\(/, '缺 GroupGoneIDs');
  assert.match(hdm, /resp\["gone"\] = gone/, '接口未下发 gone');
  assert.match(hdm, /ws\.DMGoneIDs\(/, 'DMMessages 未查 gone');
  assert.match(hgrp, /resp\["gone"\] = gone/, '群消息接口未下发 gone');
  const admin = readGaea('internal/http/handlers_op_dm.go');
  assert.match(admin, /func OpDMPage\(/, '缺管理台页面');
  assert.match(admin, /SoftDeleteDMMessages\(/, '管理台未走唯一删除入口');
});
