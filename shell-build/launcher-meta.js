// shell-build/launcher-meta.js — 启动器编译常量的读取唯一入口
//
// 为什么单独成模块：LAUNCHER_VERSION 与 SIGN_PUBKEY 是**发布闸门**的输入
//   （版本一致性 / 公钥一致性）。以前 gate 直接内联正则，注释里出现同名字样就会被
//   误匹配（实锤：文件头注释里的「SIGN_PUBKEY[32] = {…}」让公钥抓出 1663 个字符）。
//   这里把「怎么读」收成一处，并让 ci 测试能直接喂样本验证，防格式演进而静默失效。
'use strict';

/** 读 LAUNCHER_VERSION；找不到返回 null（调用方决定是否致命）。 */
function readLauncherVersion(src) {
  const m = String(src || '').match(/^[ \t]*#[ \t]*define[ \t]+LAUNCHER_VERSION[ \t]+"([^"]+)"/m);
  return m ? m[1] : null;
}

/**
 * 读 SIGN_PUBKEY（32 字节 → 64 位 hex 小写）。
 * 只认真正的声明行：`[static] const [unsigned char|u8] SIGN_PUBKEY[32] = { … };`
 * 注释/文档里的同名字样一律不算。解析不出 → 抛错（禁静默跳过验签闸门）。
 */
function readSignPubkey(src) {
  const m = String(src || '').match(
    /^[ \t]*(?:static[ \t]+)?const[ \t]+(?:unsigned[ \t]+char|u8)[ \t]+SIGN_PUBKEY[ \t]*\[32\][ \t]*=[ \t]*\{([\s\S]*?)\};/m
  );
  if (!m) throw new Error('SIGN_PUBKEY declaration not found (expected: const [unsigned char|u8] SIGN_PUBKEY[32] = { … }; )');
  const hex = m[1].replace(/0x/gi, '').replace(/[,\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error('SIGN_PUBKEY parse: expected 64 hex chars, got ' + hex.length);
  }
  return hex;
}

module.exports = { readLauncherVersion, readSignPubkey };
