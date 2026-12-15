// ci/tests/viewport-remove-confirm.test.js — AI 视口「移除项目」确认弹框守卫（静态卫生）
// 契约（改任一条即返工）：
//   ① 主操作钮（移除）淡玫红底 = 「回车默认钮」记号；色值只准引用主题变量 --btn-danger-*
//      —— 禁写死色值、禁蓝、禁第二处定义（主题唯一入口 core/qqqide-theme.js）。
//   ② 键盘：Enter = 移除 / Esc = 取消；焦点被用户显式挪到「取消」上时 Enter 归它；
//      输入法组合中的回车（isComposing / keyCode 229）一律让路。
//   ③ 键盘监听必须捕获阶段 —— 否则回车会漏到下层热键（AI 面板「发送」等）。
//   ④ 结算幂等（_closed 短路）：回车连发 / 按钮与键盘同批只 resolve 一次。
//   ⑤ 「取消」钮不得抄主操作钮的 cssText —— 那会把玫红底与粗体一并抄过去。
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { test } = require('node:test');

const APP = path.join(__dirname, '..', '..', 'server-app');
const read = (p) => fs.readFileSync(path.join(APP, p), 'utf8');

const VIEW = read('core/ai-viewport.js');
const THEME = read('core/qqqide-theme.js');

// 取 _askConfirm 函数体（从函数声明到 confirmRemove 之前），供定点断言
const START = VIEW.indexOf('function _askConfirm(');
const END = VIEW.indexOf('function confirmRemove(');
const CONFIRM_BODY = (START >= 0 && END > START) ? VIEW.slice(START, END) : '';

test('viewport-confirm ①：_askConfirm 收 opts，移除确认以 danger 传入', () => {
    assert.ok(START >= 0 && END > START, '_askConfirm / confirmRemove 必须存在且顺序不变');
    assert.ok(/function _askConfirm\(getTexts, detailText, opts\)/.test(VIEW),
        '_askConfirm 必须接第三个参数 opts（danger 语义载体）');
    assert.ok(/proj\.path,\s*\{\s*danger:\s*true\s*\}\s*\)/.test(VIEW),
        '移除项目确认必须以 { danger: true } 调用（否则按钮无玫红底）');
});

test('viewport-confirm ②：玫红底色只走主题变量（禁写死色值 / 禁蓝）', () => {
    const from = CONFIRM_BODY.indexOf('if (o.danger)');
    assert.ok(from > 0, 'danger 分支必须存在');
    const to = CONFIRM_BODY.indexOf('function _fill(', from);
    const body = CONFIRM_BODY.slice(from, to > from ? to : from + 1200);
    for (const v of ['--btn-danger-bg', '--btn-danger-border', '--btn-danger-text', '--btn-danger-bg-hover']) {
        assert.ok(body.includes('var(' + v + ')'), 'danger 分支必须引用主题变量 ' + v);
    }
    // danger 分支本体禁裸色值（#hex / rgb() / rgba()）
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(body), 'danger 分支禁写死 #hex 色值');
    assert.ok(!/rgba?\(/.test(body), 'danger 分支禁写死 rgb/rgba 色值');
    // 禁蓝（用户偏好）：主题里这几个变量不得出现蓝色家族
    const themeLines = THEME.split('\n').filter((l) => /--btn-danger-/.test(l)).join('\n');
    assert.ok(themeLines.length > 0, '主题必须定义 --btn-danger-* 变量');
    assert.ok(!/blue/i.test(themeLines), '变量里禁写 blue');
    assert.ok(!/#(?:0000ff|0033ff|1e90ff|4169e1|0d6efd|2196f3)\b/i.test(themeLines), '主题值禁蓝色字面量');
});

test('viewport-confirm ③：--btn-danger-* 只在主题定义一次（禁第二处真值）', () => {
    const files = fs.readdirSync(path.join(APP, 'core')).filter((f) => /\.(js|css)$/.test(f));
    const definers = [];
    for (const f of files) {
        const src = fs.readFileSync(path.join(APP, 'core', f), 'utf8');
        // 定义 = '--btn-danger-xxx':（带引号的键）或 --btn-danger-xxx:
        if (/['"]--btn-danger-[\w-]+['"]\s*:/.test(src) || /(^|[\s;{])--btn-danger-[\w-]+\s*:/.test(src)) definers.push(f);
    }
    assert.deepStrictEqual(definers, ['qqqide-theme.js'], '--btn-danger-* 只能由 qqqide-theme.js 定义');
    const dark = /'--btn-danger-bg':\s*dark \?/.test(THEME);
    assert.ok(dark, '亮/暗两套必须同源给出（dark ? … : …），禁只给一套');
});

test('viewport-confirm ④：Enter = 移除 / Esc = 取消 / 焦点取消钮让路 / 输入法让路', () => {
    assert.ok(/e\.key === 'Escape'[\s\S]{0,80}_close\(false\)/.test(CONFIRM_BODY), 'Esc 必须结算为取消');
    assert.ok(/e\.key === 'Enter'[\s\S]{0,400}_close\(true\)/.test(CONFIRM_BODY), 'Enter 必须结算为确认（移除）');
    assert.ok(/ae === btnCancel\)\s*return/.test(CONFIRM_BODY), '焦点在「取消」上时 Enter 不得被抢成确认');
    assert.ok(/isComposing|keyCode === 229/.test(CONFIRM_BODY), '输入法组合中的回车必须让路');
    assert.ok(/tagName === 'INPUT'|tagName === 'TEXTAREA'|isContentEditable/.test(CONFIRM_BODY),
        '文本输入区上的回车必须让路（通用安全）');
    assert.ok(/document\.addEventListener\('keydown', _onKey, true\)/.test(CONFIRM_BODY),
        '键盘监听必须走捕获阶段（否则漏到下层热键）');
});

test('viewport-confirm ⑤：结算幂等 + 取消钮不抄主钮样式', () => {
    assert.ok(/if \(_closed\) return;/.test(CONFIRM_BODY), '结算必须幂等（回车连发只 resolve 一次）');
    assert.ok(/btnCancel\.style\.cssText = BTN_CSS/.test(CONFIRM_BODY), '取消钮必须用共享基样式常量');
    assert.ok(!/btnCancel\.style\.cssText = btnOk\.style\.cssText/.test(VIEW),
        '禁「取消钮抄主钮 cssText」——玫红底/粗体会被一并抄过去');
    assert.ok(/var BTN_CSS =/.test(CONFIRM_BODY), '两钮基样式必须单源常量');
});
