// ci/tests/fatal-live-replay.test.js — 「现场回放」+「capped 唯一写入者」结构闸。
//
// 为什么要有这一份：前面两份守卫（fatal-entry / fatal-seal）都是**静态断言**——它们读源码、
//   建模判定、穷举组合，但从来没有拿**真实事故现场的状态形状**去跑一遍真源码。
//   2026-12-13 深夜 q537 f5 的死锁（0-house 0 间房、504 连击、点满 3 次重试后再点一次）
//   正好提供了那个形状：state=fatal、唯一入口已 capped、重试预算=3。
//   本测试把这份形状喂给**从 panel-send.js 抽出来的真函数**，断言它被收口成"可发送"。
//
// 第二件事：capped=true 的写入点只允许两个，且两者都必须在函数出口做「无入口即收口」。
//   允许的只有：
//     ① _renderAllErrorBoxes —— 「下一楼层已存在」的自动封顶（出口统一 _sealIfNoEntry）；
//     ② _capRecoveryLink     —— 用户放弃 / 重试耗尽（出口统一 _sealIfNoEntry）。
//   任何第三个写入者 = 新的死锁源（历史实锤：_renderQuestErrorBox 曾是第三个）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const SEND_PATH = path.join(R, 'server-app', 'ai-panel', 'panel-send.js');
const SEND = fs.readFileSync(SEND_PATH, 'utf8');

function extractFn(src, header) {
  const i = src.indexOf(header);
  assert.ok(i > 0, header + ' 缺失/形态变更');
  const end = src.indexOf('\n}\n', i);
  assert.ok(end > i, header + ' 形态异常');
  return src.slice(i, end + 3);
}

// ── 把三个真函数放进同一个作用域执行（与浏览器里同名全局的可见性一致）──
const realSrc = [
  extractFn(SEND, 'function _fatalEntryOf(agent) {'),
  extractFn(SEND, 'function _sealFatalToIdle(agent, why) {'),
  extractFn(SEND, 'function _sealIfNoEntry(agent, why) {')
].join('\n');
// eslint-disable-next-line no-new-func
const real = new Function('setStreaming', 'updateGuideBtn', 'updateQueueBtn',
  '"use strict";\n' + realSrc + '\nreturn { _fatalEntryOf: _fatalEntryOf, _sealFatalToIdle: _sealFatalToIdle, _sealIfNoEntry: _sealIfNoEntry };'
)(null, null, null);

// ── 现场形状（q537 f5 / 2026-12-13 23:48，数据来自磁盘 quest.sq3 + f5/all.json）──
//   f5: house_count=0 room_count=0 exitReason=http_504 floorFatal=true
//   floorTimings: 15:34 / 15:38 / 15:44 / 15:48Z 四条 504（首发 + 三次重试全部失败）
//   第 4 次点击 → _retrySameFloor 次数守卫 >=3 → 封顶红框；旧代码只封顶不收口 → 死锁
function makeLiveAgent() {
  const events = [];
  return {
    events,
    _stopState: 'fatal',
    _floorFatal: true,
    _questErrorState: {
      5: {
        capped: true,             // ← 封顶已经发生（唯一的「继续任务」入口刚被删掉）
        log: [{ time: '23:48', reason: '服务暂时不可用 (504) — 可能是计费/配额耗尽或服务器过载，所有线路均未可达' }]
      }
    },
    _stateMeta: {
      recoveryInProgress: false,
      deferRenderUntilHouse1: false,
      recoveryLinkEl: { _isFakeDOM: true }
    },
    _recoveryOriginFloor: 5,
    _recoveryRetryCount: 3,       // ← 三次重试已烧尽
    _recoveryInProgress: false,
    _recoveryStartPerf: 1797176918000,
    _recoveryLinkEl: { _isFakeDOM: true },
    _isRecovery: true,
    _inRecoverySend: false,
    _streaming: true,
    _currentFloorNum: 5,
    setStopState(s, why) { this._stopState = s; events.push('state:' + s + ':' + (why || '')); },
    _writeFileLog(m) { events.push('log:' + m); }
  };
}

test('replay: q537 现场形状（fatal + 唯一入口已封顶 + 重试烧尽）→ 判据=0 且收口为可发送', () => {
  const ag = makeLiveAgent();

  // ① 判据：入口已经不存在（capped）→ 0（这正是"按钮字面变 Send"的唯一依据）
  assert.equal(real._fatalEntryOf(ag), 0, '封顶后仍判出活跃入口 → 闸门会拦人并指向已删的链接');

  // ② 唯一收口机（旧代码缺的就是这一步：只 _capRecoveryLink + _finishRecovery，不留出口）
  real._sealIfNoEntry(ag, 'replay_live');

  // ③ 收口必须彻底：状态 + 一切恢复期标记
  assert.equal(ag._stopState, 'idle', '收口后状态不是 idle → 闸门仍会以 fatal 拦下新消息');
  assert.equal(ag._floorFatal, false, '收口后 _floorFatal 仍为 true（两个判据又开始互相矛盾）');
  assert.equal(ag._recoveryOriginFloor, 0, '未清恢复归属 → 下一层楼的错误会记到旧楼层头上');
  assert.equal(ag._recoveryRetryCount, 0, '未作废重试预算 → 下一栋死楼点第一次就判「次数用尽」');
  assert.equal(ag._isRecovery, false, '未清 _isRecovery → 用户下一条普通消息会被标成系统消息');
  assert.equal(ag._inRecoverySend, false, '未清 _inRecoverySend');
  assert.equal(ag._deferRenderUntilHouse1, false, '未清 _deferRenderUntilHouse1 → 下一栋楼只画 █ 光块');
  assert.equal(ag._recoveryLinkEl, null, '未清恢复链接引用');
  assert.equal(ag._stateMeta.recoveryInProgress, false, '未同步 _stateMeta.recoveryInProgress');
  assert.equal(ag._stateMeta.deferRenderUntilHouse1, false, '未同步 _stateMeta.deferRenderUntilHouse1');
  assert.equal(ag._streaming, false, '未停流式态');

  // ④ 收口在日志里留下证据（下次同一类事故可秒定位）
  assert.ok(ag.events.some(function (e) { return e.indexOf('FATAL-SEAL') >= 0; }),
    '收口未留 FATAL-SEAL 日志行 → 事故复盘只能靠猜');

  // ⑤ 收口之后再走一次判据：入口 0 且非 fatal ⇒ 闸门的 fatal 分支不可能命中（放行本次发送）
  assert.equal(real._fatalEntryOf(ag), 0);
  assert.notEqual(ag._stopState, 'fatal');
});

test('replay: 幂等 —— 对已 idle 的 agent 再收口一次不改任何东西', () => {
  const ag = makeLiveAgent();
  real._sealIfNoEntry(ag, 'first');
  const before = ag._stopState;
  const n = ag.events.length;
  real._sealIfNoEntry(ag, 'second');
  assert.equal(ag._stopState, before, '二次收口改了状态（幂等性破）');
  assert.equal(ag.events.length, n, '二次收口又动作了一次（应零动作）');
});

test('replay: 有活跃入口时收口器必须零动作（不许把可恢复的红框偷偷放弃）', () => {
  const ag = makeLiveAgent();
  ag._questErrorState[5].capped = false;      // 红框还在，链接还在
  assert.equal(real._fatalEntryOf(ag), 5);
  real._sealIfNoEntry(ag, 'should_not_fire');
  assert.equal(ag._stopState, 'fatal', '有入口却退出了 fatal → 用户失去唯一恢复入口');
  assert.equal(ag._recoveryRetryCount, 3, '有入口却作废了重试预算');
});

// ── 结构闸：capped=true 只允许两个写入者，且两者都必须同批收口 ──
const CAP_WRITERS = ['_renderAllErrorBoxes', '_capRecoveryLink'];

function enclosingFns(src) {
  // 极简作用域扫描：取「目标位置之前最近的一个顶层 function 声明」= 所属函数
  //   （panel-send.js 全部顶层函数都写在行首 'function name(' —— 这条前提由本测试的
  //     最后一个断言守住：扫不到名字就说明源码形态变了，需要同步改这里）
  const starts = [];
  const re = /\n(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) starts.push({ idx: m.index, name: m[1] });
  assert.ok(starts.length > 20, '顶层函数扫描只找到 ' + starts.length + ' 个（源码形态变更）');
  return function nameAt(idx) {
    let cur = null;
    for (const s of starts) { if (s.idx <= idx) cur = s.name; else break; }
    return cur;
  };
}

// 注释里也写着「设 .capped=true」（说明文字）——只扫代码行，禁把注释当写入点
//   （只剥离整行 // 注释与块注释：行尾 // 不剥，避免把字符串里的 http:// 误伤成空白）
function stripComments(src) {
  return src.split('\n').map(function (line) {
    return line.trim().startsWith('//') ? ' '.repeat(line.length) : line;
  }).join('\n').replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); });
}

test('gate: capped=true 只有两个合法写入者，且都在函数出口做「无入口即收口」', () => {
  const CODE = stripComments(SEND);
  assert.equal(CODE.length, SEND.length, '注释剥离改变了长度（偏移量会错位）');
  const hits = [];
  const re = /\.capped\s*=\s*true/g;
  let m;
  while ((m = re.exec(CODE)) !== null) hits.push(m.index);
  assert.ok(hits.length >= 2, '找不到 capped=true 写入点（源码形态变更？）');

  const nameAt = enclosingFns(CODE);
  for (const idx of hits) {
    const fn = nameAt(idx);
    assert.ok(CAP_WRITERS.indexOf(fn) >= 0,
      '出现第三个 capped 写入者：' + fn + '（封顶 = 放弃唯一出口，必须与收口同批；' +
      '历史实锤：_renderQuestErrorBox 曾设 capped 却不收口 → q508/q537 死锁）');
  }
  for (const fn of CAP_WRITERS) {
    const body = extractFn(SEND, 'function ' + fn + '(agent');
    assert.match(body, /_sealIfNoEntry\(agent, /,
      fn + ' 设了 capped 却没有出口收口（_sealIfNoEntry）');
  }
});

test('gate: _renderQuestErrorBox 只剩转发壳（禁第二套建框/封顶实现）', () => {
  const body = extractFn(SEND, 'function _renderQuestErrorBox(agent, aiDiv, floorNum) {');
  assert.match(body, /_renderAllErrorBoxes\(agent\)/, '未委托唯一渲染器');
  assert.ok(body.indexOf('.capped') < 0, '转发壳里又出现 capped 逻辑（第二套实现回来了）');
  assert.ok(body.indexOf('createElement') < 0, '转发壳里又自建 DOM（第二套渲染回来了）');
  assert.ok(body.length < 1200, '转发壳膨胀到 ' + body.length + ' 字符：里面明显又塞了逻辑');
});
