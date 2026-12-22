#!/usr/bin/env node
/**
 * ci/check-readme-i18n.js — README 13 语言结构一致性闸门
 *
 * 13 份 README 并排维护：措辞各说各话，结构必须同构 ——
 *   ① 行级块结构逐行对齐（标题 / 列表 / 表格 / 引用 / 代码围栏 / 段落）
 *   ② 脚注锚点成对（<a href="#user-content-fnN"> ⇄ <sub id="fnN">）且 13 份同集
 *   ③ 外链集合一致（忽略 ?lang= 的取值）
 *   ④ ?lang= 的取值必须与该文件的语言一致
 *   ⑤ 语言切换条链到其余 12 份
 *   ⑥ 仓内链接用相对路径，禁写死分支（github.com/<repo>/blob/<branch>/…）
 *
 * 只查结构不查措辞 —— 只改文字不会误报。
 * 本地用法: npm run check:readme-i18n
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// file → 该文件站内链接 ?lang= 的取值
const LANGS = [
    { file: 'README.md', lang: 'en' },
    { file: 'README.zh-CN.md', lang: 'zh' },
    { file: 'README.zh-TW.md', lang: 'zh-tw' },
    { file: 'README.ja.md', lang: 'ja' },
    { file: 'README.ko.md', lang: 'ko' },
    { file: 'README.de.md', lang: 'de' },
    { file: 'README.fr.md', lang: 'fr' },
    { file: 'README.es.md', lang: 'es' },
    { file: 'README.pt-BR.md', lang: 'pt-BR' },
    { file: 'README.ru.md', lang: 'ru' },
    { file: 'README.ar.md', lang: 'ar' },
    { file: 'README.hi.md', lang: 'hi' },
    { file: 'README.vi.md', lang: 'vi' }
];

const SELF_REPO_RE = /github\.com\/gh555com\/qqqide\/(?:blob|tree)\//;

function blockKind(line) {
    if (!line.trim()) return 'B';
    if (/^# /.test(line)) return 'H1';
    if (/^## /.test(line)) return 'H2';
    if (/^\s*```/.test(line)) return 'F';
    if (/^\|/.test(line)) return 'T';
    if (/^> ?/.test(line)) return 'Q';
    if (/^- /.test(line)) return 'U';
    if (/^\d+\. /.test(line)) return 'O';
    if (/^  +\S/.test(line)) return 'I';
    if (/^<(sub|p)/.test(line)) return 'X';
    return 'P';
}

function links(text) {
    const inline = [...text.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
    const auto = [...text.matchAll(/<(https?:\/\/[^>\s]+)>/g)].map((m) => m[1]);
    return [...inline, ...auto];
}

function langParam(url) {
    const m = url.match(/[?&]lang=([^&#]+)/);
    return m ? m[1] : null;
}

function normalizeUrl(url) {
    return url.replace(/([?&]lang=)[^&#]+/g, '$1*');
}

function footnotes(text) {
    const anchors = [...text.matchAll(/href="#user-content-fn(\d+)"/g)].map((m) => m[1]);
    const defs = [...text.matchAll(/<sub id="fn(\d+)">/g)].map((m) => m[1]);
    return { anchors, defs };
}

function sameSet(a, b) {
    const x = [...new Set(a)].sort();
    const y = [...new Set(b)].sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
}

function analyze(entry) {
    const text = fs.readFileSync(path.join(ROOT, entry.file), 'utf8');
    const lines = text.split(/\r?\n/);
    return {
        entry,
        text,
        lines,
        kinds: lines.map(blockKind),
        urls: [...new Set(links(text).map(normalizeUrl))].sort(),
        fn: footnotes(text)
    };
}

function main() {
    const started = Date.now();
    const failures = [];
    const fail = (file, msg) => failures.push({ file, msg });

    const existing = [];
    for (const e of LANGS) {
        if (!fs.existsSync(path.join(ROOT, e.file))) fail(e.file, 'file is missing');
        else existing.push(e);
    }
    if (existing.length !== LANGS.length) {
        report(failures, started);
        return 1;
    }

    const base = analyze(LANGS[0]);

    for (const e of LANGS) {
        const cur = e.file === LANGS[0].file ? base : analyze(e);

        // ① 行级块结构
        if (cur.lines.length !== base.lines.length) {
            fail(e.file, `line count ${cur.lines.length} != ${base.lines.length} (baseline README.md)`);
        }
        const n = Math.min(cur.kinds.length, base.kinds.length);
        for (let i = 0; i < n; i++) {
            if (cur.kinds[i] !== base.kinds[i]) {
                fail(e.file, `line ${i + 1}: block kind "${cur.kinds[i]}" != baseline "${base.kinds[i]}"`);
                break;
            }
        }

        // ② 脚注锚点
        const anchorSet = [...new Set(cur.fn.anchors)].sort();
        const defSet = [...new Set(cur.fn.defs)].sort();
        if (!sameSet(cur.fn.anchors, cur.fn.defs)) {
            fail(e.file, `footnote anchors [${anchorSet}] do not match definitions [${defSet}]`);
        }
        if (!sameSet(cur.fn.defs, base.fn.defs)) {
            fail(e.file, `footnote set [${defSet}] != baseline [${[...new Set(base.fn.defs)].sort()}]`);
        }

        // ③ 外链集合
        if (!sameSet(cur.urls, base.urls)) {
            const missing = base.urls.filter((u) => !cur.urls.includes(u));
            const extra = cur.urls.filter((u) => !base.urls.includes(u));
            if (missing.length) fail(e.file, 'missing links: ' + missing.slice(0, 5).join(', '));
            if (extra.length) fail(e.file, 'extra links: ' + extra.slice(0, 5).join(', '));
        }

        // ④ ?lang= 取值
        for (const u of links(cur.text)) {
            const lp = langParam(u);
            if (lp !== null && lp !== e.lang) {
                fail(e.file, `?lang=${lp} does not match this file's language (${e.lang}): ${u}`);
            }
        }

        // ⑤ 语言切换条
        const expectedSwitcher = LANGS.filter((x) => x.file !== e.file).map((x) => x.file).sort();
        const bar = cur.lines.find((l) => (l.match(/\]\(README[\w.-]*\.md\)/g) || []).length >= 3);
        if (!bar) {
            fail(e.file, 'language switcher line not found');
        } else {
            const targets = [...bar.matchAll(/\]\((README[\w.-]*\.md)\)/g)].map((m) => m[1]);
            if (!sameSet(targets, expectedSwitcher)) {
                const missing = expectedSwitcher.filter((x) => !targets.includes(x));
                if (missing.length) fail(e.file, 'switcher is missing: ' + missing.join(', '));
            }
        }

        // ⑥ 禁写死分支的仓内链接
        const abs = links(cur.text).filter((u) => SELF_REPO_RE.test(u));
        for (const u of abs) fail(e.file, 'branch-pinned repo link (use a relative path): ' + u);
    }

    report(failures, started);
    return failures.length ? 1 : 0;
}

function report(failures, started) {
    const files = LANGS.length;
    console.log(`[readme-i18n] ${files} files checked, ${failures.length} failed, ${Date.now() - started}ms`);
    for (const f of failures) {
        console.error(`\nFAIL ${f.file}`);
        console.error('  ' + f.msg);
    }
    if (failures.length) {
        console.error(`\n[readme-i18n] FAILED — ${failures.length} problem(s) across 13 READMEs`);
    } else {
        console.log('[readme-i18n] OK');
    }
}

if (require.main === module) process.exit(main());
