// ci/tests/launcher-meta.test.js — 启动器编译常量读取闸门（版本 / 公钥）的自测
//
// 对象: shell-build/launcher-meta.js（pack.js 的版本注入与公钥一致性闸门共用同一入口）
// 为什么值得一测: 解析器读的是**源码文本**，注释里出现同名字样就曾把公钥抓成 1663 个字符；
//   这类错误不会让任何东西变红，只在发布时炸（或者更糟：静默跳过验签闸门）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readLauncherVersion, readSignPubkey } = require('../../shell-build/launcher-meta');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADER = path.join(ROOT, 'launcher', 'launcher.h');
const AUTO_UPDATER = path.join(ROOT, 'shell', 'auto-updater.ts');

const HEX = 'ab'.repeat(32);
// 32 字节 = 32 个 0x?? 字面量（解析器抹掉 0x 后应恰好剩 64 位 hex）
const BYTES = Array.from({ length: 32 }, (_, i) => '0x' + HEX.slice(i * 2, i * 2 + 2)).join(', ');
const DECOY = [
  '//   SIGN_PUBKEY[32] = {…} ← 注释里的同名字样（历史上曾把解析器骗走）',
  'static const unsigned char SIGN_PUBKEY[32] = {',
  '    ' + BYTES,
  '};',
].join('\n');

test('launcher-meta: 注释诱饵不影响公钥解析（只认真正的声明行）', () => {
  const hex = readSignPubkey(DECOY);
  assert.equal(hex.length, 64);
  assert.match(hex, /^[0-9a-f]{64}$/);
});

test('launcher-meta: 公钥声明缺失 → 抛错（禁静默跳过验签闸门）', () => {
  assert.throws(() => readSignPubkey('// nothing here\n'), /SIGN_PUBKEY declaration not found/);
});

test('launcher-meta: 公钥字节数不对 → 抛错', () => {
  const bad = 'static const unsigned char SIGN_PUBKEY[32] = { 0x01, 0x02 };\n';
  assert.throws(() => readSignPubkey(bad), /64 hex chars/);
});

test('launcher-meta: 版本常量解析（u8 形态 / 缺失返回 null）', () => {
  assert.equal(readLauncherVersion('#define LAUNCHER_VERSION "20261129.2"\n'), '20261129.2');
  assert.equal(readLauncherVersion('# define LAUNCHER_VERSION "1"\n'), '1');
  assert.equal(readLauncherVersion('// #define LAUNCHER_VERSION "9"\n'), null);
});

test('launcher-meta: 真实启动器头与壳层公钥同源', { skip: !fs.existsSync(HEADER) ? 'launcher sources not in this checkout (private component)' : false }, () => {
  const hex = readSignPubkey(fs.readFileSync(HEADER, 'utf8'));
  const m = fs.readFileSync(AUTO_UPDATER, 'utf8').match(/AUTO_UPDATE_PUBKEY_HEX = '([0-9a-f]{64})'/);
  assert.ok(m, 'AUTO_UPDATE_PUBKEY_HEX not found in shell/auto-updater.ts');
  assert.equal(hex, m[1], 'launcher/launcher.h SIGN_PUBKEY != shell/auto-updater.ts AUTO_UPDATE_PUBKEY_HEX');
  assert.ok(readLauncherVersion(fs.readFileSync(HEADER, 'utf8')), 'LAUNCHER_VERSION not found in launcher/launcher.h');
});
