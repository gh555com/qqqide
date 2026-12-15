// ci/tests/smart-search-roots.test.js — 语义搜索 IPC 的「搜索根收敛 + 越界显式提示」接线守卫（静态源级）
//
// 语义（禁回潮）：
//   · 调用方给的搜索根必须收敛到工程根内（防任意目录遍历读，PR#31 的规则）。
//   · 调用方点名的根全部越界时，不再静默回落到工程根 —— 必须显式说清被拒的是哪些路径（#30 另一半）。
//   · 正则长度上限钉死（防调用方传入无界/灾难性模式）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shell/ipc-smart-search.ts'), 'utf8');

test('① 路径收敛函数唯一，且正则长度上限钉死', () => {
    assert.ok(/function _withinRoot\(rootDir: string, p: string\): boolean/.test(SRC), '必须有 _withinRoot');
    assert.ok(/const REGEX_MAX_PATTERN = 512;/.test(SRC), '调用方正则长度上限必须钉死 512');
    assert.ok(/REGEX_MAX_PATTERN/.test(SRC), '超长正则必须回落为字面量');
});

test('② 索引快路径与 BM25 snippet 读盘都校验在工程根内', () => {
    const hits = SRC.split('_withinRoot(').length - 1;
    assert.ok(hits >= 4, '_withinRoot 至少 4 处调用（定义自身不算）：bm25 snippet / 索引清单 / 调用方根 / 过滤');
    assert.ok(/if \(!_withinRoot\(rootDir, full\)\) continue;/.test(SRC), '索引清单里的相对路径必须校验越界');
    assert.ok(/if \(!_withinRoot\(projectRoot, absPath\)\) return;/.test(SRC), 'snippet 读盘必须校验越界');
});

test('③ 调用方根全部越界时显式提示，禁静默回落工程根', () => {
    assert.ok(!/if \(searchDirs\.length === 0\) \{ searchDirs\.push\(path\.resolve\(rootDir\)\); \}/.test(SRC),
        '禁回潮：旧实现把「全部越界」静默换成了工程根');
    assert.ok(/const searchDirs = _supplied\.length > 0 \? _inside : \[path\.resolve\(rootDir\)\];/.test(SRC),
        '调用方指定了根就只用合法的；没指定才默认工程根');
    assert.ok(/if \(_supplied\.length > 0 && _inside\.length === 0\) \{/.test(SRC), '全越界必须有专门分支');
    assert.ok(/rootRejectNote = '搜索未执行：调用方给出的搜索根全部在工程根之外，已全部拒绝 —— '/.test(SRC),
        '全越界必须显式说明并点名被拒路径');
    assert.ok(/output\.push\('── Rejected roots ──'\);/.test(SRC), '提示必须进最终输出');
});

test('④ 全越界时不再伪造「No matches」结论', () => {
    assert.ok(/if \(regexResults\.length === 0 && !rootRejectNote\) \{/.test(SRC),
        '全越界时不得再报「No matches」（那是把「没搜」说成「没找到」）');
    assert.ok(/Regex: skipped \(all caller-supplied roots rejected\)/.test(SRC), '统计行必须如实写跳过原因');
});
