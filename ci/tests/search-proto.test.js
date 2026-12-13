// ci/tests/search-proto.test.js — 搜索协议纯函数机回归（合成字节流 + 实机 rg 加固）
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const P = require(path.join(__dirname, '.build', 'search-proto.cjs'));

const ROOT = path.resolve(__dirname, '..', '..');
const SP = 'E:\\proj';

// ── 合成流：三条命中 + CRLF + 多字节 + stats 尾（\0 分帧） ──
function synth() {
    const parts = [];
    parts.push(Buffer.from('E:\\proj\\a.txt\u00001:1:needle first\n'));
    parts.push(Buffer.from('E:\\proj\\b.txt\u00002:8:sec needle line\n', 'utf8'));
    parts.push(Buffer.from('E:\\proj\\cn.txt\u00001:14:中文内容 needle 尾巴\n', 'utf8'));
    parts.push(Buffer.from('E:\\proj\\c_crlf.txt\u00001:7:hello needle\r\n'));
    parts.push(Buffer.from('\n4 matches\n4 matched lines\n4 files contained matches\n9 files searched\n500 bytes printed\n123456 bytes searched\n0.002 seconds spent searching\n0.09 seconds\n'));
    return Buffer.concat(parts);
}

function parseInChunks(buf, cs) {
    const p = new P.NullParser(SP);
    let rows = [];
    for (let i = 0; i < buf.length; i += cs) rows = rows.concat(p.push(buf.subarray(i, i + cs)));
    const fin = p.finish();
    return { rows: rows.concat(fin.rows), stats: fin.stats };
}

test('NullParser: 单块与任意切块位置（含多字节跨块）结果恒等', () => {
    const buf = synth();
    const ref = parseInChunks(buf, buf.length);
    assert.strictEqual(ref.rows.length, 4);
    assert.strictEqual(ref.rows[2].t, '中文内容 needle 尾巴');
    assert.strictEqual(ref.rows[2].c, 6);                    // 字节列 14 → 字符列 6
    assert.strictEqual(ref.rows[3].t, 'hello needle');       // CRLF 尾 \r 剥除
    assert.deepStrictEqual(ref.stats, {
        matches: 4, matchedLines: 4, filesMatched: 4, filesSearched: 9,
        bytesPrinted: 500, bytesSearched: 123456,
        secondsSpentSearching: 0.002, secondsWall: 0.09,
    });
    for (let cs = 1; cs <= 17; cs++) {
        assert.deepStrictEqual(parseInChunks(buf, cs).rows, ref.rows, 'chunk size ' + cs);
    }
});

test('NullParser: 半截流（被杀）保留完整记录、不崩、stats 缺失可判', () => {
    const buf = synth();
    for (const frac of [0.2, 0.45, 0.7, 0.95]) {
        const cut = buf.subarray(0, Math.floor(buf.length * frac));
        const r = parseInChunks(cut, 7);
        assert.ok(r.rows.length >= 0 && r.rows.length <= 4);
        for (const row of r.rows) assert.ok(row.f && typeof row.l === 'number');
    }
});

test('NullParser: 空流 → 零行零统计', () => {
    const r = parseInChunks(Buffer.alloc(0), 5);
    assert.strictEqual(r.rows.length, 0);
    assert.strictEqual(r.stats, null);
});

test('CountsParser: <path>\\0<count>\\n 且任意切块恒等', () => {
    const buf = Buffer.from('E:\\proj\\a.txt\u00002\nE:\\proj\\sub\\b.txt\u00001\nE:\\proj\\cn.txt\u00007\n');
    for (const cs of [1, 3, 5, buf.length]) {
        const p = new P.CountsParser(SP);
        let rows = [];
        for (let i = 0; i < buf.length; i += cs) rows = rows.concat(p.push(buf.subarray(i, i + cs)));
        rows = rows.concat(p.finish());
        assert.deepStrictEqual(rows.map((r) => [r.f, r.n]), [['a.txt', 2], ['sub/b.txt', 1], ['cn.txt', 7]], 'cs=' + cs);
    }
});

test('parseNullList: 尾 NUL 完整判定（残段丢弃）', () => {
    assert.deepStrictEqual(P.parseNullList('a\u0000b\u0000'), ['a', 'b']);
    assert.deepStrictEqual(P.parseNullList('a\u0000b'), ['a']);       // 残段丢
    assert.deepStrictEqual(P.parseNullList(''), []);
});

test('buildReplaceRegex: 转义/通配/整词/多行 CRLF/$ 字面', () => {
    const hit = (re, s) => { re.lastIndex = 0; return re.test(s); };
    const g1 = P.buildReplaceRegex('a.b', false, true, false);
    assert.ok(!hit(g1.re, 'axb') && hit(g1.re, 'a.b'));               // 固定串转义
    const g2 = P.buildReplaceRegex('f.o', true, true, false);
    assert.ok(hit(g2.re, 'fxo'));                                     // 正则通配
    const g3 = P.buildReplaceRegex('foo', false, true, true);
    assert.ok(!hit(g3.re, 'foobar') && hit(g3.re, 'a foo b'));        // 整词
    const g4 = P.buildReplaceRegex('a\\nb', false, true, false);
    assert.ok(hit(g4.re, 'a\nb') && hit(g4.re, 'a\r\nb'));            // \n 字面 + CRLF 容忍
    const g5 = P.buildReplaceRegex('(', true, true, false);
    assert.strictEqual(g5.re, null);                                  // 无效正则 → error
    let cnt = 0;
    const out = 'needle'.replace(P.buildReplaceRegex('needle', false, true, false).re, () => { cnt++; return '$&ok'; });
    assert.strictEqual(cnt, 1);
    assert.strictEqual(out, '$&ok');                                  // 函数替换器：$ 字面
});

test('makeNameMatcher: 大小写/整词/正则/换行拒绝', () => {
    assert.ok(P.makeNameMatcher('ALL', false, false, false)('all.json'));
    assert.ok(!P.makeNameMatcher('ALL', false, true, false)('all.json'));
    assert.ok(P.makeNameMatcher('all', false, false, true)('all.json'));
    assert.ok(!P.makeNameMatcher('all', false, false, true)('allx.json'));
    assert.ok(P.makeNameMatcher('^all\\.json$', true, false, false)('all.json'));
    assert.strictEqual(P.makeNameMatcher('a\\nb', false, false, false), null);
    assert.strictEqual(P.makeNameMatcher('(', true, false, false), null);
});

test('byteColToChar: ASCII 快路径 / 多字节换算 / 越界保留原值', () => {
    assert.strictEqual(P.byteColToChar('hello needle', 7), 7);
    assert.strictEqual(P.byteColToChar('中文内容 needle 尾巴', 14), 6);
    assert.strictEqual(P.byteColToChar('needle', 1), 1);
    assert.strictEqual(P.byteColToChar('ab', 99), 99);
});

test('normalizeQuery: \\n 转义 → 实际换行 + 固定串强制转义', () => {
    const a = P.normalizeQuery('x\\ny', false, false);
    assert.ok(a.hasNewline && a.forceRegex && a.actual.indexOf('\n') !== -1);
    const b = P.normalizeQuery('plain', false, false);
    assert.ok(!b.hasNewline && !b.forceRegex && b.actual === 'plain');
});

test('isRegexParseError: 仅真正则错误命中', () => {
    assert.ok(P.isRegexParseError('regex parse error:\n...'));
    assert.ok(!P.isRegexParseError('No such file or directory'));
});

test('humanBytes 基本映射', () => {
    assert.strictEqual(P.humanBytes(512), '512 B');
    assert.strictEqual(P.humanBytes(2048), '2.0 KB');
    assert.strictEqual(P.humanBytes(5 * 1024 * 1024), '5.0 MB');
});

// ── search-ui 静态卫生：查询记录变量防回归（曾出现「声明+只读、从未赋值」的 _lastQ 幽灵 → 点击结果丢关键词） ──
test('search-ui.html: 查询记录变量卫生（_lastQ 幽灵防回归）', () => {
    const html = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'search', 'search-ui.html'), 'utf8');
    assert.ok(!/_lastQ(?!uery)/.test(html), '发现幽灵变量 _lastQ（应为 _lastQuery）');
    assert.ok(html.indexOf('search:_lastQuery') !== -1, 'opn 必须以 _lastQuery 传关键词');
    assert.ok(/_lastQuery\s*=\s*q\s*;/.test(html), 'dos() 必须写 _lastQuery=q（执行口径唯一真理源）');
});

// ── search 投递/恢复语义静态卫生（2026-10-12 定案：启动即搜索根治——恢复只回填不搜 / 投递定向禁广播） ──
test('search.js: 恢复 ≠ 搜索（run 唯一开关 + 定向投递单点）', () => {
    const js = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'search', 'search.js'), 'utf8');
    assert.ok(js.indexOf('function _setSearchScope') === -1, '旧全量广播 _setSearchScope 必须删除');
    assert.ok(js.indexOf('function _postToTab') !== -1, '定向投递机 _postToTab 缺失');
    assert.ok(/_searchPending = msg;/.test(js), '单一待发槽写入缺失');
    assert.ok(!/postMessage\(\{\s*type:\s*'qqqide-search-set-scope'/.test(js), '禁令：直投 set-scope 绕过待发槽（重复/跨卡投递根因）');
    assert.ok(/postMessage\(msg, '\*'\)/.test(js), '待发槽补发出口缺失（就绪补发主路）');
    const restore = js.slice(js.indexOf('function _restoreSearchTabs'));
    assert.ok(restore.indexOf('run: true') === -1, '恢复路径不得携带 run:true（启动即搜索回潮红线）');
    assert.ok(/lazy: true/.test(restore) && /activate: false/.test(restore), '恢复卡必须懒建 + 不抢活跃标签');
});
test('search-ui.html: run/focus 仅显式消息触发（恢复只回填）', () => {
    const html = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'search', 'search-ui.html'), 'utf8');
    assert.ok(/if\(typeof d\.query==='string'\)Q\.value=d\.query/.test(html), '回填不搜语义缺失');
    assert.ok(/if\(d\.run===true&&Q\.value\)\{_add\(0,Q\.value\);trg\(\)\}/.test(html), 'run 唯一自动搜索开关缺失');
    assert.ok(!/if\(Q\.value\)trg\(\);Q\.focus\(\)/.test(html), '旧无条件重搜行必须不存在（跨卡重搜根因）');
});

// ── search-ui 结果区滚动语义静态卫生（2026-12-09 定案：滚动位置归用户——结果展示恒回顶，流式追加禁自动跟随） ──
test('search-ui.html: 结果区滚动位置归用户（禁底部跟随 + 终态/排序恒回顶）', () => {
    const html = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'search', 'search-ui.html'), 'utf8');
    assert.ok(html.indexOf('overflow-anchor:none') !== -1, '.rs 必须关闭滚动锚定（分组重排时浏览器不得自行挪视口）');
    assert.ok(!/RC\.scrollTop\s*=\s*RC\.scrollHeight/.test(html), '禁令：底部跟随（流式追加不得移动视口）');
    assert.ok(html.indexOf('var stick=') === -1, '底部跟随变量必须彻底删除');
    const sort = html.slice(html.indexOf('function _applySort'), html.indexOf('function hlm'));
    assert.ok(sort.length > 0 && /RC\.scrollTop\s*=\s*0/.test(sort), '_applySort 收尾必须回顶（done / meta 补排 / 切换排序 三处同源）');
    const done = html.slice(html.indexOf('function _finishDone'), html.indexOf('function _cancelLocal'));
    assert.ok(done.length > 0 && /RC\.scrollTop\s*=\s*0/.test(done), '_finishDone 必须回顶（排序延后至 meta 的窗口期也守）');
});

// ── search-ui 记忆下拉静态卫生（2026-12-10 定案：下拉滚动条回 qd 无轨 + 行首 × 删单条） ──
test('search-ui.html: 记忆下拉 = qd 无轨滚动条 + 行首 × 删单条', () => {
    const html = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'search', 'search-ui.html'), 'utf8');
    assert.ok(html.indexOf('.hdd::-webkit-scrollbar{width:5px') !== -1, '记忆下拉必须挂 qd 无轨滚动条（5px 块；裸滚动区 = 原生开放式轨道，与 qd 风格割裂）');
    assert.ok(html.indexOf('.hdd::-webkit-scrollbar-thumb{background:rgba(128,128,128,.35);border-radius:0}') !== -1, '滚动块必须 = qd 无轨半透明灰 + 直角（本卡禁圆角）');
    assert.ok(html.indexOf('.rs::-webkit-scrollbar-thumb{background:var(--tx3);border-radius:0}') !== -1, '结果区滚动块同样恒直角（同卡两种块风格不得分裂）');
    assert.ok(!/\.(?:hdd|rs)::-webkit-scrollbar-thumb\{[^}]*border-radius:\s*(?!0[;}])\d/.test(html), '禁滚动块圆角回潮');
    assert.ok(html.indexOf('::-webkit-scrollbar-button') === -1, '禁滚动条两端按钮（qd 无轨只有块）');
    assert.ok(html.indexOf("qqqIcons.el('close')") !== -1, '删除钮必须用手绘 close 图标（禁 emoji / 禁文本 ×）');
    const show = html.slice(html.indexOf('var _DEFVAL='), html.indexOf('function _close()'));
    assert.ok(show.length > 0, '_show 主体缺失');
    assert.ok(/var _DEFVAL=\{3:'search_quest\.txt',4:'\.git\/, \*\.log, \*\.json'\}/.test(show),
        '工厂默认值必须单一真源（_DEFVAL）——默认行不画 ×，也不许散落字面量');
    assert.ok(/_hist\[fid\]=_hist\[fid\]\.filter/.test(show), '× 必须真删该条记忆（_hist 过滤）');
    assert.ok(/_svHist\(fid\)/.test(show), '× 删除必须落盘（_svHist；否则重启后幽灵回来）');
    assert.ok(/e\.preventDefault\(\);e\.stopPropagation\(\)/.test(show), '× 的 mousedown 必须断流（否则变成「选中该条 + 开搜」并抢走焦点）');
    assert.ok(/if\(v!==defv\)/.test(show), '工厂默认行必须不挂 ×（默认值删了也会回来 = 假成功）');
    assert.ok(html.indexOf('.hdd .hx{align-self:stretch') !== -1 || /\.hdd \.hx\{[^}]*align-self:stretch/.test(html), '× 的命中矩形必须撑满行高（光标进矩形即红，不必精确点在 12px 图标上）');
    assert.ok(html.indexOf('.hdd>div:hover .hx:hover{color:var(--red)}') !== -1, '× 变红必须压过行 hover 提亮（后者特异性更高则红色恒不生效）');
    assert.ok(html.indexOf('.hdd .hx:hover{color:var(--red)}') === -1, '旧低特异性红色规则必须删除（被行 hover 压制 = 恒不生效）');
});

// ── 结果行高亮静态/行为卫生（2026-12-11 实锤：pq 内部补 eh() 后 hlm 输出被二次转义 → 命中不再高亮、标签变可见字面量） ──
test('search-ui.html: 命中高亮不得被二次转义（pq 只吃原始文本 / hlm 输出走 pqSe）', () => {
    const html = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'search', 'search-ui.html'), 'utf8');
    assert.ok(/ct\.innerHTML=pqSe\(hlm\(row\.t\|\|''\)\)/.test(html), '结果行必须 pqSe(hlm(...))（hlm 已转义，再转义一次 = 高亮丢失）');
    assert.ok(!/innerHTML=pq\(hlm\(/.test(html), '禁令：pq(hlm(...)) 回潮（双重转义）');

    const grab = (re) => { const m = html.match(re); assert.ok(m, '函数缺失: ' + re); return m[0]; };
    const code = [
        grab(/function hlm\(t\)\{[^\n]*\n/),
        grab(/function eh\(s\)\{[^\n]*\n/),
        grab(/function pq\(s\)\{[^\n]*\n/),
        grab(/function pqSe\(s\)\{[^\n]*\n/),
    ].join('');
    const S = { _hl: /做活/gi };
    new Function('S', 'with(S){' + code + 'S.hlm=hlm;S.pq=pq;S.pqSe=pqSe;}')(S);

    const out = S.pqSe(S.hlm('q497.search_quest 做活 <img src=x onerror=1> & f12.'));
    assert.ok(out.indexOf('<span class="hl">做活</span>') !== -1, '命中必须渲染成真 <span class="hl">（黄底高亮）');
    assert.ok(out.indexOf('&lt;span') === -1, 'hlm 输出禁被再次转义（标签变可见字面量 = 命中不高亮的根因）');
    assert.ok(out.indexOf('<span class="pq">q497.</span>') !== -1, 'q 编号着色必须仍在');
    assert.ok(out.indexOf('&lt;img') !== -1 && out.indexOf('<img') === -1, '恶意标签仍须转义（注入加固不得回退）');
    assert.strictEqual(S.pq('<b>q1.</b>'), '&lt;b&gt;<span class="pq">q1.</span>&lt;/b&gt;', 'pq 仍须对原始文本转义（分组标题的路径/文件名入口）');
});

// ── 实机 rg 加固（有二进制才跑；公开 CI 无 rg 自动跳过）──
const RG = path.join(ROOT, 'engines', 'ripgrep', process.platform === 'win32' ? 'rg.exe' : 'rg');
test('live ripgrep: --null --column --stats 帧解析（实机）', { skip: !fs.existsSync(RG) }, () => {
    const D = path.join(__dirname, '.build', 'rgproto');
    fs.rmSync(D, { recursive: true, force: true });
    fs.mkdirSync(D, { recursive: true });
    fs.writeFileSync(path.join(D, 'a.txt'), 'needle first\nsecond needle line\n');
    fs.writeFileSync(path.join(D, 'cn.txt'), '中文内容 needle 尾巴\n');
    const r = spawnSync(RG, ['--null', '--column', '--no-heading', '--with-filename', '--line-number',
        '--color', 'never', '--max-columns=800', '--stats', '--fixed-strings', '--regexp', 'needle', D],
        { encoding: 'buffer', windowsHide: true });
    assert.strictEqual(r.status, 0);
    const p = new P.NullParser(D);
    const rows = p.push(r.stdout).concat(p.finish().rows);
    assert.strictEqual(rows.length, 3);
    const cn = rows.find((x) => x.f === 'cn.txt');
    assert.ok(cn && cn.c === 6 && cn.t === '中文内容 needle 尾巴');
    fs.rmSync(D, { recursive: true, force: true });
});
