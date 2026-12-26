// ci/tests/tls-trust.test.js — 证书闸门的接线守卫（静态源级 · PR#19 规则，禁回潮）
//
// 语义：
//   · certificate-error 只允许「自有域名精确主机名」与「判定机已自证并钉死指纹的窄例外」两个分支。
//     禁回 issuerName 子串 / URL 子串的放行（issuerName.includes('gh555') 会把自签 issuer DN 当信任根；
//     _url.includes('gh555.com') 会匹配 notgh555.com 与任何只带这个串的地址）。
//   · 启动期健康检查不得关掉证书校验（rejectUnauthorized=false 让中间人能伪造「服务可达」）。
//   · 判据文字写在 SECURITY.md「TLS trust」一节（被接受的例外：钉什么、钉多久、怎么令它失效）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('① main.ts：证书闸门按主机名精确匹配，不再有子串放行', () => {
    const ts = read('shell/main.ts');
    assert.ok(/function _isOwnHost\(url: string\): boolean \{/.test(ts), '必须有 _isOwnHost（唯一主机名判据）');
    assert.ok(/return h === 'gh555\.com' \|\| h\.endsWith\('\.gh555\.com'\) \|\| h === 'qqqide\.com' \|\| h\.endsWith\('\.qqqide\.com'\);/.test(ts), '必须精确域名或点边界子域（主域 + 第二备案域）');
    assert.ok(!/issuerName\.includes\('gh555'\)/.test(ts), '禁回 issuerName 子串放行');
    assert.ok(!/_url\.includes\('gh555\.com'\)/.test(ts), '禁回 URL 子串放行');
    assert.ok(!/_url\.includes\('direct\.gh555\.com'\)/.test(ts), '禁回 direct 子串放行');
    assert.ok(/if \(_isOwnHost\(_url\)\) \{/.test(ts), '闸门首分支必须是 _isOwnHost');
});

test('② main.ts：窄例外分支保留且紧跟在主机名判据之后', () => {
    const ts = read('shell/main.ts');
    const iOwn = ts.indexOf('if (_isOwnHost(_url)) {');
    const iPin = ts.indexOf('} else if (allowPinnedIpUrl(_url, certificate)) {');
    assert.ok(iOwn > 0 && iPin > iOwn, 'allowPinnedIpUrl 必须是 _isOwnHost 之后的 else-if（条件全归判定机）');
    // 闸门里除这两支外只能走到 callback(false)
    const gate = ts.slice(iOwn, ts.indexOf('});', iPin));
    const allows = gate.match(/callback\(true\)/g) || [];
    assert.strictEqual(allows.length, 2, '闸门里只允许两处 callback(true)（自有域名 / 已自证钉死）');
    assert.ok(/callback\(false\)/.test(gate), '其余一律拒绝');
});

test('③ boot.ts：健康检查不再关证书校验', () => {
    const ts = read('shell/boot.ts');
    assert.ok(!/rejectUnauthorized\s*=\s*false/.test(ts), 'boot.ts 不得再出现 rejectUnauthorized=false');
    const fn = ts.slice(ts.indexOf('export function healthCheck('), ts.indexOf('async function resolveReachableBase('));
    assert.ok(fn.indexOf('rejectUnauthorized') === -1, 'healthCheck 内不得有证书校验豁免');
});

test('④ SECURITY.md：被接受的例外写清「钉什么 / 钉多久 / 怎么失效」', () => {
    const md = read('SECURITY.md');
    assert.ok(/### TLS trust/.test(md), 'SECURITY.md 必须有 TLS trust 一节');
    const sec = md.slice(md.indexOf('### TLS trust'));
    assert.ok(/exact host match/i.test(sec), '写明按主机名精确匹配');
    assert.ok(/fingerprint/i.test(sec), '写明钉的是证书指纹');
    assert.ok(/12 hours/i.test(sec), '写明有效期 12 小时');
    assert.ok(/self-attestation/i.test(sec), '写明只在一次自证成功后记录');
    assert.ok(/mismatch/i.test(sec), '写明不匹配即拒绝（连接被断开）');
});
