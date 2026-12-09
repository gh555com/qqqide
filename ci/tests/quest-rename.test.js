// ci/tests/quest-rename.test.js — 任务改名「改了没反应」回归守卫（q490 实锤，2026-12-09）
// 事故链（真机）：用户改任务名 → 只改 sq3 索引 blob（pendingRename 是 intent 的唯一载体）。
//   那一次写盘没落地（EPERM / 桥调用失败 / 旧副本回写）→ 标记随 blob 一起没了 →
//   任何一次索引重载（跨面板 quest-renamed 广播 → invalidateIndex / 切项目 / 恢复）都会在
//   _syncIndexFromFs 把 title 直接对齐到磁盘旧目录名（惰性改名还没跑）→ 名字当场打回，零提示。
// 本测试守三条不变量：
//   ① 正常改名：写盘成功 → 重载后标题仍是新名（基线，禁回潮）
//   ② 写盘丢了标记（模拟）→ 本会话改名意图必须把标题钉住，且 pendingRename 补回（磁盘名还能被追平）
//   ③ 写盘彻底失败 → rename() 必须返回 false（禁假成功），调用方才可能如实上屏
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'server-app', 'ai-panel', 'quest-store.js'), 'utf8');

function makeBridge(opts) {
    const kv = new Map();
    const failKey = opts && opts.failSetNowFor;
    return {
        kv,
        async get(k) { return kv.has(k) ? JSON.parse(kv.get(k)) : null; },
        async setNow(k, v) {
            if (failKey && k === failKey) throw new Error('simulated write failure: ' + k);
            kv.set(k, JSON.stringify(v));
        },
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
function loadStore(root, opts) {
    const bridge = makeBridge(opts);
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
    return { store, bridge, fsApi, sandbox, parentObj };
}
function seedQuest() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-rename-'));
    const qdir = path.join(root, '_qqq', 'quests', 'q490.默认 任务');
    fs.mkdirSync(path.join(qdir, 'f1.第一层'), { recursive: true });
    fs.writeFileSync(path.join(qdir, 'f1.第一层', 'all.json'), JSON.stringify({ question: 'q', _fDir: '' }), 'utf8');
    return root;
}
const NEW_TITLE = '默认任务 g it';

test('改名基线：写盘成功 → 索引重载后标题仍是新名', async () => {
    const root = seedQuest();
    const { store, bridge, parentObj } = loadStore(root);
    const before = (await store.list()).find(q => q.id === 'q490');
    assert.strictEqual(before.title, '默认 任务');

    assert.strictEqual(await store.rename('q490', NEW_TITLE), true);
    const inDb = JSON.parse(bridge.kv.get('index')).find(q => q.id === 'q490');
    assert.strictEqual(inDb.title, NEW_TITLE);
    assert.strictEqual(inDb.pendingRename, true, 'pendingRename 必须随标题一起落进索引');

    parentObj.__qqq_questIndex = null;                 // 模拟跨面板广播 → invalidateIndex
    const after = (await store.list()).find(q => q.id === 'q490');
    assert.strictEqual(after.title, NEW_TITLE, '重载后标题不得回退');
    fs.rmSync(root, { recursive: true, force: true });
});

test('索引丢了改名标记：本会话改名意图必须钉住标题，并补回 pendingRename', async () => {
    const root = seedQuest();
    const { store, bridge, parentObj } = loadStore(root);
    await store.list();
    assert.strictEqual(await store.rename('q490', NEW_TITLE), true);

    // 模拟「那次写盘没落地 / 旧副本回写」：DB 里那份索引回到改名前
    const idx = JSON.parse(bridge.kv.get('index'));
    const e = idx.find(q => q.id === 'q490');
    e.title = '默认 任务';
    e.pendingRename = false;
    bridge.kv.set('index', JSON.stringify(idx));

    parentObj.__qqq_questIndex = null;
    const after = (await store.list()).find(q => q.id === 'q490');
    assert.strictEqual(after.title, NEW_TITLE, '用户改的名字不得被磁盘旧目录名打回');
    assert.strictEqual(after.pendingRename, true, 'pendingRename 必须补回（否则磁盘名永远追不平）');
    fs.rmSync(root, { recursive: true, force: true });
});

test('写盘彻底失败：rename() 必须返回 false（禁假成功）', async () => {
    const root = seedQuest();
    const { store } = loadStore(root, { failSetNowFor: 'index' });
    await store.list();
    const ok = await store.rename('q490', NEW_TITLE);
    assert.strictEqual(ok, false, '索引写盘失败伪装成成功 = 用户改名静默丢失');
    fs.rmSync(root, { recursive: true, force: true });
});
