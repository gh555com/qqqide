// ci/tests/text-tool-whitelist.test.js — 文本回生引擎的工具名白名单（#9 ①）
//
// 守的是什么：
//   回生引擎从正文里解析出的工具名必须存在于 TOOL_DEFINITIONS（工具面唯一真值源）。
//   未知名字当场丢弃（记一行日志），不得交给执行层去报 Unknown tool。
//   白名单不可得（TOOL_DEFINITIONS 未就绪/空表）时不过滤 —— 宁可放过，不误杀。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const ENVELOPE = path.join(ROOT, 'server-app', 'ai-panel', 'agent-envelope.js');
const SSE = path.join(ROOT, 'server-app', 'ai-panel', 'agent-sse.js');

function loadEnvelope(toolDefs, logs) {
    const src = fs.readFileSync(ENVELOPE, 'utf8');
    const sandbox = {
        console: { warn: (...a) => logs.push(a.join(' ')), log: () => { }, error: () => { } },
        TextEncoder, TextDecoder, JSON, Object, String, Array, Math, Date,
    };
    if (toolDefs !== undefined) sandbox.TOOL_DEFINITIONS = toolDefs;
    vm.createContext(sandbox);
    vm.runInContext(src + '\n;__exp = { EnvelopeStripper, _qqqFilterTextToolCalls };', sandbox);
    return sandbox.__exp;
}

const DEFS = [{ name: 'read_file' }, { name: 'run_command' }, { name: 'list_files' }];
const INVOKE = (name) => '<invoke name="' + name + '"><parameter name="path">a.js</parameter></invoke>';

test('① 已知工具名：回生后保留（EnvelopeStripper.finalize 不被误伤）', () => {
    const logs = [];
    const { EnvelopeStripper } = loadEnvelope(DEFS, logs);
    const s = new EnvelopeStripper(null);
    s.push('先读一下\n' + INVOKE('read_file'));
    const fin = s.finalize();
    assert.strictEqual(fin.textToolCalls.length, 1, '已知工具名必须保留');
    assert.strictEqual(fin.textToolCalls[0].function.name, 'read_file');
    assert.strictEqual(logs.length, 0, '已知工具名不该产生丢弃日志');
});

test('② 未知工具名：当场丢弃 + 记一行日志（不进 textToolCalls）', () => {
    const logs = [];
    const { EnvelopeStripper } = loadEnvelope(DEFS, logs);
    const s = new EnvelopeStripper(null);
    s.push('思考\n' + INVOKE('definitely_not_a_tool'));
    const fin = s.finalize();
    assert.strictEqual(fin.textToolCalls.length, 0, '未知工具名必须丢弃');
    assert.ok(logs.some((l) => l.includes('dropped unknown tool') && l.includes('definitely_not_a_tool')),
        '必须记一行丢弃日志（含工具名）');
});

test('③ 混合：只丢未知的，已知的照常留', () => {
    const logs = [];
    const { _qqqFilterTextToolCalls } = loadEnvelope(DEFS, logs);
    const calls = [
        { function: { name: 'read_file', arguments: '{}' } },
        { function: { name: 'ghost_tool', arguments: '{}' } },
        { function: { name: 'list_files', arguments: '{}' } },
    ];
    const out = _qqqFilterTextToolCalls(calls, 'unit', (m) => logs.push(m));
    // 跨 realm：别用 deepStrictEqual 比数组（原型不同），直接比名字串
    assert.strictEqual(Array.from(out, (c) => c.function.name).join(','), 'read_file,list_files');
    assert.strictEqual(logs.length, 1, '一次调用只记一行聚合日志');
});

test('④ 原型链名字不算已知（constructor/toString 之类必须被丢）', () => {
    const logs = [];
    const { _qqqFilterTextToolCalls } = loadEnvelope(DEFS, logs);
    const out = _qqqFilterTextToolCalls([{ function: { name: 'constructor', arguments: '{}' } }], 'unit', (m) => logs.push(m));
    assert.strictEqual(out.length, 0, 'Object.prototype 上的键不得被当白名单');
});

test('⑤ TOOL_DEFINITIONS 不可得 / 空表 → 不过滤（不误杀）', () => {
    const logs = [];
    const a = loadEnvelope(undefined, logs);
    const b = loadEnvelope([], logs);
    const calls = [{ function: { name: 'whatever', arguments: '{}' } }];
    assert.strictEqual(a._qqqFilterTextToolCalls(calls, 'unit', () => { }).length, 1, 'TOOL_DEFINITIONS 未定义时不过滤');
    assert.strictEqual(b._qqqFilterTextToolCalls(calls, 'unit', () => { }).length, 1, '空表（未就绪）不过滤');
});

test('⑥ 源码护栏：两处回生出口都过白名单', () => {
    const env = fs.readFileSync(ENVELOPE, 'utf8');
    const sse = fs.readFileSync(SSE, 'utf8');
    assert.ok(/textToolCalls:\s*_qqqFilterTextToolCalls\(_textToolCalls,\s*'envelope'\)/.test(env),
        'finalize 的返回值必须过白名单');
    assert.ok(/finalized\.textToolCalls\s*=\s*_qqqFilterTextToolCalls\(finalized\.textToolCalls,\s*'fallback'/.test(sse),
        'agent-sse 兜底路径必须过白名单');
});
