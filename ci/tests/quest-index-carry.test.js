// ci/tests/quest-index-carry.test.js — 新建任务被「旧副本回写」冲掉索引的回归守卫（q519 实锤，2026-12-09）
// 事故链（真机）：q519 建楼三层全在、磁盘目录也在，只有任务列表与 q2 豆腐块当它不存在：
//   create() 把新条目推进共享索引 parent.__qqq_questIndex → 落盘若被瞬时锁挡下（EPERM），
//   任何一次兄弟面板触发的 invalidateIndex（quest-created / quest-renamed 广播）都会用 sq3
//   旧副本**整份覆盖**共享数组 → 新 quest 当场消失；此后每次 _saveIndex 都把这 514 条（缺 q519）
//   写回磁盘，内存与磁盘同时没有它（_ensureIndex 只在共享索引为空时跑，扫盘对账再也不会重来）。
// 本测试守两条不变量：
//   ① 刚建出来（10 分钟内）的条目：旧副本重载后必须并回，且当场落盘（否则下一次回写又冲掉）
//   ② 窗口外的条目一律不并（宁可缺也不造幽灵条目——幽灵交给扫盘对账）
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'server-app', 'ai-panel', 'quest-store.js'), 'utf8');

function makeBridge() {
    const kv = new Map();
    return {
        kv,
        async get(k) { return kv.has(k) ? JSON.parse(kv.get(k)) : null; },
        async setNow(k, v) { kv.set(k, JSON.stringify(v)); },
        async del(k) { kv.delete(k); },
        async atomicIncr(k) { const cur = kv.has(k) ? JSON.parse(kv.get(k)) : 0; const n = (cur || 0) + 1; kv.set(k, JSON.stringify(n)); return n; }
    };
}
function makeFsApi() {
    return {
        async list(p) {
            try {
                const names = await fs.promises.readdir(p, { withFileTypes: true });
                const out = [];
                for (const d of names) {
                    const st = await fs.promises.stat(path.join(p, d.name)).catch(() => null);
                    out.push({ name: d.name, isDir: d.isDirectory(), mtimeMs: st ? st.mtimeMs : 0, size: st ? st.size : 0 });
                }
                return out;
            } catch (_) { return []; }
        },
        async stat(p) { try { const st = await fs.promises.stat(p); return { size: st.size, mtimeMs: st.mtimeMs, isDir: st.isDirectory(), isFile: st.isFile() }; } catch (_) { return null; } },
        async read(p) { try { return await fs.promises.readFile(p, 'utf8'); } catch (_) { return null; } },
        async write(p, c) { await fs.promises.mkdir(path.dirname(p), { recursive: true }); await fs.promises.writeFile(p, c, 'utf8'); return true; },
        async mkdir(p) { await fs.promises.mkdir(p, { recursive: true }); return true; },
        async mkdirExclusive(p) { try { await fs.promises.mkdir(p); return { ok: true }; } catch (e) { return { ok: false, code: (e && e.code) || 'EFAIL' }; } },
        async rename(a, b) { await fs.promises.rename(a, b); return true; },
        async remove(p) { await fs.promises.rm(p, { recursive: true, force: true }); return true; }
    };
}
function loadStore(root) {
    const bridge = makeBridge();
    const fsApi = makeFsApi();
    const parentObj = { qqqideBridge: { fs: fsApi }, qgs: { project: () => bridge } };
    const sandbox = {
        window: { parent: parentObj }, parent: parentObj,
        location: { search: '' },
        console: { log() { }, warn() { }, error() { } },
        TextEncoder, TextDecoder, JSON, Math, Date, Promise, setTimeout, clearTimeout
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox, { filename: 'quest-store.js' });
    const store = new sandbox.QuestStore();
    store.setProjectRoot(root);
    return { store, bridge, parentObj, sandbox };
}
function seedRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-carry-'));
    fs.mkdirSync(path.join(root, '_qqq', 'quests'), { recursive: true });
    return root;
}

test('刚建出来的任务：旧副本重载后必须并回（q519 事故不可复现）', async () => {
    const root = seedRoot();
    const { store, bridge, parentObj } = loadStore(root);
    await store.list();

    // 真机时间线：create() 先写索引（目录还没建——promotion 里 _ensureQuestDir 在 rename 之后）
    const qid = await store.create('默认 任务');
    assert.strictEqual(qid, 'q1');
    assert.ok((await store.list()).some(q => q.id === 'q1'), '基线：刚建出来在索引里');

    // 模拟「那次写盘没落地 / 旧副本回写」：DB 里的索引回到建任务之前（没有 q1）
    bridge.kv.set('index', JSON.stringify([]));

    // 兄弟面板收到 quest-created 广播 → invalidateIndex → 从旧副本重载
    await store.invalidateIndex();
    const list = await store.list();
    assert.ok(list.some(q => q.id === 'q1'), '刚建出来的任务被旧副本重载冲掉 = 任务列表/豆腐块当它不存在');

    // 并回后必须当场落盘（否则下一次 _saveIndex 又把旧数组写回去）
    const inDb = JSON.parse(bridge.kv.get('index'));
    assert.ok(inDb.some(q => q.id === 'q1'), '并回的条目必须立刻落盘');
    fs.rmSync(root, { recursive: true, force: true });
});

test('窗口外的条目一律不并：不得凭空造幽灵任务', async () => {
    const root = seedRoot();
    const { store, parentObj } = loadStore(root);
    await store.list();

    // 手上有一份「很久以前建的、DB 里没有、磁盘上也没有」的条目
    const now = Date.now();
    parentObj.__qqq_questIndex = [{ id: 'q99', numericId: 99, title: '幽灵', createdAt: now - 11 * 60 * 1000, lastActiveAt: now - 11 * 60 * 1000 }];
    parentObj.__qqq_questIndexRoot = root.replace(/\\/g, '/');

    await store.invalidateIndex();       // 走真实失效入口（寄存件由它生成）
    const list = await store.list();
    assert.ok(!list.some(q => q.id === 'q99'), '超过寄存窗口/磁盘不存在的条目禁并回（幽灵任务 = 点开全空白的假任务）');
    fs.rmSync(root, { recursive: true, force: true });
});
