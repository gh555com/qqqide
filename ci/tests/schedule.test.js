// ci/tests/schedule.test.js — 「到期日程」契约守卫（2026-12-10）。
//
// 守的是什么：
//   ① 时间不许住在进程里 —— 「等 N 分钟再做」必须登记成日程，禁 sleep 脚本
//      （sleep 既占楼层，又骗过失速看门狗：进程活着、CPU 在动，只是没干活）；
//   ② 到期只提醒，不自动执行 —— 壳层模块里禁出现任何 spawn/exec（无人值守执行是另一类风险）；
//   ③ 单一持久化入口 —— 只走 StateStore（ns 'qqqide' / key 'schedule'），禁自建 json；
//   ④ 提醒必须真到人手里 —— 没有窗口接收时不标记已提醒（否则「到点了没人看见」）；
//   ⑤ 三个工具全链接线（defs / exec / index.html / preload）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const SCHED_TS = path.join(ROOT, 'shell', 'schedule.ts');
const PRELOAD = path.join(ROOT, 'shell', 'preload.ts');
const MAIN = path.join(ROOT, 'shell', 'main.ts');
const DEFS = path.join(ROOT, 'server-app', 'ai-panel', 'tools-defs.js');
const EXEC = path.join(ROOT, 'server-app', 'ai-panel', 'tools-exec.js');
const TOOL = path.join(ROOT, 'server-app', 'ai-panel', 'tools-schedule.js');
const INDEX_HTML = path.join(ROOT, 'server-app', 'ai-panel', 'index.html');
const BUDGET = path.join(ROOT, 'server-app', 'ai-panel', 'tools-run-budget.js');

const read = (p) => fs.readFileSync(p, 'utf8');

function loadTool(extra) {
    const src = read(TOOL);
    const sandbox = Object.assign({
        window: {}, console,
        document: { readyState: 'loading', addEventListener() { } },
        setTimeout() { },
        getBridge: () => null,
        _qq: (_k, fallback) => fallback,
        questStore: undefined,
    }, extra || {});
    vm.createContext(sandbox);
    vm.runInContext(src + '\n;__exp = { executeScheduleAdd, executeScheduleList, executeScheduleCancel };', sandbox);
    return sandbox.__exp;
}

function fakeBridge(items) {
    const store = items.slice();
    return {
        schedule: {
            add: async (req) => {
                const it = {
                    id: 's1', atMs: Date.now() + 5000, at: new Date().toISOString(),
                    local: '2026-12-11 12:13', title: req.title, note: req.note || '',
                    questId: '', projectRoot: req.project_root || '', createdMs: Date.now(), fired: false, done: false,
                };
                store.push(it);
                return { ok: true, item: it };
            },
            list: async () => ({ ok: true, items: store }),
            cancel: async (id) => ({ ok: true, item: store.find((x) => x.id === id) || { id } }),
            onDue: () => () => { },
        },
    };
}

test('shell/schedule.ts：只走 StateStore，不自建文件、不 spawn', () => {
    const s = read(SCHED_TS);
    assert.ok(/const NS = 'qqqide'/.test(s) && /const KEY = 'schedule'/.test(s), '存储键必须是 qqqide/schedule');
    assert.ok(!/writeFileSync|fs\.writeFile|createWriteStream/.test(s), '禁自建持久化文件（必须走 StateStore）');
    assert.ok(!/\bspawn\(|execFile\(|execSync\(|child_process/.test(s), '到期只提醒：禁任何子进程调用');
    assert.ok(/ipcMain\.handle\('qqqide:schedule:op'/.test(s), 'IPC 唯一入口 = qqqide:schedule:op');
    assert.ok(/return 'nobody'/.test(s), '没有窗口接收时必须判 nobody（不标记已提醒）');
    assert.ok(/RETRY_MS/.test(s), '没人接收要重试');
});

test('main.ts：注册 + 启动（有调用点，不是死代码）', () => {
    const m = read(MAIN);
    assert.ok(/registerScheduleIpc\(stateStore\)/.test(m), 'main.ts 必须调用 registerScheduleIpc');
    assert.ok(/startScheduleMachine\(stateStore\)/.test(m), 'main.ts 必须调用 startScheduleMachine');
    assert.ok(/from '\.\/schedule'/.test(m), 'main.ts 必须 import schedule 模块');
});

test('preload：bridge.schedule 四件（add / list / cancel / onDue）', () => {
    const p = read(PRELOAD);
    assert.ok(/schedule: \{/.test(p), 'preload 必须暴露 schedule');
    assert.ok(/add: \(req: any\) => ipcRenderer\.invoke\('qqqide:schedule:op'/.test(p), 'add 接线');
    assert.ok(/list: \(req\?: any\) => ipcRenderer\.invoke\('qqqide:schedule:op'/.test(p), 'list 接线');
    assert.ok(/cancel: \(id: string\)/.test(p), 'cancel 接线');
    assert.ok(/qqqide:schedule:due/.test(p), '到期事件必须透出（唯一事件名）');
});

test('工具全链接线：defs / exec / index.html', () => {
    const d = read(DEFS);
    for (const n of ['schedule_at', 'schedule_list', 'schedule_cancel']) {
        assert.ok(d.includes("name: '" + n + "'"), 'tools-defs 缺 ' + n);
        assert.ok(d.includes(n + ":"), 'TOOL_CATEGORY 缺 ' + n);
    }
    const e = read(EXEC);
    assert.ok(/case 'schedule_at': _result = executeScheduleAdd\(args\)/.test(e), 'exec 分派缺 schedule_at');
    assert.ok(/case 'schedule_list': _result = executeScheduleList\(args\)/.test(e), 'exec 分派缺 schedule_list');
    assert.ok(/case 'schedule_cancel': _result = executeScheduleCancel\(args\)/.test(e), 'exec 分派缺 schedule_cancel');
    assert.ok(read(INDEX_HTML).includes('<script src="tools-schedule.js"></script>'), 'index.html 必须加载模块');
});

test('tools-schedule.js：登记即可结束这一轮，且明说「不会自动执行」', async () => {
    const t = loadTool({ getBridge: () => fakeBridge([]) });
    const out = await t.executeScheduleAdd({ when: '+5m', title: '复核 PR #35 是否已合并' });
    assert.ok(/\[SCHEDULED\]/.test(out), '必须有回执');
    assert.ok(/不会自动执行/.test(out), '必须写清「只提醒、不自动执行」');
    assert.ok(/不要 sleep|结束这一轮/.test(out), '必须劝阻 sleep 等待');
    assert.ok(/id: s1/.test(out), '必须回传 id（取消/查询要用）');
});

test('tools-schedule.js：缺 title / 桥缺失都必须如实拒绝', async () => {
    const t1 = loadTool({ getBridge: () => fakeBridge([]) });
    assert.ok(/Error: title is required/.test(await t1.executeScheduleAdd({ when: '+5m' })));
    const t2 = loadTool({ getBridge: () => null });
    assert.ok(/Error: bridge\.schedule/.test(await t2.executeScheduleAdd({ when: '+5m', title: 'x' })));
});

test('tools-schedule.js：list 把「已到期」排在最前，cancel 复核 id', async () => {
    const now = Date.now();
    const items = [
        { id: 'a', atMs: now + 3600000, title: '以后', note: '', done: false },
        { id: 'b', atMs: now - 60000, title: '早就该做', note: 'why', done: false },
        { id: 'c', atMs: now - 120000, title: '已完成', note: '', done: true },
    ];
    const t = loadTool({ getBridge: () => fakeBridge(items) });
    const out = await t.executeScheduleList({});
    assert.ok(out.indexOf('[已到期 1 条]') >= 0, '到期分组必须有');
    assert.ok(out.indexOf('早就该做') < out.indexOf('以后'), '已到期必须排在候办之前');
    assert.ok(out.indexOf('已完成') < 0, '默认不列已完成');
    assert.ok(/\[CANCELLED\]/.test(await t.executeScheduleCancel({ id: 'a' })), '取消要有回执');
    assert.ok(/Error: id is required/.test(await t.executeScheduleCancel({})), '缺 id 必须拒绝');
});

test('parked 文本必须指向日程（而不是让模型再等一次）', () => {
    const b = read(BUDGET);
    assert.ok(/schedule_at/.test(b), 'tools-run-budget 的 parked 文本必须提示 schedule_at');
});
