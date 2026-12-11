// ci/tests/run-strip.test.js — 「命令卡实时条 + 单条命令结束钮」契约守卫（2026-12-10）。
//
// 守的是什么：
//   ① 在飞命令必须可被看见 —— 壳层一创建就把作业登进表（旧行为只在 park 时才登记，
//      所以命令到点前 UI 无 id 可问，用户只能干等）；
//   ② 在飞命令必须可被单独结束 —— 结束走同一裁决机（killReason=user），结局如实回传；
//   ③ 实时条只显示事实 —— 数字来自壳层（elapsed/silent/stdoutBytes），缺表时退本地秒表；
//   ④ 不留后台空转 —— 元素被驱逐 / 结束即停表（1s 一次的 IPC 环路必须自己收）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const STRIP = path.join(ROOT, 'server-app', 'ai-panel', 'tools-run-strip.js');
const EXEC_EFFECT = path.join(ROOT, 'server-app', 'ai-panel', 'tools-exec-effect.js');
const BUDGET = path.join(ROOT, 'server-app', 'ai-panel', 'tools-run-budget.js');
const QZ_SPAWN = path.join(ROOT, 'shell', 'qz-spawn.ts');
const INDEX_HTML = path.join(ROOT, 'server-app', 'ai-panel', 'index.html');
const DEFAULTS = path.join(ROOT, 'server-app', 'core', 'defaults.js');
const SETTINGS = path.join(ROOT, 'server-app', 'core', 'settings.js');

function loadStrip(extra) {
  const src = fs.readFileSync(STRIP, 'utf8');
  const sandbox = Object.assign({ window: {}, console, getBridge: () => null }, extra || {});
  vm.createContext(sandbox);
  vm.runInContext(src + '\n;__exp = { _rsFmtMs, _rsFmtBytes, _rsT, runStripBegin, runStripSpawn };', sandbox);
  return sandbox.__exp;
}

// ── 最小 DOM（只实现实时条用到的那几个方法）——行为断言不靠人眼 ──
function mkEl(tag) {
  const el = {
    tagName: tag, className: '', children: [], parentNode: null, style: {}, attrs: {}, listeners: {}, _text: '',
    set textContent(v) { this._text = String(v); },
    get textContent() { return this._text; },
    appendChild(c) { c.parentNode = el; el.children.push(c); return c; },
    insertBefore(c, ref) {
      c.parentNode = el;
      const i = el.children.indexOf(ref);
      if (i < 0) el.children.push(c); else el.children.splice(i, 0, c);
      return c;
    },
    removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentNode = null; return c; },
    addEventListener(t, f) { (el.listeners[t] = el.listeners[t] || []).push(f); },
    setAttribute(k, v) { el.attrs[k] = v; },
    fire(t) { (el.listeners[t] || []).forEach((f) => f({ preventDefault() { }, stopPropagation() { } })); },
  };
  return el;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('行为：挂条 → 轮询壳层数字 → 点结束走 job kill → 撤条/驱逐即停表', { timeout: 15000 }, async () => {
  const killCalls = [];
  let jobCalls = 0;
  const bridge = {
    qz: {
      job: async (req) => {
        if (req.op === 'kill') { killCalls.push(req.jobId); return { ok: true, killed: true, stillAlive: false }; }
        jobCalls++;
        return { ok: true, running: true, elapsedMs: 12000, silentMs: 3000, stdoutBytes: 1229 };
      },
      kill: async () => true,
    },
  };
  const doc = { createElement: (t) => mkEl(t) };
  const t = (k, fb, p) => {
    let s = fb;
    if (p) Object.keys(p).forEach((kk) => { s = s.split('{' + kk + '}').join(String(p[kk])); });
    return s;
  };
  const { runStripBegin } = loadStrip({
    document: doc, getBridge: () => bridge, _i: t,
    setInterval, clearInterval, setTimeout, clearTimeout,
  });

  const contentWrap = mkEl('div');
  const lastPara = mkEl('div');
  contentWrap.appendChild(lastPara);
  const agent = { _activeAiDiv: { _contentWrap: contentWrap, _lastParaEl: lastPara } };

  const strip = runStripBegin(agent, { jobId: 'j-1', cmd: 'ping -n 20' });
  const strip2Holder = { s: null };
  try {
  assert.ok(strip && strip.el, '有 jobId + DOM 锚点就必须挂条');
  assert.equal(contentWrap.children.length, 2, '条子必须插进回答容器');
  assert.equal(contentWrap.children[1], lastPara, '恒贴在实时打字块之前（禁被流式渲染覆盖）');
  assert.equal(strip.el.attrs['data-job'], 'j-1');

  await sleep(60);
  const tSpan = strip.el.children[1];
  const mSpan = strip.el.children[2];
  assert.ok(jobCalls >= 1, '必须向壳层问过状态');
  assert.ok(/12s/.test(tSpan.textContent), '时长用壳层事实（不是本地钟）：' + tSpan.textContent);
  assert.ok(/3s/.test(mSpan.textContent) && /1\.2 KB/.test(mSpan.textContent), '静默/字节都得从壳层拿：' + mSpan.textContent);

  const btn = strip.el.children[3];
  btn.fire('click');
  await sleep(20);
  assert.deepStrictEqual(killCalls, ['j-1'], '点结束 = 结束这一条命令（走作业表 kill）');
  assert.ok(btn.attrs['data-x'] === undefined && btn.disabled === true, '点过就禁用（禁二次误触）');

  // 预算到点 → 转后台：条子留下、口径变「后台运行中」、结束钮照旧可用
  strip.toBackground();
  await sleep(20);
  assert.ok(tSpan.textContent.indexOf('后台运行中') === 0, '后台口径必须显式：' + tSpan.textContent);

  strip.end();
  assert.equal(contentWrap.children.length, 1, '结束必须撤条');

  // 驱逐：元素被移除 → 下一拍自己停表（1s IPC 环路禁后台空转）
  const strip2 = runStripBegin(agent, { jobId: 'j-2' });
  strip2Holder.s = strip2;
  assert.ok(strip2.el.parentNode, '第二条子正常挂上');
  contentWrap.removeChild(strip2.el);
  await sleep(1200);
  assert.equal(strip2.el.parentNode, null, '被驱逐后不得再被找回/改写');
  } finally {
    // 断言失败也不得把 1s 定时器留在事件循环里（否则单测进程永不退出 = 15min 失速看门狗）
    try { strip && strip.end(); } catch (_) { }
    try { strip2Holder.s && strip2Holder.s.end(); } catch (_) { }
  }
});

test('格式化：秒表与字节都是给人看的事实，不是百分比', () => {
  const { _rsFmtMs, _rsFmtBytes } = loadStrip();
  assert.equal(_rsFmtMs(0), '0s');
  assert.equal(_rsFmtMs(12000), '12s');
  assert.equal(_rsFmtMs(65000), '1m05s');
  assert.equal(_rsFmtMs(3720000), '1h02m');
  assert.equal(_rsFmtBytes(0), '0 B');
  assert.equal(_rsFmtBytes(300), '300 B');
  assert.equal(_rsFmtBytes(1229), '1.2 KB');
  assert.equal(_rsFmtBytes(3.5 * 1024 * 1024), '3.5 MB');
});

test('无 jobId / 无 DOM 锚点 → 不挂条（绝不假装有进度）', () => {
  const { runStripBegin } = loadStrip();
  assert.equal(runStripBegin({}, { jobId: '' }), null, '没有 jobId 就没有可结束的对象');
  assert.equal(runStripBegin({}, { jobId: 'x' }), null, '没有 AI 回答 DOM 时不显示');
});

test('实时条源码契约：轮询壳层状态 / 结束走 job kill / 旧包退按标签树杀 / 驱逐即停表', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/op: 'status', jobId: jobId/.test(src), '必须轮询壳层在飞作业状态');
  assert.ok(/op: 'kill', jobId: jobId/.test(src), '结束必须走作业表 kill（树杀 + 验活）');
  assert.ok(/br\.qz\.kill\(jobId\)/.test(src), '旧包没有在飞作业表 → 回退按标签树杀（禁点了没反应）');
  assert.ok(/if \(!el\.parentNode\) \{ end\(\); return; \}/.test(src), '元素被驱逐必须自己停表（禁后台空转）');
  assert.ok(/Run_strip|run-strip/.test(src) && /rs-stop/.test(src), '实时条与结束钮的 DOM 类名必须唯一');
  assert.ok(/stdoutBytes/.test(src), '字节数来自壳层实时统计');
});

test('接线：四条 spawn 路径都过 runStripSpawn，收尾必撤条', () => {
  const src = fs.readFileSync(EXEC_EFFECT, 'utf8');
  const n = (src.match(/await runStripSpawn\(ownerAgent,/g) || []).length;
  assert.equal(n, 4, 'ssh / 数组 / 整串 / posix 四条路径都必须挂实时条，实际 ' + n);
  const fnStart = src.indexOf('async function executeRunCommand(');
  const fnEnd = src.indexOf('// ============================================================', fnStart + 10);
  const body = src.slice(fnStart, fnEnd > 0 ? fnEnd : src.length);
  assert.ok(fnStart > 0 && body.length > 500, 'executeRunCommand 必须存在');
  assert.ok(!/await bridge\.qz\.spawn\(/.test(body), 'run_command 体内不得再裸调 bridge.qz.spawn（否则该路径没有实时条）');
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/finally \{\s*if \(strip && !keep\) \{ try \{ strip\.end\(\); \} catch/.test(strip), '结束/异常/中止三路都必须撤条');
  assert.ok(/\[STOPPED\] 已由用户结束/.test(src), '用户结束的结局必须如实回传给模型');
});

test('壳层：作业一创建就进表，kill 走同一裁决机', () => {
  const src = fs.readFileSync(QZ_SPAWN, 'utf8');
  assert.ok(/const liveJobId = \(brief\.jobId \|\| ''\)\.trim\(\)/.test(src), '带 jobId 的 spawn 必须在创建时登记');
  assert.ok(/_runJobs\.set\(liveJobId, jobRec\)/.test(src), '在飞作业必须立刻进作业表');
  assert.ok(/jobRec\.kill = \(reason\?: string\) => killNow/.test(src), '作业 kill 必须复用裁决机（禁绕开它直接 taskkill）');
  assert.ok(/stdoutBytes: rec\.stdoutBytes \|\| 0/.test(src), '状态必须带字节数');
  assert.ok(/jobRec\.stdoutBytes = \(jobRec\.stdoutBytes \|\| 0\) \+ d\.length/.test(src), '字节必须边跑边累计');
  assert.ok(/'user'/.test(src), "killReason 必须能表达「用户结束」");
});

test('设置：单条命令上限有出厂默认 + 设置项，预算读它', () => {
  const def = fs.readFileSync(DEFAULTS, 'utf8');
  assert.ok(/'ai\.runBudgetSec': '120'/.test(def), '出厂默认 120s 必须在唯一真理源里');
  const st = fs.readFileSync(SETTINGS, 'utf8');
  assert.ok(/key: 'ai\.runBudgetSec'/.test(st), '设置面板必须有这一项');
  assert.ok(/stops: \['60', '120', '300', '600'\]/.test(st), '档位 = 1m / 2m / 5m / 10m');
  const budget = fs.readFileSync(BUDGET, 'utf8');
  assert.ok(/qqqSettings\.get\('ai\.runBudgetSec'/.test(budget), '预算解析必须读设置（禁写死 120s）');
  assert.ok(/return _runBudgetSettingMs\(\);/.test(budget), '未显式声明时走设置值');
});

test('后台模式：park 后条子留下继续计时，作业跑完自己收', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/r\.status === 'parked'[\s\S]{0,80}toBackground\(\)/.test(src), 'park 后必须转后台模式（而不是撒条）——那正是用户最需要结束的时刻');
  assert.ok(/if \(strip && !keep\)/.test(src), '非 parked 仍然收条（禁留常驻元素）');
  assert.ok(/last\.running === false\) \{ end\(\); \}/.test(src), '后台作业自己跑完 → 条子自己收（禁留假“运行中”）');
  assert.ok(/ai\.run\.bg/.test(src), '后台口径要有自己的文案键');
});

test('面板：实时条脚本已登记 + 样式在唯一 CSS 处', () => {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  assert.ok(/<script src="tools-run-strip\.js"><\/script>/.test(html), 'index.html 必须加载实时条模块');
  assert.ok(/\.run-strip\{/.test(html) && /\.run-strip \.rs-stop/.test(html), '实时条样式必须存在');
  assert.ok(!/#[0-9a-fA-F]{6}[^;]*\.run-strip/.test(html), '样式必须走主题变量（禁硬编码颜色）');
});
