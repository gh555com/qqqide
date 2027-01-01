// ci/tests/viewport-key-dismiss.test.js — AI 视口「字母/数字键收口」守卫（静态卫生）
// 契约（改任一条即返工）：
//   ① 第四条收口手势：下拉在场 + 焦点不在层内筛选框（.aiv-filter-input）→ 任意 a-z / 0-9 键即
//      _dismissDropdown()（与 Esc / 点外部同一条收口，含全部子菜单列）；监听走捕获阶段。
//   ② 不吞键：禁 preventDefault / stopPropagation —— 焦点在编辑器里时该键必须照常落到目标元素。
//   ③ 让路两条：输入法组合（isComposing / keyCode 229）+ 组合键（Ctrl/⌘/Alt）不算「打字」。
//   ④ 状态出口唯一：window.qqqideViewport.isDropdownOpen()；x 键终端机器（shell.js bootXKeyMachine
//      的 down()）在下拉在场期间停摆（与 __qqqOvVisible 同口径——终端不得在 hover 层下静默开启）。
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { test } = require('node:test');

const APP = path.join(__dirname, '..', '..', 'server-app');
const read = (p) => fs.readFileSync(path.join(APP, p), 'utf8');

const VIEW = read('core/ai-viewport.js');
const SHELL = read('core/shell.js');

// 取字母/数字键收口监听（从定案注释起 1400 字内 = 注释 + 整段监听）
const ANCHOR = VIEW.indexOf('字母/数字键收口');
const KEY_BODY = ANCHOR >= 0 ? VIEW.slice(ANCHOR, ANCHOR + 1400) : '';

test('viewport-key ①：下拉在场 + 焦点不在筛选框 → 任意字母/数字键整个收（捕获阶段）', () => {
    assert.ok(ANCHOR >= 0, '「字母/数字键收口」监听必须存在');
    assert.ok(/if \(!activeDropdown\) return;/.test(KEY_BODY), '无下拉 = 无物可收，必须先短路');
    assert.ok(/aiv-filter-input/.test(KEY_BODY), '层内筛选框有焦点必须让路（用户正在筛）');
    assert.ok(/\[a-z0-9\]/i.test(KEY_BODY) && /e\.key\.length !== 1/.test(KEY_BODY), '只认单字符字母/数字键');
    assert.ok(/keyCode === 229/.test(KEY_BODY) && /isComposing/.test(KEY_BODY), '输入法组合必须让路');
    assert.ok(/e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey/.test(KEY_BODY), '组合键（快捷键）不算打字');
    assert.ok(/_dismissDropdown\(\);/.test(KEY_BODY), '必须调 _dismissDropdown（Esc/点外部同一条收口）');
    assert.ok(/\}, true\);/.test(KEY_BODY), '监听必须走捕获阶段（内层组件停流也收得到）');
});

test('viewport-key ②：不吞键（编辑器里的输入照旧落到目标元素）', () => {
    assert.ok(KEY_BODY.length > 0, '监听体必须取到');
    assert.ok(!/e\.preventDefault\(\)/.test(KEY_BODY), '禁 preventDefault——被收的下拉不得吃掉这次按键');
    assert.ok(!/e\.stopPropagation\(\)/.test(KEY_BODY) && !/e\.stopImmediatePropagation\(\)/.test(KEY_BODY), '禁断流');
});

test('viewport-key ③：状态出口唯一 isDropdownOpen（禁第二处状态判断）', () => {
    assert.ok(/isDropdownOpen: function \(\) \{ return !!activeDropdown; \}/.test(VIEW),
        'window.qqqideViewport 必须暴露 isDropdownOpen（唯一状态源）');
});

test('viewport-key ④：x 键终端机器在下拉在场期间停摆（终端不得在 hover 层下静默开启）', () => {
    const D0 = SHELL.indexOf('function down(path)');
    const D1 = SHELL.indexOf('function up()');
    const DOWN = (D0 >= 0 && D1 > D0) ? SHELL.slice(D0, D1) : '';
    assert.ok(DOWN.length > 0, 'bootXKeyMachine 的 down() 必须存在且顺序不变');
    assert.ok(/__qqqOvVisible/.test(DOWN), '悬浮预览层的停摆口径必须保留');
    assert.ok(/qqqideViewport\.isDropdownOpen/.test(DOWN), '下拉在场期间 x 机器必须同样停摆');
});
