// ci/tests/sched-send.test.js — 定时发送（第三发送通道）的契约守卫
//
// 守四件事（都是「设计上写了、但可能会悄悄失效」的）：
//   ① 盘上真理的抗畸形：手改/半截写入/路径穿越的 sends.json 不得崩、不得带毒条目运行
//   ② 状态机收敛：到点只发一次 / 超宽限交人裁决 / 阻塞按间隔重试
//   ③ 跨面板唯一认领：同一 sid 在别的面板持有期内不得开火（防双发两条楼层）
//   ④ 接线契约：右键入口 / 定时条 / 管线回执 / 闹钟哨兵 —— 静态可查，改坏了当场红
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const AI = path.join(__dirname, '..', '..', 'server-app', 'ai-panel');
// ★ 去掉 'use strict' 再 eval：严格模式的 eval 会把顶层声明关在自己的词法环境里
//   （不进全局对象）→ 测试拿不到 _sdPump/_sdNorm。去掉后声明落回全局，被测的就是同一份源码。
const SRC = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8').replace(/^\s*'use strict';\s*$/m, '');

function harness(opts) {
    opts = opts || {};
    const dom = new JSDOM(
        '<!doctype html><html><body>' +
        '<div id="input-area"><div id="sched-strip"></div><div id="queue-strip"></div>' +
        '<textarea id="input"></textarea><button id="send-btn">Send</button></div>' +
        '</body></html>',
        { url: 'https://qqq.test/', runScripts: 'outside-only', pretendToBeVisual: true }
    );
    const win = dom.window;
    Object.defineProperty(win.document, 'readyState', { configurable: true, get: function () { return 'complete'; } });
    win._panelId = opts.panelId == null ? 1 : opts.panelId;
    win.questActiveId = opts.qid || 'q12';
    win._workspaceRoot = '/proj';
    win.questStore = { getProjectRoot: function () { return '/proj'; } };
    win._qq = function (k, fb, params) {
        var s = (fb === undefined || fb === null) ? k : fb;
        if (params) Object.keys(params).forEach(function (kk) { s = s.split('{' + kk + '}').join(String(params[kk])); });
        return s;
    };
    win._i = win._qq;
    win._isDraft = function (id) { return typeof id === 'string' && id.indexOf('_draft_') === 0; };
    win._broadcast = function () { };
    win._parentGetQuestOwner = function () { return undefined; };
    win._parentGetQuestShownOwner = function () { return undefined; };
    win._sendGateCode = function () { return ''; };
    win._schedOnStarted = function () { };
    win._schedOnBlocked = function () { };
    win.eval(SRC);
    return { dom: dom, win: win };
}

// ═══ ① 抗畸形 ═══
test('sched：盘上条目的抗畸形（脏 sid/quest/时间/路径穿越一律丢弃）', () => {
    const { win } = harness();
    const out = win._sdNorm({
        v: 1,
        items: [
            null, 42, 'x', {},
            { sid: '', questId: 'q1', atMs: 1e12 },                       // 无 sid → 丢
            { sid: 'a', questId: '', atMs: 1e12 },                         // 无 quest → 丢
            { sid: 'b', questId: 'q1', atMs: 'NaN' },                      // 时间坏 → 丢
            { sid: 'c', questId: 'q1', atMs: -5 },                         // 负时间 → 丢
            // 合法条目 + 有毒图片（穿越/绝对路/反斜杠）→ 图片被摘掉，条目保留
            {
                sid: 'ok1', questId: 'q1', atMs: 1893456000000, text: 'hi', tier: 3,
                state: 'weird-state', images: [
                    { id: 1, file: '../../etc/passwd' },
                    { id: 2, file: 'a/b.png' },
                    { id: 3, file: 'a\\b.png' },
                    { id: 4, file: 'img_4.png', mime: 'image/jpeg' }
                ]
            },
            { sid: 'ok2', questId: 'q1', atMs: 1893456000000, state: 'sent' }
        ]
    });
    assert.strictEqual(out.length, 2, '只有两条能安全驱动');
    const ok1 = out[0];
    assert.strictEqual(ok1.state, 'pending', '未知状态一律回落 pending（宁可按期发，也不静默卡住）');
    // ★ 跨 realm：jsdom 里的数组原型与 Node 不同 —— 展开成 Node 数组再比
    assert.deepStrictEqual([...ok1.images].map((i) => i.file), ['img_4.png'], '路径穿越/分隔符的图片条目必须被丢弃');
    assert.strictEqual(ok1.images[0].mime, 'image/jpeg');
    assert.strictEqual(out[1].state, 'sent');
});

test('sched：倒计时文本（跨天/跨时/秒级）', () => {
    const { win } = harness();
    assert.strictEqual(win._sdFmtLeft(0), '0s');
    assert.strictEqual(win._sdFmtLeft(5000), '5s');
    assert.strictEqual(win._sdFmtLeft(5900), '6s');   // 四舍五入到秒
    assert.strictEqual(win._sdFmtLeft(61000), '1m 1s');
    assert.strictEqual(win._sdFmtLeft(3 * 3600000 + 600000), '3h 10m');
    assert.strictEqual(win._sdFmtLeft(2 * 86400000 + 3600000), '2d 1h');
    assert.ok(win._sdFmtLeft(-5000).indexOf('+') === 0, '已过时间带 + 前缀');
});

test('sched：预设六个时间点全部落在未来且不小于最短提前量', () => {
    const { win } = harness();
    const now = Date.now();
    const ps = win._sdPresets(now);
    assert.strictEqual(ps.length, 6);
    for (const p of ps) {
        assert.ok(p.at >= now + 30000, '预设必须 ≥ 30 秒后：' + p.label);
        assert.ok(p.at <= now + 400 * 86400000, '预设不得超 400 天');
    }
    // 「下一个整点」= 本地时间分钟为 0（不是 epoch 取模：时区偏移会让它看起来不对齐）
    const nextHour = ps[4];
    const d = new Date(nextHour.at);
    assert.strictEqual(d.getMinutes(), 0, '整点预设必须落在小时边界');
    assert.strictEqual(d.getSeconds(), 0);
    // 「明天 09:00」= 次日 09:00 本地时间
    const tm = new Date(ps[5].at);
    assert.strictEqual(tm.getHours(), 9);
    assert.strictEqual(tm.getMinutes(), 0);
    assert.ok(tm.getDate() !== new Date(now).getDate() || tm.getMonth() !== new Date(now).getMonth(), '明天必须是另一天');
});

// ═══ ② 状态机 ═══
function mkItem(o) {
    return Object.assign({
        sid: 's1', questId: 'q12', atMs: Date.now() - 1000, text: 'hello', tier: 0,
        images: [], state: 'pending', reason: '', createdMs: Date.now() - 60000,
        firedMs: 0, lastTryMs: 0, tries: 0, alarmId: ''
    }, o || {});
}

test('sched：到点只发一次（同一拍重复泵不会双发）', async () => {
    const { win } = harness();
    let fired = 0;
    win._sdItems = [mkItem({ atMs: Date.now() - 1000 })];
    win._sdLoaded = true;
    win._sdFire = function () { fired++; };       // 泵层校验：不再往下走
    const now = Date.now();
    win._sdPump(now);
    win._sdPump(now);
    win._sdPump(now + 10);
    assert.strictEqual(fired, 1, '同一条在真发出前只允许开火一次');
});

test('sched：超过宽限期 → 交人裁决（missed），不再自动发', async () => {
    const { win } = harness();
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ atMs: now - 11 * 60 * 1000 })];   // 11 分钟前（宽限 10 分钟）
    win._sdLoaded = true;
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 0, '错过太久的不得偷偷补发');
    assert.strictEqual(win._sdItems[0].state, 'missed');
    assert.strictEqual(win._sdItems[0].reason, 'overdue');
});

test('sched：宽限内自动补发（错过 3 分钟仍然发）', async () => {
    const { win } = harness();
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ atMs: now - 3 * 60 * 1000 })];
    win._sdLoaded = true;
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 1);
});

test('sched：阻塞按间隔重试（5s 内不重试，过了就重试）', async () => {
    const { win } = harness();
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ state: 'blocking', atMs: now - 60000, lastTryMs: now - 1000 })];
    win._sdLoaded = true;
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 0, '刚试过 → 等下一拍');
    win._sdItems[0].lastTryMs = now - 6000;
    win._sdPump(now);
    assert.strictEqual(fired, 1, '超过重试间隔 → 再试');
});

test('sched：未来条目绝不提前发', async () => {
    const { win } = harness();
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ atMs: now + 60000 })];
    win._sdLoaded = true;
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 0);
});

test('sched：firing 无回执超时 → 交人裁决（不谎报已发）', async () => {
    const { win } = harness();
    const now = Date.now();
    win._sdItems = [mkItem({ state: 'firing', atMs: now - 200000, firedMs: now - 100000 })];
    win._sdLoaded = true;
    win._sdPump(now);
    assert.strictEqual(win._sdItems[0].state, 'missed');
    assert.strictEqual(win._sdItems[0].reason, 'nofire');
});

// ═══ ③ 跨面板认领 ═══
test('sched：同一 sid 只允许一个面板认领（持有期内别人拿不到）', () => {
    const { win } = harness({ panelId: 1 });
    win.parent.__qqq_schedClaim = Object.create(null);
    assert.strictEqual(win._sdClaim('sid-A'), true, '面板 1 首个认领');
    win._panelId = 2;
    assert.strictEqual(win._sdClaim('sid-A'), false, '持有期（60s）内面板 2 不得抢');
    // 伪造一个过期持有 → 允许接管（面板重启/iframe 重载后的死锁自救）
    win.parent.__qqq_schedClaim['sid-A'] = { p: 1, t: Date.now() - 61000 };
    assert.strictEqual(win._sdClaim('sid-A'), true, '过期持有必须可被接管（否则一条消息永远发不出去）');
    win._sdRelease('sid-A');
    assert.ok(!win.parent.__qqq_schedClaim['sid-A']);
});

test('sched：别的面板展示着该任务 → 本面板不抢（归属优先，避免抢持）', () => {
    const { win } = harness({ panelId: 2 });
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ atMs: now - 1000 })];
    win._sdLoaded = true;
    win._parentGetQuestShownOwner = function () { return 0; };   // 任务展示在左面板
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 0, '任务展示在别的面板 → 让它发');
});

test('sched：操作权台账里的僵尸条目不得阻塞定时发送（q568/q582 误报同源）', () => {
    const { win } = harness({ panelId: 2 });
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ atMs: now - 1000 })];
    win._sdLoaded = true;
    win._parentGetQuestOwner = function () { return 0; };         // 旧台账：僵尸持有者
    win._parentGetQuestShownOwner = function () { return undefined; };   // 展示板：无人展示
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 1, '展示板说无人展示 → 本面板照发（不看僵尸台账）');
});

// ═══ ④ 接线契约（静态）═══
test('sched：右键 Send = 定时入口（左键语义不动）', () => {
    const input = fs.readFileSync(path.join(AI, 'panel-input.js'), 'utf8');
    assert.ok(/\$sendBtn\.addEventListener\('contextmenu'/.test(input), '右键手势必须绑在发送钮上');
    assert.ok(/_sdOpenMenu\(\)/.test(input), '右键必须打开定时浮层');
    // 左键分派仍然只认真理机
    assert.ok(/\$sendBtn\.onclick = function \(\) \{[\s\S]{0,200}_sendBtnTruth\(\)/.test(input), '左键语义必须仍由 _sendBtnTruth 推导');
});

test('sched：面板装配（定时条 DOM + 样式 + 脚本装载）', () => {
    const html = fs.readFileSync(path.join(AI, 'index.html'), 'utf8');
    assert.ok(/<div id="sched-strip"><\/div>/.test(html), '定时条容器必须在编辑区里');
    assert.ok(/#sched-strip\{/.test(html) && /\.sd-menu\{/.test(html), '定时条与浮层样式必须落在统一样式表');
    // 面板边界可见性：q2 家族金虚线框（用户 2026-12-10 定案）——丢了就退回「看不清面板到哪儿结束」
    assert.ok(/#sched-strip\{[^}]*border:2px dashed var\(--yellow\)/.test(html), '定时条必顶金虚线面板边界');
    assert.ok(/\.sd-menu\{[^}]*border:2px dashed var\(--yellow\)/.test(html), '右键浮层必须同族金虚线框');
    assert.ok(/\.sd-header \.qqi,\.sd-menu-hdr \.qqi\{color:var\(--yellow\)\}/.test(html), '面板钟图标走身份色（12px 小字不用金：对比度不足）');
    assert.ok(/<script src="panel-sched\.js"><\/script>/.test(html), '定时发送模块必须被装载');
    assert.ok(/data-i18n-title="ai\.sched\.sendTip"/.test(html), '发送钮必须有「右键：定时发送」提示（发现性）');
});

test('sched：管线回执三件套（预闸门 / 开建回执 / 链尾兜底）', () => {
    const pipe = fs.readFileSync(path.join(AI, 'panel-pipeline.js'), 'utf8');
    assert.ok(/intent\.fromSchedule/.test(pipe), '管线必须识别定时意图');
    assert.ok(/_sdGateCode\(questId\)/.test(pipe), '到点前必须复用同一套闸门判定（禁第二套条件）');
    assert.ok(/_schedOnBlocked\(intent\.schedSid/.test(pipe), '闸门拒结必须原路退回定时条');
    assert.ok(/window\._schedOnStarted\(intent\.schedSid\)/.test(pipe), '楼层开建必须回执（否则永远 firing）');
    assert.ok(/intent\._schedStarted/.test(pipe), '回执必须幂等（只认第一次）');
    // 定时意图不得走归队语义（队列 = 另一条通道的财产）
    assert.ok(/!intent\._schedStarted && !intent\._schedBailed/.test(pipe), '链尾兜底不得覆盖预闸门给出的具体原因');
    // ★ 2026-12-11：intent 建的时候 fromQueue=true（复用「不碰编辑框」语义），于是旧代码在每个
    //   闸门 return 时都会额外往队列里塞一份 —— 队列通道和定时通道各发一次 = 同一句话两个楼层。
    assert.ok(/if \(intent\.fromSchedule\) return;/.test(pipe), '定时意图不得归队（否则一次定时 = 两条楼层）');
    assert.ok(!/_schedOnBlocked\(intent\.schedSid, 'busy'\)/.test(pipe), '链尾兜底不得谎称「上一楼层还在建」');
    const schedSrc = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8');
    assert.ok(/_sendGateCode\(qid, true\)/.test(schedSrc), '定时通道必须声明「已在链上」（否则被自己的链判 busy）');
});

test('sched：闹钟哨兵两处同值（定时发送不得冒充到期日程）', () => {
    const sched = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8');
    const tools = fs.readFileSync(path.join(AI, 'tools-schedule.js'), 'utf8');
    const a = /var SD_ALARM_TAG = '([^']+)'/.exec(sched);
    const b = /var _SCHED_SEND_TAG = '([^']+)'/.exec(tools);
    assert.ok(a && b, '两处都必须有哨兵常量');
    assert.strictEqual(a[1], b[1], '哨兵必须逐字一致（否则唤醒钟会被当成提醒弹给用户）');
    assert.ok(/_schedIsSendAlarm\(x\)/.test(tools), '日程列表与到期提示都必须过滤唤醒钟');
});

test('sched：只有一条 1s 钟（不新建第二套心跳）', () => {
    const render = fs.readFileSync(path.join(AI, 'panel-render.js'), 'utf8');
    assert.ok(/typeof _sdTick === 'function'/.test(render), '定时发送必须搭在既有 1s 对账拍上');
    assert.ok(!/setInterval\([^)]{0,80}_sdTick/.test(render), '禁为它再造一个定时器');
    const sched = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8');
    assert.ok(!/setInterval\(/.test(sched), '模块内不得自带心跳（唯一钟在 panel-render）');
});

test('sched：空上下文绝不开楼（后台任务必须先恢复会话）', () => {
    const sched = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8');
    assert.ok(/_restoreAgentFromStore\(qid, real\)/.test(sched), 'agent 不在池里 → 必须换真身并从盘恢复');
    // ★ 2026-12-11 纠正：判「链忙」只能看 _chainBusy。_sendChain 一旦赋值就永不复位（它是链对象，
    //   不是状态）—— 拿它当忙 = 命中一次就永久 busy，该 quest 的定时消息全部死在那儿。
    assert.ok(/if \(ag && ag\._chainBusy\) return 'busy'/.test(sched), '链忙只认 _chainBusy（链对象存在 ≠ 正在跑）');
    assert.ok(!/ag\._chainBusy \|\| ag\._sendChain/.test(sched), '禁把 _sendChain 当忙碌标志');
    assert.ok(/real\._sendChain = _oldChain/.test(sched), '换真身必须继承旧链（同 quest 只能一条串行链）');
});

// ═══ ⑤ q503 事故回归（2026-12-11）：一条定时消息 7 小时没发出去 ═══
// 从源文件里取单函数体（带字符串/注释跳过的大括号配对），在 jsdom 里跑真源码——
// 不复制一份逻辑来测，否则测的是副本。
function extractFn(src, name) {
    const at = src.indexOf('function ' + name + '(');
    assert.ok(at > 0, '找不到函数 ' + name);
    const open = src.indexOf('{', at);
    let depth = 0, inStr = 0, q = '';
    for (let i = open; i < src.length; i++) {
        const c = src[i];
        if (inStr) { if (c === '\\') { i++; continue; } if (c === q) inStr = 0; continue; }
        if (c === "'" || c === '"' || c === '`') { inStr = 1; q = c; continue; }
        if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
        if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
    }
    throw new Error('大括号不配对: ' + name);
}

test('sched：定时通道不得被自己的链判 busy（q503 事故回归）', () => {
    const input = fs.readFileSync(path.join(AI, 'panel-input.js'), 'utf8');
    const fn = extractFn(input, '_sendGateCode');
    const { win } = harness();
    win._switching = false;
    win._hasMainProject = () => true;
    win._panelSendTarget = () => 'q503';
    win._sending = false;
    win._sendActive = () => true;          // ★ 真相：预闸门跑在 _enqueueSend 的链上，查到的是自己
    win._isLoggedIn = () => true;
    win.qqqByok = null;
    win._pasteInFlight = 0;
    win._parentGetQuestOwner = () => win._panelId;
    win.eval(fn);
    assert.strictEqual(win._sendGateCode('q503', true), '', '定时通道在链上 = 排队成功，不是冲突');
    assert.strictEqual(win._sendGateCode('q503'), 'busy', '交互发送口径一字不动：链忙仍然拒');
});

test('sched：阻塞拖过宽限 → 交人裁决（不许晚几小时突然发出）', () => {
    const { win } = harness();
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ state: 'blocking', reason: 'busy', atMs: now - 11 * 60 * 1000, lastTryMs: now - 6000 })];
    win._sdLoaded = true;
    win._sdFire = function () { fired++; };
    win._sdPump(now);
    assert.strictEqual(fired, 0, '早过了宽限，不得再偷偷发');
    assert.strictEqual(win._sdItems[0].state, 'missed');
    assert.strictEqual(win._sdItems[0].reason, 'overdue');
    assert.strictEqual(win._sdItems[0].overdueWhy, 'busy', '卡面仍要说清「卡在哪儿」');
    assert.strictEqual(win._sdReasonText('overdue').indexOf('等你决定') > 0, true, 'missed 卡面不得落回 default「稍后自动重试」');
    // 存盘往返不能把这个原因洗掉
    const back = win._sdNorm({ v: 1, items: [{ sid: 'a', questId: 'q1', atMs: 1e12, state: 'missed', reason: 'overdue', overdueWhy: 'busy' }] });
    assert.strictEqual(back[0].overdueWhy, 'busy');
});

test('sched：长楼里排队的定时消息不得被 90s 看门狗判死', () => {
    const { win } = harness();
    const now = Date.now();
    win.parent.__qqq_agentPool = { q12: { _chainBusy: true, setStopState: function () { } } };
    win._sdItems = [mkItem({ state: 'firing', atMs: now - 300000, firedMs: now - 200000 })];
    win._sdLoaded = true;
    win._sdPump(now);
    assert.strictEqual(win._sdItems[0].state, 'firing', '链还在跑 = 排在某栋楼后面，是设计内的等（判死就会诱发「现在发」双发）');
    win.parent.__qqq_agentPool.q12._chainBusy = false;   // 链空闲了却仍无回执 → 才是真丢了
    win._sdPump(now);
    assert.strictEqual(win._sdItems[0].state, 'missed');
    assert.strictEqual(win._sdItems[0].reason, 'nofire');
});

test('sched：一拍只开火一条（并发开火会互覆盘上状态 → 重发）', () => {
    const { win } = harness();
    let fired = 0;
    const now = Date.now();
    win._sdItems = [mkItem({ sid: 'sa', atMs: now - 1000 }), mkItem({ sid: 'sb', atMs: now - 1000 })];
    win._sdLoaded = true;
    win._sdFire = function () { fired++; return new Promise(function () { }); };
    win._sdPump(now);
    assert.strictEqual(fired, 1, '一条在飞时，其余等下一拍');
    win._sdPump(now + 5000);
    assert.strictEqual(fired, 1, '30 秒内不放开（否则两份盘上快照互相盖回 pending）');
});

test('sched：卡池驱逐后的占位对象不得变成永久 busy', async () => {
    const { win } = harness();
    win.parent.__qqq_agentPool = { q12: { _chainBusy: false, _sendChain: Promise.resolve() } };
    win._restoreAgentFromStore = async function () { };
    win._getOrCreateAgent = function (qid) {
        const ag = { _questId: qid, setStopState: function () { } };
        win.parent.__qqq_agentPool[qid] = ag;
        return ag;
    };
    assert.strictEqual(await win._sdEnsureAgent('q12'), '', '_sendChain 存在 ≠ 链在跑；否则该任务所有定时消息永久卡死');
    assert.strictEqual(typeof win.parent.__qqq_agentPool.q12.setStopState, 'function', '必须换成真身');
    assert.ok(win.parent.__qqq_agentPool.q12._sendChain, '旧链必须继承（同 quest 只能一条串行链）');
    // 真在跑 → 仍然老实等
    win.parent.__qqq_agentPool.q12 = { _chainBusy: true, _sendChain: Promise.resolve() };
    assert.strictEqual(await win._sdEnsureAgent('q12'), 'busy', '链上确实在跑 → 稍后重试');
});

// ═══ ⑥ 并发矩阵（2026-12-11）：队列 × 定时 / 长楼 / 撤销 / 重开火 ═══
// 假桥：write 故意慢 20ms（真实盘写也是异步的），用来照出「读赶在写之前」这类竞态
function mkBridge(win, initial) {
    const store = { body: initial == null ? '' : initial, reads: 0 };
    win.qqqideBridge = {
        fs: {
            read: async function () { store.reads++; return store.body; },
            write: async function (p, b) { await new Promise(function (r) { setTimeout(r, 20); }); store.body = b; return true; }
        }
    };
    return store;
}

function firingTable(sid, tok, extra) {
    return JSON.stringify({ v: 1, items: [Object.assign({ sid: sid, questId: 'q12', atMs: Date.now() - 1000, state: 'firing', tok: tok }, extra || {})] });
}

test('sched：开建前复核 —— 撤销/改时间/被取代的意图绝不开楼', async () => {
    const { win } = harness();
    const sid = 's1', tok = 't1';
    const store = mkBridge(win, firingTable(sid, tok));
    assert.strictEqual(await win._sdBeforeStart({ schedSid: sid, schedTok: tok }), '', '盘上就是这一次开火 → 放行');
    assert.ok(win._sdStarting[sid], '放行必须同时标记「正在开建」（撤销闸门据此拒绝）');
    assert.strictEqual(win._sdItems.length, 1, '放行顺手把内存副本对齐到盘面');
    store.body = JSON.stringify({ v: 1, items: [] });
    assert.strictEqual(await win._sdBeforeStart({ schedSid: sid, schedTok: tok }), 'inert', '已撤销 → 意图静默退场');
    store.body = JSON.stringify({ v: 1, items: [{ sid: sid, questId: 'q12', atMs: Date.now(), state: 'pending', tok: tok }] });
    assert.strictEqual(await win._sdBeforeStart({ schedSid: sid, schedTok: tok }), 'inert', '被改回 pending（用户重改了时间）→ 旧意图作废');
    store.body = firingTable(sid, 't2');
    assert.strictEqual(await win._sdBeforeStart({ schedSid: sid, schedTok: tok }), 'inert', '被新一次开火取代（错过→现在发）→ 旧意图不得再开楼');
    assert.strictEqual(await win._sdBeforeStart({ schedSid: '', schedTok: tok }), 'inert', '无 sid 的意图无主 → 作废');
});

test('sched：读不到盘时不得凭「读不到」丢消息（放行，到点必达优先）', async () => {
    const { win } = harness();
    win.qqqideBridge = { fs: { read: async function () { throw new Error('bridge down'); } } };
    assert.strictEqual(await win._sdBeforeStart({ schedSid: 's1', schedTok: 't1' }), '', '桥路挂了 ≠ 本条作废');
});

test('sched：任务元数据瞬断不冤杀（一次失败重试，两次才判已删）', async () => {
    const { win } = harness();
    mkBridge(win, firingTable('s1', 't1'));
    win.questStore.load = async function () { return null; };
    assert.strictEqual(await win._sdBeforeStart({ schedSid: 's1', schedTok: 't1' }), 'other', '第一次读不到 → 只算失败，不判死');
    win._sdStarting['s1'] = '';                       // 模拟上一轮已结算
    assert.strictEqual(await win._sdBeforeStart({ schedSid: 's1', schedTok: 't1' }), 'quest-missing', '连续两次读不到 → 判已删');
});

test('sched：读盘先冲写（否则刚撤销的消息会被旧表复活、然后照发）', async () => {
    const { win } = harness();
    const store = mkBridge(win, JSON.stringify({ v: 1, items: [{ sid: 'gone', questId: 'q12', atMs: 1e12, state: 'pending' }] }));
    win._sdLoaded = true;
    win._sdItems = [];                                 // 用户刚撤销了唯一那条 → 内存空
    win._sdSave();                                     // 异步写（20ms 后才落盘）
    const list = await win._sdReadDisk();
    assert.strictEqual(store.reads, 1);
    assert.strictEqual(list.length, 0, '写完再读：读到的必须是新表（旧表会复活撤掉的条目 → 幽灵消息被发出）');
});

test('sched：排队中的定时消息可撤；正在开建的不可（不许假取消）', async () => {
    const { win } = harness();
    win._sdLoaded = true;
    win._sdItems = [mkItem({ sid: 'sa', state: 'firing', tok: 't1', firedMs: Date.now() })];
    win._sdStarting['sa'] = { tok: 't1', at: Date.now() };
    await win._sdCancel('sa', true);
    assert.strictEqual(win._sdItems.length, 1, '楼已在物化 → 拒撤（否则嘴上说已取消、楼照建）');
    delete win._sdStarting['sa'];
    await win._sdCancel('sa', true);
    assert.strictEqual(win._sdItems.length, 0, '已入链未开建 → 必须可撤（长楼/队列后面的唯一逃逸口）');
});

test('sched：排队中的卡显「等待」且带撤销钮（不是一排点）', () => {
    const { win } = harness();
    const now = Date.now();
    assert.strictEqual(win._sdLeftText(mkItem({ state: 'firing', firedMs: now - 1000 }), now), '···', '刚开火：一瞬就变已发出，不给多余字样');
    assert.strictEqual(win._sdLeftText(mkItem({ state: 'firing', firedMs: now - 6000 }), now), '等待', '超过 5 秒还在 firing = 排在人后面');
    win._sdLoaded = true;
    win._sdItems = [mkItem({ sid: 'sf', state: 'firing', firedMs: now - 20000 })];
    win.questActiveId = 'q12';
    win._sdRender();
    const strip = win.document.getElementById('sched-strip');
    const card = strip.querySelector('.sd-card');
    assert.ok(card.querySelector('.sd-x'), 'firing 卡必须有撤销钮');
    assert.strictEqual(card.querySelector('.sd-left').textContent, '等待');
    // ★ 2026-12-11 僵尸事故：旧实现在 firing 上挂一个「点了只会重绘成同一张卡」的假手势，
    //   再加上 × 被状态门挡掉 → 整张卡完全点不动。现在：点开必须真的出现编辑区。
    assert.strictEqual(typeof card.onclick, 'function', 'firing 卡必须可点（不许留假手势或空白）');
    card.onclick();
    assert.ok(strip.querySelector('.sd-edit'), '点开必须真的出现编辑区（不是假手势）');
    assert.ok(strip.querySelector('.sd-why'), '排队中点开时要说清为什么还没发');
});

test('sched：队列与定时只共用一条串行链（没有第二条发送通道）', () => {
    const sched = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8');
    const pipe = fs.readFileSync(path.join(AI, 'panel-pipeline.js'), 'utf8');
    const q = fs.readFileSync(path.join(AI, 'panel-quest-ui.js'), 'utf8');
    assert.ok(/_enqueueSend\(_tq, _buildSendIntent/.test(q) || /sendMessage\(next\.text/.test(q), '队列排水必须走同一个发送入口');
    assert.ok(/_enqueueSend\(item\.questId, intent\)/.test(sched), '定时也必须走同一条链（结构上不可能两栋楼并行）');
    assert.ok(!/_queue\.(push|unshift|splice|shift)/.test(sched), '定时模块不得碰队列（归队语义是队列通道的财产）');
    assert.ok(!/setInterval\(/.test(sched), '定时模块不得自带心跳');
    assert.ok(/await window\._sdBeforeStart\(intent\)/.test(pipe), '开建前必须复核 tok（撤销/被取代的意图不得开楼）');
    assert.ok(/if \(_preCode === 'inert'\) \{ intent\._schedBailed = true; return; \}/.test(pipe), 'inert 必须静默退场（不回调 blocked、不覆盖卡面状态）');
});

test('sched：tok 必须落盘往返（丢了就永远开不了楼）', () => {
    const { win } = harness();
    const back = win._sdNorm({ v: 1, items: [{ sid: 'a', questId: 'q1', atMs: 1e12, state: 'firing', tok: 'tk-9' }] });
    assert.strictEqual(back[0].tok, 'tk-9');
    // 旧档（没有 tok）+ 旧意图（没有 schedTok）→ 不得因此放行/误拦成相反的方向：两边都空 = 一致
    const old = win._sdNorm({ v: 1, items: [{ sid: 'b', questId: 'q1', atMs: 1e12, state: 'firing' }] });
    assert.strictEqual(old[0].tok, '');
});

// ═══ ⑦ 僵尸防线（2026-12-11 q503 实锤）：任何状态都不许「点不动」 ═══
// 事故形状：定时消息排在长楼后面（state=firing）→ 卡片上没有 ×、点击只重绘成同一张卡、
// 撤销被 state 门整类拒掉 → 一条确定要发的消息变成屏幕上动不了的僵尸，用户无法删/改/发。
test('sched：开火抛异常不得把条目锁死在 in-flight（点「现在发」也必须有反应）', async () => {
    const { win } = harness();
    win._sdLoaded = true;
    win._sdItems = [mkItem({ sid: 'sx', state: 'pending', atMs: Date.now() - 1000 })];
    win._sdFire = function () { return Promise.reject(new Error('boom')); };
    win._sdPump(Date.now());
    await new Promise(function (r) { setTimeout(r, 40); });
    assert.strictEqual(win._sdItems[0].state, 'blocking', '开火异常必须落成 blocking（5s 后自动重试）');
    assert.ok(!win._sdInflight['sx'], '在飞标记必须释放（否则这条永远不再开火）');
});

test('sched：陈旧在飞自动收回（回执丢了 = 条目永久不再开火）', () => {
    const { win } = harness();
    let fired = 0;
    win._sdLoaded = true;
    win._sdItems = [mkItem({ sid: 'sy', state: 'pending', atMs: Date.now() - 1000 })];
    win._sdInflight['sy'] = Date.now() - 6 * 60 * 1000;   // 6 分钟前开的火，回执一直没来
    win._sdFire = function () { fired++; };
    win._sdPump(Date.now());
    assert.strictEqual(fired, 1, '陈旧在飞必须收回并允许重试');
});

test('sched：意图静默退场也要结算在飞标记（改期后原定时间到了照样能发）', async () => {
    const { win } = harness();
    mkBridge(win, JSON.stringify({ v: 1, items: [{ sid: 'si', questId: 'q12', atMs: Date.now(), state: 'pending' }] }));
    win._sdInflight['si'] = Date.now();
    assert.strictEqual(await win._sdBeforeStart({ schedSid: 'si', schedTok: 't1' }), 'inert');
    assert.ok(!win._sdInflight['si'], 'inert 必须释放在飞标记（否则该条永久不再开火）');
});

test('sched：排在长楼后面一小时 → 交人裁决（不静默两小时后突然建楼）', () => {
    const { win } = harness();
    win.parent.__qqq_agentPool = { q12: { _chainBusy: true } };
    win._sdLoaded = true;
    const now = Date.now();
    win._sdItems = [mkItem({ sid: 'sz', state: 'firing', firedMs: now - 61 * 60 * 1000, tok: 't9' })];
    win._sdPump(now);
    assert.strictEqual(win._sdItems[0].state, 'missed', '排了一小时还没轮到 = 已经毁约，交人裁决');
    assert.strictEqual(win._sdItems[0].reason, 'nofire');
    // 只排 10 分钟 → 仍然者实等（长楼是设计内等待，不得误杀）
    win._sdItems = [mkItem({ sid: 'sw', state: 'firing', firedMs: now - 10 * 60 * 1000, tok: 't9' })];
    win._sdPump(now);
    assert.strictEqual(win._sdItems[0].state, 'firing', '长楼排队不得被判死');
});

test('sched：正在开建的持有会过期（否则一张卡永远拒绝撤销）', async () => {
    const { win } = harness();
    win._sdLoaded = true;
    win._sdItems = [mkItem({ sid: 'sz2', state: 'firing' })];
    win._sdStarting['sz2'] = { tok: 't1', at: Date.now() - 5 * 60 * 1000 };   // 5 分钟前就说「正在开建」
    await win._sdCancel('sz2', true);
    assert.strictEqual(win._sdItems.length, 0, '超过持有上限 → 必须放行撤销（回执丢了不是用户的错）');
    // 新鲜持有仍然拒（不许假取消）
    win._sdItems = [mkItem({ sid: 'sz3', state: 'firing' })];
    win._sdStarting['sz3'] = { tok: 't1', at: Date.now() };
    await win._sdCancel('sz3', true);
    assert.strictEqual(win._sdItems.length, 1, '刚开建（毫秒级窗口）→ 拒撤并如实说「正在发出…」');
});

test('sched：僵尸静态守卫（撤销钮不许按状态隐藏 / 撤销不许按状态整类拒绕）', () => {
    const sched = fs.readFileSync(path.join(AI, 'panel-sched.js'), 'utf8');
    assert.ok(!/if \(it\.state !== 'firing'\) \{\s*var x = _sdEl\('button', 'sd-x'/.test(sched), '撤销钮必须恒在（firing 也不例外）');
    assert.ok(!/if \(it\.state === 'firing' \|\| _sdInflight\[sid\]\)/.test(sched), '撤销不得按 firing 整类拒绝（q503 僵尸的根因）');
    assert.ok(/_sdStartingFresh\(sid\)/.test(sched), '撤销闸门只认「正在开建且新鲜」');
    assert.ok(/SD_START_HOLD_MS/.test(sched) && /SD_INFLIGHT_TTL_MS/.test(sched), '两把超时锁必须在（持有/在飞都不得无上限）');
    assert.ok(/_sdFocusInStrip\(\)/.test(sched) && /if \(_sdDirty\) \{ try \{ _sdRender\(\)/.test(sched), '延后重绘必须有出口（否则卡片冻结在旧状态）');
});

