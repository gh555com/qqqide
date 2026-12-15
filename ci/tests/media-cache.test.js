// ci/tests/media-cache.test.js — 媒体缓存桶（h/）容量机器回归
//
// 语义锚点（老 q3 CACHE_MAX_SIZE 40MB / TARGET 28MB 的继承）：
//   ① 桶里**任何**产物都必须进 40MB 预算——包括不主动登记的两类：
//      media.thumb（thumb*.jpg）与 fs:fileIcon（icon*.png，每「路径+mtime」一个，长期无界）；
//      ★ 未登记者走「汇总数 + ≤12MB 子额度」，**不写索引**（否则 index.json 随浏览次数膨胀）；
//   ② 对账幂等：再扫一次不得新建重复条目（且不得每次重写索引）；
//   ③ 清理（cleanCache）真删文件 + 清空索引 entries（命中率 stats 保留）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { MediaService } = require(path.join(__dirname, '.build', 'media-service.cjs'));
const { CacheStore } = require(path.join(__dirname, '.build', 'cache-store.cjs'));

function mkSvc() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qqq-mediacache-'));
    const cache = new CacheStore(root);
    const qz = { spawn: async () => ({ exitCode: 1, stdout: '', stderr: 'stub' }), which: () => null };
    const hash = { file: async () => ({ fast: '', strong: '' }) };
    const svc = new MediaService(root, qz, cache, hash);
    return { root, cache, svc };
}

function drop(cache, name, bytes) {
    const p = cache.bucketPath(name, '.webp');
    fs.writeFileSync(p, Buffer.alloc(bytes, 1));
    return p;
}

test('cacheStats：未登记产物（thumb/icon）计入 40MB 预算', async () => {
    const { root, cache, svc } = mkSvc();
    try {
        const a = drop(cache, 'aabbcc01', 1000);
        const b = drop(cache, 'ccddee02', 2000);
        const icon = cache.bucketPath('iconff00', '.png');
        fs.writeFileSync(icon, Buffer.alloc(500, 7));
        const st = await svc.cacheStats();
        assert.strictEqual(st.ok, true);
        assert.strictEqual(st.mediaBytes, 3500, '桶内实体字节必须全进读数');
        assert.strictEqual(st.mediaCount, 3);
        // 对账幂等：再读一次不得新建重复条目
        const st2 = await svc.cacheStats();
        assert.strictEqual(st2.mediaCount, 3);
        assert.strictEqual(st2.mediaBytes, 3500);
        assert.ok(fs.existsSync(a) && fs.existsSync(b) && fs.existsSync(icon));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('对账：未登记产物不写索引（图标不得撑大 index.json）', async () => {
    const { root, cache, svc } = mkSvc();
    try {
        for (let i = 0; i < 50; i++) {
            const p = cache.bucketPath('icon' + String(i).padStart(4, '0'), '.png');
            fs.writeFileSync(p, Buffer.alloc(100, 1));
        }
        const st = await svc.cacheStats();
        assert.strictEqual(st.ok, true);
        assert.strictEqual(st.mediaCount, 50, '50 枚图标必须全进读数');
        const idx = await cache.get('media:index');
        assert.deepStrictEqual(Object.keys((idx && idx.entries) || {}), [], '未登记产物一律不进索引（只留汇总数）');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('对账：未登记产物超子额度 → 按 LRU 收敛到额度内', async () => {
    const { root, cache, svc } = mkSvc();
    const bak = MediaService.BUCKET_UNREG_MAX;
    try {
        MediaService.BUCKET_UNREG_MAX = 1000;
        const paths = [];
        for (let i = 0; i < 6; i++) {
            const p = cache.bucketPath('iconx' + i, '.png');
            fs.writeFileSync(p, Buffer.alloc(300, 2));
            const t = Date.now() / 1000 - (600 - i * 100);   // i 越大越新
            fs.utimesSync(p, t, t);
            paths.push(p);
        }
        const st = await svc.cacheStats();
        assert.ok(st.mediaBytes <= 1000, '收敛后必须落在子额度内（实测 ' + st.mediaBytes + '）');
        assert.ok(!fs.existsSync(paths[0]), '最老先删');
        assert.ok(fs.existsSync(paths[5]), '最新必留');
    } finally {
        MediaService.BUCKET_UNREG_MAX = bak;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('idleMaintenance：单飞（并发调用共享同一轮，不重复删/不重复计数）', async () => {
    const { root, svc } = mkSvc();
    try {
        const a1 = mkPlayFile(root, 'aaaa0001_p2.m4a', 400, 300);
        const a2 = mkPlayFile(root, 'bbbb0002_p2.m4a', 400, 200);
        const [x, y] = await Promise.all([svc.idleMaintenance({ force: true }), svc.idleMaintenance({ force: true })]);
        assert.ok(x.play && y.play);
        assert.strictEqual(x.play, y.play, '两路必须拿到同一轮结果（单飞）');
        assert.strictEqual(x.play.files, 2, '计数只能算一次');
        assert.ok(fs.existsSync(a1) && fs.existsSync(a2), '水位内一个都不许动');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanCache：真删桶内文件 + 清空索引（转码区按需保留）', async () => {
    const { root, cache, svc } = mkSvc();
    try {
        const files = [drop(cache, 'aa11001', 1234), drop(cache, 'bb22002', 2345)];
        const playDir = path.join(root, 'play');
        fs.mkdirSync(playDir, { recursive: true });
        const keep = path.join(playDir, 'deadbeef_p2.m4a');
        fs.writeFileSync(keep, Buffer.alloc(4096, 3));

        const r = await svc.cleanCache({ bucket: true, play: false });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.failed, 0);
        assert.strictEqual(r.freedFiles, 2);
        assert.strictEqual(r.freedBytes, 1234 + 2345);
        for (const f of files) { assert.ok(!fs.existsSync(f), '桶文件必须被删'); }
        assert.ok(fs.existsSync(keep), 'play 区不在本次范围 → 必须保留');
        const st = await svc.cacheStats();
        assert.strictEqual(st.mediaBytes, 0);

        const r2 = await svc.cleanCache({ bucket: false, play: true });
        assert.strictEqual(r2.ok, true);
        assert.strictEqual(r2.freedFiles, 1);
        assert.ok(!fs.existsSync(keep), 'play 区产物必须被删');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanCache：空桶不报错（0 释放是合法终态）', async () => {
    const { root, svc } = mkSvc();
    try {
        const r = await svc.cleanCache({ bucket: true, play: false });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.freedFiles, 0);
        assert.strictEqual(r.freedBytes, 0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── play 双池 / 启动收尾 / hash 库上限（2026-12-10）────────────────────────
// 语义锚点：
//   ④ 转码区不能再是单池——转一部电影把已转好的音频按 LRU 全挤掉 = 下次从头重渲染；
//   ⑤ 只播不转的机器也要能回收（旧触发点只在「有新产物落定」，静水期永不回收）；
//   ⑥ hash mtime 库每次文件改动新增一条，必须按类计数封顶（状态键一个不许动）。
const { HashService } = require(path.join(__dirname, '.build', 'hash-service.cjs'));

function mkPlayFile(root, name, bytes, ageSec) {
    const d = path.join(root, 'play');
    fs.mkdirSync(d, { recursive: true });
    const p = path.join(d, name);
    fs.writeFileSync(p, Buffer.alloc(bytes, 1));
    const t = Date.now() / 1000 - ageSec;
    try { fs.utimesSync(p, t, t); } catch { /* ignore */ }
    return p;
}

test('idleMaintenance：play 双池互不踩踏（视频超线不连坐音频）', async () => {
    const { root, svc } = mkSvc();
    const M = MediaService;
    const bak = [M.PLAY_POOL_VIDEO_MAX, M.PLAY_POOL_VIDEO_TARGET, M.PLAY_POOL_SIDE_MAX, M.PLAY_POOL_SIDE_TARGET];
    try {
        M.PLAY_POOL_VIDEO_MAX = 500; M.PLAY_POOL_VIDEO_TARGET = 400;
        M.PLAY_POOL_SIDE_MAX = 1000; M.PLAY_POOL_SIDE_TARGET = 500;
        const v1 = mkPlayFile(root, 'aaaa1111_p2.mp4', 400, 300);
        const v2 = mkPlayFile(root, 'bbbb2222_p2.mp4', 400, 60);
        const a1 = mkPlayFile(root, 'cccc3333_p2.m4a', 300, 200);
        const a2 = mkPlayFile(root, 'dddd4444_p2.m4a', 300, 30);
        const r = await svc.idleMaintenance({ force: true });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.play.files, 4);
        assert.strictEqual(r.play.bytes, 1400);
        assert.strictEqual(r.play.evicted, 1, '视频池 800>500 → 只淘汰最老一枚到 400');
        assert.ok(!fs.existsSync(v1), '视频池 LRU：删最老');
        assert.ok(fs.existsSync(v2), '视频池最新一枚必须留');
        assert.ok(fs.existsSync(a1) && fs.existsSync(a2), '音频池在自家水位内 → 一个都不许动（旧单池会连坐删光）');
    } finally {
        [M.PLAY_POOL_VIDEO_MAX, M.PLAY_POOL_VIDEO_TARGET, M.PLAY_POOL_SIDE_MAX, M.PLAY_POOL_SIDE_TARGET] = bak;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('idleMaintenance：总盘硬上限跨池兜底（分池不增一个字节）', async () => {
    const { root, svc } = mkSvc();
    const M = MediaService;
    const bak = [M.PLAY_CACHE_MAX, M.PLAY_HARD_TARGET, M.PLAY_POOL_VIDEO_MAX, M.PLAY_POOL_VIDEO_TARGET, M.PLAY_POOL_SIDE_MAX, M.PLAY_POOL_SIDE_TARGET];
    try {
        M.PLAY_CACHE_MAX = 1000; M.PLAY_HARD_TARGET = 800;
        M.PLAY_POOL_VIDEO_MAX = 100000; M.PLAY_POOL_VIDEO_TARGET = 100000;
        M.PLAY_POOL_SIDE_MAX = 100000; M.PLAY_POOL_SIDE_TARGET = 100000;
        const v1 = mkPlayFile(root, 'aaaa7777_p2.mp4', 500, 300);
        const a1 = mkPlayFile(root, 'bbbb8888_p2.m4a', 300, 200);
        const a2 = mkPlayFile(root, 'cccc9999_p2.m4a', 300, 100);
        const r = await svc.idleMaintenance({ force: true });
        assert.strictEqual(r.play.bytes, 1100);
        assert.strictEqual(r.play.evicted, 0, '两池都没超自家水位');
        assert.strictEqual(r.play.cross, 1, '但合计 1100>1000 → 跨池删到 800');
        assert.ok(!fs.existsSync(v1), '跨池 = 全局最老先走');
        assert.ok(fs.existsSync(a1) && fs.existsSync(a2), '删到 800 就停，不会连坐清空');
    } finally {
        M.PLAY_CACHE_MAX = bak[0]; M.PLAY_HARD_TARGET = bak[1];
        M.PLAY_POOL_VIDEO_MAX = bak[2]; M.PLAY_POOL_VIDEO_TARGET = bak[3];
        M.PLAY_POOL_SIDE_MAX = bak[4]; M.PLAY_POOL_SIDE_TARGET = bak[5];
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('idleMaintenance：陈旧 .part/.prog 清、新残骸保留（可能还在编码）', async () => {
    const { root, svc } = mkSvc();
    try {
        const old = mkPlayFile(root, 'eeee5555_p2.part.mp4', 100, 3600);
        const prog = mkPlayFile(root, 'ffff6666_p2.mp4.prog', 100, 0);
        const r = await svc.idleMaintenance({ force: true });
        assert.strictEqual(r.play.stale, 1);
        assert.ok(!fs.existsSync(old), '>10min 的中间物必须清');
        assert.ok(fs.existsSync(prog), '刚写的进度文件必须留（正在跑的作业）');
        assert.strictEqual(r.play.files, 0, '中间物不计入池水位');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('idleMaintenance：6h 节流（第二次直接跳过）+ force 穿透', async () => {
    const { root, svc } = mkSvc();
    try {
        const a = await svc.idleMaintenance();
        assert.strictEqual(a.ok, true);
        assert.ok(!a.skipped && a.play, '首次（无记录）必须真跑');
        const b = await svc.idleMaintenance();
        assert.strictEqual(b.skipped, 'recent');
        assert.strictEqual(b.play, null, '跳过时零 IO、零删除');
        const c = await svc.idleMaintenance({ force: true });
        assert.ok(!c.skipped && c.play, 'force 必须真跑');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('HashService.sweepCache：超线按 mtime LRU 收到目标；状态键一个不动', async () => {
    const { root, cache } = mkSvc();
    try {
        const h = new HashService(cache);
        const paths = [];
        for (let i = 0; i < 5; i++) {
            const k = 'hash:C:\\f' + i + '.txt|10|' + (1000 + i);
            await cache.put(k, { xxh64: '0123456789abcdef', sha256: 'a'.repeat(64), size: 10, mtimeMs: 1000 + i });
            const p = await cache.path(k);
            const t = Date.now() / 1000 - (100 - i * 10);
            try { fs.utimesSync(p, t, t); } catch { /* ignore */ }
            paths.push(p);
        }
        await cache.put('media:index', { v: 1, entries: {}, stats: { hit: 0, miss: 0 } });
        await cache.put('media:maint', { v: 1, at: 1 });
        const r = await h.sweepCache(3, 2);
        assert.strictEqual(r.total, 7, '记录级文件：5 条 hash + 2 个状态键');
        assert.strictEqual(r.matched, 5, '只认 hash 值形状（media:index / media:maint 不得误认）');
        assert.strictEqual(r.deleted, 3, '5 条收到 2 条');
        assert.ok(!fs.existsSync(paths[0]) && !fs.existsSync(paths[1]) && !fs.existsSync(paths[2]), '最老三条删');
        assert.ok(fs.existsSync(paths[3]) && fs.existsSync(paths[4]), '最新两条留');
        assert.ok(await cache.get('media:index'), '状态键必须岿然不动');
        assert.ok(await cache.get('media:maint'), '状态键必须岿然不动');
        const r2 = await h.sweepCache(100, 50);
        assert.strictEqual(r2.deleted, 0, '未超线 → 一次 readdir 就返回，零删除');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
