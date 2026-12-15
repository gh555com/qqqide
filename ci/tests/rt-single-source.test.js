// ci/tests/rt-single-source.test.js — 「一栋楼只有一个状态」守卫（唯一存储 + 唯一写入通道）。
//
// 为什么要有这一份：红楼接续的事故从来不是某个函数写错，而是**同一件事有 N 份答案**——
//   _stopState 与 _floorFatal 两个字段可以互相矛盾；恢复标记有 5 对（裸字段 + _stateMeta.*）；
//   红框日志有 3 张表（_questErrorLogByFloor / _questErrorDivByFloor / _questErrorState）各写一份。
//   只要有两份能互相矛盾，就必然再冒出一个「字面 Send 却发不出、字面 Stop 却停不了」的组合。
//
// 本测试钉三件事：
//   ① 结构：真身只有 _rt（楼运行态）；旧字段名只能是它的访问器，且只能在访问器表里定义一次。
//   ② 语义：把源码里的状态机原样搬进 Node，对 6×6 全部转移穷举——写入永不被拦（楼不会被卡住），
//      离开 fatal 到 idle 必定同批清空全部恢复标记（放弃红框的唯一出口律）。
//   ③ 数据：红框只有一份存储（agent._rt.errors），legacy 两张表在源码里零写点。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..', '..');
const PANEL = path.join(R, 'server-app', 'ai-panel');
const LOOP = fs.readFileSync(path.join(PANEL, 'agent-loop.js'), 'utf8');

function slice(src, from, to) {
  const i = src.indexOf(from);
  assert.ok(i > 0, '定位失败：' + from);
  const j = src.indexOf(to, i);
  assert.ok(j > i, '定位失败（尾）：' + to);
  return src.slice(i, j);
}

// ── 把真源码里的状态机 + 访问器表搬进 Node 执行（测的是真源码，不是抄一份）──
const REGION = slice(LOOP, 'var RT_TRANSITIONS = {', '\n    // ---- 中止 ----');
// eslint-disable-next-line no-new-func
const buildProto = new Function('AgentLoop', '"use strict";\n' + REGION + '\nreturn AgentLoop;');

const STATES = ['idle', 'sending', 'streaming', 'stopping', 'fatal', 'done'];
const LEGACY = [
  '_stopState', '_floorFatal', '_floorKilled', '_floorCompletedCleanly', '_floorOnErrorCalled',
  '_sendTerminated', '_exitReason', '_abortSource', '_isRecovery', '_recoveryInProgress',
  '_deferRenderUntilHouse1', '_recoveryLinkEl', '_inRecoverySend', '_recoveryOriginFloor',
  '_recoveryRetryCount', '_recoveryStartPerf', '_questErrorState'
];

function freshRt() {
  return {
    state: 'idle', stateSince: 0, violations: 0,
    recovery: {
      isRecovery: false, recoveryInProgress: false, deferRenderUntilHouse1: false,
      recoveryLinkEl: null, inRecoverySend: false, recoveryOriginFloor: 0,
      recoveryRetryCount: 0, recoveryStartPerf: 0
    },
    floor: { killed: false, completedCleanly: false, onErrorCalled: false, terminated: false, exitReason: '', abortSource: '' },
    errors: {}
  };
}
function makeAgent(rt) {
  const A = function () { };
  buildProto(A);
  const ag = Object.create(A.prototype);
  ag._rt = rt || freshRt();
  ag._log = function () { };
  ag._writeFileLog = function () { };
  ag._currentFloorNum = 0;
  return ag;
}

// ═══ ① 结构：真身唯一 ═══
test('rt: 真身只有 _rt —— 旧字段名只能是它的访问器（禁第二份存储）', () => {
  const ctor = slice(LOOP, 'function AgentLoop(', 'AgentLoop.prototype.setStopState');
  // 构造函数里禁止把任何一个旧名字初始化成自己的数据字段（那就是第二份存储）
  for (const n of LEGACY) {
    const re = new RegExp('this\\.' + n.replace(/\./g, '\\.') + '\\s*=[^=]');
    assert.ok(!re.test(ctor), '构造函数里又出现了 this.' + n + ' = …（第二份存储回潮）');
  }
  // _stateMeta 只能指向 _rt.recovery 本身，不许再写一个对象字面量
  assert.match(ctor, /this\._stateMeta = this\._rt\.recovery;/, '_stateMeta 未指向 _rt.recovery');
  assert.ok(!/this\._stateMeta\s*=\s*\{/.test(ctor), '_stateMeta 又变成了第二份副本');
  // 恢复标记的键名必须与 panel 侧 _stateMeta.* 的读法一致（改键名 = 在别人不知道的地方新建副本）
  for (const k of ['isRecovery', 'recoveryInProgress', 'deferRenderUntilHouse1', 'recoveryLinkEl', 'inRecoverySend']) {
    assert.ok(ctor.indexOf(k + ':') > 0, '恢复标记缺少键 ' + k + '（panel 侧 _stateMeta.' + k + ' 会写成新副本）');
  }
});

test('rt: 访问器表逐个登记（17 个旧名字 = 17 个访问器，一个不多一个不少）', () => {
  for (const n of LEGACY) {
    const hits = LOOP.match(new RegExp("_rtAccess\\('" + n + "'", 'g')) || [];
    assert.equal(hits.length, 1, n + ' 的访问器应恰好定义 1 次（实得 ' + hits.length + '）');
  }
  // 状态字节只允许一处写入（通道内部）；面板层禁直写
  for (const f of fs.readdirSync(PANEL).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(PANEL, f), 'utf8');
    assert.ok(!/\._stopState\s*=[^=]/.test(src), f + ' 里出现了 _stopState 直写（唯一写入通道被绕过）');
  }
});

test('rt: 红框只有一份存储（legacy 两张表零数据写入）', () => {
  for (const f of fs.readdirSync(PANEL).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(PANEL, f), 'utf8');
    assert.ok(!/_questErrorLogByFloor\s*=[^=]/.test(src), f + ' 仍在写 _questErrorLogByFloor（双表分叉源）');
    assert.ok(!/_questErrorDivByFloor\s*=[^=]/.test(src), f + ' 仍在写 _questErrorDivByFloor（@deprecated 表）');
    assert.ok(!/_questErrorLogByFloor\[[^\]]*\]\.push/.test(src), f + ' 仍往旧表 push 红框行');
  }
});

// ═══ ② 语义：状态机穷举 ═══
test('rt: 6×6 全部状态转移 —— 写入永不被拦（楼永远不会卡在写入通道里）', () => {
  for (const from of STATES) {
    for (const to of STATES) {
      const ag = makeAgent();
      ag._rt.state = from;
      ag.setStopState(to);
      assert.equal(ag._stopState, to, '转移被拦：' + from + ' → ' + to);
    }
  }
});

test('rt: 脏状态值一律归一到 idle（真身里永存脏值）', () => {
  for (const bad of ['FATAL', 'sending ', '', null, undefined, 0, 1, {}, 'run']) {
    const ag = makeAgent();
    ag.setStopState(bad);
    assert.equal(ag._stopState, 'idle', '脏值 ' + JSON.stringify(bad) + ' 未归一');
    assert.equal(ag._rt.violations, 1, '脏值未取证');
  }
});

test('rt: 放弃红框（fatal → idle）必同批清空全部恢复标记（唯一出口律的第二半）', () => {
  const ag = makeAgent();
  ag._rt.state = 'fatal';
  const r = ag._rt.recovery;
  r.isRecovery = true;
  r.recoveryInProgress = true;
  r.deferRenderUntilHouse1 = true;
  r.recoveryLinkEl = { fake: 'link' };
  r.inRecoverySend = true;
  r.recoveryOriginFloor = 7;
  r.recoveryRetryCount = 3;
  r.recoveryStartPerf = 1234;
  ag.setStopState('idle');
  assert.deepEqual({
    isRecovery: r.isRecovery, inProgress: r.recoveryInProgress,
    defer: r.deferRenderUntilHouse1, link: r.recoveryLinkEl, inSend: r.inRecoverySend,
    origin: r.recoveryOriginFloor, retry: r.recoveryRetryCount, perf: r.recoveryStartPerf
  }, {
    isRecovery: false, inProgress: false, defer: false, link: null, inSend: false,
    origin: 0, retry: 0, perf: 0
  }, '放弃红框后仍残留恢复标记（下一栋楼会被当成恢复中/错误记到旧楼层/首次点就判次数用尽）');
});

test('rt: fatal → sending（恢复发送）不得清空恢复标记（标记由恢复流程自己管）', () => {
  const ag = makeAgent();
  ag._rt.state = 'fatal';
  ag._rt.recovery.isRecovery = true;
  ag._rt.recovery.deferRenderUntilHouse1 = true;
  ag.setStopState('sending');
  assert.equal(ag._rt.recovery.isRecovery, true, '恢复发送被误清标记');
  assert.equal(ag._rt.recovery.deferRenderUntilHouse1, true, '恢复发送被误清渲染闸门');
});

test('rt: _floorFatal 恒等于 (state === "fatal")，两端都走同一通道', () => {
  const ag = makeAgent();
  assert.equal(ag._floorFatal, false, 'idle 时 _floorFatal 应为 false');
  ag._floorFatal = true;
  assert.equal(ag._stopState, 'fatal', '写 _floorFatal=true 未进入 fatal');
  assert.equal(ag._floorFatal, true);
  ag._floorFatal = false;
  assert.equal(ag._stopState, 'idle', '写 _floorFatal=false 未退出 fatal');
  assert.equal(ag._floorFatal, false);
  // 非 fatal 态写 false = 零动作（不得误退正在发送的楼）
  ag.setStopState('sending');
  ag._floorFatal = false;
  assert.equal(ag._stopState, 'sending', '非 fatal 态写 _floorFatal=false 误退发送态');
  // 与状态字节不可能矛盾：穷举全部状态
  for (const st of STATES) {
    const a2 = makeAgent();
    a2._rt.state = st;
    assert.equal(a2._floorFatal, st === 'fatal', 'state=' + st + ' 时 _floorFatal 语义漂移');
  }
});

test('rt: 直写 _stopState 也走唯一通道（含放弃红框的清理语义）', () => {
  const ag = makeAgent();
  ag._stopState = 'fatal';
  assert.equal(ag._rt.state, 'fatal');
  ag._rt.recovery.recoveryRetryCount = 2;
  ag._stopState = 'idle';
  assert.equal(ag._rt.state, 'idle');
  assert.equal(ag._rt.recovery.recoveryRetryCount, 0, '直写 _stopState=idle 未清恢复标记');
});

// ═══ ③ 数据：红框唯一读写口 ═══
// ═══ ④ 每个状态都有「有界出口」（楼不会无声卡在某个态里）═══
//   出口表（改一处必须同批改测试）：
//     sending   → 20min 停滞看门狗 `_capAbort`（每日开楼必武装一次）；用户 Stop → stopping
//     stopping  → 10s `_stopHealFire` 强制结算
//     fatal     → 闸门无入口自愈 / Stop 封顶收口 / 继续任务成功 / 重试耗尽封顶
//     done      → 链 finally 回 idle
const PIPE_SRC = fs.readFileSync(path.join(PANEL, 'panel-pipeline.js'), 'utf8');
const SEND_SRC = fs.readFileSync(path.join(PANEL, 'panel-send.js'), 'utf8');
const RENDER_SRC = fs.readFileSync(path.join(PANEL, 'panel-render.js'), 'utf8');

test('rt: sending 态有界出口 —— 停滞看门狗必在开楼处武装，且不被上楼层脏标记抵消', () => {
  assert.match(PIPE_SRC, /var SEND_CAP_WINDOW_MS = 20 \* 60 \* 1000;/, '停滞窗口常量被改/丢失');
  // 开楼处先归零本楼层证据（一个楼层一套证据），否则看门狗被上一层的 true 抵消
  const start = PIPE_SRC.indexOf("_tgt.setStopState('sending');");
  assert.ok(start > 0, '开楼入口形态变更');
  const seg = PIPE_SRC.slice(start, start + 900);
  for (const f of ['_sendTerminated', '_floorCompletedCleanly', '_floorOnErrorCalled', '_floorKilled']) {
    assert.match(seg, new RegExp('agent\\.' + f + ' = false;'), '开楼处未重置 ' + f + '（上楼层脏值会抵消本楼看门狗）');
  }
});

test('rt: stopping 态有界出口 —— 10s 强制结算存在且由停止入口武装', () => {
  assert.match(PIPE_SRC, /var STOP_HEAL_MS = 10000;/, '强杀窗口常量被改/丢失');
  assert.match(PIPE_SRC, /function _stopHealFire\(_ag\) \{[\s\S]{0,200}_ag\._stopState !== 'stopping'/, '_stopHealFire 丢了 stopping 守卫');
  const ALL = fs.readFileSync(path.join(PANEL, 'panel-alltxt.js'), 'utf8');
  assert.match(ALL, /_armStopHeal\(_ag\)/, '停止入口未武装 10s 兜底');
});

test('rt: 「链忙」也有有界出口 —— idle 而链忙恒真不得无限期拦发送', () => {
  assert.match(PIPE_SRC, /function _chainWatchdog\(\)/, '链锁守望缺失');
  assert.match(PIPE_SRC, /CHAIN_STALE_MS = 60000;/, '守望阈值被改（过短会误放长期开楼前的准备）');
  assert.match(PIPE_SRC, /_ag\._chainBusy = false;\s*\n\s*_ag\._chainBusySince = 0;/, '守望未复位链忙');
  assert.match(RENDER_SRC, /_chainWatchdog\(\)/, '守望未接入 1s 对账拍（存在但从不被调用）');
  // 只能“放开闸门”，不能绕过链：后续消息恒排链尾
  assert.match(PIPE_SRC, /_ag\._sendChain = _ag\._sendChain\.then\(_run, _run\);/, '串行链形态变更');
});

test('rt: 恢复成功判据 = 楼层真的开建（退回不得当成功 → 红框静默封顶）', () => {
  assert.match(PIPE_SRC, /intent\._floorOpened = true;/, '缺少“楼层真的开建”唯一回执点');
  const hits = SEND_SRC.match(/_intent\._floorOpened && agent\._stopState !== 'fatal'/g) || [];
  assert.ok(hits.length >= 2, '恢复两条路径（新楼层 / 同层重试）都必须按回执判成功（实得 ' + hits.length + '）');
  // 退回路径必须把红框数据与会话错误行回填（失败原因不得失忆）
  assert.match(SEND_SRC, /_savedErrState/, '同层重试缺红框快照');
  assert.match(SEND_SRC, /_savedErrMsgs/, '同层重试缺会话错误行快照');
});

test('rt: 渲染层自动封顶后必同批收口（封顶 ⇒ 无入口 ⇒ 退 fatal）', () => {
  const i = SEND_SRC.indexOf('function _renderAllErrorBoxes(agent) {');
  assert.ok(i > 0, '_renderAllErrorBoxes 形态变更');
  const body = SEND_SRC.slice(i, SEND_SRC.indexOf('\n}\n', i));
  assert.match(body, /_sealIfNoEntry\(agent, 'render_autocap'\)/, '渲染层封顶后未收口（fatal 会失去唯一出口）');
});

test('rt: fatal 判据全仓只有一份（管道内闸门不得自写第二套）', () => {
  const i = PIPE_SRC.indexOf("if (_tgt && _tgt._stopState === 'fatal' && !isRecovery");
  assert.ok(i > 0, '管道 fatal 闸门形态变更');
  const seg = PIPE_SRC.slice(i, i + 700);
  assert.match(seg, /_fatalEntryOf\(_tgt\)/, '管道 fatal 闸门未使用唯一判据');
  assert.match(seg, /_sealFatalToIdle\(_tgt, 'pipeline_no_entry'\)/, '管道闸门无入口时未收口');
  // 全仓：不得出现第二份 _fatalEntryOf 实现
  for (const f of fs.readdirSync(PANEL).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(PANEL, f), 'utf8');
    const n = (src.match(/function _fatalEntryOf\s*\(/g) || []).length;
    assert.ok(n === 0 || f === 'panel-send.js', f + ' 里出现了第二份入口判据实现');
  }
});

test('rt: 切换也有有界出口 —— 全屏遮罩不得永久冻结整窗', () => {
  const QUI = fs.readFileSync(path.join(PANEL, 'panel-quest-ui.js'), 'utf8');
  assert.match(QUI, /var SWITCH_STALE_MS = 15000;/, '切换守望阈值被改/丢失');
  assert.match(QUI, /function _switchWatchdog\(\)/, '切换守望缺失');
  assert.match(QUI, /_switching = true;\s*\n\s*_switchSince = Date.now\(\);/, '切换开始未打时间戳');
  assert.match(QUI, /_switching = false;\s*\n\s*_switchSince = 0;/, '切换结束未清时间戳');
  assert.match(RENDER_SRC, /_switchWatchdog\(\)/, '守望未接入 1s 对账拍');
  // 遮罩期的闸门静默必须有上限：卡滞时给反馈
  const INP = fs.readFileSync(path.join(PANEL, 'panel-input.js'), 'utf8');
  assert.match(INP, /if \(_code === 'switching'\) \{[\s\S]{0,400}_switchSince/, '闸门 switching 分支未取卡滞证据');
});

test('rt: errLog / errState / errDrop 是红框的唯一读写口', () => {
  const ag = makeAgent();
  assert.deepEqual(ag.errLog(0), [], '楼层 0 不该建红框数据');
  assert.deepEqual(ag.errLog(-3), [], '非法楼层号不该建红框数据');
  assert.deepEqual(Object.keys(ag._rt.errors), [], '非法楼层号留下了条目');
  ag.errLog(5).push({ time: '10:00', reason: 'x' });
  assert.equal(ag._rt.errors[5].log.length, 1, 'errLog 未指向唯一存储');
  assert.equal(ag._questErrorState[5].log.length, 1, '_questErrorState 与 _rt.errors 不是同一个家');
  ag.errState(5).capped = true;
  assert.equal(ag._rt.errors[5].capped, true, 'errState 未指向唯一存储');
  ag.errDrop(5);
  assert.equal(ag._rt.errors[5], undefined, 'errDrop 未删除');
  // 旧数据形态（只有键没有体）不得让读取方抛
  ag._rt.errors[9] = null;
  assert.deepEqual(ag.errLog(9), [], '空条目应被重建而不是抛');
});
