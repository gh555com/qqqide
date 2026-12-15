// ci/tests/state-save-lock.test.js — 状态库落盘单飞闸（EPERM 根治回归）
// 语义锚点：两次保存并发 = 一次在 .prev 轮换里持有主库读句柄、另一支 rename 覆盖主库 →
// Windows 抛 EPERM，本轮写盘整轮作废（索引/计数器随之回退）。故：保存必须串行，
// 且 .prev 轮换必须同步（异步 threadpool 句柄会活过本轮 JS 调用）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { StateStore } = require(path.join(__dirname, '.build', 'state-sqlite.cjs'));

function mkStore() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-state-lock-'));
    const store = new StateStore(dir, path.join(dir, 'quest.sq3'));
    store.register('t', { v: 1, form: 'doc' });
    return { store, dir, dbPath: path.join(dir, 'quest.sq3') };
}

test('并发保存串行化：同一时刻只允许一轮在飞，并发请求合并成一轮补跑', async () => {
    const { store } = mkStore();
    await store.setNow('t', 'k', { n: 1 });
    await new Promise((r) => setTimeout(r, 150));   // 让首轮的 50ms debounce 保存先跑完

    let inFlight = 0;
    let maxInFlight = 0;
    let runs = 0;
    const orig = store._doSaveDbOnce.bind(store);
    store._doSaveDbOnce = async function () {
        inFlight++;
        runs++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
            await new Promise((r) => setTimeout(r, 40));   // 放大 I/O 窗口（真实现里就是 copyFile/fsync/rename）
            await orig();
        } finally {
            inFlight--;
        }
    };

    await Promise.all([store._doSaveDb(), store._doSaveDb(), store._doSaveDb(), store._doSaveDb(), store._doSaveDb()]);
    assert.strictEqual(maxInFlight, 1, '并发保存必须在闸内串行（并发即 EPERM 自撞）');
    assert.strictEqual(runs, 2, '五路并发应合并为「当前一轮 + 紧随其后一轮」');
});

test('.prev 轮换禁止异步读句柄（禁用 fs.promises.copyFile 读主库）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'shell', 'state-sqlite.ts'), 'utf8');
    assert.ok(!/await\s+fs\.promises\.copyFile\(\s*this\.dbPath/.test(src),
        '.prev 轮换必须同步：threadpool 读句柄与 rename 覆盖主库相撞 → EPERM');
    assert.ok(/fs\.copyFileSync\(this\.dbPath,\s*this\.dbPath \+ '\.prev'\)/.test(src),
        '.prev 轮换应走 copyFileSync');
});

test('并发 flush 风暴后：库可重载、值不丢、日志无 SAVE FAILED', async () => {
    const { store, dir, dbPath } = mkStore();
    await store.setNow('t', 'k', { n: 0 });
    for (let i = 1; i <= 10; i++) {
        void store.setNow('t', 'k', { n: i });                       // 不 await → 走 debounce
        await Promise.all([store.flush(), store.flush(), store.flush()]);
    }
    await store.flush();
    store.flushSync();

    const log = path.join(dir, 'state-events.log');
    const txt = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    assert.ok(!/SAVE FAILED/.test(txt), '写盘不得失败（单飞闸失效会在这里留下 SAVE FAILED）:\n' + txt);

    const s2 = new StateStore(dir, dbPath);
    s2.register('t', { v: 1, form: 'doc' });
    const v = await s2.get('t', 'k');
    assert.deepStrictEqual(v, { n: 10 }, '重载后必须是最后一次写入的值');
    s2.flushSync();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});
