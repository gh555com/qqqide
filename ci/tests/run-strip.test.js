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
const TOOL_DEFS = path.join(ROOT, 'server-app', 'ai-panel', 'tools-defs.js');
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
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k] : null; },
    removeAttribute(k) { delete el.attrs[k]; },
    fire(t) { (el.listeners[t] || []).forEach((f) => f({ preventDefault() { }, stopPropagation() { } })); },
  };
  return el;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 实时条节点靠 data-role 定位（不靠下标：条子会随需求加行，下标断言只会变成维护负担）
function findRole(root, role) {
  if (!root) return null;
  if (root.attrs && root.attrs['data-role'] === role) return root;
  for (const c of root.children || []) {
    const hit = findRole(c, role);
    if (hit) return hit;
  }
  return null;
}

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
  // ★ 现场复现（2026-12-11）：面板的 window._i 只有两个形参，第三参被静默丢掉。
  //   实时条必须自己在回退路径插值 —— 否则用户看到的就是「运行中 {t}」。
  const t = (k, fb) => fb;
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
  const tSpan = findRole(strip.el, 'rs-t');
  const mSpan = findRole(strip.el, 'rs-m');
  assert.ok(jobCalls >= 1, '必须向壳层问过状态');
  assert.ok(/12s/.test(tSpan.textContent), '时长用壳层事实（不是本地钟）：' + tSpan.textContent);
  assert.ok(tSpan.textContent.indexOf('{') < 0, '占位符绝不上屏（_i 旧版只有两参的现场）：' + tSpan.textContent);
  assert.ok(/3s/.test(mSpan.textContent) && /1\.2 KB/.test(mSpan.textContent), '静默/字节都得从壳层拿：' + mSpan.textContent);
  assert.ok(mSpan.textContent.indexOf('{') < 0, '占位符绝不上屏：' + mSpan.textContent);
  assert.equal(strip.el.attrs['data-idle'], '0', '3s 静默不是警示态');

  const btn = findRole(strip.el, 'rs-stop');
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
  assert.ok(/last\.running === false\) \{ end\(\); return; \}/.test(src), '后台作业自己跑完 → 条子自己收（禁留假“运行中”）');
  assert.ok(/ai\.run\.bg/.test(src), '后台口径要有自己的文案键');
});

test('面板：实时条脚本已登记 + 样式在唯一 CSS 处', () => {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  assert.ok(/<script src="tools-run-strip\.js"><\/script>/.test(html), 'index.html 必须加载实时条模块');
  assert.ok(/\.run-strip\{/.test(html) && /\.run-strip \.rs-stop/.test(html), '实时条样式必须存在');
  assert.ok(!/#[0-9a-fA-F]{6}[^;]*\.run-strip/.test(html), '样式必须走主题变量（禁硬编码颜色）');
});

test('零字节：说「尚无输出」而不是「静默 == 已运行」，静默 ≥10s 进警示态', { timeout: 15000 }, async () => {
  const bridge = {
    qz: {
      job: async (req) => (req.op === 'kill'
        ? { ok: true, killed: true, stillAlive: false }
        : { ok: true, running: true, elapsedMs: 13000, silentMs: 12500, stdoutBytes: 0 }),
      kill: async () => true,
    },
  };
  const contentWrap = mkEl('div');
  const agent = { _activeAiDiv: { _contentWrap: contentWrap, _lastParaEl: null } };
  const { runStripBegin } = loadStrip({
    document: { createElement: (t) => mkEl(t) }, getBridge: () => bridge, _i: (k, fb) => fb,
    setTimeout, clearTimeout,
  });
  const strip = runStripBegin(agent, { jobId: 'j-zero' });
  try {
    await sleep(60);
    const mSpan = findRole(strip.el, 'rs-m');
    assert.strictEqual(mSpan.textContent, '尚无输出', '零字节不得把两个相同数字并排：' + mSpan.textContent);
    assert.equal(strip.el.attrs['data-idle'], '1', '静默 ≥ 10s 必须看得见（空心环节点）');
    assert.strictEqual(strip.el.attrs['role'], 'status', '条子必须可被读屏识别为状态区');
  } finally { try { strip.end(); } catch (_) { } }
});

test('结束不干净：如实上屏「结束未完成」并允许再点一次（禁写成已结束）', { timeout: 15000 }, async () => {
  const bridge = {
    qz: {
      job: async (req) => (req.op === 'kill'
        ? { ok: true, killed: true, stillAlive: true }
        : { ok: true, running: true, elapsedMs: 8000, silentMs: 500, stdoutBytes: 640 }),
      kill: async () => true,
    },
  };
  const contentWrap = mkEl('div');
  const agent = { _activeAiDiv: { _contentWrap: contentWrap, _lastParaEl: null } };
  const { runStripBegin } = loadStrip({
    document: { createElement: (t) => mkEl(t) }, getBridge: () => bridge, _i: (k, fb) => fb,
    setTimeout, clearTimeout,
  });
  const strip = runStripBegin(agent, { jobId: 'j-stuck' });
  try {
    await sleep(60);
    const btn = findRole(strip.el, 'rs-stop');
    btn.fire('click');
    await sleep(60);
    assert.strictEqual(findRole(strip.el, 'rs-m').textContent, '结束未完成，仍在运行', '杀不干净必须上屏');
    assert.equal(btn.disabled, false, '允许再点一次（人可能想重试）');
    assert.equal(btn.textContent, '结束', '钮文字回到可点状态');
  } finally { try { strip.end(); } catch (_) { } }
});

test('宿主 i18n：面板 _i 必须是三参（params 透传 + 自插值）', () => {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  assert.ok(/window\._i = function \(key, fallback, params\)/.test(html), '面板 _i 必须接受第三参（旧版两参 = 带参文案全露占位符）');
  assert.ok(/parent\._i\(key, fallback, params\)/.test(html), 'params 必须透传给父窗口（core/i18n.js 的插值在那里）');
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/s = s\.split\('\{' \+ k \+ '\}'\)\.join\(String\(params\[k\]\)\)/.test(strip), '消费方也要自己插值一道（不依赖宿主版本）');
});

test('i18n：实时条三个新文案键已在 13 语言里登记（bg / noOutput / killFail）', () => {
  const dir = path.join(ROOT, 'server-app', 'locales');
  const langs = ['zh', 'zh-tw', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'ru', 'ar', 'hi', 'vi', 'pt-BR'];
  for (const l of langs) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, l + '.json'), 'utf8'));
    const run = (j.ai && j.ai.run) || {};
    for (const k of ['bg', 'noOutput', 'killFail']) {
      assert.ok(typeof run[k] === 'string' && run[k].length > 0, '[' + l + '] ai.run.' + k + ' 缺失（缺键 = 那个语言回落中文）');
    }
    assert.ok(run.bg.indexOf('{t}') >= 0, '[' + l + '] bg 必须带 {t} 占位符');
  }
});

// ════════════════════════════════════════════════════════════════════════════
// 2026-12-11：条子要说清「哪条命令 / 为什么跑 / 大概多久」
// ════════════════════════════════════════════════════════════════════════════

function mkStripEnv(bridge, extra) {
  const contentWrap = mkEl('div');
  const agent = { _activeAiDiv: { _contentWrap: contentWrap, _lastParaEl: null } };
  const { runStripBegin } = loadStrip(Object.assign({
    document: { createElement: (t) => mkEl(t) }, getBridge: () => bridge,
    // 宿主旧版（两参）：条子必须自己在回退路径插值，占位符绝不上屏
    _i: (k, fb) => fb, setTimeout, clearTimeout,
  }, extra || {}));
  return { agent, contentWrap, runStripBegin };
}

test('说清三个事实：哪条命令 / 为什么跑 / 大概多久（同一份工具调用的事实）', { timeout: 15000 }, async () => {
  const bridge = {
    qz: {
      job: async () => ({ ok: true, running: true, elapsedMs: 6200, silentMs: 800, stdoutBytes: 0, logPath: '' }),
      kill: async () => true,
    },
  };
  const { agent, runStripBegin } = mkStripEnv(bridge);
  const cmd = 'node ci/check-syntax.js';
  const purpose = '跑一遍语法检查，确认刚改的这两个文件还能编过';
  const strip = runStripBegin(agent, { jobId: 'j-say', cmd, purpose, etaSec: 30, budgetMs: 120000 });
  try {
    await sleep(60);
    const why = findRole(strip.el, 'rs-why');
    const cmdEl = findRole(strip.el, 'rs-cmd');
    assert.ok(why && why.textContent === purpose, '为什么跑必须上屏（模型写的那句话原文）');
    assert.ok(cmdEl && cmdEl.textContent === cmd, '正在执行哪条命令必须上屏');
    assert.equal(cmdEl.title, cmd, '全文进 title（长了就被省略号截，但能悬停看全）');
    assert.equal(cmdEl.attrs.dir, 'ltr', '命令恒左起（阿拉伯语界面也不倒着排）');
    const m = findRole(strip.el, 'rs-m').textContent;
    assert.ok(m.indexOf('预计 ~30s') >= 0, '自报预计必须上屏：' + m);
    assert.ok(m.indexOf('{') < 0, '占位符绝不上屏：' + m);
    assert.ok(!/\.innerHTML\s*=/.test(fs.readFileSync(STRIP, 'utf8')), '命令与模型的话都是不可信输入：实时条禁拼 HTML（只走 textContent）');
  } finally { try { strip.end(); } catch (_) { } }
});

test('超过预估如实说超；没自报只说预算上限（禁编数字）', { timeout: 15000 }, async () => {
  const bridge = {
    qz: {
      job: async () => ({ ok: true, running: true, elapsedMs: 12000, silentMs: 12000, stdoutBytes: 0 }),
      kill: async () => true,
    },
  };
  const { agent, runStripBegin } = mkStripEnv(bridge);
  // ① 自报 5s，实际跑了 12s → 必须说超过预估（不能说「预计 ~5s」假装没超）
  const s1 = runStripBegin(agent, { jobId: 'j-over', cmd: 'x', etaSec: 5 });
  // ② 没自报 → 只报预算上限（这是到点会交还控制权的真实数字，不是猜测）
  const s2 = runStripBegin(agent, { jobId: 'j-limit', cmd: 'y', budgetMs: 120000 });
  try {
    await sleep(60);
    assert.ok(/已超预估/.test(findRole(s1.el, 'rs-m').textContent), '超时后必须如实改口：' + findRole(s1.el, 'rs-m').textContent);
    assert.ok(/上限 2m00s/.test(findRole(s2.el, 'rs-m').textContent), '没有预计时必须说预算上限：' + findRole(s2.el, 'rs-m').textContent);
  } finally { try { s1.end(); } catch (_) { } try { s2.end(); } catch (_) { } }
});

test('日志钮：点开就地看尾巴（文件名 + 内容都填上），「在 Roam 中打开」只走 Roam 定位', { timeout: 15000 }, async () => {
  const roamCalls = [];
  const bridge = {
    qz: {
      job: async () => ({ ok: true, running: true, elapsedMs: 3000, silentMs: 200, stdoutBytes: 10, logPath: 'D:/proj/_qqq/tmp/run-1.log', stdoutTail: 'line-1\nline-2', stderrTail: '' }),
      kill: async () => true,
    },
    // 旧去向（OS 文件管理器）：现在绝不能再被调用
    shell: { showItemInFolder: () => { throw new Error('禁止再走 OS 文件管理器'); }, openPath: () => { throw new Error('禁止再走 OS 文件管理器'); } },
  };
  const noLogBridge = { qz: { job: async () => ({ ok: true, running: true, elapsedMs: 3000, silentMs: 200, stdoutBytes: 10, logPath: '' }), kill: async () => true } };
  const envA = mkStripEnv(noLogBridge);
  const envB = mkStripEnv(bridge, { parent: { __qqq_roamRevealPath: (p) => { roamCalls.push(p); } } });
  const noLog = envA.runStripBegin(envA.agent, { jobId: 'j-nolog', cmd: 'a' });
  const withLog = envB.runStripBegin(envB.agent, { jobId: 'j-log', cmd: 'b' });
  try {
    // 两档同时验：壳层没落点 → 钮隐藏；有了 → 钮可见且可点
    await sleep(80);
    const logBtn = findRole(withLog.el, 'rs-log');
    assert.ok(logBtn, '日志钮必须存在（但可以隐藏）');
    assert.equal(logBtn.attrs.hidden, undefined, '壳层给了 logPath → 钮必须可见');
    assert.equal(findRole(noLog.el, 'rs-log').attrs.hidden, '', '壳层没给 logPath → 不摆一个点了没反应的钮');
    logBtn.fire('click');
    // ★ 2026-12-18 现场：日志框永远是空框 —— 旧实现按 .attrs 扫子节点（测试桩自造属性，真 DOM 没有）。
    const box = findRole(withLog.el, 'rs-logbox');
    assert.ok(box, '点日志必须在条子里就地展开（零 OS 依赖，三平台一致）');
    assert.equal(findRole(box, 'rs-logtail').textContent, 'line-1\nline-2', '尾巴就是壳层状态里的原文（不是本地编的）');
    assert.equal(findRole(box, 'rs-logpath').textContent, 'run-1.log', '日志文件名必须上屏（空着就是那个「空白小条」）');
    findRole(box, 'rs-reveal').fire('click');
    assert.deepEqual(roamCalls, ['D:/proj/_qqq/tmp/run-1.log'], '打开 = 在 Roam 中定位这份日志（不经 OS 文件管理器）');
    logBtn.fire('click');
    assert.equal(findRole(withLog.el, 'rs-logbox'), null, '再点一次收起（少就是多：不常驻占位）');
  } finally { try { noLog.end(); } catch (_) { } try { withLog.end(); } catch (_) { } }
});

test('日志去向：父窗没有直调入口时，走同源 postMessage（roam-reveal-path）', { timeout: 15000 }, async () => {
  const posted = [];
  const bridge = {
    qz: { job: async () => ({ ok: true, running: true, elapsedMs: 1000, silentMs: 100, stdoutBytes: 3, logPath: 'D:/p/_qqq/tmp/run-9.log', stdoutTail: 'abc' }), kill: async () => true },
  };
  const env = mkStripEnv(bridge, { parent: { postMessage: (m) => posted.push(m) } });
  const s = env.runStripBegin(env.agent, { jobId: 'j-pm', cmd: 'x' });
  try {
    await sleep(60);
    findRole(s.el, 'rs-log').fire('click');
    findRole(findRole(s.el, 'rs-logbox'), 'rs-reveal').fire('click');
    assert.equal(posted.length, 1, '必须发出一条定位消息');
    assert.equal(posted[0].type, 'qqqide-overlay');
    assert.equal(posted[0].action, 'roam-reveal-path');
    assert.equal(posted[0].text, 'D:/p/_qqq/tmp/run-9.log');
  } finally { try { s.end(); } catch (_) { } }
});

test('源码闸：实时条只用真实 DOM API（.attrs 是测试桩自造属性 —— 真实 DOM 没有 → 单测全绿而界面恒空）', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  assert.ok(!/\.attrs\b/.test(src), '实时条源码禁读 .attrs（2026-12-18：日志框永远空白就是这个）');
});

test('日志尾巴：零输出说「尚无输出」；stderr 单独成段（两路都不丢）', { timeout: 15000 }, async () => {
  const bridge = {
    qz: {
      job: async () => ({ ok: true, running: true, elapsedMs: 9000, silentMs: 9000, stdoutBytes: 0, logPath: 'D:/p/run-2.log', stdoutTail: 'out-line', stderrTail: 'err-line' }),
      kill: async () => true,
    },
  };
  const emptyBridge = { qz: { job: async () => ({ ok: true, running: true, elapsedMs: 2000, silentMs: 2000, stdoutBytes: 0, logPath: 'D:/p/run-3.log', stdoutTail: '', stderrTail: '' }), kill: async () => true } };
  const envA = mkStripEnv(bridge);
  const envB = mkStripEnv(emptyBridge);
  const s1 = envA.runStripBegin(envA.agent, { jobId: 'j-both', cmd: 'x' });
  const s2 = envB.runStripBegin(envB.agent, { jobId: 'j-empty', cmd: 'y' });
  try {
    await sleep(80);
    findRole(s1.el, 'rs-log').fire('click');
    findRole(s2.el, 'rs-log').fire('click');
    const t1 = findRole(findRole(s1.el, 'rs-logbox'), 'rs-logtail').textContent;
    assert.ok(t1.indexOf('out-line') >= 0 && t1.indexOf('err-line') >= 0 && t1.indexOf('stderr') >= 0, 'stdout 与 stderr 都要给，且标明哪段是 stderr：' + t1);
    const t2 = findRole(findRole(s2.el, 'rs-logbox'), 'rs-logtail').textContent;
    assert.equal(t2, '尚无输出', '零字节时不能是一片空白（用户会以为按钮坏了）：' + t2);
  } finally { try { s1.end(); } catch (_) { } try { s2.end(); } catch (_) { } }
});

test('接线：命令原文 / 为什么跑 / 预计 三项都下到壳层（后台作业自己也能说清身份）', () => {
  const exec = fs.readFileSync(EXEC_EFFECT, 'utf8');
  const n = (exec.match(/\{ purpose: _purpose, etaSec: _etaSec, budgetMs: _budgetMs \}/g) || []).length;
  assert.equal(n, 4, 'ssh / 数组 / 整串 / posix 四条路径都必须带上三项，实际 ' + n);
  assert.ok(/args\.purpose \|\| args\.why \|\| args\.reason/.test(exec), 'purpose 缺省要有回落（禁因一个可选字段丢整条命令的说明）');
  assert.ok(/ssh ' \+ String\(args\.ssh\)\.trim\(\) \+ ' › ' \+ _dispCmd/.test(exec), 'SSH 命令要在命令行里写清远端主机');
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/if \(label\) brief\.label = String\(label\)/.test(strip), '命令原文必须随 brief 下到壳层');
  assert.ok(/if \(meta && meta\.purpose\) brief\.purpose = String\(meta\.purpose\)/.test(strip), '为什么跑必须随 brief 下到壳层');
  const qz = fs.readFileSync(QZ_SPAWN, 'utf8');
  assert.ok(/cmd: _jobLabel\(brief\), purpose: String\(brief\.purpose \|\| ''\)/.test(qz), '作业记录必须存命令与目的（run_status 后来要回答「这个 job 是什么」）');
  assert.ok(/cmd: rec\.cmd \|\| '', purpose: rec\.purpose \|\| '',/.test(qz), '状态回传必须带命令与目的');
  assert.ok(/label\?: string;/.test(qz) && /purpose\?: string;/.test(qz), 'SpawnBrief 必须声明两个新字段（禁隐式塞未声明字段）');
  const defs = fs.readFileSync(TOOL_DEFS, 'utf8');
  assert.ok(/required: \['command', 'purpose'\]/.test(defs), 'purpose 必须进 required：不然模型会省掉那一行（人就看到一个光秃的计时条）');
  assert.ok(/etaSec: \{ type: 'number'/.test(defs), 'etaSec 必须是数字参数（说清「大概多久」）');
});

test('i18n：预计/超预估/上限/日志/提示 五键 ×13 语言齐；打开去向复用 ai.roamOpen（reveal 已废）', () => {
  const dir = path.join(ROOT, 'server-app', 'locales');
  const langs = ['zh', 'zh-tw', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'ru', 'ar', 'hi', 'vi', 'pt-BR'];
  const need = { eta: '{t}', etaOver: '{t}', limit: '{t}', log: null, logTip: null };
  for (const l of langs) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, l + '.json'), 'utf8'));
    const run = (j.ai && j.ai.run) || {};
    for (const k of Object.keys(need)) {
      assert.ok(typeof run[k] === 'string' && run[k].length > 0, '[' + l + '] ai.run.' + k + ' 缺失');
      if (need[k]) assert.ok(run[k].indexOf(need[k]) >= 0, '[' + l + '] ai.run.' + k + ' 必须保留 ' + need[k] + '：' + run[k]);
    }
    assert.ok(run.reveal === undefined, '[' + l + '] ai.run.reveal 已废（去向改 Roam，禁两套文案）');
    assert.ok(typeof j.ai.roamOpen === 'string' && j.ai.roamOpen.indexOf('Roam') >= 0, '[' + l + '] ai.roamOpen 必须存在且带 Roam');
  }
  const strip = fs.readFileSync(STRIP, 'utf8');
  assert.ok(/\b_rsT\('ai\.roamOpen'/.test(strip), '打开钮文案必须复用 ai.roamOpen（唯一文案源）');
  assert.ok(!/showItemInFolder|\.revealLog\b/.test(strip), '壳层 OS 定位通道必须已从实时条移除（产品核心是 Roam）');
});
