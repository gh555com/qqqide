#!/usr/bin/env node
/**
 * ci/check-silent-catch.js — 静默失败闸门（文件操作域）
 *
 * 规则：文件操作域（见 TARGETS）内，吞掉文件操作失败的 catch 一律违规——
 *   · 空 catch：            catch (e) { }
 *   · 只回假值：            catch (e) { return null|0|false|[]|''|undefined; }
 *   · 只回假值的箭头 catch：.catch(() => { })
 * 判据：catch 前最近的语句片段里出现文件操作入口（bridge.fs.* / rpc('fs.* / 复制删除写改 API）。
 * 例外：显式豁免注释 // silent-ok: <理由>（同一行或上一行），用于「失败无害且已有其他出口」的场景。
 *
 * 为什么只扫文件操作域：唯一值在别处（UI 桥探测/可选能力探测）大量合法的空 catch 不在此列，
 * 一刀切全仓扫描只会逼人写一堆无意义豁免；本闸门只锁「失败 = 数据风险」的域。
 * 新增文件操作域 → 加进 TARGETS。
 *
 * 本地用法: npm run check:silent-catch
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TARGETS = ['server-app/goods/file-explorer'];
const EXT_RE = /\.(js|cjs|mjs)$/;

const OP_TOKENS = [
    'bridge.fs.', 'rpc(\'fs.', 'rpc("fs.', 'rpc(\'fs:', 'rpc("fs:',
    'copyFile(', 'trashItem(', 'fs.remove(', 'fs.write(', 'fs.writeBase64(',
    'fs.rename(', 'fs.mkdir(', 'fs.list(', 'fs.stat(', 'fs.copyFile(',
    'bridge.shell.openPath('
];

// 自造超时 / 自造失败码：文件操作域只允许失败机器一处定义（超时 = 未知，必须走分档）
const BANNED = [
    { name: 'ad-hoc-timeout', re: /new Error\(\s*['"][^'"]*timeout[^'"]*['"]\s*\)/gi }
];
// 唯一实现本体（分档超时/错误码表就住在这两个文件里）
const BANNED_OK = new Set(['q2-roam-fail.js', 'q2-roam.js']);

const PATTERNS = [
    { name: 'empty-catch', re: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g },
    { name: 'falsy-return-catch', re: /catch\s*(?:\([^)]*\))?\s*\{\s*return\s+(?:null|0|false|\[\]|''|""|``|undefined)\s*;?\s*\}/g },
    { name: 'falsy-arrow-catch', re: /\.catch\(\s*(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/g },
    { name: 'falsy-fn-catch', re: /\.catch\(\s*function\s*\([^)]*\)\s*\{\s*(?:return\s+(?:null|0|false|\[\]|''|""|``|undefined)\s*;?\s*)?\}\s*\)/g }
];

function walk(dir, out) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, out);
        else if (e.isFile() && EXT_RE.test(e.name)) out.push(full);
    }
}

function lineAt(text, idx) {
    let n = 1;
    for (let i = 0; i < idx && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
}

// catch 前面「同一个句子」的片段（到上一个语句分隔符为止）—— 防止上一条无关语句误命中
function stmtBefore(text, idx) {
    const from = Math.max(0, idx - 900);
    let seg = text.slice(from, idx);
    const cut = Math.max(seg.lastIndexOf(';\n'), seg.lastIndexOf('\n\n'), seg.lastIndexOf('}\n'));
    if (cut >= 0) seg = seg.slice(cut + 1);
    return seg;
}

function hasSilentOk(lines, lineNo) {
    for (const l of [lines[lineNo - 1], lines[lineNo - 2]]) {
        if (l && l.indexOf('silent-ok') >= 0) return true;
    }
    return false;
}

const started = Date.now();
const files = [];
for (const t of TARGETS) walk(path.join(ROOT, t), files);

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const violations = [];

for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    const lines = text.split(/\r?\n/);
    if (!BANNED_OK.has(path.basename(f))) {
        for (const ban of BANNED) {
            ban.re.lastIndex = 0;
            let bm;
            while ((bm = ban.re.exec(text)) !== null) {
                const lineNo = lineAt(text, bm.index);
                if (hasSilentOk(lines, lineNo)) continue;
                violations.push({ file: f, line: lineNo, kind: ban.name, snippet: (lines[lineNo - 1] || '').trim().slice(0, 150) });
            }
        }
    }
    for (const pat of PATTERNS) {
        pat.re.lastIndex = 0;
        let m;
        while ((m = pat.re.exec(text)) !== null) {
            const seg = stmtBefore(text, m.index);
            if (!OP_TOKENS.some(tok => seg.indexOf(tok) >= 0)) continue;
            const lineNo = lineAt(text, m.index);
            if (hasSilentOk(lines, lineNo)) continue;
            violations.push({ file: f, line: lineNo, kind: pat.name, snippet: (lines[lineNo - 1] || '').trim().slice(0, 150) });
        }
    }
}

console.log(`[silent-catch] ${files.length} file(s) scanned (${TARGETS.join(', ')}), ${violations.length} violation(s), ${Date.now() - started}ms`);

for (const v of violations) {
    console.error(`\nFAIL ${rel(v.file)}:${v.line}  [${v.kind}]`);
    console.error('  ' + v.snippet);
}

if (violations.length) {
    console.error(`\n[silent-catch] FAILED — ${violations.length} silent failure(s) in file-operation code`);
    console.error('  修法：失败必须经 qqqRoamFail 上屏；确实无害 → 该行加 // silent-ok: <理由>');
    process.exit(1);
}
console.log('[silent-catch] OK');
