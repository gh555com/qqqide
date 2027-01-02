// ci/tests/tts-download.test.js — 朗读下载器（shell/tts.ts _fetch）：并行分片 / 断点续传 / Range 不支持回落 / size 校验
// 语义锚：
//   ① 大文件（≥4MB）走 4 条并行 Range（单连接被限速时能叠加），拼出的字节必须一致
//   ② .part 已有半截 → 发 Range 从已有字节续传
//   ③ 服务器无视 Range（回 200 全量）→ 自动回落单流，仍成功
//   ④ 下载完字节数 ≠ 预期 → 报 size_mismatch（不许把错文件当成功）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const tts = require(path.join(__dirname, '.build', 'tts.cjs'));

function mkPayload(n) {
    const b = Buffer.alloc(n);
    let x = 123456789;
    for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = (x >> 16) & 0xff; }
    return b;
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('下载器：并行分片 / 续传 / Range 不支持回落 / size 校验', async (t) => {
    const BIG = mkPayload(9 * 1024 * 1024 + 12345);
    const SMALL = mkPayload(1024 * 1024);
    const seen = [];
    let ignoreRange = false;

    const srv = http.createServer((req, res) => {
        const payload = req.url === '/big' ? BIG : SMALL;
        const rng = req.headers['range'];
        seen.push(rng || '');
        if (rng && !ignoreRange) {
            const m = /bytes=(\d+)-(\d*)/.exec(rng) || [];
            const start = Number(m[1] || 0);
            const end = m[2] ? Math.min(Number(m[2]), payload.length - 1) : payload.length - 1;
            if (start > payload.length - 1) { res.writeHead(416); res.end(); return; }
            const chunk = payload.slice(start, end + 1);
            res.writeHead(206, { 'content-length': chunk.length, 'accept-ranges': 'bytes' });
            res.end(chunk);
        } else {
            res.writeHead(200, { 'content-length': payload.length });
            res.end(payload);
        }
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const base = 'http://127.0.0.1:' + srv.address().port;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqq-tts-dl-'));
    t.after(() => { for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch (_) { } } try { fs.rmdirSync(dir); } catch (_) { } });

    const svc = new tts.TtsService(process.cwd(), dir, { spawn: async () => ({ exitCode: 1, stdout: '', stderr: '' }) });
    const fetchF = svc._fetch.bind(svc);

    // ① 大文件 → 4 条并行 Range，字节一致
    {
        const dest = path.join(dir, 'a.bin');
        seen.length = 0;
        await fetchF([base + '/big'], dest, undefined, BIG.length);
        assert.strictEqual(sha(fs.readFileSync(dest)), sha(BIG), '并行分片拼出的字节必须一致');
        assert.strictEqual(seen.filter((s) => /^bytes=\d+-\d+$/.test(s)).length, 4, '应发出 4 条 Range 请求');
    }

    // ② 单流 + 断点续传（已有半截 .part）
    {
        const dest = path.join(dir, 'b.bin');
        fs.writeFileSync(dest + '.part', SMALL.slice(0, 300000));
        seen.length = 0;
        await fetchF([base + '/small'], dest, undefined, SMALL.length);
        assert.strictEqual(sha(fs.readFileSync(dest)), sha(SMALL), '续传后字节必须一致');
        assert.ok(seen.some((s) => /^bytes=300000-$/.test(s)), '必须从已有字节续传：' + JSON.stringify(seen));
    }

    // ③ 服务器不支持 Range → 回落单流
    {
        ignoreRange = true;
        const dest = path.join(dir, 'c.bin');
        await fetchF([base + '/big'], dest, undefined, BIG.length);
        assert.strictEqual(sha(fs.readFileSync(dest)), sha(BIG), 'Range 不支持时应回落单流并成功');
        ignoreRange = false;
    }

    // ④ 并行分片内续传（第二个分片已有部分字节）
    {
        const dest = path.join(dir, 'd.bin');
        const per = Math.ceil(BIG.length / 4);
        fs.writeFileSync(dest + '.L1', BIG.slice(per, per + 500000));
        seen.length = 0;
        await fetchF([base + '/big'], dest, undefined, BIG.length);
        assert.strictEqual(sha(fs.readFileSync(dest)), sha(BIG), '分片续传字节必须一致');
        assert.ok(seen.some((s) => s.indexOf('bytes=' + (per + 500000) + '-') === 0), '分片应从已有字节继续：' + JSON.stringify(seen));
    }

    // ⑤ 大小不符 → 如实报错
    {
        const dest = path.join(dir, 'e.bin');
        let msg = '';
        try { await fetchF([base + '/small'], dest, undefined, 777); } catch (e) { msg = String((e && e.message) || e); }
        assert.match(msg, /size_mismatch/);
    }
});
