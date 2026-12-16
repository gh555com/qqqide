// ci/tests/run-budget.test.js — 工具调用的「有界等待」契约守卫（2026-12-10）。
//
// 守的是什么（18 分钟空等这一类事故的根因）：
//   ① 工具调用不许无界空等 —— 预算到点必须把控制权交还（park），进程继续在后台跑；
//   ② 结果恒带证据 —— parked / 被杀都回 jobId + logPath + 输出尾巴，禁静默丢弃；
//   ③ 壳层任何 await 必须有出口 —— 杀完必裁决（验活 + 如实回传），失速探针粒度 ≤1s 且判据 >=；
//   ④ 模型必须被告知「还在跑 ≠ 失败」（显式写「不要重跑」），否则会重跑产生第二份副作用。
//
// 这里同时钉行为（vm 跑纯函数）与接线（源码静态断言）——少一处就等于没修。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const RUN_BUDGET = path.join(ROOT, 'server-app', 'ai-panel', 'tools-run-budget.js');
const EXEC_EFFECT = path.join(ROOT, 'server-app', 'ai-panel', 'tools-exec-effect.js');
const TOOL_DEFS = path.join(ROOT, 'server-app', 'ai-panel', 'tools-defs.js');
const QZ_SPAWN = path.join(ROOT, 'shell', 'qz-spawn.ts');
const PRELOAD = path.join(ROOT, 'shell', 'preload.ts');

function loadSandbox() {
  const src = fs.readFileSync(RUN_BUDGET, 'utf8');
  const sandbox = {
    getBridge: () => null,
    questStore: { getProjectRoot: () => 'E:/proj' },
    window: {},
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\n;__exp = { _runBudgetMs, _runLogPath, _fmtMs, _fmtParked, _fmtJobStatus };', sandbox);
  return sandbox.__exp;
}

test('预算解析：默认 120s / 秒与毫秒的界限 / 0=不限 / 2h 封顶', () => {
  const { _runBudgetMs } = loadSandbox();
  assert.equal(_runBudgetMs({}), 120000, '缺省 = 120s 交还控制权');
  assert.equal(_runBudgetMs({ timeout: 0 }), 0, '0 = 不限（仍受 2h 机器上限）');
  assert.equal(_runBudgetMs({ timeout: '0' }), 0, '字符串 0 同义');
  assert.equal(_runBudgetMs({ timeout: 30 }), 30000, '<1000 按秒');
  assert.equal(_runBudgetMs({ timeout: 600 }), 600000, '长任务可显式声明');
  assert.equal(_runBudgetMs({ timeout: 7200000 }), 7200000, '毫秒档原样');
  assert.equal(_runBudgetMs({ timeout: 99999999 }), 7200000, '封顶 = 2h');
  assert.equal(_runBudgetMs({ budget: 45 }), 45000, 'budget 别名');
  assert.equal(_runBudgetMs({ timeout: 'abc' }), 120000, '脏值回落默认');
});

test('日志落点：项目根下 _qqq/tmp，文件名唯一', () => {
  const { _runLogPath } = loadSandbox();
  const p1 = _runLogPath();
  const p2 = _runLogPath();
  assert.ok(p1.indexOf('E:/proj/_qqq/tmp/run-') === 0, '必须落在项目根的 _qqq/tmp：' + p1);
  assert.ok(/\.log$/.test(p1), '必须是 .log');
  assert.notEqual(p1, p2, '同一秒两次调用也必须唯一（防两次运行写同一份证据）');
});

test('parked 文本：还在跑 ≠ 失败 / 写清 job_id 与日志 / 显式禁重跑', () => {
  const { _fmtParked } = loadSandbox();
  const text = _fmtParked({
    pid: 1234, durationMs: 120000, silentMs: 118000,
    jobId: 'ai-q1-1-abcd', logPath: 'E:/proj/_qqq/tmp/run-1.log', logErrPath: 'E:/proj/_qqq/tmp/run-1.log.err',
    stdout: 'line-1\nline-2', stderr: 'warn',
  }, 120000);
  assert.ok(/STILL RUNNING/.test(text), '必须标明还在运行');
  assert.ok(/不要重跑/.test(text), '必须显式禁重跑（模型最容易犯的错）');
  assert.ok(text.indexOf('ai-q1-1-abcd') >= 0, '必须带 job_id');
  assert.ok(text.indexOf('run-1.log') >= 0, '必须带日志路径');
  assert.ok(text.indexOf('line-2') >= 0, '必须带输出尾巴（有证据才谈得上判断）');
  assert.ok(text.indexOf('run_status') >= 0 && text.indexOf('run_kill') >= 0, '必须给下一步工具');
});

test('壳层契约：park / 裁决机 / 失速探针 / 日志 / 作业 IPC 都在', () => {
  const src = fs.readFileSync(QZ_SPAWN, 'utf8');
  assert.ok(/Date\.now\(\) - lastIOAt >= stallMs/.test(src), '失速判据必须是 >=（严格大于会多等一个探针周期）');
  assert.ok(/Math\.min\(1000, Math\.max\(50, Math\.floor\(stallMs \/ 10\)\)\)/.test(src), '失速探针必须 ≤1s（旧 stall/4 = 225s 是 18m45s 的真身）');
  assert.ok(/status: 'parked'/.test(src), '预算到点必须回 parked（不是杀）');
  assert.ok(/survivedPids/.test(src), '杀完必须回验活结果');
  assert.ok(/qqqide:qz:job/.test(src), '必须有作业 status/kill/list IPC');
  assert.ok(/stdio: \[brief\.stdinData \? 'pipe' : 'ignore'/.test(src), 'stdin 默认 ignore（否则读 stdin 的命令永远等 EOF）');
  assert.ok(/logStream/.test(src) && /logErrStream/.test(src), '输出必须边跑边落盘（证据先行）');
  assert.ok(/child did not ack exit/.test(src), '杀不动必须自己落定（禁 promise 永不落地）');
  assert.ok(/export async function killAllRunJobs/.test(src), '必须有退场收口（作业不能变成无主孤儿）');

  // 退场必须真的挂到 before-quit 上：有函数没人调 = 等于没有
  const quitSrc = fs.readFileSync(path.join(ROOT, 'shell', 'shutdown.ts'), 'utf8');
  assert.ok(/killAllRunJobs\(/.test(quitSrc), 'shutdown 没有调用 killAllRunJobs（退出时仍在飞作业会变孤儿）');
});

test('渲染层契约：四处 spawn 全带预算/作业/日志，parked 先落定', () => {
  const src = fs.readFileSync(EXEC_EFFECT, 'utf8');
  // 只数「brief 字段」（带尾逗号）：2026-12-11 起同一个字面量还出现在 runStripSpawn 的 meta 参数里
  const budget = (src.match(/budgetMs: _budgetMs,/g) || []).length;
  const jobId = (src.match(/jobId: _spawnTag,/g) || []).length;
  const logPath = (src.match(/logPath: _logPath,/g) || []).length;
  assert.equal(budget, 4, 'run_command 的 4 条 spawn 路径（ssh/数组/整串/posix）都要带预算，实际 ' + budget);
  assert.equal(jobId, 4, '四条路径都要带 jobId，实际 ' + jobId);
  assert.equal(logPath, 4, '四条路径都要带日志落点，实际 ' + logPath);
  const parkAt = src.indexOf("result.status === 'parked'");
  const exitAt = src.indexOf('if (result.exitCode === 0)');
  assert.ok(parkAt > 0, '必须有 parked 分支');
  assert.ok(parkAt < exitAt, 'parked 必须先于 exitCode 判定（否则 -1 会被当成失败）');
});

test('工具表：run_status / run_kill 已登记，run_command 描述改写', () => {
  const defs = fs.readFileSync(TOOL_DEFS, 'utf8');
  assert.ok(/name: 'run_status'/.test(defs), 'run_status 必须登记');
  assert.ok(/name: 'run_kill'/.test(defs), 'run_kill 必须登记');
  assert.ok(/run_status: 'EFFECT'/.test(defs) && /run_kill: 'EFFECT'/.test(defs), '两者都是 EFFECT（禁走 READ 缓存：状态必须新鲜）');
  assert.ok(/default 120/.test(defs), 'run_command 描述必须写默认预算');
  assert.ok(!/Timeout 2h, stall 15min/.test(defs), '旧描述（2h/15min）必须消失');
  const preload = fs.readFileSync(PRELOAD, 'utf8');
  assert.ok(/qqqide:qz:job/.test(preload), 'preload 必须暴露 qz.job 只读桥');
});
