// ci/tests/qz-tier-contract.test.js — 「整串命令走哪一层」契约守卫（2026-12-10）。
//
// 守的是什么：
//   ① shell:true（AI run_command 的主体）恒走 node 层 —— 这是取舍，不是漏写：
//      流式 / 一次性 stdin / park 预算 / 毒名单 / survivedPids 都只长在 node 层；
//      ghrun 协议是「终局整包」，全塞过去 = 命令卡实时条直接失效。
//   ② 注释与代码必须一致 —— 旧注释写「整串 + shell:true → ghrun shell 通道」而代码
//      返回 nodeTier，同一屏两套真值；下一个读代码的人会把正确实现当 bug 修掉。
//   ③ ghrun 的 Tier 1 通道不许被顺手删掉（它仍服务「带元字符且非整串」的调用）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const QZ = path.join(__dirname, '..', '..', 'shell', 'qz-spawn.ts');

test('shell:true 恒走 nodeTier（流式 / stdin / park 只有它有）', () => {
    const s = fs.readFileSync(QZ, 'utf8');
    const m = /if \(brief\.shell === true\) \{\s*return _capOutput\(await nodeTier\(brief, this\.appRoot\)\);/.exec(s);
    assert.ok(m, 'shell:true 必须走 nodeTier —— 改成 ghrun 会静默杀掉实时条与 stdin');
});

test('注释禁再说「整串 + shell:true → ghrun」（一套真值）', () => {
    const s = fs.readFileSync(QZ, 'utf8');
    assert.ok(!/shell:true\s*→\s*ghrun/.test(s), '旧假话必须清掉：同一份文件里两套真值 = 下一个人改错');
    assert.ok(/ghrun 仍服务于/.test(s), '取舍理由必须留在代码里（否则会被当成 bug 修掉）');
});

test('ghrun 的终局包必须透传 survivedPids（不得在壳层这一跳静默丢掉）', () => {
    const s = fs.readFileSync(QZ, 'utf8');
    assert.ok(/survivedPids: Array\.isArray\(r\.survivedPids\)/.test(s),
        'ghrun 返包里的 survivedPids 必须映射进 SpawnResult（否则整串命令的「杀不干净」到不了用户）');
    assert.ok(/typeof n === 'number'/.test(s), '只收数字，垃圾值不得进字段');
});

test('ghrun 的 Tier 1 通道仍在（不许顺手删）', () => {
    const s = fs.readFileSync(QZ, 'utf8');
    assert.ok(/const ghrun = resolveGhrunBin\(this\.appRoot\);/.test(s), 'ghrun 解析阶梯必须保留');
    assert.ok(/await ghrunTier\(brief, this\.appRoot, ghrun\)/.test(s), 'ghrun 通道必须保留（非整串的元字符命令走它）');
});
