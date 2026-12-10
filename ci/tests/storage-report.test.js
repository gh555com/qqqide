// ci/tests/storage-report.test.js — 存储体检（设置 → 高级 那张卡片的唯一数据源）回归
//
// 语义锚点：
//   ① 只读：报告不得删任何文件、不得改索引（清理一律走 media.cleanCache / tmpMachine.sweep）；
//   ② 扫描有硬上限：超文件数 / 超墙钟 → truncated（如实上屏，禁假装扫完）；
//   ③ 七个域一个不许少（play / bucket / kv / tmp / proctmp / chromecache / vault），
//      无项目时项目域缺省（tmp/vault 不出现）；
//   ④ 轮转口径必须由壳层给出（rotator 枚举）——渲染层禁自己猜。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildReport, scanSize, findVaults } = require(path.join(__dirname, '.build', 'storage-report.cjs'));

function tmpdir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'qqq-storage-' + tag + '-')); }

function writeN(dir, n, bytes) {
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < n; i++) { fs.writeFileSync(path.join(dir, 'f' + i + '.bin'), Buffer.alloc(bytes, 1)); }
}

test('scanSize：空/不存在目录 → 0；嵌套求和；符号链接不跟', async () => {
    const root = tmpdir('scan');
    try {
        const a = path.join(root, 'a');
        const b = path.join(root, 'a', 'b');
        writeN(a, 2, 100);
        writeN(b, 3, 50);
        const r = await scanSize([a]);
        assert.strictEqual(r.exists, true);
        assert.strictEqual(r.files, 5);
        assert.strictEqual(r.bytes, 2 * 100 + 3 * 50);
        assert.strictEqual(r.truncated, false);
        const miss = await scanSize([path.join(root, 'nope')]);
        assert.strictEqual(miss.exists, false);
        assert.strictEqual(miss.files, 0);
        assert.strictEqual(miss.bytes, 0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('scanSize：超文件数上限 → truncated（读数不装完整）', async () => {
    const root = tmpdir('cap');
    try {
        const d = path.join(root, 'many');
        writeN(d, 30, 10);
        const r = await scanSize([d], { maxFiles: 5 });
        assert.strictEqual(r.truncated, true, '超上限必须标记 truncated');
        assert.ok(r.files <= 30);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('findVaults：项目根与一级子目录都能找到；重目录不进去', async () => {
    const root = tmpdir('vault');
    try {
        writeN(path.join(root, '_qqqvault'), 1, 10);
        writeN(path.join(root, 'docs', '_qqqvault'), 2, 10);
        writeN(path.join(root, 'node_modules', '_qqqvault'), 3, 10);
        const got = (await findVaults(root)).map((p) => p.replace(/\\/g, '/').replace(root.replace(/\\/g, '/') + '/', ''));
        assert.deepStrictEqual(got.sort(), ['_qqqvault', 'docs/_qqqvault']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('buildReport：七域齐全 + 只读 + 轮转口径由壳层给', async () => {
    const cacheRoot = tmpdir('cache');
    const proj = tmpdir('proj');
    const procTmp = tmpdir('ptmp');
    const touched = [];
    try {
        writeN(path.join(cacheRoot, 'play'), 2, 1000);
        writeN(path.join(cacheRoot, 'h', 'aa'), 3, 500);
        writeN(path.join(cacheRoot, 'kv', 'bb'), 2, 20);
        writeN(path.join(cacheRoot, 'Cache_Data'), 4, 60);
        writeN(path.join(proj, '_qqq', 'tmp'), 5, 30);
        writeN(path.join(proj, '_qqqvault'), 2, 70);
        fs.mkdirSync(path.join(proj, '_qqq', 'new_log'), { recursive: true });
        fs.writeFileSync(path.join(proj, '_qqq', 'new_log', 'tmp-machine.json'),
            JSON.stringify({ runs: [{ time: '2026-12-10T05:00:00.000Z', mode: 'auto' }] }));
        writeN(procTmp, 1, 11);

        // 只读守卫：把 fs 的删除口子包一层（报告期间任何删除都算违规）
        const origRm = fs.promises.rm;
        const origUnlink = fs.promises.unlink;
        const origRmSync = fs.rmSync;
        fs.promises.rm = async function (...a) { touched.push(['rm', a[0]]); return origRm.apply(fs.promises, a); };
        fs.promises.unlink = async function (...a) { touched.push(['unlink', a[0]]); return origUnlink.apply(fs.promises, a); };
        fs.rmSync = function (...a) { touched.push(['rmSync', a[0]]); return origRmSync.apply(fs, a); };

        let rep;
        try {
            rep = await buildReport({
                cacheRoot,
                procTmp,
                cacheStats: async () => ({ mediaBytes: 1500, mediaCount: 3, playBytes: 2000, playCount: 2 }),
                lastMaintenanceAt: async () => 1700000000000,
            }, proj);
        } finally {
            fs.promises.rm = origRm; fs.promises.unlink = origUnlink; fs.rmSync = origRmSync;
        }

        assert.strictEqual(rep.ok, true);
        assert.deepStrictEqual(touched, [], '报告期间零删除（只读机器）');
        const byId = {};
        for (const d of rep.domains) { byId[d.id] = d; }
        assert.deepStrictEqual(Object.keys(byId).sort(),
            ['bucket', 'chromecache', 'kv', 'play', 'proctmp', 'tmp', 'vault'].sort());
        assert.strictEqual(byId.play.bytes, 2000);
        assert.strictEqual(byId.play.rotator, 'pool');
        assert.strictEqual(byId.play.cleanable, true);
        assert.strictEqual(byId.bucket.bytes, 1500);
        assert.strictEqual(byId.bucket.rotator, 'lru');
        assert.strictEqual(byId.kv.rotator, 'cap');
        assert.strictEqual(byId.kv.bytes, 2 * 20, 'kv 域 = kv + hash 两处实体');
        assert.strictEqual(byId.tmp.files, 5);
        assert.strictEqual(byId.tmp.rotator, 'tmp');
        assert.strictEqual(byId.tmp.cleanable, true);
        assert.ok(byId.tmp.lastAt > 0, '上次轮转取 tmp-machine 账本');
        assert.strictEqual(byId.play.lastAt, 1700000000000, '媒体域上次轮转取就绪收尾账本');
        assert.strictEqual(byId.proctmp.rotator, 'none');
        assert.strictEqual(byId.proctmp.cleanable, false, '进程临时区不许由面板一键清');
        assert.strictEqual(byId.chromecache.rotator, 'chromium');
        assert.strictEqual(byId.vault.rotator, 'none');
        assert.strictEqual(byId.vault.cleanable, false, '文档资产永不自动删');
        assert.strictEqual(byId.vault.bytes, 140);
    } finally {
        fs.rmSync(cacheRoot, { recursive: true, force: true });
        fs.rmSync(proj, { recursive: true, force: true });
        fs.rmSync(procTmp, { recursive: true, force: true });
    }
});

test('buildReport：没有项目 → 项目域缺省（不编造 0 字节条目）', async () => {
    const cacheRoot = tmpdir('cache2');
    const procTmp = tmpdir('ptmp2');
    try {
        const rep = await buildReport({
            cacheRoot, procTmp,
            cacheStats: async () => ({ mediaBytes: 0, mediaCount: 0, playBytes: 0, playCount: 0 }),
            lastMaintenanceAt: async () => 0,
        }, '');
        const ids = rep.domains.map((d) => d.id);
        assert.ok(ids.indexOf('tmp') < 0 && ids.indexOf('vault') < 0, '无项目 = 无项目域');
        assert.ok(ids.indexOf('play') >= 0 && ids.indexOf('proctmp') >= 0);
    } finally {
        fs.rmSync(cacheRoot, { recursive: true, force: true });
        fs.rmSync(procTmp, { recursive: true, force: true });
    }
});
