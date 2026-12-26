// ci/tests/theme-mirror.test.js — 主题镜像写权守卫（2026-12-26）
//   ① 全局 qqq.theme/mode 是 wq-ping 上报 ui_theme 的唯一来源（= 主窗当前主题，监控面板主题圆读它）。
//      独立窗口（时间线 diff）按 URL theme= 参数着色 —— 不读不写 localStorage / 全局 mode，也不外播 theme-change。
//      事故（2026-12-26 实锤）：diff 窗关窗回收预热种子 ?theme=dark → apply(true) → 全局 mode 被写成 dark，
//      主窗实际 light → wq-ping 上报 ui_theme=dark → 监控面板主题圆反色（● / ○ 颠倒）。
//   ② 守卫开关 = 页面在加载 qqqide-theme.js 之前立 window.__qqqThemeLocalOnly = true（只有 diff 窗立）。
//   ③ 主窗启动同步项目主题：值没变也把镜像刷一遍（自愈已被写歪的全局 mode / localStorage）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const THEME = read('server-app/core/qqqide-theme.js');
const DIFF_HTML = read('server-app/timeline/diff-window.html');
const INDEX_HTML = read('server-app/index.html');
const WQ_PING = read('shell/wq-ping.ts');

test('theme-mirror ①：只有 diff 窗立开关，且必须先于加载主题脚本', () => {
    const flagAt = DIFF_HTML.indexOf('__qqqThemeLocalOnly = true');
    const loadAt = DIFF_HTML.indexOf('/qqqide/core/qqqide-theme.js');
    assert.ok(flagAt > 0, 'diff-window.html 必须立 window.__qqqThemeLocalOnly');
    assert.ok(loadAt > 0 && flagAt < loadAt, '开关必须在 <script qqqide-theme.js> 之前兑现（脚本加载即读）');
    assert.ok(INDEX_HTML.indexOf('__qqqThemeLocalOnly') < 0, '主窗不立开关（默认 = 写权持有者）');
    assert.ok(/window\.__qqqThemeLocalOnly === true/.test(THEME), '主题脚本按严格 true 认开关');
});

test('theme-mirror ②：镜像写入全链被 _mirrorOff 挡在门外', () => {
    const persistBody = THEME.slice(THEME.indexOf('function _persist()'), THEME.indexOf('function syncFromProject()'));
    assert.ok(/if \(_mirrorOff\) return;/.test(persistBody), '_persist 必须先判 _mirrorOff 早退');

    const applyBody = THEME.slice(THEME.indexOf('function apply(dark)'), THEME.indexOf('function onChange('));
    const gateAt = applyBody.indexOf('if (!_mirrorOff) {');
    assert.ok(gateAt > 0, 'apply 必须有 if (!_mirrorOff) 闸门');
    const gate = applyBody.slice(gateAt, applyBody.indexOf('_syncIframes();'));
    for (const call of ['_persist();', '_lsThemeSet();', "broadcast('theme-change'"]) {
        assert.ok(gate.indexOf(call) > 0, call + ' 必须在闸门内（独立窗口只在本页着色）');
    }
    assert.ok(applyBody.indexOf('_persist();') > gateAt && applyBody.indexOf('_lsThemeSet();') > gateAt,
        'apply 里只允许闸门内出现镜像写入');

    const initBody = THEME.slice(THEME.indexOf('function init()'), THEME.indexOf('init();'));
    assert.ok(/if \(_mirrorOff\) return;/.test(initBody), 'init 遇独立窗口直接返回（不走首启决议）');

    const watchBody = THEME.slice(THEME.indexOf('function _watchRoot()'), THEME.indexOf('_watchRoot();'));
    assert.ok(/_mirrorOff/.test(watchBody.slice(0, 200)), '_watchRoot 遇独立窗口不再轮询 _workspaceRoot');
});

test('theme-mirror ③：主窗同步项目主题 → 值没变也刷镜像（自愈）', () => {
    const syncBody = THEME.slice(THEME.indexOf('function syncFromProject()'), THEME.indexOf('function _watchRoot()'));
    assert.ok(/if \(target !== _dark\) apply\(target\);/.test(syncBody), '值变了照旧 apply');
    assert.ok(/else \{ _persist\(\); _lsThemeSet\(\); \}/.test(syncBody), '值没变也要把全局 mode / localStorage 刷回真值');
});

test('theme-mirror ④：遥测仍读全局 qqq.theme/mode（不许改读别处）', () => {
    assert.ok(WQ_PING.indexOf("_stateStore.get('qqq.theme', 'mode')") > 0, 'wq-ping 的 ui_theme 唯一读点不得搬家');
});
