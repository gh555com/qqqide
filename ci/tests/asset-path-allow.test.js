// ci/tests/asset-path-allow.test.js — 资产协议路径白名单（#13 第二项 · 唯一判据）
//
// 语义：
//   · 白名单判定基于 realpath，不是字符串 normalize —— 否则根内放一个 junction /
//     符号链接就能读到根外任意文件（用户目录整树可读的绕过路径）。
//   · realpath 失败（不存在 / 无权读）→ 拒。
//   · 边界按路径分隔符（C:\foobar 不得命中 C:\foo）；Windows 不区分大小写。
//   · 判据唯一源 = shell/asset-allow.ts（asset-protocol 只负责根集合）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const allow = require('./.build/asset-allow.cjs');

const IS_WIN = process.platform === 'win32';

function mkSandbox() {
    const base = path.join(os.tmpdir(), 'qqq_asset_allow_' + Date.now() + '_' + Math.floor(Math.random() * 1e6));
    const rootDir = path.join(base, 'root');
    const outDir = path.join(base, 'outside');
    fs.mkdirSync(rootDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'in.txt'), 'in');
    fs.writeFileSync(path.join(outDir, 'out.txt'), 'out');
    return { base, rootDir, outDir };
}

test('① canonPath：realpath 归一，解析不出给空串', () => {
    const sb = mkSandbox();
    try {
        assert.strictEqual(allow.canonPath(path.join(sb.rootDir, 'in.txt')), allow.canonPath(path.join(sb.rootDir, 'in.txt')));
        assert.ok(allow.canonPath(path.join(sb.rootDir, 'in.txt')).length > 0, '存在的文件必须能归一');
        assert.strictEqual(allow.canonPath(path.join(sb.rootDir, 'missing.txt')), '', '不存在的路径 → 空串');
        assert.strictEqual(allow.canonPath(''), '', '空串 → 空串');
        if (IS_WIN) {
            assert.strictEqual(allow.canonPath(sb.rootDir.toUpperCase()), allow.canonPath(sb.rootDir), 'Windows 大小写不影响身份');
        }
    } finally { fs.rmSync(sb.base, { recursive: true, force: true }); }
});

test('② isAllowedUnderRoots：根内放行、根外拒绝、前缀混淆拒绝', () => {
    const sb = mkSandbox();
    try {
        const roots = [sb.rootDir];
        assert.strictEqual(allow.isAllowedUnderRoots(path.join(sb.rootDir, 'in.txt'), roots), true, '根内文件放行');
        assert.strictEqual(allow.isAllowedUnderRoots(sb.rootDir, roots), true, '根自身放行');
        assert.strictEqual(allow.isAllowedUnderRoots(path.join(sb.outDir, 'out.txt'), roots), false, '根外文件拒绝');
        // 前缀混淆：rootDirName + "bar" 不得命中 rootDirName
        const sibling = sb.rootDir + 'bar';
        fs.mkdirSync(sibling, { recursive: true });
        fs.writeFileSync(path.join(sibling, 'x.txt'), 'x');
        assert.strictEqual(allow.isAllowedUnderRoots(path.join(sibling, 'x.txt'), roots), false, '兄弟目录（前缀相同）必须拒绝');
        fs.rmSync(sibling, { recursive: true, force: true });
        assert.strictEqual(allow.isAllowedUnderRoots(path.join(sb.rootDir, 'missing.txt'), roots), false, '不存在的目标拒绝');
        if (IS_WIN) {
            assert.strictEqual(allow.isAllowedUnderRoots(path.join(sb.rootDir, 'in.txt').toUpperCase(), roots), true, 'Windows 大小写不同的同一文件仍放行');
        }
    } finally { fs.rmSync(sb.base, { recursive: true, force: true }); }
});

test('③ junction / 符号链接：根内建的链接指向根外 → 拒绝', () => {
    const sb = mkSandbox();
    const link = path.join(sb.rootDir, 'junc');
    try {
        fs.symlinkSync(sb.outDir, link, 'junction');
    } catch (e) {
        // 无法建链接的环境（权限 / 文件系统）→ 跳过该断言，不算失败
        fs.rmSync(sb.base, { recursive: true, force: true });
        return;
    }
    try {
        const viaLink = path.join(link, 'out.txt');
        assert.ok(fs.existsSync(viaLink), '前置：经由链接确实能读到根外文件');
        assert.strictEqual(allow.isAllowedUnderRoots(path.join(sb.rootDir, 'in.txt'), [sb.rootDir]), true);
        assert.strictEqual(allow.isAllowedUnderRoots(viaLink, [sb.rootDir]), false, '经链接指向根外 → 必须拒绝（normalize-only 会放行）');
        assert.strictEqual(allow.isAllowedUnderRoots(link, [sb.rootDir]), false, '链接自身也解析到根外 → 拒绝');
    } finally { fs.rmSync(sb.base, { recursive: true, force: true }); }
});

test('④ 唯一源：asset-protocol 只负责根集合，判据只在 asset-allow.ts', () => {
    const dir = path.join(ROOT, 'shell');
    const files = fs.readdirSync(dir).filter((f) => /\.ts$/.test(f));
    const defsCanon = files.filter((f) => /export function canonPath\s*\(/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    const defsWithin = files.filter((f) => /export function withinRoot\s*\(/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    assert.deepStrictEqual(defsCanon, ['asset-allow.ts'], 'canonPath 只允许定义在 asset-allow.ts');
    assert.deepStrictEqual(defsWithin, ['asset-allow.ts'], 'withinRoot 只允许定义在 asset-allow.ts');

    const ap = read('shell/asset-protocol.ts');
    assert.ok(/import \{ canonPath, withinRoot \} from '\.\/asset-allow';/.test(ap), 'asset-protocol 必须从 asset-allow 引入判据');
    const iFn = ap.indexOf('export function isPathAllowed(');
    assert.ok(iFn > 0, '必须有 isPathAllowed');
    const body = ap.slice(iFn, iFn + 700);
    assert.ok(/canonPath\(abs\)/.test(body), 'isPathAllowed 必须对目标做 realpath 归一');
    assert.ok(/withinRoot\(/.test(body), 'isPathAllowed 必须走 withinRoot 边界判定');
    assert.ok(!/norm\.startsWith\(root \+ path\.sep\)/.test(body), '不得回潮成 normalize-only 的字符串前缀比较');
});
